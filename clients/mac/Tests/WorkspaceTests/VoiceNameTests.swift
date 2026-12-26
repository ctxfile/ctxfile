import Foundation
import CoreMedia
import Testing
import os
@testable import Workspace

// Listening for the name, with a recognizer that says what a test wants it to.

private let second = Piece.bytesPerSecond
/// Sound that can be told apart later. Every second is ten pieces, the way they come from a microphone.
private func sound(_ mark: UInt8, seconds: Double) -> [Data] { Array(repeating: Data(repeating: mark, count: second / 10), count: Int(seconds * 10)) }

/// Says what it is told to, and keeps time like the one in macOS: it counts what it is given, and only a jump corrects that.
private final class Ears: Sendable {
    private struct State {
        var open = true, bytes = 0, marks: [(mark: UInt8, at: Double)] = [], result: (@Sendable (Recognized) -> Void)?
        var earlier: [@Sendable (Recognized) -> Void] = []
    }
    private let state: OSAllocatedUnfairLock<State>
    let events = OSAllocatedUnfairLock(initialState: [NameEvent]())

    init(open: Bool = true) { state = OSAllocatedUnfairLock(uncheckedState: State(open: open)) }

    func recognize(_ sound: AsyncStream<Piece>, _ hints: [String], _ result: @escaping @Sendable (Recognized) -> Void) async throws {
        state.withLock {
            if let old = $0.result { $0.earlier.append(old) }
            $0.result = result
        }
        while !state.withLock({ $0.open }) { try await Task.sleep(for: .milliseconds(5)) }
        var timeline = Timeline()
        for await piece in sound {
            let jump = timeline.jump(to: piece)
            state.withLock {
                if let jump { $0.bytes = Int(jump.seconds * Double(second)) }
                if let mark = piece.data.first, mark != $0.marks.last?.mark { $0.marks.append((mark, Double($0.bytes) / Double(second))) }
                $0.bytes += piece.data.count
            }
        }
    }
    /// The speech files have arrived.
    func ready() { state.withLock { $0.open = true } }
    /// When it first heard this, once it has caught up.
    func time(of mark: UInt8) async throws -> Double {
        for _ in 0..<2_000 {
            if let found = state.withLock({ $0.marks.last { $0.mark == mark }?.at }) { return found }
            try await Task.sleep(for: .milliseconds(5))
        }
        throw WorkspaceFailure.invalid
    }
    /// "earlier": as a recognizer that was stopped since then.
    func say(_ text: String, _ start: Double, _ end: Double, final: Bool = false, earlier: Bool = false) async throws {
        while state.withLock({ $0.result == nil }) { try await Task.sleep(for: .milliseconds(5)) }
        state.withLock { earlier ? $0.earlier.last : $0.result }?(Recognized(text: text, start: start, end: end, final: final))
    }
    func listen(practicing: Bool = false) -> NameListener {
        let listener = NameListener(recognize: recognize)
        start(listener, practicing: practicing)
        return listener
    }
    func start(_ listener: NameListener, practicing: Bool = false) {
        listener.start(NameMatcher(name: "Jarvis"), practicing: practicing, heard: { event in self.events.withLock { $0.append(event) } }, failed: {})
    }
    /// Whether it was started again.
    func replaced() async throws -> Bool {
        try await Task.sleep(for: .milliseconds(5))
        return state.withLock { !$0.earlier.isEmpty }
    }
    var heard: [NameEvent] { events.withLock { $0 } }
}

/// Fetching the speech files can take minutes, and the sound of that time doesn't fit.
@Test func nothingSaidBeforeTheNameIsPartOfTheCallWhenSoundWasLost() async throws {
    let ears = Ears(open: false), listener = ears.listen()
    defer { listener.stop() }
    (sound(1, seconds: 115) + sound(2, seconds: 2)).forEach(listener.hear)
    ears.ready()
    let at = try await ears.time(of: 2)
    try await ears.say("hey Jarvis", at, at + 1)
    #expect(ears.heard == [.called(at: 115 * second)])
    // Everything from the name on, and nothing from before it.
    #expect(listener.audio(from: 115 * second) == Data(repeating: 2, count: 2 * second))
}

@Test func aCallFromLongAgoIsNotAnswered() async throws {
    let ears = Ears(open: false), listener = ears.listen()
    defer { listener.stop() }
    (sound(1, seconds: 50) + sound(2, seconds: 2) + sound(1, seconds: 40) + sound(3, seconds: 2)).forEach(listener.hear)
    ears.ready()
    let late = try await ears.time(of: 2), now = try await ears.time(of: 3)
    try await ears.say("hey Jarvis", late, late + 1, final: true)
    #expect(ears.heard.isEmpty)
    try await ears.say("hey Jarvis", now, now + 1)
    #expect(ears.heard == [.called(at: 92 * second)])

    // While practicing nothing is sent, so there it counts.
    let practice = Ears(), learner = practice.listen(practicing: true)
    defer { learner.stop() }
    sound(1, seconds: 40).forEach(learner.hear)
    try await practice.say("hey Jarvis", 1, 2)
    #expect(practice.heard == [.called(at: second)])
}

@Test func aGapIsNoticedOnceAndOnlyWhenThereIsOne() {
    var timeline = Timeline()
    #expect(timeline.jump(to: Piece(data: Data(count: 100), at: 0)) == nil)
    #expect(timeline.jump(to: Piece(data: Data(count: 100), at: 100)) == nil)
    #expect(timeline.jump(to: Piece(data: Data(count: 100), at: second))?.seconds == 1)
    #expect(timeline.jump(to: Piece(data: Data(count: 100), at: second + 100)) == nil)
    var late = Timeline()
    #expect(late.jump(to: Piece(data: Data(count: 2), at: 2 * second))?.seconds == 2)
}

@Test func whatWasSaidRightBeforeTheNameStaysHere() async throws {
    let ears = Ears(), listener = ears.listen()
    defer { listener.stop() }
    sound(1, seconds: 8).forEach(listener.hear)
    try await ears.say("we talked", 0, 2)
    // Three words at once, half of them before the name.
    try await ears.say("we talked yesterday hey Jarvis", 0, 4)
    #expect(ears.heard == [.called(at: 3 * second)])
    // The name begins after everything that was known before.
    try await ears.say("and now", 5, 6)
    try await ears.say("and now hey Jarvis", 5, 7)
    #expect(ears.heard.last == .called(at: 6 * second))
}

@Test func theNameStillWorksAfterGoToSleep() async throws {
    let ears = Ears(), listener = ears.listen()
    defer { listener.stop() }
    sound(1, seconds: 10).forEach(listener.hear)
    try await ears.say("Jarvis go to sleep", 0, 2, final: true)
    #expect(ears.heard == [.rest(.asleep)])
    // The Mac thinks again about the same words. Nobody has said anything new.
    try await ears.say("hey Jarvis go to sleep", 0, 2, final: true)
    #expect(ears.heard == [.rest(.asleep)])
    try await ears.say("hey Jarvis", 3, 4)
    #expect(ears.heard == [.rest(.asleep), .called(at: 3 * second)])
    try await ears.say("Jarvis mute", 5, 6, final: true)
    #expect(ears.heard.last == .rest(.muted) && ears.heard.count == 3)
}

@Test func askingForQuietIsReportedOnceWhenNothingFollows() async throws {
    let ears = Ears(), listener = ears.listen()
    defer { listener.stop() }
    try await ears.say("Jarvis mute", 0, 1)
    try await ears.say("Jarvis mute the video", 0, 2)
    try await Task.sleep(for: .seconds(1))
    #expect(ears.heard.isEmpty)
    try await ears.say("Jarvis mute", 3, 4)
    #expect(ears.heard.isEmpty)
    for _ in 0..<400 where ears.heard.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    try await ears.say("Jarvis mute", 3, 4, final: true)
    #expect(ears.heard == [.rest(.muted)])
}

@Test func aListenerThatStartedOverForgetsTheEarlierOne() async throws {
    let ears = Ears(), listener = ears.listen()
    defer { listener.stop() }
    try await ears.say("Jarvis mute", 0, 1)
    ears.start(listener)
    while try await !ears.replaced() {}
    // As far into the new one as the earlier one was, so only their identity tells them apart.
    try await ears.say("hello", 0, 1)
    try await ears.say("hey Jarvis", 1, 2, earlier: true)
    try await Task.sleep(for: .seconds(1))
    #expect(ears.heard.isEmpty)
    try await ears.say("hey Jarvis", 1, 2)
    #expect(ears.heard == [.called(at: second)])
}

/// The live speech test waits like this, so a name that isn't recognized ends it instead of holding it up forever.
@Test(.timeLimit(.minutes(1))) func waitingForANameThatNeverComesEnds() async {
    let (silent, kept) = AsyncStream.makeStream(of: NameEvent.self)
    #expect(await firstEvent(silent, within: .milliseconds(50)) == nil)
    kept.finish()
    let (events, feed) = AsyncStream.makeStream(of: NameEvent.self)
    feed.yield(.called(at: 4))
    #expect(await firstEvent(events, within: .seconds(30)) == .called(at: 4))
}
