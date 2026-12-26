import Foundation
import SwiftUI
import Testing
@testable import Workspace

// A microphone that was switched off by hand or by voice stays off until someone turns it on again.

@Test @MainActor func aMutedMicrophoneStaysOffWhileTyping() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    await kit.model.attend(true)
    kit.model.mute()
    await kit.model.say("Hey Claude")
    for phase in ["connecting", "listening", "speaking"] { kit.model.receive(try state(phase, floor: "mac")) }
    // The reply is heard, and nothing asks the hardware for a microphone.
    #expect(kit.sound.uses == [.waiting, nil, .playing])

    // Not listening for the name any more is no reason to listen to everything.
    await kit.model.attend(false)
    #expect(!kit.model.settings.wake && kit.model.muted && kit.sound.uses.last == .playing)
    // The voice may turn on listening for its name, but not the microphone.
    kit.model.receive(.listen(true))
    await settle()
    #expect(kit.model.settings.wake && kit.model.muted && kit.sound.uses.last == .playing)
    kit.model.receive(try state())
    #expect(!kit.model.waiting && kit.sound.uses.last == .some(nil))

    // By hand it comes back.
    kit.model.mute()
    #expect(kit.model.waiting && kit.sound.uses.last == .waiting)
}

@Test @MainActor func unmutingATypedConversationTurnsTheMicrophoneOn() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    kit.model.change { $0.muted = true }
    try kit.open()
    await kit.model.say("Hey Claude")
    kit.model.receive(try state("listening", floor: "mac"))
    #expect(kit.model.status == "Muted" && kit.sound.uses == [.playing])
    kit.model.mute()
    #expect(kit.model.status == "Listening" && kit.sound.uses == [.playing, .talking])
}

@Test @MainActor func mutingInAConversationCountsForTheNextTypedOne() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    await kit.model.begin()
    kit.model.receive(try state("speaking", floor: "mac"))
    kit.model.mute()
    #expect(kit.connection.sent.last == #"{"on":true,"type":"mute"}"#)
    kit.model.receive(try state("speaking", floor: "mac", muted: true))
    #expect(kit.model.muted && kit.sound.uses == [.talking], "The reply goes on")
    kit.model.receive(try state())
    // A new conversation isn't muted for the station, which doesn't know better.
    await kit.model.say("One more thing")
    kit.model.receive(try state("listening", floor: "mac"))
    #expect(kit.model.muted && kit.sound.uses.last == .playing)
    kit.model.receive(try state())
    await kit.model.begin()
    kit.model.receive(try state("listening", floor: "mac"))
    #expect(!kit.model.muted && kit.sound.uses.last == .talking)

    // The same by voice.
    kit.model.receive(.rest(.muted))
    kit.model.receive(try state())
    await kit.model.say("And another")
    kit.model.receive(try state("listening", floor: "mac"))
    #expect(kit.model.muted && kit.sound.uses.last == .playing)
}

@Test @MainActor func theLastWordOnAlwaysListeningCounts() async throws {
    let question = AsyncStream.makeStream(of: Bool.self)
    let kit = try Kit(keys: ["grok": "k"], allowed: {
        for await answer in question.stream { return answer }
        return false
    })
    try kit.open()
    // macOS is still asking about the microphone when they change their mind.
    let on = Task { await kit.model.attend(true) }
    await settle()
    #expect(await kit.model.attend(false))
    question.continuation.yield(true)
    #expect(await !on.value)
    #expect(!kit.model.settings.wake && kit.sound.uses.isEmpty)
}

@Test(arguments: [false, true]) @MainActor func setupKeepsToTheChoiceAboutListening(always: Bool) async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    await kit.model.attend(true)
    kit.model.receive(try state(calls: 3))
    let card = Shown(TourCard(model: WorkspaceModel(voice: kit.model), from: .call))
    #expect(card.words.contains("Okay, got it"))
    // It was on already, so nothing changes when they choose it once more. The card moves on all the same.
    #expect(await card.press(always ? "Always listen" : "Only when I start it"))
    #expect(card.words.contains("Who does what?"), "\(card.words)")
    #expect(kit.model.settings.wake == always && kit.model.waiting == always)
    #expect(kit.sound.uses.last == (always ? .waiting : .some(nil)))
}

@Test @MainActor func settingUpAgainKeepsAMutedMicrophoneOff() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    await kit.model.attend(true)
    kit.model.mute()
    kit.model.receive(try state(calls: 3))
    let card = Shown(TourCard(model: WorkspaceModel(voice: kit.model), from: .call))
    #expect(await card.press("Only when I start it"))
    #expect(!kit.model.settings.wake && kit.model.settings.muted && kit.sound.uses.last == .some(nil))
}
