import Foundation
import Testing

@testable import Workspace

private let remote = CoreThread(id: 22, title: "Pilot")
private func checkpoint(_ value: String) -> SharedEvent {
    SharedEvent(key: "mcp:1", id: 1, revision: 1, speaker: "Claude", text: value)
}

@Test @MainActor func unifiedDiscoveryEditsAndDeletion() async throws {
    let model = WorkspaceModel()
    model.automatic = true
    model.root = "/project"
    await model.exchange(id: model.active.id) { request in
        #expect(request.discover == true)
        return Reply(thread: remote, events: [checkpoint("first")], hints: "Blue")
    }
    #expect(model.active.mirror == remote)
    let message = try #require(model.active.messages.first)
    #expect(message.author == .claude)
    let review = try await model.prepareReview { request in
        if request.action == "activity" { return Reply(text: "Git status") }
        #expect(request.thread == remote)
        #expect(request.entries?.isEmpty == true)
        return Reply(thread: remote, events: [checkpoint("updated")], hints: "Green")
    }
    #expect(review.contains("Green") && review.contains("Git status") && review.contains("updated"))
    #expect(model.active.messages.map(\.id) == [message.id])
    await model.exchange(id: model.active.id) { _ in Reply(thread: remote, events: []) }
    #expect(model.active.messages.isEmpty)
}

@Test @MainActor func unifiedRetrySurvivesRestartWithoutUploadingOldHistory() async throws {
    let model = WorkspaceModel()
    model.active.messages = [Message(author: nil, text: "previous")]
    model.automatic = true
    let message = model.capture(Message(author: .chatgpt, text: "new"))
    model.active.messages.append(message)
    await model.exchange(id: model.active.id) { _ in throw WorkspaceFailure.offline }
    #expect(model.syncErrors.contains(model.active.id))
    model.active = try JSONDecoder().decode(Conversation.self, from: JSONEncoder().encode(model.active))
    await model.exchange(id: model.active.id) { request in
        #expect(request.entries?.map(\.id) == [message.id])
        return Reply(
            thread: remote,
            events: [
                SharedEvent(
                    key: message.id.uuidString, id: 2, revision: 1, speaker: "ChatGPT", text: "new",
                    localID: message.id.uuidString.lowercased())
            ])
    }
    #expect(model.active.messages.count == 2)
    #expect(model.active.messages.last?.queued != true)
    #expect(model.syncErrors.isEmpty)
    model.root = "/other"
    #expect(model.active.messages.isEmpty && model.active.mirror == nil)
    #expect(model.recent.first?.mirror == remote)
}

@Test @MainActor func unifiedPrivateAndPausedNeverExchange() async {
    let model = WorkspaceModel()
    model.active = Conversation(root: "/project")
    await model.exchange(id: model.active.id) { _ in
        Issue.record("disabled")
        return Reply()
    }
    model.automatic = true
    model.open(Conversation(temporary: true))
    model.active.messages.append(model.capture(Message(author: nil, text: "private")))
    #expect(model.active.messages.first?.queued != true)
    #expect(!model.savedThreads.contains { $0.id == model.active.id })
    await model.exchange(id: model.active.id) { _ in
        Issue.record("private")
        return Reply()
    }
}

@Test @MainActor func unifiedInactiveLinkedDesktopIsIncluded() async {
    let model = WorkspaceModel()
    model.automatic = true
    let link = DesktopSession(id: UUID(), agent: .claude)
    let other = Conversation(root: "/project", desktop: [link])
    model.recent = [other]
    await model.syncDesktop { request in
        #expect(request.threadID == other.id)
        return Reply(messages: [DesktopText(role: .assistant, text: "done")], cursor: "2")
    }
    #expect(model.active.messages.isEmpty)
    #expect(model.recent.first?.desktop?.first?.cursor == "2")
    #expect(model.recent.first?.messages.first?.queued == true)
}

@Test @MainActor func unifiedPauseSuspendsPreviouslyLinkedBackgroundReads() async {
    let model = WorkspaceModel()
    model.active = Conversation(root: "/project", desktop: [DesktopSession(id: UUID(), agent: .claude)], mirror: remote)
    await model.refreshShared { _ in
        Issue.record("Paused thread should not poll or share")
        return Reply()
    }
    #expect(model.syncIssues.isEmpty)
}

@Test @MainActor func unifiedOfflineReviewExcludesUnverifiableMCPText() async throws {
    let model = WorkspaceModel()
    model.automatic = true
    model.active.messages = [
        Message(author: nil, text: "unverified", source: "MCP", sharedKey: "mcp:2"),
        Message(author: nil, text: "Local draft"),
    ]
    model.active.mirror = remote
    let reference = try await model.prepareReview { _ in throw WorkspaceFailure.sync }
    #expect(!reference.contains("unverified"))
    #expect(reference.contains("Local draft"))
    #expect(model.syncErrors.contains(model.active.id))
}
