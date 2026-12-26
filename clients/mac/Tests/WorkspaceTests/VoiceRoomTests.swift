import Foundation
import SwiftUI
import Testing
@testable import Workspace

// What the voice room, the pill on other screens and the menu show and do.

private func line(_ id: Int, _ who: VoiceState.Line.Speaker, _ text: String, final: Bool = true) -> VoiceState.Line {
    VoiceState.Line(id: id, who: who, text: text, final: final)
}

/// The station numbers lines as they arrive, but puts a question that was understood late before its answer.
@Test @MainActor func aReplyStaysWhenItsQuestionIsUnderstoodLate() {
    let answered = [line(2, .you, "What’s next?"), line(1, .voice, "The landing page.")]
    #expect(Shown(Captions(lines: answered, name: "Jarvis")).words.contains("Jarvis said: The landing page."))
    let asked = [line(2, .you, "What’s next?"), line(1, .voice, "The landing page."), line(3, .you, "And then?")]
    let words = Shown(Captions(lines: asked, name: "Jarvis")).words
    #expect(words.contains("You said: And then?") && !words.contains { $0.hasPrefix("Jarvis said") })
    // One that is still being spoken is shown in any case.
    let speaking = [line(1, .voice, "The landing", final: false), line(2, .you, "What’s next?")]
    #expect(Shown(Captions(lines: speaking, name: "Jarvis")).words.contains("Jarvis said: The landing"))
    #expect(Shown(Captions(lines: [line(1, .voice, "Hello.")], name: "Jarvis")).words.contains("Jarvis said: Hello."))
}

@Test @MainActor func aConversationOnAPhoneCanBeMovedHereButNotEnded() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    kit.model.receive(try state("listening", floor: "p1"))
    for view in [AnyView(VoicePill(voice: kit.model) {}), AnyView(ConversationButton(voice: kit.model))] {
        let shown = Shown(view)
        let stops = kit.connection.sent.count { $0.contains("stop") }
        for end in ["End", "End conversation"] { #expect(await !shown.press(end)) }
        #expect(await shown.press("Move here from iPhone"), "\(shown.words)")
        #expect(kit.connection.sent.last == #"{"type":"start"}"# && kit.connection.sent.count { $0.contains("stop") } == stops)
    }
    kit.model.receive(try state("listening", floor: "mac"))
    #expect(await Shown(VoicePill(voice: kit.model) {}).press("End"))
    #expect(kit.connection.sent.last == #"{"type":"stop"}"#)
    #expect(await Shown(ConversationButton(voice: kit.model)).press("End conversation"))
    kit.model.receive(try state())
    #expect(await Shown(ConversationButton(voice: kit.model)).press("Start talking"))
    #expect(kit.connection.sent.last == #"{"type":"start"}"#)
}

@Test @MainActor func theControlsStayWhileSomeoneTypes() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    await kit.model.attend(true)
    kit.model.change { $0.welcomed = true }
    // Nothing was said yet, so the room suggests something. That goes together with the controls.
    kit.model.receive(try state(quiet: true))
    let room = Shown(VoiceView(model: WorkspaceModel(voice: kit.model), patience: .milliseconds(600)), width: 1100, height: 720)
    let example = "“What’s everyone working on?”"
    try await room.leaveAlone(0.1)
    #expect(room.words.contains(example))
    #expect(await room.type("Hey Claude", into: "Or type it"))
    try await room.leaveAlone(1.2)
    #expect(room.words.contains(example), "Typing keeps them")
    // An empty field someone is in stays, too.
    #expect(await room.type("", into: "Or type it"))
    try await room.leaveAlone(1.2)
    #expect(room.words.contains(example), "So does the cursor")
    room.leave()
    try await room.leaveAlone(1.6)
    #expect(!room.words.contains(example), "Left alone, only the scene stays")
}

@Test func onlyARoomNobodyUsesComesToRest() {
    #expect(Idle(waiting: true).rests)
    #expect(!Idle().rests)
    #expect(!Idle(waiting: true, touring: true).rests)
    #expect(!Idle(waiting: true, typing: true).rests)
    #expect(!Idle(waiting: true, draft: " ").rests)
}
