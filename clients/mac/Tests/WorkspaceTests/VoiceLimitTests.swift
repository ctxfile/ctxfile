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
