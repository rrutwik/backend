Zerodha's Kite Connect API can send live market data over a WebSocket. I used it to build 1-minute candles in Go. The idea is simple, but two mistakes are easy to make: losing volume between minutes, and candles that never close. This post shows a version that avoids both.

## Read the binary format

Market data arrives as binary messages. Text messages are for order updates and errors. The [Kite docs](https://kite.trade/docs/connect/v3/websocket/) describe the layout:

- the first 2 bytes are the number of packets
- each packet starts with 2 bytes for its length
- a 1-byte message is only a heartbeat

A packet's length tells you its type. A full quote is 184 bytes. Indices such as NIFTY 50 use a shorter layout and have no volume, so they need their own parser.

```go
type Tick struct {
	Token  uint32
	Price  float64
	Volume uint32 // total for the day so far, not for this tick
	Time   time.Time
}

const (
	fullPacketLen = 184
	paisePerRupee = 100
)

func parseFrame(frame []byte) ([]Tick, error) {
	if len(frame) < 2 {
		return nil, nil // the 1-byte heartbeat
	}
	count := int(binary.BigEndian.Uint16(frame))
	rest := frame[2:]
	ticks := make([]Tick, 0, count)

	for i := 0; i < count; i++ {
		if len(rest) < 2 {
			return nil, fmt.Errorf("packet %d: length missing", i)
		}
		size := int(binary.BigEndian.Uint16(rest))
		rest = rest[2:]
		if len(rest) < size {
			return nil, fmt.Errorf("packet %d: want %d bytes, have %d", i, size, len(rest))
		}
		packet := rest[:size]
		rest = rest[size:]

		if size != fullPacketLen {
			continue // index and ltp/quote packets have other layouts
		}
		ticks = append(ticks, Tick{
			Token:  binary.BigEndian.Uint32(packet[0:4]),
			Price:  float64(binary.BigEndian.Uint32(packet[4:8])) / paisePerRupee,
			Volume: binary.BigEndian.Uint32(packet[16:20]),
			Time:   time.Unix(int64(binary.BigEndian.Uint32(packet[60:64])), 0),
		})
	}
	return ticks, nil
}
```

Prices are in paise, so this code is for stocks. Currency contracts use a different divisor.

Only full mode includes the exchange timestamp. In quote mode you have to use your own clock, and ticks near the end of a minute can land in the wrong candle.

## Mistake 1: losing volume between minutes

Kite sends the total volume for the day. The volume of a candle is the difference between ticks.

My earlier code reset its starting point at the first tick of each minute. Say the last tick of 09:15 has a volume of 1,200 and the first tick of 09:16 has 1,500. Those 300 shares belong to the new candle, but the reset threw them away. It happened every minute, for every stock.

The fix is to compare each tick with the one before it, even across minutes.

```go
type Candle struct {
	Token                  uint32
	Minute                 time.Time
	Open, High, Low, Close float64
	Volume                 int64
}

type TokenState struct {
	mu         sync.Mutex
	open       bool
	candle     Candle
	lastMinute time.Time // newest minute seen, open or closed
	lastVolume uint32
	hasVolume  bool
}

// Apply adds a tick and returns the previous candle if this tick closed it.
func (s *TokenState) Apply(t Tick) (closed Candle, ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	minute := t.Time.Truncate(time.Minute)
	if minute.Before(s.lastMinute) || (!s.open && minute.Equal(s.lastMinute)) {
		return Candle{}, false // that candle is already closed
	}

	// Compare with the last tick even if it was in the previous minute.
	var traded int64
	if s.hasVolume && t.Volume >= s.lastVolume {
		traded = int64(t.Volume - s.lastVolume)
	}
	s.lastVolume, s.hasVolume = t.Volume, true

	if s.open && minute.After(s.candle.Minute) {
		closed, ok = s.candle, true
		s.open = false
	}
	if !s.open {
		s.candle = Candle{Token: t.Token, Minute: minute, Open: t.Price, High: t.Price, Low: t.Price}
		s.open, s.lastMinute = true, minute
	}

	s.candle.High = max(s.candle.High, t.Price)
	s.candle.Low = min(s.candle.Low, t.Price)
	s.candle.Close = t.Price
	s.candle.Volume += traded
	return closed, ok
}
```

Each stock has its own state and its own lock, so a busy stock doesn't hold up the others. The finished candle is returned instead of being sent while the lock is held. A slow consumer then can't block new ticks.

The first tick after a start has nothing to compare with, so the volume of that candle is too low. Backfill it.

## Mistake 2: candles that never close

If only the next tick closes a candle, a stock that trades rarely can leave one open for minutes. The last candle of the day never closes at all.

A timer fixes this:

```go
// CloseBefore closes the candle if its minute ended before the cutoff.
func (s *TokenState) CloseBefore(cutoff time.Time) (Candle, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if !s.open || s.candle.Minute.Add(time.Minute).After(cutoff) {
		return Candle{}, false
	}
	s.open = false
	return s.candle, true
}
```

Call it for every stock once a second, with a cutoff of about two seconds ago. That gives late ticks a short time to arrive. A tick that comes even later is dropped, and its volume is counted in the next candle.

## Save candles so that repeats are safe

Reconnects and backfills will write the same minute twice. Make the token and the minute the primary key, and update on conflict:

```sql
INSERT INTO market_candles_1m (token, ts, open, high, low, close, volume, source)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
ON CONFLICT (token, ts) DO UPDATE SET
  open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
  close = EXCLUDED.close, volume = EXCLUDED.volume, source = EXCLUDED.source;
```

Store where each candle came from. Later you can see which ones were built live and which were backfilled.

## Backfill the gaps slowly

After a disconnect, get the missing minutes from the historical API. Kite [allows 3 requests a second](https://kite.trade/docs/connect/v3/exceptions/) there, so limit yourself to a little less:

```go
limiter := rate.NewLimiter(rate.Every(350*time.Millisecond), 1)
```

Live candles may not match the historical ones exactly. The stream sends updates, not a record of every trade, so a short spike can be missing from your high or low. Compare the two before you trust a strategy that depends on exact highs and lows.

## What to test

- two ticks in the same minute
- the volume of the first tick in a new minute
- a stock with no ticks for several minutes
- a late tick for a candle that is already closed
- the daily volume starting again from zero
- a message that is cut off in the middle

You don't need an open market for any of these.

## Key takeaway

Most candle bugs are at the edges of a minute. Compare volume with the previous tick, close candles with a timer, and test both before you add a database.
