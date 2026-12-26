import Foundation
import Testing

@testable import Workspace

/// Collects what reached a provider.
private actor Sent {
    var requests: [Request] = []
    func answer(_ request: Request) -> Reply {
        requests.append(request)
        return Reply(text: "Answer")
    }
}

@Test @MainActor func nothingGoesToAnAddressThatWasNotReviewed() async throws {
    let desk = Desk(), sent = Sent()
    let model = desk.model(), other = desk.model()
    model.update(.custom, model: "local", key: "", endpoint: "http://127.0.0.1:11434/v1")
    model.update(.gemini, model: "gemini-test", key: "k")
    other.loadAPI()
    #expect(other.customEndpoint == "http://127.0.0.1:11434/v1")
    // The review here still shows the address on this Mac.
    model.update(.custom, model: "local", key: "k", endpoint: "https://models.example.com/v1")
    other.selected = [.custom, .gemini]
    other.preview = "Question"
    other.draft = "Question"
    let run: ClientRun = { await sent.answer($0) }
    #expect(other.send(using: other.connection(for:), run: run).isEmpty)
    #expect(await sent.requests.isEmpty)
    #expect(other.draft == "Question" && other.active.messages.isEmpty && !other.locked && other.panel == nil)
    #expect(other.notice == WorkspaceFailure.connection.message)
    // The next review shows the new address, and what it shows may be sent.
    #expect(other.customEndpoint == "https://models.example.com/v1")
    for task in other.send(using: other.connection(for:), run: run) { await task.value }
    #expect(Set(await sent.requests.map(\.endpoint)) == ["https://models.example.com/v1", nil])
    #expect(other.active.messages.count == 3 && other.failures.isEmpty)
}

@Test @MainActor func aChangedModelIsReviewedAgainBeforeATurn() async throws {
    let desk = Desk()
    let model = desk.model(), other = desk.model()
    model.update(.gemini, model: "gemini-small", key: "k")
    other.loadAPI()
    other.useAPI = [.gemini]
    other.chooseLead(.gemini)
    other.mode = .direct
    other.draft = "Question"
    model.update(.gemini, model: "gemini-large", key: "k")
    let refused = other.beginTurn(question: "Question") { _ in throw WorkspaceFailure.invalid }
    #expect(refused == nil && other.notice == WorkspaceFailure.connection.message)
    #expect(other.draft == "Question" && other.connected[.gemini] == "gemini-large")
    let turn = try #require(
        other.beginTurn(question: "Question") { request in
            #expect(request.model == "gemini-large")
            return Reply(text: "Answer")
        })
    await turn.value
    #expect(other.active.messages.last?.work?.model == "gemini-large")
}

@Test @MainActor func aPauseIsNotReportedAsAFailedSave() async {
    let model = WorkspaceModel()
    model.root = "/project"
    model.active.links = ProjectLinks(thread: CoreThread(id: 4, title: "Plan"))
    model.shareReplies = true
    let answer = Message(author: .gemini, text: "Answer")
    await model.saveTurn(question: "Question", answer: answer) { _ in throw WorkspaceFailure(rawValue: "paused") ?? .helper }
    #expect(!model.shareReplies && model.notice == WorkspaceFailure.paused.message)
}

@Test @MainActor func aKeyThatCannotBeReadOnlyFailsItsOwnAgent() async {
    let sent = Sent()
    let model = WorkspaceModel()
    model.selected = [.gemini, .grok]
    model.preview = "Question"
    let tasks = model.send(
        using: { agent in
            if agent == .grok { throw WorkspaceFailure.keychain }
            return Connection(model: "sample", key: "k")
        }, run: { await sent.answer($0) })
    for task in tasks { await task.value }
    #expect(model.failures == [.grok: WorkspaceFailure.keychain.message])
    #expect(model.active.messages.map(\.text) == ["Question", "Answer"])
}

@Test @MainActor func theAnswerNamesTheModelThatWroteIt() async throws {
    let model = WorkspaceModel()
    model.accounts = [.chatgpt: .ready, .claude: .ready]
    model.chooseLead(.chatgpt)
    model.modelIDs = [.chatgpt: "gpt-next"]
    let decoded = try JSONDecoder().decode(
        Reply.self, from: Data(#"{"text":"Answer","model":{"id":"gpt-old","name":"GPT Old"}}"#.utf8))
    let turn = try #require(model.beginTurn(question: "Question") { _ in decoded })
    await turn.value
    #expect(model.active.messages.last?.work?.model == "gpt-old")

    // With a team it is the model behind the final answer, not one that only planned or advised.
    model.mode = .lead
    model.toggleHelper(.claude)
    let team = try #require(
        model.beginTurn(question: "Compare") { request in
            if request.agent == .claude { return Reply(text: "Advice", model: AnsweringModel(id: "claude-other", name: "")) }
            if request.context?.contains("Specialist reports") == true { return decoded }
            return Reply(
                text: #"{"assignments":[{"agent":"claude","task":"Check"}]}"#, model: AnsweringModel(id: "gpt-next", name: ""))
        })
    await team.value
    let answer = try #require(model.active.messages.last)
    #expect(answer.contributions?.count == 1 && answer.work?.model == "gpt-old")

    // Not every client says so. Then it is the one that was asked for.
    let silent = try #require(model.beginTurn(question: "Again") { _ in Reply(text: #"{"answer":"Yes"}"#) })
    await silent.value
    #expect(model.active.messages.last?.work?.model == "gpt-next")
}
