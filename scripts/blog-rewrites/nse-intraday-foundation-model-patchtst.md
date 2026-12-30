I tried PatchTST, a transformer for time series, on 1-minute candles from the NSE. This post is about the setup around the model: preparing the data, splitting it fairly, and counting costs. Those decide whether a result means anything.

**I'm not publishing returns here**, so please don't read this as proof that the approach makes money. It isn't investment advice.

## Why PatchTST

A normal transformer would treat every minute as a separate token. [PatchTST](https://arxiv.org/abs/2211.14730) groups neighbouring minutes into patches and looks at those instead. That makes the input shorter, so the model can look further back at the same cost.

With 256 minutes of history, a patch length of 16 and a step of 8, the model sees 31 patches instead of 256 separate minutes:

```text
(256 - 16) / 8 + 1 = 31
```

It also handles each input series separately with shared weights. That keeps the model small, but it means the model doesn't directly mix, say, price and volume.

## Use returns, not prices

A stock at ₹3,000 and one at ₹150 have very different numbers for the same move. If you train on prices, the model mostly learns which stock it is looking at. Use percentage changes.

Calculate them inside each day. Otherwise the first minute of the morning includes the whole overnight gap:

```python
by_day = df.groupby(["token", df["ts"].dt.date])

df["ret_1m"] = by_day["close"].pct_change()
df["range_pct"] = (df["high"] - df["low"]) / df["close"]
df["vol_z"] = by_day["volume"].transform(
    lambda v: (v - v.rolling(60).mean()) / v.rolling(60).std()
)
```

Make sure `ts` is in Indian time and sorted before you do this. The rolling values look only backwards. The first hour of `vol_z` is empty, and you have to decide what to do with it: a shorter window, or no signal in the first hour.

## Split by time

A random split puts 10:05 in the training set and 10:06 in the test set. The windows overlap, the model has nearly seen the answer, and the score looks great.

Train on older data and test on newer data. Leave a gap between them at least as long as one window plus the forecast:

```text
train: January to June | gap | validate: July | gap | test: August
```

Then move everything forward and repeat. One good month proves very little. And use the test months once: if you change the model after looking at them, they have become training data.

## Compare it with something simple

Before you believe a model, compare it with rules that take five minutes to write:

- always predict no change
- predict that the last move continues
- an opening range breakout with a fixed stop

If the model can't beat these after costs, it isn't worth running.

An opening range breakout is a good test because it is well known. The detail to get right is the end of the range. With candles labelled by their start time, the first 15 minutes are 09:15 to 09:29:

```python
opening = day.between_time("09:15", "09:30", inclusive="left")
after = day.between_time("09:30", "15:15")

orb_high = opening["high"].max()
breakout = after[after["close"] > orb_high]
```

Including the 09:30 candle uses information that you wouldn't have had yet. If your signal uses a candle's close, you can only trade on the next candle.

## Count the costs properly

Small gains per trade disappear quickly once costs are included. For intraday equity, [Zerodha charges](https://zerodha.com/charges/) 0.03% or ₹20 per order, **whichever is lower**:

```python
BROKERAGE_RATE = 0.0003
BROKERAGE_CAP = 20.0
SLIPPAGE = 0.0003  # an assumption, so test higher values too


def brokerage(value: float) -> float:
    return min(BROKERAGE_CAP, value * BROKERAGE_RATE)


def fill_price(price: float, is_buy: bool) -> float:
    return price * (1 + SLIPPAGE) if is_buy else price * (1 - SLIPPAGE)
```

My earlier code used `max` here, which charged every small order at least ₹20.

Brokerage is only one part. Add STT, exchange charges, GST, SEBI charges and stamp duty from the same page, and check them again from time to time because they change. Then double the slippage and see what is left. If the profit is gone, there wasn't much there.

## Keep the risk rules outside the model

The model gives a score. Plain code decides everything else:

- the size of each position
- the maximum loss for the day
- the last time to open a trade
- when everything must be closed

When a trade doesn't happen, you can then see which rule stopped it. Try the whole system on paper first, including orders that are rejected or only partly filled. A simple simulator that fills every order is too kind.

## What to report

If you share results from something like this, include:

- the test dates, and whether they were used only once
- the number of trades
- the return after all costs, next to the simple rule
- the largest fall from a peak
- the results per month, not only the total

Without these, a rising chart doesn't tell anyone much. That includes mine, which is why there isn't one here.

## Key takeaway

PatchTST is a sensible way to read long windows of candles. Whether it is useful depends on the parts around it: an honest split by time, a simple rule to beat, and all of the costs.
