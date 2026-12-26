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

/// The helper's side of an exchange: what it already has, followed by what was just sent.
private func shared(_ known: [SharedEvent], _ request: Request) -> Reply {
    let sent = (request.entries ?? []).map { entry in
        let id = entry.id.uuidString.lowercased()
        return SharedEvent(key: id, id: 9, revision: 1, speaker: entry.speaker, text: entry.text, localID: id)
    }
    return Reply(thread: remote, events: known + sent)
}

@Test @MainActor func aMessageThatIsTooLongIsSharedShortenedAndHoldsNothingUp() async throws {
    let model = WorkspaceModel()
    model.automatic = true
    let long = String(repeating: "🧭", count: 60_000)
    // The empty one is no longer possible, but older versions may have queued it.
    model.active.messages = [Message(author: .claude, text: long, desktopID: UUID()), Message(author: nil, text: ""), Message(author: nil, text: "Next")].map(model.capture)
    let run: ClientRun = { request in
        // What the helper accepts.
        guard request.entries?.allSatisfy({ (1...100_000).contains($0.text.utf16.count) }) == true else { throw WorkspaceFailure.invalid }
        return shared([], request)
    }
    await model.exchange(id: model.active.id, using: run)
    #expect(model.syncErrors.isEmpty && model.active.pending.isEmpty)
    let first = try #require(model.active.messages.first)
    // Nothing is lost on this Mac.
    #expect(first.text == long && first.sharedKey != nil)
    #expect(first.sharedText?.hasPrefix("🧭🧭") == true && first.sharedText?.hasSuffix("The whole message is in ctxfile on the Mac it came from.]") == true)
    #expect(model.active.messages.last?.sharedText == nil && model.active.messages.last?.sharedKey != nil)

    let copy = try JSONDecoder().decode(Conversation.self, from: JSONEncoder().encode(model.active))
    #expect(copy.messages.first?.sharedText == first.sharedText)
    // Removing it names the copy the others have.
    await model.forgetMessage(first) { request in
        #expect(request.text == first.sharedText && request.eventKey == first.sharedKey)
        return Reply(thread: remote, events: [])
    }
    #expect(model.active.messages.map(\.text) == [""])
}

@Test @MainActor func messagesFollowTheOrderOfTheSharedThread() async throws {
    let model = WorkspaceModel()
    model.automatic = true
    var first = Message(author: nil, text: "A", sharedKey: "mcp:1")
    first.pinned = true
    let before = Message(author: nil, text: "Before sharing"), aside = Message(author: .grok, text: "Aside")
    let next = model.capture(Message(author: nil, text: "C"))
    model.active.messages = [before, first, aside, next]
    model.active.mirror = remote
    let known = [checkpoint("A"), SharedEvent(key: "mcp:2", id: 2, revision: 1, speaker: "Claude", text: "B")]
    await model.exchange(id: model.active.id) { shared(known, $0) }
    #expect(model.active.messages.map(\.text) == ["Before sharing", "A", "Aside", "B", "C"])
    #expect(model.active.messages.map(\.id)[0...2] == [before.id, first.id, aside.id])
    #expect(model.active.messages.last?.id == next.id && model.active.messages[1].pinned == true)
}

@Test func whatIsStillWaitingComesAfterWhatOthersWrote() {
    var thread = Conversation()
    let question = Message(author: nil, text: "C", queued: true), remark = Message(author: .grok, text: "Remark")
    thread.messages = [Message(author: .claude, text: "A", sharedKey: "mcp:1"), question, remark]
    let events = [checkpoint("A"), SharedEvent(key: "mcp:2", id: 2, revision: 1, speaker: "Claude", text: "B")]
    var changed = thread.reconcile(events, sent: [])
    #expect(changed && thread.messages.map(\.text) == ["A", "B", "C", "Remark"])
    changed = thread.reconcile(events, sent: [])
    #expect(!changed)
    // The same record listed twice is still one message.
    changed = thread.reconcile(events + [checkpoint("A")], sent: [])
    #expect(!changed)
    #expect(thread.messages.count == 4)
}

@Test @MainActor func aMessageSentBeforeSharingEndedIsRecognizedLater() async {
    let model = WorkspaceModel()
    model.automatic = true
    var message = model.capture(Message(author: nil, text: "Plan"))
    model.active.mirror = remote
    message.queued = nil
    model.active.messages = [message]
    let id = message.id.uuidString.lowercased()
    await model.exchange(id: model.active.id) { _ in
        Reply(thread: remote, events: [SharedEvent(key: id, id: 2, revision: 1, speaker: "You", text: "Plan", localID: id)])
    }
    #expect(model.active.messages.map(\.id) == [message.id] && model.active.messages.first?.sharedKey == id)
}

@Test @MainActor func openingAThreadFollowedDuringAPauseReallySwitchesToIt() {
    let model = WorkspaceModel()
    let other = CoreThread(id: 23, title: "Other")
    model.paused = true
    model.active = Conversation(messages: [Message(author: nil, text: "Plan")], root: "/project", mirror: remote)
    model.follow(ProjectLinks(thread: other))
    let first = model.active.id
    model.paused = false
    model.automatic = true
    model.draft = "Not sent yet"
    model.follow(ProjectLinks(thread: other))
    #expect(model.active.id != first && model.active.mirror == other && model.active.root == "/project")
    #expect(model.draft == "Not sent yet" && model.conversation(first)?.mirror == remote)
    // Already there, whether or not the first exchange has happened.
    let second = model.active.id
    model.follow(ProjectLinks(thread: other))
    model.active.mirror = nil
    model.follow(ProjectLinks(thread: other))
    #expect(model.active.id == second)
}
