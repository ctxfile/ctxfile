import AppKit
import Foundation
import Testing

@testable import Workspace

@Test @MainActor func returningToTheOpenThreadKeepsTheDraft() {
    let model = WorkspaceModel()
    model.active.messages = [Message(author: nil, text: "Plan")]
    model.draft = "Not sent yet"
    model.screen = .voice
    model.visit(model.active)
    #expect(model.draft == "Not sent yet" && model.next == nil)
    #expect(model.screen == .workspace)
}

@Test @MainActor func anotherThreadOpensOnlyOnceTheDraftMayGo() throws {
    let model = WorkspaceModel()
    let other = Conversation(messages: [Message(author: nil, text: "Elsewhere")])
    model.active.messages = [Message(author: nil, text: "Plan")]
    let first = model.active.id
    model.recent = [other]
    model.draft = "Not sent yet"
    model.visit(other)
    #expect(model.draft == "Not sent yet" && model.active.id == first)
    #expect(model.next?.id == other.id)
    model.discardDraft(for: try #require(model.next))
    #expect(model.draft.isEmpty && model.active.id == other.id && model.next == nil)
    // Nothing to ask about without a draft.
    model.visit(try #require(model.conversation(first)))
    #expect(model.active.id == first && model.next == nil)
}

@Test @MainActor func anAnswerThatArrivesWhileAskingAboutTheDraftStays() throws {
    let model = WorkspaceModel()
    let other = Conversation(messages: [Message(author: nil, text: "Plan")])
    model.recent = [other]
    model.draft = "Not sent yet"
    model.visit(other)
    model.record(FinishedJob(id: "1", thread: other.id, lead: .grok, task: "Name it", state: .done, replies: [.init(agent: .grok, text: "Beacon")]))
    model.discardDraft(for: try #require(model.next))
    #expect(model.active.messages.map(\.text) == ["Plan", "Name it", "Beacon"])
}

@Test @MainActor func nothingOpensWhileAnAnswerIsOnItsWay() {
    let model = WorkspaceModel()
    let other = Conversation(messages: [Message(author: nil, text: "Elsewhere")])
    model.draft = "Not sent yet"
    model.running = [.claude]
    model.visit(other)
    #expect(model.next == nil && model.draft == "Not sent yet")
}

@Test @MainActor func deletingThreadsKeepsWhatWasNotSent() {
    let model = WorkspaceModel()
    model.active = Conversation(messages: [Message(author: nil, text: "Plan")], temporary: true)
    model.draft = "Not sent yet"
    model.remove(model.active.id)
    #expect(model.active.messages.isEmpty && model.draft == "Not sent yet")
    // It was written for a private chat.
    #expect(model.active.temporary == true)
    model.draft = ""
    model.remove(model.active.id)
    #expect(model.active.temporary != true)
}

@Test @MainActor func unfollowingAThreadKeepsTheDraft() {
    let model = WorkspaceModel()
    let thread = CoreThread(id: 7, title: "Plan")
    model.automatic = true
    model.active = Conversation(messages: [Message(author: nil, text: "Hi")], root: "/project", links: ProjectLinks(thread: thread), mirror: thread)
    model.draft = "Not sent yet"
    model.follow(ProjectLinks(memory: true))
    #expect(model.active.mirror == nil && model.draft == "Not sent yet")
}

/// Answers "sanitize" like the helper, after the person typed on.
@MainActor private func typing(_ text: String, in model: WorkspaceModel) -> ClientRun {
    { request in
        if request.action == "sanitize" { await MainActor.run { model.draft = text } }
        return Reply(text: request.text)
    }
}

@Test @MainActor func whatIsTypedDuringTheReviewIsNotSentAndNotLost() async throws {
    let model = WorkspaceModel()
    model.mode = .api
    model.selected = [.claude]
    model.draft = " Question "
    await model.prepare(using: typing(" Question and more", in: model))?.value
    #expect(model.preview == "Question")
    let run: ClientRun = { _ in Reply(text: "Answer") }
    for task in model.send(using: { _ in Connection(model: "sample", key: "sample") }, run: run) { await task.value }
    #expect(model.active.messages.map(\.text) == ["Question", "Answer"])
    #expect(model.draft == " Question and more")

    // Unchanged, it has been sent, even though the helper trimmed and redacted it.
    model.draft = " Next "
    await model.prepare(using: { request in Reply(text: request.text.map { $0 + " [REDACTED:api-key]" }) })?.value
    for task in model.send(using: { _ in Connection(model: "sample", key: "sample") }, run: run) { await task.value }
    #expect(model.draft.isEmpty)
}

@Test @MainActor func whatIsTypedDuringASubscriptionReviewIsNotLost() async throws {
    let model = WorkspaceModel()
    model.accounts = [.claude: .ready]
    model.active.lead = .claude
    model.draft = "Question"
    await model.prepare(using: typing("Question and more", in: model))?.value
    let turn = try #require(model.beginTurn(question: model.preview) { _ in Reply(text: "Answer") })
    await turn.value
    #expect(model.draft == "Question and more")
}

@Test @MainActor func savingADraftOrCopyingAHandoffKeepsLaterEdits() async throws {
    let model = WorkspaceModel()
    model.draft = "Note"
    await model.acceptText(model.draft, using: typing("Note and more", in: model))
    #expect(model.active.messages.map(\.text) == ["Note"] && model.draft == "Note and more")
    await model.acceptText(model.draft) { Reply(text: $0.text) }
    #expect(model.draft.isEmpty)

    let pasteboard = NSPasteboard.withUniqueName()
    defer { pasteboard.releaseGlobally() }
    model.draft = "Next"
    await model.prepare(.claude, using: typing("Next and more", in: model))?.value
    model.finishHandoff(.claude, to: pasteboard)
    #expect(pasteboard.string(forType: .string)?.hasSuffix("Next request:\nNext") == true)
    #expect(model.active.messages.last?.text == "Next" && model.draft == "Next and more")
}
