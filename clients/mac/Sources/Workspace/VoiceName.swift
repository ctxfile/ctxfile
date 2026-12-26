import AVFoundation
import Foundation
import OSLog
import Speech
import os

/// How the user can make the voice stop listening.
enum VoiceRest: String, Decodable, Sendable { case asleep, muted }

enum NameEvent: Equatable, Sendable {
    /// Someone called the voice. `audio(from:)` gives what was said from there on, so nothing in the same breath is lost.
    case called(at: Int)
    /// "Jarvis, mute." Understood here, so nobody else has to hear it.
    case rest(VoiceRest)
    /// While practicing: a greeting with something else than the name. That may be how this Mac spells it.
    case almost(String)
}

/// Finds the voice's name in what the Mac recognized.
struct NameMatcher: Equatable, Sendable {
    static let greetings: Set<String> = ["hey", "hay", "hi", "hello", "ok", "okay", "yo", "hallo", "hola", "oye", "salut", "ciao"]
    private static let fillers: Set<String> = ["please", "now", "thanks", "you", "thank"]
    private static let phrases: [VoiceRest: Set<String>] = [
        .muted: ["mute", "mute yourself", "stop listening", "microphone off", "mic off", "turn off the microphone", "turn the microphone off"],
        .asleep: ["go to sleep", "go back to sleep", "sleep"],
    ]
    /// The name, and how this Mac spells it when the user says it.
    let spellings: [String]
    private let names: Set<String>

    init(name: String, spellings: [String] = []) {
        self.spellings = [name] + spellings
        names = Set(self.spellings.map { Self.words($0).joined() }.filter { !$0.isEmpty })
    }

    static func words(_ text: String) -> [String] {
        text.folding(options: [.diacriticInsensitive, .caseInsensitive, .widthInsensitive], locale: nil)
            .split(whereSeparator: \.isWhitespace)
            .map { String($0.filter(\.isLetter)) }.filter { !$0.isEmpty }
    }

    /// Every place where "hey" and the name begin. A name may be recognized as several words, such as "jar vis".
    func calls(in words: [String]) -> [Int] {
        words.indices.filter { Self.greetings.contains(words[$0]) && length(in: words, from: $0 + 1) != nil }
    }

    /// Ends with the name and a request for quiet, and nothing after it. "Jarvis, mute the video" is a job for an agent.
    func rest(in words: [String]) -> VoiceRest? { quiet(in: words)?.how }
    /// The same, and at which word the name is.
    func quiet(in words: [String]) -> (at: Int, how: VoiceRest)? {
        for start in words.indices.reversed() {
            guard let name = length(in: words, from: start) else { continue }
            let left = words[(start + name)...].filter { !Self.fillers.contains($0) }.joined(separator: " ")
            return Self.phrases.first { $0.value.contains(left) }.map { (start, $0.key) }
        }
        return nil
    }

    /// What was said instead of the name, if this can only have been an attempt at it.
    func attempt(in words: [String]) -> String? {
        guard (2...4).contains(words.count), Self.greetings.contains(words[0]) else { return nil }
        let said = words.dropFirst().joined(separator: " ")
        return said.count >= 4 ? said : nil
    }

    /// Whether what was said could be this name, spelled by a Mac that doesn't know it. "Travis" could be Jarvis, "wait a moment" couldn't.
    func resembles(_ said: String) -> Bool {
        let heard = Self.words(said).joined(), known = Set(["claude", "chatgpt", "chat", "codex", "gemini", "grok", "muse"])
        guard Self.words(said).allSatisfy({ !known.contains($0) }) else { return false }
        return names.contains { Double(Self.distance(Array($0), Array(heard))) <= 0.75 * Double(max($0.count, heard.count)) }
    }

    /// How many letters have to change to get from one word to the other.
    private static func distance(_ a: [Character], _ b: [Character]) -> Int {
        var row = Array(0...b.count)
        for (i, one) in a.enumerated() {
            var corner = i
            row[0] = i + 1
            for (j, other) in b.enumerated() {
                let next = min(row[j] + 1, row[j + 1] + 1, corner + (one == other ? 0 : 1))
                (corner, row[j + 1]) = (row[j + 1], next)
            }
        }
        return row[b.count]
    }

    private func length(in words: [String], from start: Int) -> Int? {
        (1...3).first { start + $0 <= words.count && names.contains(words[start..<start + $0].joined()) }
    }
}

/// Recognizes the voice's name on this Mac. What it hears stays here until someone calls the name.
protocol NameListening: Sendable {
    /// Starts over with this name. `practicing` also reports what sounds like an attempt at it.
    func start(_ matcher: NameMatcher, practicing: Bool, heard: @escaping @Sendable (NameEvent) -> Void, failed: @escaping @Sendable () -> Void)
    /// PCM16 mono at 24 kHz.
    func hear(_ data: Data)
    /// What was heard since then, as far as it is remembered.
    func audio(from: Int) -> Data
    func stop()
}

/// A piece of what the microphone heard, and where it begins, in bytes since listening started.
struct Piece: Equatable, Sendable {
    let data: Data, at: Int
    static let bytesPerSecond = 48_000
}

/// Finds the places where pieces got lost. A recognizer counts on from what it was given, so without being told
/// it would take everything after a gap for something said earlier.
struct Timeline {
    private var next = 0
    /// When this piece begins, if it doesn't follow the one before.
    mutating func jump(to piece: Piece) -> CMTime? {
        defer { next = piece.at + piece.data.count }
        return piece.at == next ? nil : CMTime(value: Int64(piece.at / 2), timescale: CMTimeScale(Piece.bytesPerSecond / 2))
    }
}

/// What a stretch of sound says so far, in seconds since listening started. It can still change unless it is final.
struct Recognized: Sendable {
    let text: String
    let start, end: Double
    var final = false
}

/// Turns sound into words without sending it anywhere, until the sound ends. `hints` are likely to be said.
typealias Recognizer = @Sendable (_ sound: AsyncStream<Piece>, _ hints: [String], _ result: @escaping @Sendable (Recognized) -> Void) async throws -> Void

final class NameListener: NameListening, @unchecked Sendable {
    private struct Session {
        let id: UUID
        let matcher: NameMatcher
        let practicing: Bool
        let heard: @Sendable (NameEvent) -> Void
        let input: AsyncStream<Piece>.Continuation
        var task: Task<Void, Never>?
        /// The last seconds, and how much came before them.
        var recent = Data(), before = 0
        /// What the recognizer is still working on: where it begins, how far it got, and when each word turned up.
        var start = -1.0, end = 0.0, since: [Double] = []
        /// Counts changes, to notice that nothing more was said.
        var turn = 0
        /// Nothing that began before these moments is reported again when the Mac rethinks what it heard: calls, and requests for quiet.
        var reported = 0.0, rested = 0.0

        /// Everything up to now was "Jarvis, mute" or came before it.
        mutating func quieted() { (reported, rested) = (max(reported, end), end) }

        /// Where a call begins. Words that turned up together have only one time, so their length has to tell what was said before the name.
        func began(_ call: Int, in words: [String]) -> Double {
            let together = since.indices.filter { since[$0] == since[call] && $0 < words.count }
            let until = since.first { $0 > since[call] } ?? end
            let all = together.reduce(0) { $0 + words[$1].count }, earlier = together.filter { $0 < call }.reduce(0) { $0 + words[$1].count }
            return max(since[call] + (until - since[call]) * Double(earlier) / Double(all), end - NameListener.longest)
        }
    }
    private static let memory = 12 * Piece.bytesPerSecond
    /// Longer than anyone takes to say "hey" and a name.
    private static let longest = 2.5
    private let session = OSAllocatedUnfairLock<Session?>(initialState: nil)
    private let recognize: Recognizer

    init(recognize: @escaping Recognizer) { self.recognize = recognize }

    func start(_ matcher: NameMatcher, practicing: Bool, heard: @escaping @Sendable (NameEvent) -> Void, failed: @escaping @Sendable () -> Void) {
        stop()
        // Fetching the speech files can take long. What doesn't fit any more is lost from the beginning.
        let (sound, input) = AsyncStream.makeStream(of: Piece.self, bufferingPolicy: .bufferingNewest(1_000)), id = UUID()
        session.withLock { $0 = Session(id: id, matcher: matcher, practicing: practicing, heard: heard, input: input) }
        let hints = matcher.spellings.flatMap { ["Hey " + $0, $0] }
        let task = Task { [weak self, recognize] in
            do { try await recognize(sound, hints) { [weak self] in self?.consider($0, in: id) } } catch {
                guard !Task.isCancelled else { return }
                Logger(subsystem: "dev.ctxfile", category: "voice").error("Name recognition ended: \((error as NSError).domain, privacy: .public)")
                failed()
            }
        }
        session.withLock { if $0?.id == id { $0?.task = task } else { task.cancel() } }
    }

    func stop() {
        let old = session.withLock { value in
            defer { value = nil }
            return value
        }
        old?.input.finish()
        old?.task?.cancel()
    }

    func hear(_ data: Data) {
        session.withLock { value in
            guard var session = value else { return }
            // Emptied first, so appending below doesn't copy the last seconds each time.
            value = nil
            let piece = Piece(data: data, at: session.before + session.recent.count)
            session.recent.append(data)
            let extra = session.recent.count - Self.memory
            if extra > Self.memory {
                session.recent = Data(session.recent.suffix(Self.memory))
                session.before += extra
            }
            session.input.yield(piece)
            value = session
        }
    }

    func audio(from: Int) -> Data {
        session.withLock { Data($0?.recent.dropFirst(max(0, from - ($0?.before ?? 0))) ?? Data()) }
    }

    private func consider(_ result: Recognized, in id: UUID) {
        let words = NameMatcher.words(result.text)
        guard !words.isEmpty else { return }
        let (start, end, final) = (result.start, result.end, result.final)
        let found = session.withLock { value -> (events: [NameEvent], rest: VoiceRest?, turn: Int, heard: @Sendable (NameEvent) -> Void)? in
            guard var session = value, session.id == id else { return nil }
            value = nil
            defer { value = session }
            // Times come only with the final text, which is too late. A word began after everything that was known before it.
            if start != session.start, !final { (session.start, session.since) = (start, []) }
            while session.since.count < words.count { session.since.append(session.since.isEmpty ? start : session.end) }
            session.end = max(session.end, end)
            session.turn += 1
            var events: [NameEvent] = []
            if let call = session.matcher.calls(in: words).first(where: { session.since[$0] >= session.reported }) {
                session.reported = session.end
                let at = Int(session.began(call, in: words) * 24_000) * 2
                // A Mac that was busy fetching its speech files catches up. Nobody expects an answer to what they said long ago.
                let fresh = at >= session.before + session.recent.count - Self.memory
                if fresh || session.practicing { events.append(.called(at: at)) }
            } else if session.practicing, final, start >= session.reported, let said = session.matcher.attempt(in: words) {
                events.append(.almost(said))
            }
            let rest = session.matcher.quiet(in: words).flatMap { session.since[$0.at] >= session.rested ? $0.how : nil }
            // Nothing more can follow.
            if final, let rest {
                session.quieted()
                return (events + [.rest(rest)], nil, session.turn, session.heard)
            }
            return (events, rest, session.turn, session.heard)
        }
        guard let found else { return }
        found.events.forEach(found.heard)
        guard let rest = found.rest else { return }
        // More words may follow: "mute the video".
        Task { [session] in
            try? await Task.sleep(for: .seconds(0.8))
            let quiet = session.withLock { value in
                guard value?.id == id, value?.turn == found.turn else { return false }
                value?.quieted()
                return true
            }
            if quiet { found.heard(.rest(rest)) }
        }
    }
}

/// macOS' own recognizer.
@available(macOS 26.0, *)
enum LocalSpeech {
    private static func locale() async -> Locale? {
        if let own = await DictationTranscriber.supportedLocale(equivalentTo: .current) { return own }
        return await DictationTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US"))
    }
    private static func transcriber(_ locale: Locale) -> DictationTranscriber {
        DictationTranscriber(
            locale: locale, contentHints: [.shortForm, .farField], transcriptionOptions: [],
            reportingOptions: [.volatileResults, .frequentFinalization], attributeOptions: [.audioTimeRange])
    }
    /// Has macOS fetch its speech files for this language if they are missing.
    private static func install(_ locale: Locale) async throws {
        try await AssetInventory.reserve(locale: locale)
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber(locale)]) {
            try await request.downloadAndInstall()
        }
    }

    @Sendable static func recognize(_ sound: AsyncStream<Piece>, hints: [String], result: @escaping @Sendable (Recognized) -> Void) async throws {
        guard let locale = await locale(),
            let source = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(Piece.bytesPerSecond / 2), channels: 1, interleaved: true)
        else { throw WorkspaceFailure.microphone }
        try await install(locale)
        let transcriber = transcriber(locale)
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber], considering: source),
            let converter = AVAudioConverter(from: source, to: format)
        else { throw WorkspaceFailure.microphone }
        let context = AnalysisContext()
        context.contextualStrings = [.general: hints]
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        try await analyzer.setContext(context)
        let timeline = OSAllocatedUnfairLock(initialState: Timeline())
        let feed = sound.compactMap { piece -> AnalyzerInput? in
            let jump = timeline.withLock { $0.jump(to: piece) }
            // It still holds the end of what came before the gap.
            if jump != nil { converter.reset() }
            return convert(piece.data, converter, source, format).map { AnalyzerInput(buffer: $0, bufferStartTime: jump) }
        }
        try await analyzer.start(inputSequence: feed)
        try await withTaskCancellationHandler {
            for try await one in transcriber.results {
                result(Recognized(text: String(one.text.characters), start: one.range.start.seconds, end: one.range.end.seconds, final: one.isFinal))
            }
        } onCancel: {
            Task { await analyzer.cancelAndFinishNow() }
        }
    }

    private static func convert(_ data: Data, _ converter: AVAudioConverter, _ source: AVAudioFormat, _ format: AVAudioFormat) -> AVAudioPCMBuffer? {
        let count = AVAudioFrameCount(data.count / 2)
        guard count > 0, let input = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: count), let target = input.int16ChannelData?[0],
            let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(count) * format.sampleRate / source.sampleRate) + 64)
        else { return nil }
        input.frameLength = count
        data.withUnsafeBytes { bytes in _ = memcpy(target, bytes.baseAddress, Int(count) * 2) }
        nonisolated(unsafe) var next: AVAudioPCMBuffer? = input
        converter.convert(to: output, error: nil) { _, status in
            defer { next = nil }
            status.pointee = next == nil ? .noDataNow : .haveData
            return next
        }
        return output.frameLength > 0 ? output : nil
    }
}
