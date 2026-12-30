I worked on a voice assistant for Apple Watch: record speech on the watch, send it to a Go backend, and play back a spoken answer. The part I'd check first next time isn't the AI. It's whether watchOS allows the network connection at all.

## watchOS blocks most WebSockets

Apple puts watch networking into two groups:

- **High level:** normal HTTP and HTTPS requests with `URLSession`. Every app can use these.
- **Low level:** direct connections, including `URLSessionWebSocketTask` and `NWConnection`.

[Apple's technical note TN3135](https://developer.apple.com/documentation/technotes/tn3135-low-level-networking-on-watchos) says that low-level networking works only in specific cases. For a voice app, two matter:

- an audio streaming app, while it is actively streaming audio
- a calling app, during a call that uses CallKit

Outside those cases, watchOS blocks the connection. It stays in a waiting state, and `NWPathMonitor` keeps saying that there is no network, even when the watch is online.

**The simulator always allows it.** So a WebSocket can work all week on your Mac and fail on the first real watch. Reconnecting doesn't help, because nothing is broken.

## Choose a design that is allowed

**Option 1: send a recording over HTTPS.** Record while the person speaks, upload the clip when they stop, and play the answer. Any app can do this. It is slower than streaming, because the upload starts after the person has finished. I'd start here, because it proves whether people want the product.

**Option 2: stream inside an audio session.** This keeps the low delay, but you depend on the audio streaming exception. Test on a real watch that your mix of recording and playing counts, before you build on it.

**Option 3: make it a call.** If your assistant really behaves like a phone call, CallKit gives you a connection for as long as the call lasts. If it doesn't, don't pretend that it does.

**Option 4: go through the iPhone.** The watch passes audio to your iPhone app, and the phone talks to the server. This works only when the phone is nearby.

## Convert the audio before sending it

The rest applies to every option. Speech services often expect 16 kHz, 16-bit, mono audio. The microphone usually gives you a different sample rate, in floating point.

If you send the raw samples and label them as 16 kHz, the speech sounds slowed down to the service, and the text comes back wrong. `AVAudioConverter` does the conversion:

```swift
enum CaptureError: Error { case unsupportedFormat }

func startCapture(engine: AVAudioEngine, onChunk: @escaping (Data) -> Void) throws {
    let input = engine.inputNode
    let micFormat = input.outputFormat(forBus: 0)

    guard
        let wireFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true),
        let converter = AVAudioConverter(from: micFormat, to: wireFormat)
    else { throw CaptureError.unsupportedFormat }

    let ratio = wireFormat.sampleRate / micFormat.sampleRate

    input.installTap(onBus: 0, bufferSize: 4096, format: micFormat) { buffer, _ in
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 32
        guard let out = AVAudioPCMBuffer(pcmFormat: wireFormat, frameCapacity: capacity) else { return }

        var used = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if used {
                status.pointee = .noDataNow
                return nil
            }
            used = true
            status.pointee = .haveData
            return buffer
        }

        guard error == nil, out.frameLength > 0, let samples = out.int16ChannelData?[0] else { return }
        onChunk(Data(bytes: samples, count: Int(out.frameLength) * MemoryLayout<Int16>.size))
    }

    try engine.start()
}
```

The newest Apple SDKs mark this form of `installTap` as deprecated, so check for the replacement if you build with one. This function compiles, but it hasn't been tested on a watch.

To check the result, save one clip on the server and listen to it. It takes a minute and finds format mistakes that logs don't show.

## Stop everything when the person leaves

If you stream, one conversation on the server uses several services: speech to text, the language model and text to speech. When the connection closes, all of them must stop, or you keep paying for an answer that nobody will hear.

In Go, give them all the same context:

```go
func handleSession(parent context.Context, conn *websocket.Conn) {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()

	audio := make(chan []byte, 64)
	go transcribeAndReply(ctx, audio, conn)

	defer close(audio)
	for {
		kind, chunk, err := conn.ReadMessage()
		if err != nil {
			return // the watch left, and cancel stops the rest
		}
		if kind != websocket.BinaryMessage {
			continue
		}
		select {
		case audio <- chunk:
		case <-ctx.Done():
			return
		}
	}
}
```

The channel has a fixed size on purpose. If speech to text falls behind, the server stops reading instead of filling its memory.

## Handle interruptions

A call, Siri or another app can take the microphone. Listen for `AVAudioSession.interruptionNotification`, stop recording, and show that you have stopped. Don't start again without the person knowing. On a wrist, it must always be clear when the microphone is on.

## Test on a real watch first

Before you build any of the AI parts, test the connection on its own:

1. Use a real watch, not the simulator.
2. Turn off Wi-Fi and Bluetooth in the iPhone's Settings app, so that the watch is on its own. Apple's note says not to use Control Center for this.
3. Open the connection and send a few seconds of audio.
4. Repeat with the iPhone nearby.

If step 3 fails, change the design now, while that is still cheap.

## Key takeaway

A watch isn't a small phone. Check Apple's networking rules first, prove the connection on a real watch, and start with a plain HTTPS upload unless you're sure that you qualify for streaming.
