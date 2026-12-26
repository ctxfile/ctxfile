import AVFoundation
import CoreImage
import Foundation
import SwiftUI
import Testing
import os
@testable import Workspace

private let fixtures = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../Fixtures").standardizedFileURL
private func lines(_ name: String) throws -> [Data] {
    try String(contentsOf: fixtures.appending(path: name), encoding: .utf8).split(separator: "\n").map { Data($0.utf8) }
}
private func frames() throws -> [StationFrame] {
    try lines("voice-frames.jsonl").map { try JSONDecoder().decode(StationFrame.self, from: $0) }
}

// MARK: Contract

@Test func framesFromTheStationDecode() throws {
    let all = try frames()
    guard case .providers(let providers) = all[0], case .state(let state) = all[1], case .audio(let audio) = all[2],
        case .clear = all[3], case .show(.projects) = all[4], case .pairing("ctxfile://pair?v=1", nil) = all[5],
        case .pairing(nil, "Port in use") = all[6], case .finished(let job) = all[7]
    else { throw WorkspaceFailure.invalid }
    #expect(providers.map(\.id) == ["grok", "practice"])
    #expect(providers[0].keyPage?.host == "console.x.ai")
    #expect(audio == Data([0, 0, 0xFF, 0x7F]))
    #expect(state.phase == .thinking && state.isHere && state.remote == nil)
    #expect(state.name == "Jarvis" && state.setup == .init(named: true, calls: 2) && state.announcing == nil)
    guard case .theme(.light) = all[8], case .rest(.muted) = all[9], case .listen(true) = all[10] else { throw WorkspaceFailure.invalid }
    #expect(state.agents.map(\.id) == Agent.web)
    #expect(state.agents[3].step == "Reading cart.ts" && state.agents[3].with == [.chatgpt])
    #expect(state.jobs[1].excerpt == "Looks right." && state.jobs[1].state == .done)
    #expect(state.agents[3].to == .chatgpt && state.agents[0].to == nil)
    let talk = try #require(state.jobs[0].discussion)
    #expect(talk.open && talk.status == "Answering each other, round 1 of 2" && talk.stands.map(\.text) == ["Reading cart.ts", "Agrees"])
    #expect(talk.rounds.map(\.number) == [0, 1] && talk.rounds[0].turns.map(\.agent) == [.grok, nil])
    #expect(state.jobs[1].discussion == nil)
    #expect(state.jobs[0].replies == [.init(agent: .chatgpt, model: "GPT-9", ms: 5200, failed: false)])
    #expect(state.preferences == [.coding: .agent(.claude)])
    let claude = try #require(state.agents[1].details)
    #expect(claude.model?.name == "Opus 9" && claude.picked && claude.plan == "Max" && claude.trouble == .signIn)
    #expect(claude.last?.excerpt == "Looks right." && claude.average == 9000)
    // An older station doesn't send details.
    #expect(state.agents[4].details == nil)
    #expect(state.lines.map(\.who) == [.you, .voice])
    #expect(job.replies.map(\.agent) == [.grok, nil, .chatgpt])
    // A newer station may send things this version doesn't know.
    guard case .unknown = try JSONDecoder().decode(StationFrame.self, from: Data(#"{"type":"later"}"#.utf8)) else {
        throw WorkspaceFailure.invalid
    }
}

@Test func commandsMatchWhatTheStationAccepts() throws {
    let full = VoiceConfiguration(
        provider: "grok", key: "k", model: "m", voice: "eve", edits: true, control: true, memory: true, models: ["claude": "opus"], root: "/tmp/shop",
        folders: ["/tmp/shop"], reference: "Notes",
        thread: UUID(uuidString: "7E9B1C52-4C0D-4E6B-9F6A-2B1D3C4E5F60"), isPrivate: true, phone: true, attentive: true, hears: true)
    let commands: [VoiceCommand] = [
        .start, .stop, .interrupt, .renew, .mute(true), .text("Hey Claude"), .cancel("1"), .finish("1"), .audio(Data([0, 0, 0xFF, 0x7F])),
        .prefer(.coding, .agent(.claude)), .prefer(.review, nil), .prefer(.writing, .ask), .name("Jarvis"), .setup(true, hears: true), .called, .answer("r-1", true),
    ]
    let encoder = JSONEncoder()
    let sent = try [encoder.encode(full), encoder.encode(VoiceConfiguration(provider: "practice"))] + commands.map(encoder.encode)
    let expected = try lines("voice-commands.jsonl")
    #expect(sent.count == expected.count)
    for (one, other) in zip(sent, expected) {
        let a = try JSONSerialization.jsonObject(with: one) as? NSDictionary
        #expect(a == (try JSONSerialization.jsonObject(with: other) as? NSDictionary))
    }
}

@Test func linesSurviveAnyChunking() {
    let found = OSAllocatedUnfairLock(initialState: [String]())
    let reader = LineReader { line in found.withLock { $0.append(String(decoding: line, as: UTF8.self)) } }
    for part in ["{\"a\"", ":1}\n\n{\"b", "\":2}\n{\"c\":3}\n{\"d"] { reader.append(Data(part.utf8)) }
    #expect(found.withLock { $0 } == ["{\"a\":1}", "{\"b\":2}", "{\"c\":3}"])
}

@Test func stationProcessExchangesLinesAndEndsWithItsInput() async throws {
    // Answers every command with a frame, then exits when its input closes.
    let script = #"while read -r line; do case "$line" in *start*) echo '{"type":"clear"}';; *) echo nonsense;; esac; done"#
    let station = try VoiceStation(
        executable: URL(filePath: "/bin/sh"), arguments: ["-c", script], directory: URL(filePath: "/tmp"))
    station.send(VoiceCommand.stop)
    station.send(VoiceCommand.start)
    var seen = 0
    for await frame in station.frames {
        guard case .clear = frame else { throw WorkspaceFailure.invalid }
        seen += 1
        station.stop()
    }
    #expect(seen == 1)
    station.send(VoiceCommand.start)
}

// MARK: Agents

private func worker(_ change: [String: Any] = [:], details: [String: Any] = [:]) throws -> VoiceState.Worker {
    let known = ["picked": false, "replies": 0].merging(details) { $1 }
    let object = ["id": "claude", "availability": "ready", "with": [], "details": known].merging(change) { $1 }
    return try JSONDecoder().decode(VoiceState.Worker.self, from: JSONSerialization.data(withJSONObject: object))
}

@Test func anAgentSaysWhatItIsDoingOrWhyItCannot() throws {
    #expect(try worker().note == nil && worker().status == "Ready")
    #expect(try worker(["job": "1"]).note == "Working")
    #expect(try worker(["job": "1", "with": ["grok", "gemini"]]).status == "Working with Grok and Gemini")
    #expect(try worker(["job": "1", "step": "Reading cart.ts"]).status == "Reading cart.ts")
    for (availability, note) in [("checking", "Checking"), ("missing", "Not installed"), ("signIn", "Needs sign-in")] {
        #expect(try worker(["availability": availability]).status == note)
    }
    // Work in progress matters more than an old problem.
    #expect(try worker(["job": "1"], details: ["trouble": "limit"]).note == "Working")
    for (trouble, note) in [("update", "Needs an update"), ("signIn", "Needs sign-in"), ("limit", "At its limit"), ("blocked", "Couldn’t start")] {
        let agent = try worker(details: ["trouble": trouble])
        #expect(agent.note == note && agent.advice != nil)
    }
    #expect(try worker().advice == nil)
}

@Test func anUnprovenSignInIsNotCalledReady() throws {
    #expect(try worker(["availability": "installed"]).status.contains("first task"))
    let last: [String: Any] = ["task": "Hi", "failed": false, "excerpt": "Hi"]
    #expect(try worker(["availability": "installed"], details: ["last": last]).status == "Ready")
}

@Test func anAgentListsOnlyWhatIsKnown() throws {
    let plain = try worker()
    #expect(plain.modelLine == "Named with its first reply")
    #expect(plain.facts([:]).map(\.value) == ["No replies yet"])
    #expect(try worker(["availability": "missing"]).modelLine == "No model yet")
    let known = try worker(details: [
        "model": ["id": "o", "name": "Opus 9"], "version": "2.1.319", "plan": "Max", "replies": 2, "average": 9400,
    ])
    #expect(known.modelLine == "Opus 9")
    let facts = known.facts([.coding: .agent(.claude), .other: .agent(.claude), .review: .agent(.grok), .writing: .ask])
    #expect(facts.map(\.name) == ["Preferred for", "Plan", "App version", "This session"])
    #expect(facts.map(\.value) == ["coding and everything else", "Max", "2.1.319", "2 replies, about 9 sec each"])
    #expect(try worker(details: ["replies": 1]).facts([:]).last?.value == "1 reply")
}

@Test func aJobCreditsWhoAnsweredWithWhichModel() throws {
    guard case .state(let state) = try frames()[1] else { throw WorkspaceFailure.invalid }
    #expect(state.jobs[0].credits == ["ChatGPT with GPT-9, 5 sec"])
    #expect(state.jobs[1].credits == ["Opus 9, 9 sec"])
    var team = state.jobs[0]
    team.replies = [.init(agent: .grok, ms: 150_000, failed: true), .init(agent: .chatgpt, ms: 200, failed: false)]
    #expect(team.credits == ["Grok couldn’t answer, 2 min, 30 sec", "ChatGPT, 1 sec"])
    team.replies = nil
    #expect(team.credits.isEmpty)
}

@Test func preferencesSavedByTheStationAreReadAndOddOnesIgnored() throws {
    let file = URL.temporaryDirectory.appending(path: "preferences-" + UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    #expect(WorkKind.preferences(file).isEmpty)
    try Data(#"{"coding":"claude","review":"skynet","cooking":"grok","writing":"ask","other":3,"name":"Jarvis"}"#.utf8).write(to: file)
    #expect(WorkKind.preferences(file) == [.coding: .agent(.claude), .writing: .ask])
    try Data("{".utf8).write(to: file)
    #expect(WorkKind.preferences(file).isEmpty)
}

@Test @MainActor func choosingWhoDoesWhatIsLeftToTheStation() throws {
    let kit = try Kit()
    kit.model.prefer(.agent(.claude), for: .coding)
    try kit.open()
    #expect(kit.model.state?.preferences == [.coding: .agent(.claude)])
    kit.model.prefer(.agent(.grok), for: .research)
    kit.model.prefer(nil, for: .coding)
    #expect(kit.connection.sent.suffix(2) == [
        #"{"agent":"grok","kind":"research","type":"prefer"}"#, #"{"kind":"coding","type":"prefer"}"#,
    ])
}

// MARK: Audio

private func tone(rate: Double, seconds: Double, channels: AVAudioChannelCount = 1, level: Float = 0.5) throws -> AVAudioPCMBuffer {
    let layout = try #require(AVAudioChannelLayout(layoutTag: kAudioChannelLayoutTag_DiscreteInOrder | channels))
    let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, interleaved: false, channelLayout: layout)
    let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(rate * seconds)))
    buffer.frameLength = buffer.frameCapacity
    for channel in 0..<Int(channels) {
        for index in 0..<Int(buffer.frameLength) {
            // Only the first channel carries the voice.
            buffer.floatChannelData?[channel][index] = channel == 0 ? level * sin(Float(index) * 440 * 2 * .pi / Float(rate)) : 0.9
        }
    }
    return buffer
}

@Test func microphoneAudioBecomesMonoPCMAt24kHz() throws {
    let output = try #require(AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000, channels: 1, interleaved: false))
    for (rate, channels) in [(48_000.0, AVAudioChannelCount(1)), (44_100, 3), (24_000, 1)] {
        let converter = try #require(Resampler(from: rate, to: output))
        var data = Data()
        for _ in 0..<10 { data.append(converter.convert(try tone(rate: rate, seconds: 0.1, channels: channels)) ?? Data()) }
        #expect(abs(data.count - 48_000) < 1_500, "One second at \(rate) gave \(data.count) bytes")
        let samples = data.withUnsafeBytes { bytes in (0..<data.count / 2).map { bytes.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self) } }
        let peak = samples.dropFirst(2_000).map { abs(Int($0)) }.max() ?? 0
        #expect((15_000...17_500).contains(peak), "Peak \(peak) at \(rate)")
    }
}

@Test func replyAudioDecodesAndLoudnessFollowsHearing() throws {
    let format = try #require(AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000, channels: 1, interleaved: false))
    let buffer = try #require(VoiceAudio.buffer(Data([0, 0, 0xFF, 0x7F, 0, 0x80]), format: format))
    #expect(buffer.frameLength == 3)
    #expect(buffer.floatChannelData?[0][2] == -1)
    #expect(VoiceAudio.buffer(Data(), format: format) == nil)
    let quiet = VoiceAudio.loudness(try tone(rate: 24_000, seconds: 0.1, level: 0.01))
    let loud = VoiceAudio.loudness(try tone(rate: 24_000, seconds: 0.1, level: 0.6))
    #expect(VoiceAudio.loudness(try tone(rate: 24_000, seconds: 0.1, level: 0)) == 0)
    #expect(quiet > 0 && quiet < 0.4 && loud > 0.9)
}

/// Sets the hardware up without starting it, so running the tests never records anything.
@Test(.enabled(if: AVCaptureDevice.default(for: .audio) != nil, "Needs a microphone"), arguments: [true, false])
func theSoundHardwareAcceptsOurSetup(listening: Bool) throws {
    let engine = AVAudioEngine(), player = AVAudioPlayerNode()
    try VoiceAudio().wire(engine, player, listening: listening)
    engine.prepare()
    let unit = try #require(engine.outputNode.audioUnit)
    #expect(AudioUnitInitialize(unit) == noErr)
    if listening {
        #expect(engine.outputNode.inputFormat(forBus: 0).sampleRate == engine.inputNode.outputFormat(forBus: 0).sampleRate)
    }
    engine.stop()
}

// MARK: Model

private final class FakeConnection: VoiceConnection {
    let frames: AsyncStream<StationFrame>
    let feed: AsyncStream<StationFrame>.Continuation
    private let log = OSAllocatedUnfairLock(initialState: [String]())
    init() { (frames, feed) = AsyncStream.makeStream(of: StationFrame.self) }
    func send(_ value: some Encodable & Sendable) {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let text = (try? encoder.encode(value)).map { String(decoding: $0, as: UTF8.self) } ?? ""
        log.withLock { $0.append(text) }
    }
    func stop() { feed.finish() }
    var sent: [String] { log.withLock { $0 } }
    var configurations: [String] { sent.filter { $0.contains("configure") } }
}

private final class FakeSound: VoiceSound {
    enum Event: Equatable { case start(VoiceUse), stop, play(Int), flush, mute(Bool) }
    private struct Memory { var events: [Event] = [], capture: (@Sendable (Data) -> Void)?, failed: (@Sendable () -> Void)? }
    private let memory = OSAllocatedUnfairLock(initialState: Memory())
    var levels: VoiceLevels { VoiceLevels(you: 0.5, voice: 0.25) }
    /// Muting repeats with every state, so it is left out unless it is on.
    var events: [Event] { memory.withLock { $0.events.filter { $0 != .mute(false) } } }
    func hear(_ data: Data) { memory.withLock { $0.capture }?(data) }
    func fail() { memory.withLock { $0.failed }?() }
    func mute(_ on: Bool) { memory.withLock { $0.events.append(.mute(on)) } }
    func start(_ use: VoiceUse, capture: @escaping @Sendable (Data) -> Void, failed: @escaping @Sendable () -> Void) {
        memory.withLock {
            $0.events.append(.start(use))
            $0.capture = use == .playing ? nil : capture
            $0.failed = failed
        }
    }
    func stop() { memory.withLock { $0.events.append(.stop) } }
    func play(_ data: Data) { memory.withLock { $0.events.append(.play(data.count)) } }
    func flush() { memory.withLock { $0.events.append(.flush) } }
}

private final class FakeNames: NameListening {
    private struct Memory {
        var matcher: NameMatcher?, practicing = false, heard: (@Sendable (NameEvent) -> Void)?, failed: (@Sendable () -> Void)?, audio = Data()
    }
    private let memory = OSAllocatedUnfairLock(initialState: Memory())
    var matcher: NameMatcher? { memory.withLock { $0.matcher } }
    var practicing: Bool { memory.withLock { $0.practicing } }
    func start(_ matcher: NameMatcher, practicing: Bool, heard: @escaping @Sendable (NameEvent) -> Void, failed: @escaping @Sendable () -> Void) {
        memory.withLock { $0 = Memory(matcher: matcher, practicing: practicing, heard: heard, failed: failed) }
    }
    func hear(_ data: Data) { memory.withLock { $0.audio.append(data) } }
    func audio(from: Int) -> Data { memory.withLock { Data($0.audio.dropFirst(from)) } }
    func stop() { memory.withLock { $0 = Memory() } }
    func say(_ event: NameEvent) { memory.withLock { $0.heard }?(event) }
    func fail() { memory.withLock { $0.failed }?() }
}

/// Lets what was handed to the main actor happen.
@MainActor private func settle() async { for _ in 0..<20 { await Task.yield() } }

@MainActor private final class Clock { var now = Date(timeIntervalSince1970: 1_800_000_000) }

@MainActor private struct Kit {
    let model: VoiceModel
    let sound = FakeSound()
    let names = FakeNames()
    let connections: () -> [FakeConnection]
    let stored: () -> [String: String]
    let store: UserDefaults
    /// Stands still unless a test moves it, so a slow computer changes nothing.
    let clock = Clock()
    var connection: FakeConnection { connections()[connections().count - 1] }

    init(keys: [String: String] = [:], microphone: Bool = true, launches: Bool = true, store: UserDefaults? = nil,
         read: (@Sendable (String) throws -> String?)? = nil) throws {
        let made = OSAllocatedUnfairLock(initialState: [FakeConnection]())
        let saved = OSAllocatedUnfairLock(initialState: keys)
        let store = try store ?? #require(UserDefaults(suiteName: "voice-tests-" + UUID().uuidString))
        self.store = store
        connections = { made.withLock { $0 } }
        stored = { saved.withLock { $0 } }
        model = VoiceModel(
            sound: sound, names: names,
            launch: {
                guard launches else { throw WorkspaceFailure.helper }
                let connection = FakeConnection()
                made.withLock { $0.append(connection) }
                return connection
            },
            allowed: { microphone },
            keys: VoiceKeys(read: read ?? { name in saved.withLock { $0[name] } }, write: { value, name in saved.withLock { $0[name] = value } }),
            store: store, clock: { [clock] in clock.now })
    }

    /// Opens the model and gives it the providers and an idle state, the way a real station does.
    func open() throws {
        model.open()
        model.receive(try frames()[0])
        model.receive(try state())
    }
}

private func state(_ phase: String = "idle", floor: String? = nil, muted: Bool = false, typed: Bool = false,
                   jobs: [[String: Any]] = [], name: String = "Jarvis", calls: Int? = nil, announcing: Bool = false) throws -> StationFrame {
    var object = try #require(JSONSerialization.jsonObject(with: lines("voice-frames.jsonl")[1]) as? [String: Any])
    var state = try #require(object["state"] as? [String: Any])
    var provider = try #require(state["provider"] as? [String: Any])
    provider["typed"] = typed
    state["provider"] = provider
    state["phase"] = phase
    state["muted"] = muted
    state["floor"] = floor
    state["jobs"] = jobs
    state["name"] = name
    state["setup"] = calls.map { ["named": name != VoiceState.unnamed, "calls": $0] }
    if announcing { state["announcing"] = true }
    object["state"] = state
    return try JSONDecoder().decode(StationFrame.self, from: JSONSerialization.data(withJSONObject: object))
}
private func job(_ id: String, _ status: String) -> [String: Any] {
    ["id": id, "kind": "solo", "lead": "claude", "agents": ["claude"], "task": "T", "access": "answer", "state": status, "startedAt": 1]
}

@Test @MainActor func openingSendsTheWorkspaceOnceAndAgainOnlyWhenItChanges() throws {
    let kit = try Kit(keys: ["grok": "secret"])
    var now = VoiceSurroundings(models: ["claude": "opus", "grok": ""], root: "/tmp/shop", folders: ["/tmp/shop"], reference: "Notes")
    kit.model.surroundings = { now }
    #expect(!kit.model.running)
    try kit.open()
    kit.model.open()
    kit.model.refresh()
    #expect(kit.connections().count == 1)
    #expect(kit.connection.configurations.count == 1)
    let first = try #require(kit.connection.configurations.first)
    #expect(first.contains(#""key":"secret""#) && first.contains(#""models":{"claude":"opus"}"#) && first.contains(#""reference":"Notes""#))
    #expect(first.contains(#""memory":false"#))
    now.reference = "New notes"
    kit.model.refresh()
    #expect(kit.connection.configurations.count == 2)
    now.memory = true
    kit.model.refresh()
    #expect(kit.connection.configurations.last?.contains(#""memory":true"#) == true)
}

@Test @MainActor func startingAsksForTheKeyThenTheMicrophone() async throws {
    let empty = try Kit()
    try empty.open()
    #expect(empty.model.needsKey)
    await empty.model.begin()
    #expect(empty.model.showingSetup)
    #expect(!empty.connection.sent.contains(#"{"type":"start"}"#))
    await empty.model.say("Hey Claude")
    #expect(!empty.connection.sent.contains { $0.contains("Hey Claude") })

    let denied = try Kit(keys: ["grok": "k"], microphone: false)
    try denied.open()
    await denied.model.begin()
    #expect(denied.model.problem == WorkspaceFailure.microphone.message)
    #expect(!denied.connection.sent.contains(#"{"type":"start"}"#))
    // Practice is typed, so it works without the microphone.
    denied.model.change { $0.provider = "practice" }
    await denied.model.begin()
    #expect(denied.model.problem == nil)
    #expect(denied.connection.sent.last == #"{"type":"start"}"#)

    let ready = try Kit(keys: ["grok": "k"])
    try ready.open()
    await ready.model.say("  Hey Claude  ")
    #expect(ready.connection.sent.suffix(2) == [#"{"type":"start"}"#, #"{"text":"Hey Claude","type":"text"}"#])
    await ready.model.say("   ")
    #expect(ready.connection.sent.last?.contains("Hey Claude") == true)
}

@Test @MainActor func soundRunsOnlyWhileTheConversationIsOnThisMac() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    kit.model.receive(try state("connecting", floor: "mac"))
    kit.model.receive(try state("listening", floor: "mac"))
    #expect(kit.sound.events == [.start(.talking)])
    kit.sound.hear(Data([1, 2]))
    #expect(kit.connection.sent.last == #"{"data":"AQI=","type":"audio"}"#)
    kit.model.receive(try frames()[2])
    kit.model.receive(.clear)
    kit.model.receive(try state("listening", floor: "mac", muted: true))
    #expect(kit.sound.events.suffix(3) == [.play(4), .flush, .mute(true)])
    // A phone takes over, then hands it back.
    kit.model.receive(try state("listening", floor: "p1"))
    #expect(kit.sound.events.last == .stop)
    #expect(kit.model.state?.remote?.name == "iPhone" && kit.model.live)
    kit.model.receive(try state("listening", floor: "mac", typed: true))
    #expect(kit.sound.events.last == .start(.playing))
    kit.model.receive(try state())
    #expect(kit.sound.events.last == .stop)
    #expect(!kit.model.live)
}

@Test @MainActor func lostSoundEndsTheConversationWithAReason() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    kit.model.receive(try state("connecting", floor: "mac"))
    kit.sound.fail()
    while kit.model.problem == nil { await Task.yield() }
    #expect(kit.connection.sent.last == #"{"type":"stop"}"#)
}

@Test @MainActor func controlsReachTheStation() throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    kit.model.mute()
    kit.model.receive(try state("listening", floor: "mac", muted: true))
    kit.model.mute()
    kit.model.interrupt()
    kit.model.cancel("7")
    kit.model.end()
    kit.model.receive(try frames()[5])
    #expect(kit.model.link == "ctxfile://pair?v=1")
    kit.model.renew()
    #expect(kit.model.link == nil)
    #expect(kit.connection.sent.suffix(6) == [
        #"{"on":true,"type":"mute"}"#, #"{"on":false,"type":"mute"}"#, #"{"type":"interrupt"}"#,
        #"{"job":"7","type":"cancel"}"#, #"{"type":"stop"}"#, #"{"type":"renew"}"#,
    ])
    kit.model.receive(try frames()[6])
    #expect(kit.model.linkProblem == "Port in use")
}

@Test @MainActor func settingsPersistPerProviderAndKeysStayInTheKeychain() throws {
    let kit = try Kit()
    try kit.open()
    #expect(kit.model.save(key: " secret-key \n"))
    #expect(kit.stored() == ["grok": "secret-key"] && kit.model.hasKey && !kit.model.needsKey)
    kit.model.choose(model: " grok-voice-4 ", voice: "nova")
    kit.model.change { $0.edits = true; $0.phone = true }
    #expect(kit.connection.configurations.last?.contains(#""model":"grok-voice-4""#) == true)
    #expect(kit.connection.configurations.last?.contains(#""phone":true"#) == true)
    kit.model.change { $0.provider = "practice" }
    #expect(kit.model.choice == .init())
    #expect(!kit.model.hasKey && !kit.model.needsKey)
    #expect(kit.connection.configurations.last?.contains("secret-key") == false)

    let again = try Kit(store: kit.store)
    #expect(again.model.settings == kit.model.settings)
    #expect(again.model.settings.choices["grok"]?.voice == "nova")
    let raw = try #require(kit.store.data(forKey: "voice"))
    #expect(!String(decoding: raw, as: UTF8.self).contains("secret-key"))

    kit.model.change { $0.provider = "grok" }
    #expect(!kit.model.save(key: "two words"))
    #expect(kit.model.problem != nil && kit.stored()["grok"] == "secret-key")
    #expect(kit.model.save(key: "") && kit.stored().isEmpty && kit.model.needsKey)
}

@Test func aSecretIsReadOnceUntilItChanges() throws {
    let memory = KeyMemory()
    var reads = 0
    func read(_ changed: Date?, _ value: String?) throws -> String? {
        try memory.read("voice.grok", changed: changed) {
            reads += 1
            return value.map { Data($0.utf8) }
        }.map { String(decoding: $0, as: UTF8.self) }
    }
    let first = Date(timeIntervalSince1970: 1), second = Date(timeIntervalSince1970: 2)
    #expect(try read(first, "old") == "old")
    #expect(try read(first, "old") == "old" && reads == 1)
    // Another copy of the app, or Keychain Access, changed it.
    #expect(try read(second, "new") == "new" && reads == 2)
    // Removed, then added again.
    #expect(try read(nil, nil) == nil)
    #expect(try read(second, "again") == "again" && reads == 4)
    // A refusal is not an answer worth keeping.
    #expect(throws: WorkspaceFailure.keychain) {
        try memory.read("threads", changed: first) { throw WorkspaceFailure.keychain }
    }
    #expect(try memory.read("threads", changed: first) { Data([1]) } == Data([1]))
    memory.keep("threads", Data([2]), changed: second)
    #expect(try memory.read("threads", changed: second) { nil } == Data([2]))
}

@Test @MainActor func refusingTheKeyIsNotAskedAgainUntilTheUserStarts() async throws {
    let asked = OSAllocatedUnfairLock(initialState: 0), unlocked = OSAllocatedUnfairLock(initialState: false)
    let kit = try Kit(read: { _ in
        asked.withLock { $0 += 1 }
        guard unlocked.withLock({ $0 }) else { throw WorkspaceFailure.keychain }
        return "k"
    })
    try kit.open()
    #expect(asked.withLock { $0 } == 1 && kit.model.problem == WorkspaceFailure.keychain.message)
    kit.model.surroundings = { VoiceSurroundings(reference: "Another thread") }
    kit.model.refresh()
    kit.model.refresh()
    #expect(asked.withLock { $0 } == 1)

    // Starting is a reason to ask once more. Saying no again keeps the reason on screen and starts nothing.
    await kit.model.begin()
    #expect(asked.withLock { $0 } == 2 && kit.model.problem == WorkspaceFailure.keychain.message)
    #expect(!kit.model.showingSetup && !kit.connection.sent.contains(#"{"type":"start"}"#))

    unlocked.withLock { $0 = true }
    await kit.model.begin()
    #expect(asked.withLock { $0 } == 3 && kit.model.problem == nil && kit.model.hasKey)
    #expect(kit.connection.sent.last == #"{"type":"start"}"#)
}

@Test @MainActor func workingJobsLeadAndResultsCanBePutAway() throws {
    let kit = try Kit()
    try kit.open()
    kit.model.receive(try state(jobs: [job("1", "done"), job("2", "working"), job("3", "failed"), job("4", "stopped"), job("5", "done")]))
    #expect(kit.model.cards.map(\.id) == ["2", "5", "3"])
    kit.model.hide("5")
    #expect(kit.model.cards.map(\.id) == ["2", "3", "1"])
}

@Test @MainActor func aCrashedStationExplainsItselfAndCanStartAgain() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    kit.model.receive(try state("listening", floor: "mac"))
    kit.connection.feed.finish()
    while kit.model.running { await Task.yield() }
    #expect(kit.model.state == nil && kit.model.problem != nil)
    #expect(kit.sound.events.last == .stop)
    kit.model.open()
    #expect(kit.connections().count == 2 && kit.model.problem == nil)

    // This one ran for a while, so a fresh start is worth a try, without a word.
    kit.clock.now += 21
    kit.connection.feed.finish()
    while kit.connections().count == 2 { await Task.yield() }
    #expect(kit.model.running && kit.model.problem == nil)

    let missing = try Kit(launches: false)
    missing.model.open()
    #expect(missing.model.problem == WorkspaceFailure.helper.message)
}

@Test @MainActor func voiceWorkLandsInTheThreadItCameFrom() throws {
    let workspace = WorkspaceModel()
    let kit = try Kit()
    let first = try #require(UUID(uuidString: "7E9B1C52-4C0D-4E6B-9F6A-2B1D3C4E5F60"))
    kit.model.surroundings = { workspace.surroundings }
    kit.model.finished = { workspace.record($0) }
    kit.model.show = { workspace.screen = $0 }
    workspace.open(Conversation(id: first, messages: [Message(author: nil, text: "Plan")]))
    try kit.open()
    #expect(kit.connection.configurations.last?.contains(first.uuidString) == true)
    workspace.open()
    kit.model.receive(try frames()[7])
    #expect(workspace.active.messages.isEmpty)
    let thread = try #require(workspace.conversation(first))
    #expect(thread.messages.map(\.text) == ["Plan", "Name it", "Beacon", "Keep it short", "I agree"])
    #expect(thread.messages.map(\.author) == [nil, nil, .grok, nil, .chatgpt])
    #expect(thread.messages.dropFirst().map(\.source) == ["Voice", "Voice · Grok 9", "Voice", "Voice"])
    kit.model.receive(try frames()[4])
    #expect(workspace.screen == .projects)
    // Nothing to keep when an agent failed before answering.
    workspace.record(FinishedJob(id: "9", thread: first, lead: .grok, task: "X", state: .failed, replies: []))
    #expect(workspace.conversation(first)?.messages.count == 5)
}

@Test @MainActor func privateChatsAreNotSharedWithVoice() {
    let workspace = WorkspaceModel()
    workspace.active.messages = [Message(author: nil, text: "Between us")]
    #expect(workspace.surroundings.reference.contains("Between us"))
    #expect(workspace.surroundings.thread == workspace.active.id && !workspace.surroundings.isPrivate)
    workspace.active.temporary = true
    #expect(workspace.surroundings.reference.isEmpty)
    #expect(workspace.surroundings.isPrivate)
}

@Test @MainActor func savedMemoryIsOnlySharedWithVoiceWhenItIsAutomatic() {
    let workspace = WorkspaceModel()
    workspace.automatic = false
    #expect(!workspace.surroundings.memory)
    workspace.automatic = true
    #expect(workspace.surroundings.memory)
    workspace.active.temporary = true
    #expect(!workspace.surroundings.memory)
}

@Test @MainActor func aRemovedPrivateChatNeverSpillsIntoAnotherThread() {
    let workspace = WorkspaceModel()
    workspace.active.temporary = true
    workspace.active.messages = [Message(author: nil, text: "Between us")]
    let secret = workspace.active.id
    workspace.open()
    workspace.remove(secret)
    for thread in [secret, nil] {
        let answers = [FinishedJob.Answer(agent: .grok, text: "Hush")]
        workspace.record(FinishedJob(id: "1", thread: thread, lead: .grok, task: "Secret", state: .done, replies: answers))
    }
    #expect(workspace.active.messages.isEmpty)
    #expect(workspace.threads.allSatisfy { !$0.messages.contains { $0.text == "Hush" } })
}

@Test @MainActor func onlyTheThreadItselfDecidesWhetherVoiceWorkIsShared() throws {
    let workspace = WorkspaceModel()
    func job(in thread: UUID) -> FinishedJob {
        FinishedJob(id: "1", thread: thread, lead: .grok, task: "T", state: .done, replies: [.init(agent: .grok, text: "R")])
    }
    workspace.automatic = true
    workspace.active.messages = [Message(author: nil, text: "Plan")]
    let open = workspace.active.id
    workspace.open()
    workspace.active.temporary = true
    workspace.record(job(in: open))
    #expect(try #require(workspace.conversation(open)).messages.suffix(2).allSatisfy { $0.queued == true })
    workspace.record(job(in: workspace.active.id))
    #expect(workspace.active.messages.count == 2 && workspace.active.messages.allSatisfy { $0.queued == nil })
}

@MainActor private func answered(_ thread: UUID, root: String? = nil, _ text: String = "R") -> FinishedJob {
    FinishedJob(id: "1", thread: thread, root: root, lead: .grok, task: "T", state: .done, replies: [.init(agent: .grok, text: text)])
}

@Test(arguments: [false, true]) @MainActor func anAnswerFindsTheEmptyThreadItWasAskedIn(isPrivate: Bool) throws {
    let kit = try Kit()
    let workspace = WorkspaceModel(voice: kit.model)
    try kit.open()
    workspace.automatic = true
    workspace.active = Conversation(temporary: isPrivate)
    let asked = workspace.active.id
    workspace.open()
    workspace.open()
    #expect(workspace.threads.isEmpty)
    workspace.record(answered(asked))
    let thread = try #require(workspace.conversation(asked))
    #expect(thread.messages.map(\.text) == ["T", "R"] && workspace.threads.map(\.id) == [asked])
    #expect(thread.temporary == isPrivate)
    #expect(thread.messages.allSatisfy { ($0.queued == true) == !isPrivate })
}

@Test @MainActor func anAnswerStaysInTheProjectItWasAskedIn() throws {
    let kit = try Kit()
    let workspace = WorkspaceModel(voice: kit.model)
    try kit.open()
    workspace.automatic = true
    workspace.root = "/tmp/first"
    let asked = workspace.active.id
    workspace.root = "/tmp/second"
    // The project changes without leaving an empty thread behind in the list.
    #expect(workspace.active.id != asked && workspace.threads.map(\.root) == ["/tmp/second"])
    workspace.record(answered(asked, root: "/tmp/first"))
    let thread = try #require(workspace.conversation(asked))
    #expect(thread.root == "/tmp/first" && thread.messages.map(\.queued) == [true, true])
    #expect(workspace.active.root == "/tmp/second" && workspace.active.messages.isEmpty)
}

@Test @MainActor func aConversationLeavesItsProjectOnlyWhenNoAgentWorksInIt() throws {
    let kit = try Kit()
    let workspace = WorkspaceModel(voice: kit.model)
    try kit.open()
    workspace.active = Conversation(messages: [Message(author: nil, text: "Plan")], root: "/tmp/first")
    let asked = workspace.active.id
    workspace.root = "/tmp/second"
    #expect(workspace.active.id == asked)
    workspace.draft = "Not sent yet"
    kit.model.receive(try state(jobs: [job("1", "working").merging(["thread": asked.uuidString]) { $1 }]))
    workspace.root = "/tmp/third"
    #expect(workspace.active.id != asked && workspace.active.root == "/tmp/third" && workspace.draft == "Not sent yet")
    #expect(workspace.conversation(asked)?.root == "/tmp/second")
}

@Test @MainActor func workDoneInAnotherProjectIsKeptButNotShared() throws {
    let workspace = WorkspaceModel()
    workspace.automatic = true
    workspace.active = Conversation(messages: [Message(author: nil, text: "Plan")], root: "/tmp/first")
    let thread = workspace.active.id
    // The voice was told to use another project meanwhile.
    workspace.record(answered(thread, root: "/tmp/second"))
    #expect(workspace.active.messages.suffix(2).map(\.text) == ["T", "R"])
    #expect(workspace.active.pending.isEmpty)
    workspace.record(answered(thread, root: "/tmp/first"))
    workspace.record(answered(thread))
    #expect(workspace.active.pending.count == 4)
    workspace.active.root = nil
    workspace.record(answered(thread, root: "/tmp/second"))
    #expect(workspace.active.pending.count == 4)
}

@Test @MainActor func onlyTheQuestionAndTheFinalAnswerAreShared() {
    let workspace = WorkspaceModel()
    workspace.automatic = true
    let thread = workspace.active.id
    func discussion(_ state: VoiceState.Job.Status, _ replies: [FinishedJob.Answer]) -> FinishedJob {
        FinishedJob(id: "1", thread: thread, lead: .grok, task: "Name it", state: state, replies: replies)
    }
    let talk: [FinishedJob.Answer] = [.init(agent: .grok, text: "Beacon"), .init(text: "Shorter"), .init(agent: .chatgpt, text: "Agreed")]
    workspace.record(discussion(.stopped, talk))
    workspace.record(discussion(.failed, talk))
    #expect(workspace.active.messages.count == 8 && workspace.active.pending.isEmpty)
    workspace.record(discussion(.done, talk + [.init(agent: .grok, text: "Glow")]))
    #expect(workspace.active.messages.count == 13)
    #expect(workspace.active.pending.map(\.text) == ["Name it", "Glow"])
}

@Test @MainActor func choosingTheOpenProjectBringsTheVoiceBackToIt() throws {
    let kit = try Kit()
    let workspace = WorkspaceModel(voice: kit.model)
    kit.model.surroundings = { workspace.surroundings }
    workspace.root = "/tmp/first"
    try kit.open()
    kit.model.refresh()
    #expect(kit.connection.configurations.count == 1)
    // The station follows a project only when it changes, and by voice it may be using another one.
    workspace.work(in: "/tmp/first")
    let roots = kit.connection.configurations.map { $0.contains(#""root":"/tmp/first""#) }
    #expect(roots == [true, false, true])
    #expect(kit.connection.configurations.allSatisfy { $0.contains(workspace.active.id.uuidString) })
    kit.model.refresh()
    #expect(kit.connection.configurations.count == 3)
    workspace.work(in: "/tmp/second")
    #expect(workspace.root == "/tmp/second")
}

@Test @MainActor func theStationNeverGetsMoreThanItAccepts() {
    let workspace = WorkspaceModel()
    workspace.recent = (0..<250).map { Conversation(root: "/tmp/\($0)") }
    workspace.active = Conversation(messages: [Message(author: nil, text: String(repeating: "ü", count: 120_000), pinned: true)], root: "/tmp/249")
    let folders = workspace.surroundings.folders
    // One folder or character more, and it would refuse everything sent along, even a permission that was taken away.
    #expect(folders.count == 200 && Set(folders).count == 200)
    #expect(folders.contains("/tmp/249") && folders.contains("/tmp/0") && !folders.contains("/tmp/240"))
    #expect(workspace.surroundings.reference.utf16.count <= 100_000)
    #expect(workspace.surroundings.reference.contains("ü"))
}

@Test @MainActor func aRestartedStationDoesNotInheritHiddenResults() async throws {
    let kit = try Kit()
    try kit.open()
    kit.model.hide("1")
    kit.connection.feed.finish()
    while kit.model.running { await Task.yield() }
    kit.model.open()
    kit.model.receive(try state(jobs: [job("1", "done")]))
    #expect(kit.model.cards.map(\.id) == ["1"])
}

@Test @MainActor func pairingCodeReadsBackAsTheSameLink() throws {
    let link = "ctxfile://pair?v=1&name=Studio&key=" + String(repeating: "a", count: 43) + "&at=192.168.1.5%3A8791"
    let image = try #require(VoiceSetup.code(link)?.cgImage(forProposedRect: nil, context: nil, hints: nil))
    let large = CIImage(cgImage: image).transformed(by: .init(scaleX: 8, y: 8))
        .composited(over: CIImage(color: .white).cropped(to: CGRect(x: -40, y: -40, width: image.width * 8 + 80, height: image.height * 8 + 80)))
    let found = CIDetector(ofType: CIDetectorTypeQRCode, context: nil)?.features(in: large).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
    #expect(found == [link])
}

@Test func captionsKeepTheLatestWholeSentences() {
    #expect(Captions.recent("On it.") == "On it.")
    let long = (1...12).map { "This is sentence number \($0)." }.joined(separator: " ")
    let shown = Captions.recent(long)
    #expect(shown.hasPrefix("This is sentence") && shown.hasSuffix("number 12.") && shown.count <= 172)
    // One sentence longer than the space still shows. The view trims its start.
    let single = String(repeating: "word ", count: 80) + "end."
    #expect(Captions.recent(single).hasSuffix("end."))
    #expect(Captions.recent("").isEmpty)
}

/// What is known about an agent varies a lot. Set VOICE_STILLS to a folder to also save what it looks like.
@Test @MainActor func theAgentCardFitsWhateverIsKnown() throws {
    let last: [String: Any] = ["task": "Which merges went in this week?", "failed": false, "excerpt": "Three merges: v1.0.20, v1.0.21 and v1.0.22. The last one fixes the planner’s time zones."]
    let agents = [
        "known": try worker(details: ["model": ["id": "o", "name": "Opus 9"], "version": "2.1.319", "plan": "Max", "replies": 4, "average": 48_000, "last": last]),
        "trouble": try worker(["id": "grok"], details: ["model": ["id": "g", "name": "Grok 9"], "picked": true, "version": "0.2.16", "trouble": "update"]),
        "missing": try worker(["id": "muse", "availability": "missing"]),
    ]
    var heights: [String: CGFloat] = [:]
    for (name, agent) in agents {
        let card = AgentCard(worker: agent, preferences: [.coding: .agent(.claude), .review: .agent(.claude), .research: .agent(.claude)], talk: {}, choose: {}, connect: {}, close: {})
        let view = NSHostingView(rootView: card.frame(width: 312).padding(16).background(Color(red: 0.05, green: 0.09, blue: 0.18)).environment(\.colorScheme, .dark))
        let window = NSWindow(contentRect: CGRect(origin: .zero, size: view.fittingSize), styleMask: .titled, backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = view
        view.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.2))
        #expect(view.fittingSize.width == 344)
        heights[name] = view.fittingSize.height
        guard let folder = ProcessInfo.processInfo.environment["VOICE_STILLS"] else { continue }
        let image = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: image)
        try image.representation(using: .png, properties: [:])?.write(to: URL(filePath: folder).appending(path: "agent-\(name).png"))
    }
    // The cards share a column with work in progress on a small window.
    #expect(heights.values.allSatisfy { (150...430).contains($0) }, "\(heights)")
}

/// A discussion between agents, while it goes on and once it is over. Set VOICE_STILLS to a folder to also save it.
@Test @MainActor func aDiscussionReadsWellFromStartToFinish() throws {
    typealias Talk = VoiceState.Job.Discussion
    let turns: [Talk.Turn] = [
        .init(agent: .claude, model: "Opus 9", round: 0, text: "Keep it in memory. It is one server, and a restart only costs a few slow requests."),
        .init(agent: .chatgpt, model: "GPT-9", round: 0, text: "Use Redis. Every deploy would empty a cache that lives in memory, and you deploy daily."),
        .init(round: 0, text: "It has to be free."),
        .init(agent: .chatgpt, model: "GPT-9", round: 1, text: "Claude is right that one server doesn’t need it yet. Daily deploys are what worry me.", stand: "Still open: what a deploy costs"),
    ]
    let going = Talk(status: "Answering each other, round 1 of 2", open: true,
                     stands: [.init(agent: .claude, text: "Answering ChatGPT"), .init(agent: .chatgpt, text: "Still open: what a deploy costs")], turns: turns)
    let over = Talk(status: "Agreed after 2 rounds", open: false, stands: [], turns: turns)
    func job(_ state: VoiceState.Job.Status, _ talk: Talk) -> VoiceState.Job {
        .init(id: "1", kind: .team, lead: .claude, agents: [.claude, .chatgpt], task: "Where should the cart cache live?", access: .read, state: state,
              startedAt: Date.now.timeIntervalSince1970 * 1000 - 21_000, excerpt: state == .working ? nil : "Keep it in memory for now. ChatGPT agreed once we counted deploys: three slow requests a day.",
              replies: [.init(agent: .claude, model: "Opus 9", ms: 9000, failed: false)], discussion: talk)
    }
    #expect(job(.working, going).who == "Claude with ChatGPT")
    for (name, job) in ["working": job(.working, going), "done": job(.done, over)] {
        let talk = try #require(job.discussion)
        let card = JobCard(job: job, steps: [], open: {}, stop: {}, finish: {}, hide: {}).frame(width: 312).padding(16)
        let page = DiscussionPage(job: job, talk: talk, open: {})
        for (part, view) in ["card": AnyView(card), "page": AnyView(page)] {
            let host = NSHostingView(rootView: view.background(Color.dusk).environment(\.colorScheme, .dark))
            let window = NSWindow(contentRect: CGRect(origin: .zero, size: host.fittingSize), styleMask: .titled, backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: .darkAqua)
            window.contentView = host
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.2))
            #expect(part == "page" ? host.fittingSize == CGSize(width: 460, height: 520) : (150...340).contains(host.fittingSize.height), "\(host.fittingSize)")
            guard let folder = ProcessInfo.processInfo.environment["VOICE_STILLS"] else { continue }
            let image = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: image)
            try image.representation(using: .png, properties: [:])?.write(to: URL(filePath: folder).appending(path: "talk-\(name)-\(part).png"))
        }
    }
}

/// Draws a view in a real window with the theme of the app. Set VOICE_STILLS to a folder to also save what it looks like.
@MainActor private func draw(_ view: some View, light: Bool, name: String) throws -> CGSize {
    let host = NSHostingView(rootView: view.background(Color.dusk))
    let window = NSWindow(contentRect: CGRect(origin: .zero, size: host.fittingSize), styleMask: .titled, backing: .buffered, defer: false)
    window.appearance = NSAppearance(named: light ? .aqua : .darkAqua)
    window.contentView = host
    host.layoutSubtreeIfNeeded()
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.25))
    if let folder = ProcessInfo.processInfo.environment["VOICE_STILLS"] {
        let image = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: image)
        try image.representation(using: .png, properties: [:])?.write(to: URL(filePath: folder).appending(path: "\(name)-\(light ? "light" : "dark").png"))
    }
    return host.fittingSize
}

@Test func theTourSkipsWhatThisMacDoesNotNeed() {
    func walk(_ path: TourPath) -> [TourStep] {
        var steps = [TourStep.hello]
        while let last = steps.last, last != .done { steps.append(path.next(after: last)) }
        return steps
    }
    #expect(walk(TourPath(needsKey: true)) == TourStep.allCases)
    #expect(walk(TourPath()) == [.hello, .name, .call, .work, .powers, .look, .done])
    // An older macOS or typed requests: there is no name to listen for.
    let short = TourPath(hears: false)
    #expect(walk(short) == [.hello, .name, .work, .powers, .look, .done])
    #expect(short.back(from: .work) == .name && short.back(from: .hello) == .hello)
    #expect(short.count == 6 && short.position(of: .work) == 2 && short.position(of: .done) == 5)
}

@Test @MainActor func everyStepOfTheTourFitsInBothThemes() throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    let model = WorkspaceModel(voice: kit.model)
    for step in TourStep.allCases {
        kit.model.receive(try state("listening", floor: "mac", calls: step == .call ? 2 : 3))
        for light in [true, false] {
            let size = try draw(TourCard(model: model, from: step).frame(width: 372).padding(16), light: light, name: "tour-\(step)")
            #expect(size.width == 404 && (200...620).contains(size.height), "\(step) \(size)")
        }
    }
    kit.model.receive(try state("listening", floor: "mac", calls: 3))
    _ = try draw(TourCard(model: model, from: .call).frame(width: 372).padding(16), light: true, name: "tour-learned")
}

@Test @MainActor func aRequestIsShownInFullAndAnswered() throws {
    let kit = try Kit(keys: ["grok": "k"])
    var asked = 0
    kit.model.asked = { asked += 1 }
    try kit.open()
    let request = try #require(kit.model.state?.request)
    #expect(request.agent == .claude && request.text == "Claude wants to press “Send” in Mail.")
    // The same request comes with every update, but the user is only alerted once.
    kit.model.receive(try state("listening", floor: "mac"))
    #expect(asked == 1)
    kit.model.answer(request, allow: false)
    #expect(kit.connection.sent.last == #"{"allow":false,"request":"r-1","type":"answer"}"#)
    var answers: [Bool] = []
    let long = VoiceState.Request(id: "r-2", agent: .chatgpt, text: String(repeating: "ChatGPT wants to type a longer message in Mail. ", count: 5))
    let huge = VoiceState.Request(id: "r-3", agent: .claude, text: "Claude wants to press “Send” in Mail, in the window “Lunch on Friday”, " + (1...5).map { "with “" + String(repeating: "Words in field \($0). ", count: 8) + "” in “Field \($0)”" }.joined(separator: " and ") + ".")
    for light in [true, false] {
        let short = try draw(RequestCard(request: request) { answers.append($0) }.frame(width: 312).padding(16), light: light, name: "request")
        let tall = try draw(RequestCard(request: long) { answers.append($0) }.frame(width: 312).padding(16), light: light, name: "request-long")
        #expect(tall.height > short.height + 60, "Nobody should agree to words they can’t read to the end")
        let endless = try draw(RequestCard(request: huge) { answers.append($0) }.frame(width: 312).padding(16), light: light, name: "request-huge")
        #expect(endless.height > tall.height && endless.height < 400, "The answers stay in reach, however much would be sent")
    }
    #expect(answers.isEmpty)
}

@Test @MainActor func onlyThisMacDecidesWhetherAgentsMayUseIt() throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    #expect(kit.connection.configurations.last?.contains(#""control":false"#) == true)
    #expect(kit.connection.configurations.last?.contains(#""hears":true"#) == true)
    kit.model.binding(\.control).wrappedValue = true
    #expect(kit.connection.configurations.last?.contains(#""control":true"#) == true)
    #expect(try Kit(store: kit.store).model.settings.control)
}

@Test @MainActor func theVoiceCanTurnListeningOnAndOff() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    kit.model.receive(.listen(true))
    await settle()
    #expect(kit.model.settings.wake && kit.model.waiting && kit.model.status == "Waiting for “Hey Jarvis”")
    kit.model.rest(.muted)
    #expect(kit.model.status == "Muted")
    kit.model.receive(.listen(false))
    await settle()
    #expect(!kit.model.settings.wake && kit.model.status == "Off")
}

@Test @MainActor func theTourIsOfferedOnceAndDoesNotTalkUnlessAsked() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    #expect(!kit.model.showsTour, "Not before it is known which voices there are")
    try kit.open()
    #expect(kit.model.showsTour && !kit.model.touring)
    await kit.model.tour(aloud: false)
    #expect(kit.model.touring && !kit.connection.sent.contains(#"{"type":"start"}"#))
    kit.model.endTour()
    #expect(!kit.model.showsTour)
    let later = try Kit(keys: ["grok": "k"], store: kit.store)
    try later.open()
    #expect(!later.model.showsTour)
    // Closing it unread counts as well.
    let other = try Kit(keys: ["grok": "k"])
    try other.open()
    other.model.endTour()
    #expect(!other.model.showsTour)
}

/// The sheet lays out for each service. Set VOICE_STILLS to a folder to also save what it looks like.
@Test @MainActor func setupLaysOutForEveryService() throws {
    for provider in ["grok", "practice"] {
        let kit = try Kit()
        try kit.open()
        kit.model.receive(try state("listening", floor: "mac"))
        kit.model.receive(try frames()[5])
        kit.model.change { $0.provider = provider; $0.phone = true }
        let view = NSHostingView(rootView: VoiceSetup(model: WorkspaceModel(voice: kit.model)))
        let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 500, height: 640), styleMask: .titled, backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = view
        view.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.3))
        #expect(view.fittingSize == CGSize(width: 500, height: 640))
        guard let folder = ProcessInfo.processInfo.environment["VOICE_STILLS"] else { continue }
        let image = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: image)
        try image.representation(using: .png, properties: [:])?.write(to: URL(filePath: folder).appending(path: "setup-\(provider).png"))
    }
}

// MARK: Name

@Test func theNameIsFoundHoweverItIsSpelled() {
    let jarvis = NameMatcher(name: "Jarvis")
    func calls(_ text: String, _ matcher: NameMatcher? = nil) -> [Int] { (matcher ?? jarvis).calls(in: NameMatcher.words(text)) }
    #expect(calls("Hey Jarvis, tell Claude to look") == [0])
    #expect(calls("so I told them. Hey, jar vis ask Grok") == [4])
    #expect(calls("Hey Jarvis. Hey Jarvis") == [0, 2])
    for text in ["we should talk about Jarvis", "the Jarvis project", "hey Travis", "hey", "", "Hey Jarvison"] { #expect(calls(text).isEmpty, "\(text)") }
    #expect(calls("hey Travis", NameMatcher(name: "Jarvis", spellings: ["travis"])) == [0])
    #expect(calls("Okay ZOË what now", NameMatcher(name: "Zoë")) == [0])
    #expect(calls("Hi Mary Ann", NameMatcher(name: "Mary Ann")) == [0])
    #expect(NameMatcher(name: "").calls(in: ["hey", "you"]).isEmpty)
}

@Test func onlyTheNameAndNothingElseTurnsTheMicrophoneOff() {
    let jarvis = NameMatcher(name: "Jarvis")
    func rest(_ text: String) -> VoiceRest? { jarvis.rest(in: NameMatcher.words(text)) }
    for text in ["Jarvis, mute.", "Hey Jarvis mute please", "what is everyone working on Jarvis mute", "Jarvis stop listening now"] {
        #expect(rest(text) == .muted, "\(text)")
    }
    #expect(rest("Hey Jarvis, go to sleep") == .asleep)
    for text in ["mute", "Jarvis mute the video", "Hey Jarvis", "stop listening to Jarvis", "Grok, mute"] { #expect(rest(text) == nil, "\(text)") }
}

@Test func onlyWhatCouldBeTheNameIsLearnedAsOne() {
    let jarvis = NameMatcher(name: "Jarvis")
    func attempt(_ text: String) -> String? { jarvis.attempt(in: NameMatcher.words(text)) }
    #expect(attempt("Hey Travis") == "travis" && attempt("hey char vis") == "char vis")
    for text in ["Travis", "hey", "hey you", "hey could you wait a moment"] { #expect(attempt(text) == nil, "\(text)") }
    for said in ["travis", "char vis", "service"] { #expect(jarvis.resembles(said), "\(said)") }
    for said in ["grok", "claude", "wait a moment", "never mind"] { #expect(!jarvis.resembles(said), "\(said)") }
}

@Test @MainActor func itWaitsForTheNameOnlyWhenAskedToAndAble() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    #expect(!kit.model.waiting && kit.sound.events.isEmpty && kit.names.matcher == nil)
    await kit.model.attend(true)
    #expect(kit.model.waiting && kit.sound.events == [.start(.waiting)])
    #expect(kit.names.matcher == NameMatcher(name: "Jarvis"))
    #expect(kit.connection.configurations.last?.contains(#""attentive":true"#) == true)
    // Everything stays on this Mac until the name is called.
    kit.sound.hear(Data([1, 2]))
    #expect(!kit.connection.sent.contains { $0.contains("audio") })
    // A phone has the conversation, so the Mac doesn't interfere.
    kit.model.receive(try state("listening", floor: "p1"))
    #expect(!kit.model.waiting && kit.sound.events.last == .stop && kit.names.matcher == nil)
    kit.model.receive(try state())
    #expect(kit.model.waiting)
    kit.model.receive(try state(name: "ctxfile"))
    #expect(!kit.model.attentive)
    await kit.model.attend(false)
    #expect(kit.sound.events.last == .stop && !kit.model.settings.wake)

    let denied = try Kit(keys: ["grok": "k"], microphone: false)
    try denied.open()
    await denied.model.attend(true)
    #expect(!denied.model.attentive && !denied.model.settings.wake && denied.model.problem == WorkspaceFailure.microphone.message)
    let keyless = try Kit()
    try keyless.open()
    await keyless.model.attend(true)
    #expect(!keyless.model.attentive)
}

@Test @MainActor func callingTheNameLosesNothingSaidInTheSameBreath() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    await kit.model.attend(true)
    for byte in 0..<4 { kit.sound.hear(Data([byte, byte].map(UInt8.init))) }
    kit.names.say(.called(at: 4))
    await settle()
    kit.sound.hear(Data([9, 9]))
    #expect(kit.connection.sent.suffix(3) == [
        #"{"type":"start"}"#, #"{"data":"AgIDAw==","type":"audio"}"#, #"{"data":"CQk=","type":"audio"}"#,
    ])
    // The microphone isn't switched in the middle of the sentence, only when the reply begins.
    for phase in ["connecting", "listening", "hearing"] { kit.model.receive(try state(phase, floor: "mac")) }
    #expect(kit.sound.events == [.start(.waiting)] && kit.names.matcher == nil)
    kit.model.receive(.audio(Data([0, 0])))
    #expect(kit.sound.events.suffix(2) == [.start(.talking), .play(2)])
    kit.model.receive(try state("speaking", floor: "mac"))
    kit.model.receive(try state("listening", floor: "mac"))
    #expect(kit.sound.events.count == 3)
    kit.model.receive(try state())
    #expect(kit.sound.events.last == .start(.waiting) && kit.names.matcher != nil)
}

@Test @MainActor func mutingByVoiceLastsUntilItIsTurnedOnByHand() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    await kit.model.attend(true)
    kit.names.say(.rest(.asleep))
    await settle()
    #expect(kit.model.waiting)
    kit.names.say(.rest(.muted))
    await settle()
    #expect(!kit.model.waiting && kit.model.muted && kit.sound.events.last == .stop && kit.names.matcher == nil)
    #expect(try Kit(store: kit.store).model.settings.muted)
    // Typing doesn't turn the microphone back on. Starting to talk does.
    await kit.model.say("Hey Claude")
    #expect(kit.model.settings.muted)
    kit.model.receive(try state("listening", floor: "mac"))
    #expect(kit.sound.events.contains(.mute(true)))
    kit.model.receive(try state())
    await kit.model.begin()
    #expect(!kit.model.muted)
    kit.model.receive(try state("listening", floor: "mac"))
    // The station heard it during a conversation.
    kit.model.receive(try frames()[9])
    kit.model.receive(try state())
    #expect(kit.model.settings.muted && !kit.model.waiting)
    kit.model.mute()
    #expect(kit.model.waiting)
    kit.model.receive(try state("listening", floor: "mac"))
    kit.model.mute()
    #expect(kit.model.settings.muted && kit.connection.sent.last == #"{"type":"stop"}"#)
}

@Test @MainActor func newsIsSpokenWithoutListeningUntilTheNameIsCalled() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    await kit.model.attend(true)
    kit.model.receive(try state("speaking", floor: "mac", announcing: true))
    #expect(kit.sound.events.last == .start(.talking) && kit.names.matcher != nil)
    let before = kit.connection.sent.count
    kit.sound.hear(Data([1, 1]))
    #expect(kit.connection.sent.count == before)
    kit.names.say(.called(at: 0))
    await settle()
    #expect(kit.connection.sent.suffix(2) == [#"{"type":"start"}"#, #"{"data":"AQE=","type":"audio"}"#])
}

@Test @MainActor func practicingTheNameCountsCallsAndLearnsTheSpelling() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    await kit.model.tour()
    #expect(kit.model.touring && kit.model.settings.welcomed)
    #expect(kit.connection.sent.filter { !$0.contains("configure") } == [#"{"hears":true,"on":true,"type":"setup"}"#, #"{"type":"start"}"#])
    // Until there is a name, there is nothing to practice.
    kit.model.receive(try state("listening", floor: "mac", name: "ctxfile", calls: 0))
    #expect(kit.names.matcher == nil)
    kit.model.rename("Jarvis")
    #expect(kit.connection.sent.last == #"{"name":"Jarvis","type":"name"}"#)
    kit.model.receive(try state("listening", floor: "mac", calls: 0))
    #expect(kit.names.practicing)
    // Both listen: the voice to talk about it, the Mac to learn the name.
    kit.sound.hear(Data([1, 1]))
    #expect(kit.connection.sent.last?.contains("audio") == true && kit.names.audio(from: 0).count == 2)
    kit.names.say(.called(at: 0))
    kit.names.say(.almost("travis"))
    kit.names.say(.almost("wait a moment"))
    kit.names.say(.almost("grok"))
    await settle()
    #expect(kit.connection.sent.filter { $0 == #"{"type":"called"}"# }.count == 2)
    #expect(kit.model.settings.spellings == ["jarvis": ["travis"]])
    #expect(kit.names.matcher == NameMatcher(name: "Jarvis", spellings: ["travis"]))
    kit.model.receive(try state("listening", floor: "mac", calls: 3))
    #expect(kit.names.matcher == nil)
    // The voice says the tour is over.
    kit.model.receive(try state("listening", floor: "mac"))
    #expect(!kit.model.touring)
    kit.model.receive(try state("listening", floor: "mac", calls: 0))
    #expect(kit.model.touring)
    kit.model.endTour()
    #expect(!kit.model.touring && kit.connection.sent.last == #"{"hears":false,"on":false,"type":"setup"}"#)
}

@Test @MainActor func aMacThatCannotListenSaysSoAndStopsTrying() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    await kit.model.attend(true)
    kit.names.fail()
    await settle()
    #expect(!kit.model.waiting && kit.model.problem != nil && kit.sound.events.last == .stop)
    await kit.model.attend(true)
    #expect(kit.model.waiting && kit.model.problem == nil)
    kit.sound.fail()
    await settle()
    #expect(!kit.model.waiting && kit.model.problem != nil)
}

@Test @MainActor func aSpokenLookReachesTheApp() throws {
    let kit = try Kit()
    var looks: [Look] = []
    kit.model.restyle = { looks.append($0) }
    try kit.open()
    kit.model.receive(try frames()[8])
    #expect(looks == [.light])
}

@Test func settingsFromAnOlderVersionAreKept() throws {
    let old = Data(#"{"provider":"practice","choices":{"grok":{"model":"m","voice":"eve"}},"edits":true,"phone":true}"#.utf8)
    let settings = try JSONDecoder().decode(VoiceSettings.self, from: old)
    #expect(settings.provider == "practice" && settings.edits && settings.phone && settings.choices["grok"]?.voice == "eve")
    #expect(!settings.wake && !settings.muted && !settings.welcomed && settings.spellings.isEmpty)
}

/// Uses the real recognizer on generated speech. Set VOICE_SPEECH to run it, because macOS may first have to get its speech files.
@Test(.enabled(if: ProcessInfo.processInfo.environment["VOICE_SPEECH"] != nil, "Set VOICE_SPEECH"))
func theMacRecognizesItsNameInSpeech() async throws {
    guard #available(macOS 26.0, *) else { return }
    let folder = URL.temporaryDirectory.appending(path: "speech-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let file = folder.appending(path: "a.wav")
    let say = try Process.run(URL(filePath: "/usr/bin/say"), arguments: [
        "-o", file.path, "--data-format=LEI16@24000", "We talked about the shop yesterday. Hey Jarvis, ask Grok to check the cart.",
    ])
    say.waitUntilExit()
    let sound = try AVAudioFile(forReading: file, commonFormat: .pcmFormatInt16, interleaved: true)
    let buffer = try #require(AVAudioPCMBuffer(pcmFormat: sound.processingFormat, frameCapacity: AVAudioFrameCount(sound.length)))
    try sound.read(into: buffer)
    let samples = try #require(buffer.int16ChannelData?[0])
    let speech = Data(bytes: samples, count: Int(buffer.frameLength) * 2) + Data(count: 96_000)
    let listener = NameListener()
    let (events, feed) = AsyncStream.makeStream(of: NameEvent.self)
    listener.start(NameMatcher(name: "Jarvis"), practicing: false, heard: { feed.yield($0) }, failed: { feed.finish() })
    for start in stride(from: 0, to: speech.count, by: 4_800) { listener.hear(speech.subdata(in: start..<min(start + 4_800, speech.count))) }
    let first = await events.first { _ in true }
    guard case .called(let at) = first else { throw WorkspaceFailure.invalid }
    // The name comes after the first sentence, and the request after the name is still there.
    #expect(at > 48_000 && listener.audio(from: at).count > 96_000)
    listener.stop()
}

@Test func headphonesComingOrGoingNeverRestartWhatWasStopped() async throws {
    let audio = VoiceAudio()
    audio.start(.playing, capture: { _ in }, failed: {})
    // A computer without a speaker, such as a build server, has nothing to restart.
    guard let engine = audio.queue.sync(execute: { audio.graph?.engine }) else { return }
    func change() {
        engine.stop()
        NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: engine)
    }
    audio.queue.sync {
        change()
        audio.stop()
    }
    for _ in 0..<3 { audio.queue.sync {} }
    #expect(audio.queue.sync { audio.graph == nil })

    // While it is still wanted, it comes back by itself.
    audio.start(.playing, capture: { _ in }, failed: {})
    guard let next = audio.queue.sync(execute: { audio.graph?.engine }) else { return }
    audio.queue.sync {
        next.stop()
        NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: next)
    }
    #expect(audio.queue.sync { audio.graph.map { $0.engine !== next && $0.engine.isRunning } } == true)
    audio.stop()
    audio.queue.sync {}
}
