import AppKit
import Foundation
import SwiftUI
import Testing
import os
@testable import Workspace

// Stand-ins for the station, the microphone, the recognizer and the Keychain. Nothing here opens the real ones.

let fixtures = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../Fixtures").standardizedFileURL
func lines(_ name: String) throws -> [Data] {
    try String(contentsOf: fixtures.appending(path: name), encoding: .utf8).split(separator: "\n").map { Data($0.utf8) }
}
func frames() throws -> [StationFrame] {
    try lines("voice-frames.jsonl").map { try JSONDecoder().decode(StationFrame.self, from: $0) }
}

final class FakeConnection: VoiceConnection {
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

final class FakeSound: VoiceSound {
    enum Event: Equatable { case start(VoiceUse), stop, play(Int), flush, mute(Bool) }
    private struct Memory { var events: [Event] = [], capture: (@Sendable (Data) -> Void)?, failed: [@Sendable () -> Void] = [] }
    private let memory = OSAllocatedUnfairLock(initialState: Memory())
    var levels: VoiceLevels { VoiceLevels(you: 0.5, voice: 0.25) }
    /// Muting repeats with every state, so it is left out unless it is on.
    var events: [Event] { memory.withLock { $0.events.filter { $0 != .mute(false) } } }
    /// What the hardware was asked to do, one after the other. Nothing means it was let go.
    var uses: [VoiceUse?] {
        events.compactMap { event in
            switch event {
            case .start(let use): .some(use)
            case .stop: .some(nil)
            case .play, .flush, .mute: nil
            }
        }
    }
    func hear(_ data: Data) { memory.withLock { $0.capture }?(data) }
    /// "earlier": of a start that something else has replaced since.
    func fail(earlier: Int = 0) { memory.withLock { $0.failed.dropLast(earlier).last }?() }
    func mute(_ on: Bool) { memory.withLock { $0.events.append(.mute(on)) } }
    func start(_ use: VoiceUse, capture: @escaping @Sendable (Data) -> Void, failed: @escaping @Sendable () -> Void) {
        memory.withLock {
            $0.events.append(.start(use))
            $0.capture = use == .playing ? nil : capture
            $0.failed.append(failed)
        }
    }
    func stop() { memory.withLock { $0.events.append(.stop) } }
    func play(_ data: Data) { memory.withLock { $0.events.append(.play(data.count)) } }
    func flush() { memory.withLock { $0.events.append(.flush) } }
}

final class FakeNames: NameListening {
    private struct Memory {
        var matcher: NameMatcher?, practicing = false, heard: (@Sendable (NameEvent) -> Void)?, audio = Data()
        /// Also of earlier starts, because what they say can come late.
        var failed: [@Sendable () -> Void] = []
    }
    private let memory = OSAllocatedUnfairLock(initialState: Memory())
    var matcher: NameMatcher? { memory.withLock { $0.matcher } }
    var practicing: Bool { memory.withLock { $0.practicing } }
    func start(_ matcher: NameMatcher, practicing: Bool, heard: @escaping @Sendable (NameEvent) -> Void, failed: @escaping @Sendable () -> Void) {
        memory.withLock { $0 = Memory(matcher: matcher, practicing: practicing, heard: heard, failed: $0.failed + [failed]) }
    }
    func hear(_ data: Data) { memory.withLock { $0.audio.append(data) } }
    func audio(from: Int) -> Data { memory.withLock { Data($0.audio.dropFirst(from)) } }
    func stop() { memory.withLock { $0 = Memory(failed: $0.failed) } }
    func say(_ event: NameEvent) { memory.withLock { $0.heard }?(event) }
    func fail(earlier: Int = 0) { memory.withLock { $0.failed.dropLast(earlier).last }?() }
}

/// What a listener notices first, or nothing when it takes longer than this.
func firstEvent(_ events: AsyncStream<NameEvent>, within limit: Duration) async -> NameEvent? {
    await withTaskGroup(of: NameEvent?.self) { group in
        group.addTask { await events.first { _ in true } }
        group.addTask {
            try? await Task.sleep(for: limit)
            return nil
        }
        defer { group.cancelAll() }
        return await group.next() ?? nil
    }
}

/// Lets what was handed to the main actor happen.
@MainActor func settle() async { for _ in 0..<20 { await Task.yield() } }

@MainActor final class Clock { var now = Date(timeIntervalSince1970: 1_800_000_000) }

/// macOS asking about the microphone. Everyone who asks waits for the same answer.
@MainActor final class Question {
    var answer: Bool?
    func asked() async -> Bool {
        while answer == nil { await Task.yield() }
        return answer == true
    }
}

@MainActor struct Kit {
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
         allowed: (@MainActor () async -> Bool)? = nil, read: (@Sendable (String) throws -> String?)? = nil) throws {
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
            allowed: allowed ?? { microphone },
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

func state(_ phase: String = "idle", floor: String? = nil, muted: Bool = false, typed: Bool = false,
                   jobs: [[String: Any]] = [], name: String = "Jarvis", calls: Int? = nil, announcing: Bool = false, quiet: Bool = false) throws -> StationFrame {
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
    if quiet { state["lines"] = [Any]() }
    if announcing { state["announcing"] = true }
    object["state"] = state
    return try JSONDecoder().decode(StationFrame.self, from: JSONSerialization.data(withJSONObject: object))
}
func job(_ id: String, _ status: String) -> [String: Any] {
    ["id": id, "kind": "solo", "lead": "claude", "agents": ["claude"], "task": "T", "access": "answer", "state": status, "startedAt": 1]
}

/// Draws a view in a real window with the theme of the app. Set VOICE_STILLS to a folder to also save what it looks like.
@MainActor func draw(_ view: some View, light: Bool, name: String) throws -> CGSize {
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

/// A view in a window that never appears, to read and press what VoiceOver finds there.
@MainActor final class Shown {
    private let window: NSWindow
    private let host: NSView

    init(_ view: some View, width: CGFloat = 404, height: CGFloat = 620) {
        host = NSHostingView(rootView: view.frame(width: width, height: height))
        window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: width, height: height), styleMask: .titled, backing: .buffered, defer: false)
        window.contentView = host
        // SwiftUI describes its views only once something asks for that.
        NSApplication.shared.perform(NSSelectorFromString("accessibilitySetValue:forAttribute:"), with: true, with: "AXEnhancedUserInterface")
        wait()
    }

    func wait(_ seconds: Double = 0.2) { RunLoop.main.run(until: Date(timeIntervalSinceNow: seconds)) }

    /// Lets time go by for what the view does by itself. That runs only while the test waits like this.
    func leaveAlone(_ seconds: Double) async throws {
        try await Task.sleep(for: .seconds(seconds))
        wait()
    }

    /// Everything that is written or named on screen.
    var words: [String] {
        elements.flatMap { element -> [String] in
            let label: String? = element.accessibilityLabel?() ?? nil, value: Any? = element.accessibilityValue?() ?? nil
            return [label, value as? String].compactMap(\.self)
        }.filter { !$0.isEmpty }
    }
    /// Replaces what is in the field with this placeholder, the way typing does. Whether there was one.
    func type(_ text: String, into placeholder: String) async -> Bool {
        guard let field = field(placeholder), window.makeFirstResponder(field), let editor = field.currentEditor() as? NSTextView else { return false }
        editor.selectAll(nil)
        editor.insertText(text, replacementRange: editor.selectedRange())
        await settle()
        wait()
        return true
    }
    /// Takes the cursor out of every field.
    func leave() { window.makeFirstResponder(nil) }
    /// What the field with this placeholder holds.
    func text(in placeholder: String) -> String? { field(placeholder)?.stringValue }
    private func field(_ placeholder: String) -> NSTextField? {
        fields(in: host).first { ($0.placeholderString ?? $0.placeholderAttributedString?.string) == placeholder }
    }
    private func fields(in view: NSView) -> [NSTextField] { [view as? NSTextField].compactMap(\.self) + view.subviews.flatMap(fields) }
    /// Whether there was something to press with this name.
    func press(_ name: String) async -> Bool {
        let found = elements.first { ($0.accessibilityLabel?() ?? nil) == name && $0.accessibilityRole?() == .button }
        guard found?.accessibilityPerformPress?() == true else { return false }
        await settle()
        wait()
        return true
    }

    private var elements: [AnyObject] {
        var all: [AnyObject] = [], open: [AnyObject] = [host]
        while let next = open.popLast() {
            all.append(next)
            open += ((next.accessibilityChildren?() ?? nil) ?? []).reversed().map { $0 as AnyObject }
        }
        return all
    }
}
