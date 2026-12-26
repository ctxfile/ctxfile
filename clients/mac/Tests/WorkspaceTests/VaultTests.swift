import Foundation
import Testing

@testable import Workspace

private let vault = VaultInfo(vaultId: "v", relayUrl: "https://relay.invalid", mode: "strict")
private let binding = VaultBinding(root: "/project", vault: vault)

/// A copy of the app with automatic memory on and the project open.
@MainActor private func sharing(_ desk: Desk) -> WorkspaceModel {
    let model = desk.model()
    model.setAutomatic(true)
    model.root = "/project"
    return model
}

@Test @MainActor func unlockingAVaultKeepsItForNextTime() async throws {
    let desk = Desk()
    let model = sharing(desk)
    await model.syncVault(connect: binding, passphrase: "words") { request in
        #expect(request.key == "words" && request.root == "/project")
        return Reply(pushed: 2, applied: 1)
    }
    #expect(model.vaultBinding == binding && desk.stored["vault-sync"] == Data("words".utf8))
    #expect(model.vaultStatus.hasPrefix("Received 1 · Sent 2"))
    let next: ClientRun = { request in
        #expect(request.key == "words")
        return Reply(pushed: 0, applied: 0)
    }
    await model.syncVault(using: next)
    #expect(model.vaultStatus.hasPrefix("Received 0 · Sent 0"))
}

@Test @MainActor func whatAVaultCouldNotTakeOrGiveIsSaid() async {
    let model = sharing(Desk())
    await model.syncVault(connect: binding, passphrase: "words") { _ in Reply(pushed: 2, applied: 1, unreadable: 1, tooLarge: 2) }
    #expect(model.vaultStatus.contains("2 too large to share") && model.vaultStatus.contains("1 unreadable"))
    await model.syncVault { _ in Reply(pushed: 0, applied: 0) }
    #expect(!model.vaultStatus.contains("too large") && !model.vaultStatus.contains("unreadable"))
}

@Test @MainActor func aFinishedTransferIsReportedEvenIfTheUnlockCannotBeSaved() async {
    let desk = Desk()
    let model = sharing(desk)
    await model.syncVault(connect: binding, passphrase: "words") { _ in
        await MainActor.run { desk.refuse() }
        return Reply(pushed: 2, applied: 1)
    }
    #expect(model.vaultStatus.contains("Received 1 · Sent 2") && !model.vaultStatus.contains("Couldn’t sync"))
    #expect(model.vaultStatus.contains("Allow Keychain access"))
    #expect(model.vaultBinding == nil && desk.stored["vault-sync"] == nil)
    #expect(desk.preferences.data(forKey: "vaultBinding") == nil)
}

@Test @MainActor func erasingHistoryDuringAVaultCheckForgetsTheUnlock() async {
    let desk = Desk()
    let model = sharing(desk)
    await model.syncVault(connect: binding, passphrase: "words") { _ in Reply(pushed: 0, applied: 0) }
    await model.syncVault { _ in
        await MainActor.run { model.eraseHistory() }
        return Reply(pushed: 3, applied: 4)
    }
    #expect(model.vaultBinding == nil && desk.stored["vault-sync"] == nil)
    #expect(desk.preferences.data(forKey: "vaultBinding") == nil)
    #expect(model.vaultStatus == "Disconnected" && !model.checkingVault && model.vaultChecked == nil)
}

@Test @MainActor func erasingHistorySaysWhenTheUnlockIsStillSaved() async {
    let desk = Desk()
    let model = sharing(desk)
    await model.syncVault(connect: binding, passphrase: "words") { _ in Reply(pushed: 0, applied: 0) }
    desk.refuse()
    model.eraseHistory()
    #expect(model.notice?.contains("vault passphrase is still saved") == true)
    #expect(model.vaultBinding == binding)
    desk.refuse(false)
    model.disconnectVault()
    #expect(model.vaultBinding == nil && desk.stored["vault-sync"] == nil)
}

@Test @MainActor func disconnectingDuringTheFirstUnlockSavesNothing() async {
    let desk = Desk()
    let model = sharing(desk)
    await model.syncVault(connect: binding, passphrase: "words") { _ in
        await MainActor.run { model.disconnectVault() }
        return Reply(pushed: 3, applied: 4)
    }
    #expect(model.automatic && model.vaultBinding == nil && desk.stored["vault-sync"] == nil)
    #expect(model.vaultStatus == "Disconnected")
    // A new unlock works right away.
    await model.syncVault(connect: binding, passphrase: "words") { _ in Reply(pushed: 0, applied: 0) }
    #expect(model.vaultBinding == binding)
}

@Test @MainActor func removingAMessagePromisesOnlyWhatTheVaultCovers() {
    let model = WorkspaceModel()
    model.root = "/project"
    #expect(!model.removalNote.contains("vault"))
    model.vaultBinding = binding
    #expect(model.removalNote.contains("sync to the connected vault"))
    model.root = "/other"
    #expect(!model.removalNote.contains("sync to the connected vault"))
    #expect(model.removalNote.contains("earlier exports keep their copies"))
}

@Test func aDeletedSecretIsForgottenOnlyOnceItIsGone() throws {
    let memory = KeyMemory()
    let changed = Date(timeIntervalSince1970: 1)
    memory.keep("claude", Data("old".utf8), changed: changed)
    #expect(throws: WorkspaceFailure.keychain) { try memory.remove("claude") { throw WorkspaceFailure.keychain } }
    #expect(memory.read("claude", changed: changed) { nil } == Data("old".utf8))
    try memory.remove("claude") {}
    #expect(memory.read("claude", changed: changed) { nil } == nil)
}
