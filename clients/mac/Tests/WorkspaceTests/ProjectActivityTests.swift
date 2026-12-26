import Foundation
import Testing
@testable import Workspace

@Test @MainActor func selectedProjectAlwaysGetsAReview() {
    let model = WorkspaceModel()
    model.root = "/work/pilot"
    #expect(model.needsReview)
    model.active.project = "Old brief"
    model.root = "/work/new"
    #expect(model.active.project.isEmpty)
    model.root = nil
    #expect(!model.needsReview)
}

@Test @MainActor func soloLeadSurvivesSwitchingProjectThreads() {
    let model = WorkspaceModel()
    model.root = "/work/pilot"
    model.chooseLead(.chatgpt)
    model.mode = .lead
    let original = model.active
    model.open()
    model.open(original)
    #expect(model.mode == .lead)
    #expect(model.lead == .chatgpt)
    model.openProject(ProjectSummary(root: "/work/next", count: 1))
    #expect(model.screen == .workspace)
    #expect(model.mode == .lead)
    #expect(model.lead == .chatgpt)
}

@Test @MainActor func leadReceivesTheReviewedSnapshotWithoutAnotherRead() async throws {
    let model = WorkspaceModel()
    model.root = "/private/pilot"
    model.accounts = [.chatgpt: .ready]
    model.chooseLead(.chatgpt)
    model.mode = .lead
    model.reviewedContext = try await model.prepareReview { request in
        #expect(request.action == "activity" && request.root == "/private/pilot")
        return Reply(text: "origin/main · 8 behind", repository: "test/pilot")
    }
    #expect(!model.checkedGitHub)
    model.panel = .turn
    await model.checkGitHub { request in
        #expect(request.action == "merged" && request.repository == "test/pilot")
        #expect(request.root == "/private/pilot")
        return Reply(text: "GitHub · #51 · New activity")
    }
    #expect(model.checkedGitHub)
    let snapshot = model.reviewedContext
    #expect(snapshot.contains("#51") && snapshot.contains("8 behind"))
    #expect(!snapshot.contains("/private"))
    let turn = try #require(model.beginTurn(question: "Latest merges?") { request in
        #expect(request.action == "subscription" && request.agent == .chatgpt)
        #expect(request.context == snapshot)
        return Reply(text: "#51")
    })
    await turn.value
    #expect(model.active.messages.last?.work?.mode == .lead)
    #expect(model.active.messages.last?.text == "#51")
}

@Test @MainActor func failedGitHubCheckKeepsLocalReviewAndCanRetry() async throws {
    let model = WorkspaceModel()
    model.root = "/test/pilot"
    model.panel = .review
    model.reviewedContext = try await model.prepareReview { _ in
        Reply(text: "local", repository: "test/pilot")
    }
    await model.checkGitHub { _ in throw WorkspaceFailure.github }
    #expect(model.notice == WorkspaceFailure.github.message)
    #expect(model.reviewedContext == "local" && !model.checkedGitHub && !model.locked)
    await model.checkGitHub { _ in Reply(text: "merged") }
    #expect(model.notice == nil && model.checkedGitHub)
    #expect(model.reviewedContext == "merged\n\nlocal")
    model.root = nil
    #expect(model.reviewRepository == nil && model.reviewedContext.isEmpty && !model.checkedGitHub)
}

@Test @MainActor func theProjectStaysWhileAnAnswerIsOnItsWay() async {
    let model = WorkspaceModel()
    model.root = "/work/pilot"
    model.active.project = "Ships on Friday"
    model.selected = [.claude]
    model.preview = "What is left?"
    let gate = AsyncStream<Void>.makeStream()
    let tasks = model.send(using: { _ in Connection(model: "m", key: "k", endpoint: nil) }) { _ in
        for await _ in gate.stream { break }
        return Reply(text: "Two things")
    }
    #expect(model.locked)
    model.root = "/work/next"
    #expect(model.root == "/work/pilot" && model.active.project == "Ships on Friday")
    model.root = nil
    #expect(model.root == "/work/pilot")
    gate.continuation.yield()
    for task in tasks { await task.value }
    #expect(model.active.messages.map(\.text) == ["What is left?", "Two things"] && model.root == "/work/pilot")
    model.root = "/work/next"
    #expect(model.root == "/work/next")
}

@Test @MainActor func theVaultStaysConnectedUntilItsPassphraseIsForgotten() {
    let model = WorkspaceModel()
    let binding = VaultBinding(root: "/work/pilot", vault: VaultInfo(vaultId: "v", relayUrl: "https://relay.invalid", mode: "strict"))
    model.vaultBinding = binding
    model.disconnectVault { throw WorkspaceFailure.keychain }
    #expect(model.vaultBinding == binding && model.vaultStatus.contains("still saved") && model.notice != nil)
    var forgotten = false
    model.disconnectVault { forgotten = true }
    #expect(forgotten && model.vaultBinding == nil && model.vaultStatus == "Disconnected")
}
