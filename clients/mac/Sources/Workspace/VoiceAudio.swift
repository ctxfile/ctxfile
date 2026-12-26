import AVFoundation
import OSLog
import os

enum VoiceUse: Equatable, Sendable {
    /// Speaker only. Never touches the microphone.
    case playing
    /// Both ways, with the reply removed from what the microphone hears.
    case talking
    /// Microphone only, so music keeps its full quality while the voice waits for its name.
    case waiting
}

/// The computer's microphone and speaker, as the voice model uses them.
protocol VoiceSound: Sendable {
    var levels: VoiceLevels { get }
    /// While muted, nothing the microphone hears leaves this object.
    func mute(_ on: Bool)
    func start(_ use: VoiceUse, capture: @escaping @Sendable (Data) -> Void, failed: @escaping @Sendable () -> Void)
    func stop()
    func play(_ data: Data)
    /// Drops everything not yet heard, for when the user talks over a reply.
    func flush()
}

struct VoiceLevels: Equatable, Sendable { var you: Float = 0, voice: Float = 0 }

/// Microphone in, voice out. Always PCM16 mono at 24 kHz on the outside, whatever the hardware uses.
/// The engine is only touched on `queue`. Audio callbacks arrive on their own threads, so what they share is locked.
final class VoiceAudio: VoiceSound, @unchecked Sendable {
    private struct Shared { var levels = VoiceLevels(), muted = false }
    struct Graph {
        let engine: AVAudioEngine
        /// Missing while only the microphone is on.
        let player: AVAudioPlayerNode?
        let observer: any NSObjectProtocol
    }
    private let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000, channels: 1, interleaved: false)!
    private let shared = OSAllocatedUnfairLock(initialState: Shared())
    let queue = DispatchQueue(label: "dev.ctxfile.voice.audio")
    private(set) var graph: Graph?

    var levels: VoiceLevels { shared.withLock { $0.levels } }

    static func allowed() async -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: true
        case .notDetermined: await AVCaptureDevice.requestAccess(for: .audio)
        default: false
        }
    }

    func mute(_ on: Bool) {
        shared.withLock {
            $0.muted = on
            if on { $0.levels.you = 0 }
        }
    }

    func start(_ use: VoiceUse, capture: @escaping @Sendable (Data) -> Void, failed: @escaping @Sendable () -> Void) {
        queue.async { [self] in begin(use, capture: capture, failed: failed) }
    }

    /// Only on `queue`.
    private func begin(_ use: VoiceUse, capture: @escaping @Sendable (Data) -> Void, failed: @escaping @Sendable () -> Void) {
        halt()
        do { try launch(use, capture: capture, failed: failed) } catch {
            let reason = error as NSError
            Logger(subsystem: "dev.ctxfile", category: "voice")
                .error("Audio didn't start: \(reason.domain, privacy: .public) \(reason.code, privacy: .public)")
            halt()
            failed()
        }
    }

    func stop() {
        queue.async { [self] in halt() }
    }

    func play(_ data: Data) {
        queue.async { [self] in
            guard let player = graph?.player, let buffer = Self.buffer(data, format: format) else { return }
            player.scheduleBuffer(buffer)
        }
    }

    func flush() {
        queue.async { [self] in
            graph?.player?.stop()
            graph?.player?.play()
        }
    }

    private func launch(_ use: VoiceUse, capture: @escaping @Sendable (Data) -> Void, failed: @escaping @Sendable () -> Void) throws {
        // A new engine each time, because merely asking one for its input claims the microphone.
        let engine = AVAudioEngine(), player = use == .waiting ? nil : AVAudioPlayerNode()
        if let player {
            try wire(engine, player, listening: use == .talking)
            player.installTap(onBus: 0, bufferSize: 1024, format: format) { [shared] buffer, _ in
                let level = Self.loudness(buffer)
                shared.withLock { $0.levels.voice = level }
            }
        } else if let unit = engine.inputNode.audioUnit, var microphone = Microphone.quiet {
            // Listening all day through Bluetooth headphones would turn their music into a phone call.
            AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &microphone, UInt32(MemoryLayout<AudioDeviceID>.size))
        }
        if use != .playing {
            let input = engine.inputNode.outputFormat(forBus: 0)
            guard input.sampleRate > 0, input.channelCount > 0, let converter = Resampler(from: input.sampleRate, to: format)
            else { throw WorkspaceFailure.microphone }
            engine.inputNode.installTap(onBus: 0, bufferSize: 2048, format: input) { [shared] buffer, _ in
                let level = Self.loudness(buffer)
                let muted = shared.withLock {
                    $0.levels.you = $0.muted ? 0 : level
                    return $0.muted
                }
                if !muted, let data = converter.convert(buffer) { capture(data) }
            }
        }
        // Headphones came or went. The engine has already stopped itself.
        let identity = ObjectIdentifier(engine)
        let observer = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
        ) { [weak self] _ in
            guard let self else { return }
            queue.async {
                guard let engine = self.graph?.engine, ObjectIdentifier(engine) == identity, !engine.isRunning else { return }
                // Right here, or it would come after a stop that is already waiting its turn.
                self.begin(use, capture: capture, failed: failed)
            }
        }
        graph = Graph(engine: engine, player: player, observer: observer)
        engine.prepare()
        try engine.start()
        player?.play()
    }

    /// Connects the reply to the speaker, and readies the microphone when `listening`. Starts nothing.
    func wire(_ engine: AVAudioEngine, _ player: AVAudioPlayerNode, listening: Bool) throws {
        if listening {
            // The system removes the reply from the microphone, so the voice doesn't interrupt itself.
            try engine.inputNode.setVoiceProcessingEnabled(true)
            engine.inputNode.voiceProcessingOtherAudioDuckingConfiguration = .init(
                enableAdvancedDucking: false, duckingLevel: .min)
        }
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: format)
        guard listening else { return }
        // Echo removal refuses to start unless both directions share a rate, and the speaker side defaults to 44.1 kHz.
        let rate = engine.inputNode.outputFormat(forBus: 0).sampleRate
        guard rate > 0, let speaker = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)
        else { throw WorkspaceFailure.microphone }
        engine.connect(engine.mainMixerNode, to: engine.outputNode, format: speaker)
    }

    private func halt() {
        if let graph {
            NotificationCenter.default.removeObserver(graph.observer)
            graph.player?.stop()
            graph.engine.stop()
        }
        graph = nil
        shared.withLock { $0.levels = VoiceLevels() }
    }

    static func buffer(_ data: Data, format: AVAudioFormat) -> AVAudioPCMBuffer? {
        let count = data.count / 2
        guard count > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
            let samples = buffer.floatChannelData?[0]
        else { return nil }
        buffer.frameLength = AVAudioFrameCount(count)
        data.withUnsafeBytes { bytes in
            for index in 0..<count {
                samples[index] = Float(Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))) / 32768
            }
        }
        return buffer
    }

    /// 0 for silence to 1 for loud speech, on the logarithmic scale people hear.
    static func loudness(_ buffer: AVAudioPCMBuffer) -> Float {
        guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
        var sum: Float = 0
        for index in 0..<Int(buffer.frameLength) { sum += samples[index] * samples[index] }
        let decibels = 10 * log10(max(sum / Float(buffer.frameLength), 1e-10))
        return min(max((decibels + 52) / 40, 0), 1)
    }
}

/// Which microphone to use while waiting.
enum Microphone {
    /// The Mac's own microphone when the chosen one is a Bluetooth headset, otherwise nothing to change.
    static var quiet: AudioDeviceID? {
        guard let chosen: AudioDeviceID = value(kAudioHardwarePropertyDefaultInputDevice, of: AudioObjectID(kAudioObjectSystemObject)),
            let kind: UInt32 = value(kAudioDevicePropertyTransportType, of: chosen),
            kind == kAudioDeviceTransportTypeBluetooth || kind == kAudioDeviceTransportTypeBluetoothLE
        else { return nil }
        return devices.first { device in
            value(kAudioDevicePropertyTransportType, of: device) == kAudioDeviceTransportTypeBuiltIn && size(kAudioDevicePropertyStreams, of: device, kAudioObjectPropertyScopeInput) > 0
        }
    }

    static var devices: [AudioDeviceID] {
        let system = AudioObjectID(kAudioObjectSystemObject)
        var bytes = size(kAudioHardwarePropertyDevices, of: system)
        var all = [AudioDeviceID](repeating: 0, count: Int(bytes) / MemoryLayout<AudioDeviceID>.size)
        var address = address(kAudioHardwarePropertyDevices)
        guard AudioObjectGetPropertyData(system, &address, 0, nil, &bytes, &all) == noErr else { return [] }
        return all
    }

    private static func address(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    }
    private static func value(_ selector: AudioObjectPropertySelector, of object: AudioObjectID) -> UInt32? {
        var address = address(selector), result: UInt32 = 0, bytes = UInt32(MemoryLayout<UInt32>.size)
        return AudioObjectGetPropertyData(object, &address, 0, nil, &bytes, &result) == noErr ? result : nil
    }
    private static func size(_ selector: AudioObjectPropertySelector, of object: AudioObjectID,
                             _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> UInt32 {
        var address = address(selector, scope), bytes: UInt32 = 0
        return AudioObjectGetPropertyDataSize(object, &address, 0, nil, &bytes) == noErr ? bytes : 0
    }
}

/// Converts the first microphone channel to PCM16 at 24 kHz. Voice processing can deliver several channels,
/// and only the first one carries the cleaned voice.
final class Resampler: @unchecked Sendable {
    private let converter: AVAudioConverter
    private let mono: AVAudioFormat
    private let output: AVAudioFormat

    init?(from rate: Double, to output: AVAudioFormat) {
        guard let mono = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false),
            let converter = AVAudioConverter(from: mono, to: output)
        else { return nil }
        self.converter = converter
        self.mono = mono
        self.output = output
    }

    func convert(_ buffer: AVAudioPCMBuffer) -> Data? {
        let count = Int(buffer.frameLength)
        guard count > 0, let source = buffer.floatChannelData?[0],
            let input = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: buffer.frameLength),
            let target = input.floatChannelData?[0]
        else { return nil }
        input.frameLength = buffer.frameLength
        let stride = buffer.stride
        for index in 0..<count { target[index] = source[index * stride] }
        let room = AVAudioFrameCount(Double(count) * output.sampleRate / mono.sampleRate) + 64
        guard let result = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: room) else { return nil }
        // Ending with "no data now" instead of "end of stream" keeps the filter's tail for the next buffer.
        let supply = Supply(input)
        converter.convert(to: result, error: nil) { _, status in
            let next = supply.take()
            status.pointee = next == nil ? .noDataNow : .haveData
            return next
        }
        guard result.frameLength > 0, let samples = result.floatChannelData?[0] else { return nil }
        var data = Data(capacity: Int(result.frameLength) * 2)
        for index in 0..<Int(result.frameLength) {
            let value = Int16(max(-1, min(1, samples[index])) * 32767).littleEndian
            withUnsafeBytes(of: value) { data.append(contentsOf: $0) }
        }
        return data
    }

    private final class Supply: @unchecked Sendable {
        private var buffer: AVAudioPCMBuffer?
        init(_ buffer: AVAudioPCMBuffer) { self.buffer = buffer }
        func take() -> AVAudioPCMBuffer? {
            defer { buffer = nil }
            return buffer
        }
    }
}
