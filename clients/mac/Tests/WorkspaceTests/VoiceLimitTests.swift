import Foundation
import SwiftUI
import Testing
@testable import Workspace

// The station refuses a whole frame when one part of it is too long, so nothing like that may be sent.

private let tooLong = String(repeating: "m", count: 129)

@Test(arguments: ["model", "voice"]) @MainActor func aNameThatIsTooLongIsNotSaved(_ field: String) throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    func choose(_ name: String) -> Bool { field == "model" ? kit.model.choose(model: name) : kit.model.choose(voice: name) }
    #expect(choose("short"))
    #expect(!choose(tooLong))
    // Two units each, the way the station counts.
    #expect(!choose(String(repeating: "🎙", count: 65)))
    #expect(kit.model.problem == "The name of that \(field) is too long. Check it in voice settings.")
    #expect((field == "model" ? kit.model.choice.model : kit.model.choice.voice) == "short")
    #expect(!kit.connection.sent.contains { $0.contains("mmm") })
    #expect(choose("  " + String(repeating: "m", count: 128) + " ") && kit.model.problem == nil)
}

@Test @MainActor func aSavedNameThatIsTooLongHoldsNothingBack() async throws {
    let before = try Kit(keys: ["grok": "k"])
    var settings = VoiceSettings()
    settings.choices["grok"] = .init(model: tooLong, voice: tooLong)
    settings.phone = true
    settings.control = true
    settings.save(before.store)
    let kit = try Kit(keys: ["grok": "k"], store: before.store)
    kit.model.surroundings = { VoiceSurroundings(models: ["claude": tooLong, "grok": "g"]) }
    try kit.open()
    #expect(kit.connection.configurations.last?.contains(#""phone":true"#) == true)
    kit.model.change { ($0.phone, $0.control) = (false, false) }
    let last = try #require(kit.connection.configurations.last)
    #expect(last.contains(#""phone":false"#) && last.contains(#""control":false"#) && last.contains(#""models":{"grok":"g"}"#))
    #expect(!kit.connection.sent.contains { $0.contains(tooLong) })
    // Nothing starts with another model than the one in the settings.
    await kit.model.begin()
    #expect(kit.model.problem == "The name of that model is too long. Check it in voice settings.")
    #expect(!kit.connection.sent.contains(#"{"type":"start"}"#))
    #expect(kit.model.choose(model: "", voice: ""))
    await kit.model.begin()
    #expect(kit.connection.sent.last == #"{"type":"start"}"#)
}

@Test @MainActor func settingsStayOpenWithANameThatIsTooLong() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    let sheet = Shown(VoiceSetup(model: WorkspaceModel(voice: kit.model)), width: 500, height: 640)
    #expect(await sheet.type(tooLong, into: "grok-voice-3.0"), "\(sheet.words)")
    #expect(await sheet.press("Done"))
    #expect(sheet.words.contains("The name of that model is too long. Check it in voice settings."))
    #expect(kit.model.choice.model.isEmpty)
    #expect(await sheet.type("short", into: "grok-voice-3.0"))
    #expect(await sheet.press("Done"))
    #expect(kit.model.choice.model == "short" && kit.model.problem == nil)
}

@Test @MainActor func aNameTheStationWouldDropIsRefusedHere() throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    let sent = kit.connection.sent.count
    #expect(!kit.model.rename(String(repeating: "a", count: 61)))
    #expect(kit.model.problem == "Use a name of 2 to 24 letters." && kit.connection.sent.count == sent)
    #expect(kit.model.rename("Nova") && kit.model.problem == nil)
    #expect(kit.connection.sent.last == #"{"name":"Nova","type":"name"}"#)
}

@Test @MainActor func aMessageThatIsTooLongStartsNothing() async throws {
    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    let sent = kit.connection.sent.count
    #expect(await !kit.model.say(String(repeating: "a", count: 6_001)))
    // Two units each, the way the station counts.
    #expect(await !kit.model.say(String(repeating: "🎙", count: 3_001)))
    #expect(kit.model.problem == "That message is too long. Shorten it to 6,000 characters." && kit.connection.sent.count == sent)
    #expect(await kit.model.say(" " + String(repeating: "a", count: 6_000) + "\n") && kit.model.problem == nil)
    #expect(kit.connection.sent.last?.contains(#""type":"text""#) == true)
    // The same in a conversation that is going on.
    kit.model.receive(try state("listening", floor: "mac"))
    #expect(await !kit.model.say(String(repeating: "a", count: 6_001)) && kit.model.problem != nil)
    #expect(await kit.model.say("Short") && kit.model.problem == nil)
}

@Test @MainActor func aMessageIsSentOnceWhileMacOSAsksAboutTheMicrophone() async throws {
    let question = Question()
    let kit = try Kit(keys: ["grok": "k"], allowed: question.asked)
    try kit.open()
    let first = Task { await kit.model.say("Hello") }, second = Task { await kit.model.say("Hello") }
    await settle()
    question.answer = true
    #expect(await [first.value, second.value] == [true, false])
    #expect(kit.connection.sent.filter { $0.contains("Hello") }.count == 1)
    // That was only about the one that was on its way.
    #expect(await kit.model.say("Hello"))
}

@Test @MainActor func aTypedMessageStaysUntilItIsSent() async throws {
    let denied = try Kit(keys: ["grok": "k"], microphone: false)
    try denied.open()
    let room = Shown(VoiceView(model: WorkspaceModel(voice: denied.model)), width: 1100, height: 720)
    #expect(await room.type("Hello there", into: "Or type it"))
    #expect(await room.press("Send"))
    #expect(denied.model.problem == WorkspaceFailure.microphone.message && room.text(in: "Or type it") == "Hello there")
    #expect(!denied.connection.sent.contains { $0.contains("Hello there") })

    let kit = try Kit(keys: ["grok": "k"])
    try kit.open()
    let open = Shown(VoiceView(model: WorkspaceModel(voice: kit.model)), width: 1100, height: 720)
    #expect(await open.type("Hello there", into: "Or type it"))
    #expect(await open.press("Send"))
    #expect(kit.connection.sent.last == #"{"text":"Hello there","type":"text"}"# && open.text(in: "Or type it") == "")
}
