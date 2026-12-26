import Foundation
import Testing
import os

@testable import Workspace

/// A history file, secrets and preferences of its own. Every `model()` is another copy of the app on the same Mac.
@MainActor final class Desk {
    let folder = FileManager.default.temporaryDirectory.appending(path: "ctxfile-history-" + UUID().uuidString)
    let suite = "history-tests-" + UUID().uuidString
    private let held = OSAllocatedUnfairLock(initialState: [String: Data]())
    private let locked = OSAllocatedUnfairLock(initialState: false)
    var file: URL { folder.appending(path: "threads.sealed") }
    var preferences: UserDefaults { UserDefaults(suiteName: suite)! }
    var stored: [String: Data] { held.withLock { $0 } }
    /// The Keychain says no from now on.
    func refuse(_ value: Bool = true) { locked.withLock { $0 = value } }
    var secrets: Secrets {
        Secrets(
            read: { [held, locked] name in
                guard !locked.withLock({ $0 }) else { throw WorkspaceFailure.keychain }
                return held.withLock { $0[name] }
            },
            write: { [held, locked] value, name in
                guard !locked.withLock({ $0 }) else { throw WorkspaceFailure.keychain }
                held.withLock { $0[name] = value }
            })
    }
    func history() -> History { History(file: file, secrets: secrets) }
    func model() -> WorkspaceModel {
        WorkspaceModel(voice: VoiceModel(store: preferences), history: history(), secrets: secrets, preferences: preferences)
    }
    deinit {
        try? FileManager.default.removeItem(at: folder)
        UserDefaults().removePersistentDomain(forName: suite)
    }
}

private func thread(_ text: String) -> Conversation { Conversation(messages: [Message(author: nil, text: text)]) }
private func texts(_ threads: [Conversation]) -> [String] { threads.flatMap(\.messages).map(\.text) }

@Test @MainActor func savedThreadsComeBackAfterARestart() throws {
    let desk = Desk()
    var model: WorkspaceModel? = desk.model()
    model?.load()
    #expect(model?.showingSetup == true && model?.saving == false)
    model?.active = thread("Plan")
    model?.enableHistory()
    #expect(model?.saving == true && desk.stored["threads"]?.count == 32)
    #expect(try !String(decoding: Data(contentsOf: desk.file), as: UTF8.self).contains("Plan"))
    model = nil
    let again = desk.model()
    again.load()
    #expect(again.saving && texts(again.recent) == ["Plan"] && again.notice == nil)
}

@Test @MainActor func aSecondCopyOfTheAppNeverOverwritesSavedThreads() throws {
    let desk = Desk()
    let first = desk.model()
    first.load()
    first.active = thread("Plan")
    first.enableHistory()

    let second = desk.model()
    second.load()
    #expect(!second.saving && second.threads.isEmpty)
    #expect(second.notice == WorkspaceFailure.historyInUse.message)
    second.notice = nil
    second.active = thread("Written elsewhere")
    second.enableHistory()
    second.persist()
    #expect(!second.saving && second.notice == WorkspaceFailure.historyInUse.message)

    first.active.messages.append(Message(author: nil, text: "More"))
    first.persist()
    #expect(first.notice == nil && first.saving)
    #expect(texts(try History.decode(Data(contentsOf: desk.file), key: #require(desk.stored["threads"]))) == ["Plan", "More"])

    // What was erased stays erased, and the file is free again.
    first.eraseHistory()
    second.persist()
    #expect(!FileManager.default.fileExists(atPath: desk.file.path))
}

@Test @MainActor func threadsChangedBehindTheAppAreNotOverwritten() throws {
    let desk = Desk()
    let model = desk.model()
    model.active = thread("Plan")
    model.enableHistory()
    // An older version doesn't know about the lock.
    let newer = try History.encode([thread("Newer")], key: #require(desk.stored["threads"]))
    try newer.write(to: desk.file, options: .atomic)
    model.persist()
    #expect(try Data(contentsOf: desk.file) == newer)
    #expect(!model.saving && model.notice == WorkspaceFailure.historyInUse.message)

    let other = Desk()
    let erased = other.model()
    erased.active = thread("Plan")
    erased.enableHistory()
    try FileManager.default.removeItem(at: other.file)
    erased.persist()
    #expect(!FileManager.default.fileExists(atPath: other.file.path) && !erased.saving)
}

@Test @MainActor func aHistoryNobodyElseUsesOpensAfterItsOwnerIsGone() throws {
    let desk = Desk()
    var first: History? = desk.history()
    try first?.save([thread("Plan")])
    let second = desk.history()
    #expect(throws: WorkspaceFailure.historyInUse) { try second.load() }
    #expect(throws: WorkspaceFailure.historyInUse) { try second.save([]) }
    #expect(throws: WorkspaceFailure.historyInUse) { try second.erase() }
    first = nil
    #expect(texts(try second.load()) == ["Plan"])
    try second.save([thread("Next")])
    try second.save([thread("Last")])
    #expect(texts(try second.load()) == ["Last"])
}

@Test @MainActor func erasingHistoryKeepsWhatWasNotSent() {
    let desk = Desk()
    let model = desk.model()
    model.active = thread("Plan")
    model.enableHistory()
    model.draft = "Not sent yet"
    model.eraseHistory()
    #expect(model.threads.isEmpty && !model.saving && model.draft == "Not sent yet")
}

@Test @MainActor func erasingAutomaticHistoryEndsSharingInsteadOfPausingIt() throws {
    let desk = Desk()
    let model = desk.model()
    model.active = thread("Plan")
    model.setAutomatic(true)
    #expect(model.automatic && desk.preferences.string(forKey: "syncPreference") == "automatic")
    model.eraseHistory()
    // Paused, linked desktop chats would stay off for good.
    #expect(!model.automatic && !model.paused)
    #expect(desk.preferences.string(forKey: "syncPreference") == "off")
    let again = desk.model()
    again.load()
    #expect(!again.paused && !again.showingSetup)
}

@Test @MainActor func aPauseLeftBehindByAnErasedHistoryIsOver() {
    let desk = Desk()
    desk.preferences.set("paused", forKey: "syncPreference")
    let model = desk.model()
    model.load()
    #expect(!model.paused && !model.automatic)
}

@Test @MainActor func aPauseKeepsWhatWaitsAndSurvivesARestart() throws {
    let desk = Desk()
    var model: WorkspaceModel? = desk.model()
    model?.setAutomatic(true)
    model?.active.messages = [try #require(model?.capture(Message(author: nil, text: "Plan")))]
    model?.setAutomatic(false)
    model?.persist()
    #expect(model?.paused == true)
    model = nil
    let again = desk.model()
    again.load()
    #expect(again.paused && !again.automatic && again.recent.first?.pending.map(\.text) == ["Plan"])
}

@Test @MainActor func keepingHistoryLocalForgetsWhatWaitedToBeShared() throws {
    let desk = Desk()
    let model = desk.model()
    model.setAutomatic(true)
    model.active.messages = [model.capture(Message(author: nil, text: "Plan"))]
    model.open()
    model.active.messages = [model.capture(Message(author: nil, text: "Next"))]
    model.setAutomatic(false)
    model.stopSharing()
    #expect(!model.paused && !model.automatic && model.saving)
    #expect(desk.preferences.string(forKey: "syncPreference") == "off")
    // Turning sharing on again shares new turns only, as the setup promises.
    model.setAutomatic(true)
    #expect(model.threads.count == 2 && model.threads.allSatisfy(\.pending.isEmpty))
    let saved = try History.decode(Data(contentsOf: desk.file), key: #require(desk.stored["threads"]))
    #expect(saved.count == 2 && saved.allSatisfy(\.pending.isEmpty))
}
