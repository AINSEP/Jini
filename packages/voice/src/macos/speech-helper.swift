// Native helper protocol: check <locale>; transcribe <audio-path> <locale>;
// stream <locale> <sample-rate>, whose framed stdin and line-per-message stdout are documented in
// speech-stream-protocol.ts.
// Stdout contains structured JSON. Recognition always stays on-device.
// The capability probe reads current authorization without prompting; a real
// transcription request can request Speech authorization. CLI callbacks need
// the main run loop pumped rather than a blocking semaphore.
import AVFoundation
import Foundation
import Speech
// Keep Speech in a small native subprocess so the JavaScript desktop host need not link Swift
// or a speech framework. JSON-only stdout gives it a stable machine protocol instead of prose.
// On-device recognition is a privacy requirement: missing locale assets must fail, never cause
// a transparent retry that uploads the recorded audio for network recognition.

/// Speech callbacks arrive via XPC onto the main queue. A bare CLI has no application loop;
/// blocking that thread on a semaphore starves its own callbacks and repeatedly hits the 30s
/// recognition timeout. Pumping the run loop keeps the queue alive between completion checks.
func spinRunLoop(until isDone: () -> Bool, timeoutSeconds: TimeInterval, extendedDeadline: (() -> Date)? = nil) -> Bool {
    let deadline = Date().addingTimeInterval(timeoutSeconds)
    while !isDone() {
        if Date() > max(deadline, extendedDeadline?() ?? deadline) { return false }
        RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.1))
    }
    return true
}
// A long recording takes longer to recognize, within limits. The TypeScript side waits longer
// than this by the same rule (core/transcription-wait.ts).
func recognitionTimeoutSeconds(audioSeconds: TimeInterval) -> TimeInterval {
    let minimum: TimeInterval = 30
    let maximum: TimeInterval = 300
    return min(max(minimum + audioSeconds, minimum), maximum)
}
// Zero for a file that cannot be read: recognition then fails with its own error.
func audioSeconds(path: String) -> TimeInterval {
    guard let file = try? AVAudioFile(forReading: URL(fileURLWithPath: path)), file.processingFormat.sampleRate > 0 else { return 0 }
    return Double(file.length) / file.processingFormat.sampleRate
}
func resolveSpeechAuthorization() -> SFSpeechRecognizerAuthorizationStatus {
    var status: SFSpeechRecognizerAuthorizationStatus = .notDetermined
    var received = false
    SFSpeechRecognizer.requestAuthorization { result in
        status = result
        received = true
    }
    _ = spinRunLoop(until: { received }, timeoutSeconds: 15)
    return status
}
// Authorization prose is for human diagnostics; the host branches on available/ok, not these labels.
func describeAuthStatus(_ status: SFSpeechRecognizerAuthorizationStatus) -> String {
    switch status {
    case .authorized: return "authorized"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "not-determined"
    @unknown default: return "unknown"
    }
}
// Fixed-shape JSON payloads with one variable string need escaping, without a heavier JSON dependency.
func jsonEscape(_ text: String) -> String {
    var result = ""
    for scalar in text.unicodeScalars {
        switch scalar {
        case "\"": result += "\\\""
        case "\\": result += "\\\\"
        case "\n": result += "\\n"
        case "\r": result += "\\r"
        case "\t": result += "\\t"
        default:
            if scalar.value < 0x20 {
                result += String(format: "\\u%04x", scalar.value)
            } else {
                result.unicodeScalars.append(scalar)
            }
        }
    }
    return result
}
// After a pause of a few seconds the recognizer starts `bestTranscription` again from nothing, so
// the last result holds only the words since that pause. Both commands keep every closed stretch
// and report them joined. speech-helper.native.test.ts compiles this struct on its own.
struct Transcript {
    private var closed: [String] = []
    private var current = ""

    var hasClosedStretch: Bool { !closed.isEmpty }
    var text: String { (closed + [current]).filter { !$0.isEmpty }.joined(separator: " ") }

    mutating func add(_ words: String, closesStretch: Bool) {
        // Silence after speech can end in an empty result, which must not erase what was heard.
        if !words.isEmpty { current = words }
        if closesStretch && !current.isEmpty {
            closed.append(current)
            current = ""
        }
    }
}
// Recognition metadata arrives once per stretch, at its end. The last result carries it and is
// final too, so each result is added once.
func closesStretch(_ result: SFSpeechRecognitionResult) -> Bool {
    if result.isFinal { return true }
    if #available(macOS 11.3, *) { return result.speechRecognitionMetadata != nil }
    return false
}
// A capability check reads authorization/assets without a microphone or audio file, letting the
// host decide whether to offer recording before starting recognition or prompting the user.
func runCheck(locale: String) -> Never {
    let status = SFSpeechRecognizer.authorizationStatus()
    // "Not asked yet" must count as available: only a transcription asks macOS, so a host that
    // trusted an unavailable answer here would never ask and the microphone would stay off.
    guard status == .authorized || status == .notDetermined else {
        print("{\"available\":false,\"reason\":\"speech-recognition-not-authorized:\(describeAuthStatus(status))\"}")
        exit(0)
    }
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)) else {
        print("{\"available\":false,\"reason\":\"no-recognizer-for-locale\"}")
        exit(0)
    }
    if !recognizer.supportsOnDeviceRecognition {
        print("{\"available\":false,\"reason\":\"on-device-recognition-unavailable\"}")
        exit(0)
    }
    if status == .notDetermined {
        print("{\"available\":true,\"reason\":null,\"permission\":\"not-determined\"}")
        exit(0)
    }
    print("{\"available\":true,\"reason\":null}")
    exit(0)
}
func runTranscribe(path: String, locale: String) -> Never {
    let status = resolveSpeechAuthorization()
    guard status == .authorized else {
        print("{\"ok\":false,\"error\":\"speech-recognition-not-authorized:\(describeAuthStatus(status))\"}")
        exit(1)
    }
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)) else {
        print("{\"ok\":false,\"error\":\"no-recognizer-for-locale\"}")
        exit(1)
    }
    guard recognizer.supportsOnDeviceRecognition else {
        print("{\"ok\":false,\"error\":\"on-device-recognition-unavailable\"}")
        exit(1)
    }

    let request = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: path))
    request.requiresOnDeviceRecognition = true
    // Words arrive as they are recognized, so a wait that runs out still has them.
    request.shouldReportPartialResults = true

    let start = Date()
    var lastProgress = start
    var transcript = Transcript()
    var finalError: Error?
    var finished = false
    let task = recognizer.recognitionTask(with: request) { result, error in
        if let error = error {
            // A failure after finished speech (in trailing silence, say) keeps the words.
            if !transcript.hasClosedStretch { finalError = error }
            finished = true
            return
        }
        if let result = result {
            let previous = transcript.text
            transcript.add(result.bestTranscription.formattedString, closesStretch: closesStretch(result))
            if transcript.text != previous { lastProgress = Date() }
            if result.isFinal { finished = true }
        }
    }
    _ = task

    let duration = audioSeconds(path: path)
    let timeoutSeconds = recognitionTimeoutSeconds(audioSeconds: duration)
    let grace: TimeInterval = duration > 30 ? 30 : 0
    let limit = start.addingTimeInterval(recognitionTimeoutSeconds(audioSeconds: duration + grace))
    let completed = spinRunLoop(until: { finished }, timeoutSeconds: timeoutSeconds, extendedDeadline: {
        min(limit, lastProgress.addingTimeInterval(grace))
    })
    let elapsedMs = Int(Date().timeIntervalSince(start) * 1000)

    if !completed {
        task.cancel()
        if transcript.text.isEmpty {
            print("{\"ok\":false,\"error\":\"timed-out-after-\(elapsedMs)ms\"}")
            exit(1)
        }
        finalError = nil
    }
    if let error = finalError {
        print("{\"ok\":false,\"error\":\"\(jsonEscape(error.localizedDescription))\"}")
        exit(1)
    }
    print("{\"ok\":true,\"text\":\"\(jsonEscape(transcript.text))\",\"elapsedMs\":\(elapsedMs)}")
    exit(0)
}

// Live recognition. Each message is flushed at once: stdout to a pipe is otherwise buffered, and
// the partial words would arrive together at the end.
func emit(_ line: String) {
    print(line)
    fflush(stdout)
}
func stopStream(_ error: String) -> Never {
    emit("{\"type\":\"error\",\"error\":\"\(jsonEscape(error))\"}")
    exit(1)
}
// A pipe read may return less than asked for. nil means the parent closed the pipe.
func readBytes(_ count: Int) -> Data? {
    var data = Data()
    while data.count < count {
        let chunk = FileHandle.standardInput.readData(ofLength: count - data.count)
        if chunk.isEmpty { return nil }
        data.append(chunk)
    }
    return data
}
let audioFrameType: UInt8 = 0x41
let endFrameType: UInt8 = 0x45
let maxFrameBytes = 1 << 20
func readFrame() -> (type: UInt8, payload: Data)? {
    guard let header = readBytes(5) else { return nil }
    let bytes = [UInt8](header)
    let length = Int(bytes[1]) | Int(bytes[2]) << 8 | Int(bytes[3]) << 16 | Int(bytes[4]) << 24
    guard length <= maxFrameBytes, let payload = readBytes(length) else { return nil }
    return (bytes[0], payload)
}
func pcmBuffer(_ data: Data, format: AVAudioFormat) -> AVAudioPCMBuffer? {
    let frames = AVAudioFrameCount(data.count / MemoryLayout<Float>.size)
    guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
          let channel = buffer.floatChannelData?[0] else { return nil }
    buffer.frameLength = frames
    data.withUnsafeBytes { raw in
        if let base = raw.baseAddress { memcpy(channel, base, Int(frames) * MemoryLayout<Float>.size) }
    }
    return buffer
}
// Reads until the end frame. Anything else, a closed pipe included, discards the recording: the
// parent has cancelled, quit or crashed, and no helper may outlive it.
func forwardAudio(to request: SFSpeechAudioBufferRecognitionRequest, format: AVAudioFormat, onEnd: @escaping () -> Void) {
    DispatchQueue.global(qos: .userInitiated).async {
        while let frame = readFrame() {
            if frame.type == endFrameType {
                DispatchQueue.main.async {
                    request.endAudio()
                    onEnd()
                }
                return
            }
            guard frame.type == audioFrameType, let buffer = pcmBuffer(frame.payload, format: format) else { break }
            DispatchQueue.main.async { request.append(buffer) }
        }
        exit(1)
    }
}
func runStream(locale: String, sampleRate: Double) -> Never {
    let status = resolveSpeechAuthorization()
    guard status == .authorized else {
        stopStream("speech-recognition-not-authorized:\(describeAuthStatus(status))")
    }
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)) else {
        stopStream("no-recognizer-for-locale")
    }
    guard recognizer.supportsOnDeviceRecognition else {
        stopStream("on-device-recognition-unavailable")
    }
    guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false) else {
        stopStream("unsupported-audio-format")
    }

    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true

    var endedAt: Date?
    var finished = false
    var transcript = Transcript()
    func emitFinal() {
        let elapsedMs = Int(Date().timeIntervalSince(endedAt ?? Date()) * 1000)
        emit("{\"type\":\"final\",\"text\":\"\(jsonEscape(transcript.text))\",\"elapsedMs\":\(elapsedMs)}")
        finished = true
    }
    let task = recognizer.recognitionTask(with: request) { result, error in
        if finished { return }
        if let error = error {
            // Once the audio has ended, a late failure keeps the words. Before that the stream must
            // fail, so the parent transcribes the whole recording instead of a cut-off one.
            guard endedAt != nil, transcript.hasClosedStretch else { stopStream(error.localizedDescription) }
            emitFinal()
            return
        }
        guard let result = result else { return }
        transcript.add(result.bestTranscription.formattedString, closesStretch: closesStretch(result))
        if result.isFinal {
            emitFinal()
        } else {
            emit("{\"type\":\"partial\",\"text\":\"\(jsonEscape(transcript.text))\"}")
        }
    }
    forwardAudio(to: request, format: format, onEnd: { endedAt = Date() })
    emit("{\"type\":\"ready\"}")

    // The parent bounds the recording and the wait for a final result; this is only the backstop.
    let completed = spinRunLoop(until: { finished }, timeoutSeconds: 150)
    if !completed {
        task.cancel()
        stopStream("timed-out-after-150000ms")
    }
    exit(0)
}

let arguments = CommandLine.arguments
guard arguments.count > 1 else {
    print("{\"ok\":false,\"error\":\"usage: speech-helper check|transcribe <path>\"}")
    exit(2)
}

switch arguments[1] {
case "check":
    guard arguments.count > 2 else {
        print("{\"available\":false,\"reason\":\"locale-required\"}")
        exit(2)
    }
    runCheck(locale: arguments[2])
case "transcribe":
    guard arguments.count > 3 else {
        print("{\"ok\":false,\"error\":\"usage: speech-helper transcribe <path-to-audio-file> <locale>\"}")
        exit(2)
    }
    runTranscribe(path: arguments[2], locale: arguments[3])
case "stream":
    guard arguments.count > 3, let sampleRate = Double(arguments[3]) else {
        stopStream("usage: speech-helper stream <locale> <sample-rate>")
    }
    runStream(locale: arguments[2], sampleRate: sampleRate)
default:
    print("{\"ok\":false,\"error\":\"unknown subcommand: \(arguments[1])\"}")
    exit(2)
}
