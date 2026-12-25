import Foundation
import Testing
@testable import Workspace

@Test func providersHaveDistinctSecureSites() {
    #expect(Agent.web.count == 5)
    #expect(Set(Agent.web.map(\.site)).count == 5)
    for agent in Agent.web {
        #expect(agent.site.scheme == "https")
        #expect(!agent.defaultModel.isEmpty)
    }
}

@Test func handoffContainsOnlyThisThreadInOrder() {
    var thread = Conversation()
    thread.project = "Project plan"
    thread.messages = [Message(author: nil, text: "Fix checkout"), Message(author: .muse, text: "Reuse the key")]
    let handoff = thread.handoff(prompt: "What next?")
    #expect(handoff.contains("Project plan"))
    #expect(handoff.contains("Muse"))
    #expect(handoff.hasSuffix("What next?"))
    #expect(!Conversation().handoff(prompt: "Another task").contains("checkout"))
    #expect(thread.title == "Fix checkout")
}

@Test func longHistoryKeepsLatestAnswersWithinRequestBudget() {
    var thread = Conversation()
    thread.messages = [Message(author: .gemini, text: String(repeating: "a", count: 100000)),
                       Message(author: .claude, text: "Latest decision")]
    #expect(thread.context.contains("Latest decision"))
    #expect(thread.context.utf16.count <= 64000)
    #expect(thread.context.contains("omitted"))
}

@Test func encryptedHistoryRoundTrip() throws {
    var thread = Conversation()
    thread.messages.append(Message(author: .grok, text: "private decision"))
    let key = Data(repeating: 2, count: 32)
    let encrypted = try History.encode([thread], key: key)
    #expect(encrypted.range(of: Data("private decision".utf8)) == nil)
    #expect(try History.decode(encrypted, key: key).first?.messages.first?.text == "private decision")
    #expect(throws: (any Error).self) { try History.decode(encrypted, key: Data(repeating: 9, count: 32)) }
}

@Test func webNavigationRefusesInsecureLinksAndLookalikeDomains() throws {
    #expect(Agent.chatgpt.permits(try #require(URL(string: "https://chatgpt.com/c/1"))))
    #expect(!Agent.chatgpt.permits(try #require(URL(string: "https://chatgpt.com.example.org"))))
    #expect(!Agent.chatgpt.permits(try #require(URL(string: "http://chatgpt.com"))))
    #expect(!Agent.chatgpt.permits(try #require(URL(string: "file:///tmp/demo"))))
}

@Test @MainActor func projectSelectionStaysWithItsThread() {
    let model = WorkspaceModel()
    model.root = "/sample/work"
    model.active.messages = [Message(author: .grok, text: "Review")]
    let first = model.active
    model.open()
    #expect(model.root == nil)
    #expect(model.active.context.isEmpty)
    model.open(first)
    #expect(model.root == "/sample/work")
    #expect(!model.active.context.contains("/sample/work"))
}

@Test func configurationPreservesLiteralPathsAndContainsNoKeys() throws {
    let root = "/tmp/My Project \"one\""
    let resources = URL(fileURLWithPath: "/Applications/ctxfile.app/Contents/Resources")
    let text = try Bridge.configuration(root: root, resources: resources)
    struct Configuration: Decodable {
        struct Server: Decodable { let command: String; let args: [String] }
        let mcpServers: [String: Server]
    }
    let server = try #require(JSONDecoder().decode(Configuration.self, from: Data(text.utf8)).mcpServers["ctxfile"])
    #expect(server.command == "/Applications/ctxfile.app/Contents/Helpers/node")
    #expect(server.args == [resources.path + "/node_modules/ctxfile/dist/cli.js", "--root", root, "--config", resources.path + "/defaults.json"])
    #expect(!text.contains("env"))
}

@Test func dashboardNeverNavigatesOffItsOwnLoopbackPort() throws {
    let url = try #require(URL(string: "http://127.0.0.1:4747/#token=example"))
    #expect(LocalDashboard.permits(url, port: 4747))
    #expect(!LocalDashboard.permits(url, port: 4748))
    #expect(!LocalDashboard.permits(try #require(URL(string: "http://127.0.0.1.example.org:4747/")), port: 4747))
}

@Test @MainActor func sharedContextPreservesUnsentDraftAndLabelsOrigin() {
    let model = WorkspaceModel()
    model.draft = "Check it"
    model.addContext("Earlier decision")
    #expect(model.active.context == "Shared context:\nEarlier decision")
    #expect(model.draft == "Check it")
    #expect(model.screen == .workspace)
}

@Test @MainActor func connectionChangesCannotReuseAKeyOnADifferentEndpoint() throws {
    let previous = Connection(model: "local", key: "test-key", endpoint: "https://a.example/v1")
    let same = try Connection.validated(agent: .custom, model: "next", key: "", endpoint: previous.endpoint, previous: previous)
    #expect(same.key == "test-key")
    let next = try Connection.validated(agent: .custom, model: "next", key: "", endpoint: "https://b.example", previous: previous)
    #expect(next.key.isEmpty)
    for bad in ["http://remote.example", "https://key@remote.example", "https://remote.example?token=value"] {
        #expect(throws: WorkspaceFailure.invalid) {
            try Connection.validated(agent: .custom, model: "test", key: "", endpoint: bad, previous: nil)
        }
    }
    #expect(throws: WorkspaceFailure.invalid) {
        try Connection.validated(agent: .claude, model: "test", key: "", endpoint: nil, previous: nil)
    }
}

@Test @MainActor func twoModelsReceiveSameContextAndIndependentReplies() async {
    let model = WorkspaceModel()
    model.active.messages = [Message(author: .gemini, text: "Original decision")]
    model.selected = [.chatgpt, .muse]
    model.preview = "Review this"
    model.draft = model.preview
    let tasks = model.send(using: { agent in
        Connection(model: "sample", key: agent.rawValue)
    }, run: { request in
        #expect(request.key == request.agent?.rawValue)
        #expect(request.context == "Gemini:\nOriginal decision")
        #expect(request.text == "Review this")
        return Reply(text: request.agent?.name)
    })
    #expect(model.locked)
    model.open()
    for task in tasks { await task.value }
    #expect(!model.locked)
    #expect(model.draft.isEmpty)
    #expect(model.active.messages.count == 4)
    #expect(model.active.messages[1].text == "Review this")
    #expect(Set(model.active.messages.suffix(2).map(\.text)) == ["Muse", "ChatGPT"])
    #expect(model.failures.isEmpty)
}

@Test @MainActor func providerFailuresDoNotLoseOtherAnswersOrLeakDetails() async {
    let model = WorkspaceModel()
    model.selected = [.gemini, .grok]
    model.preview = "Check"
    let tasks = model.send(using: { _ in Connection(model: "sample", key: "sample") }, run: { request in
        if request.agent == .grok { throw WorkspaceFailure.credential }
        return Reply(text: "Answer")
    })
    for task in tasks { await task.value }
    #expect(model.failures[.grok] == WorkspaceFailure.credential.message)
    #expect(model.active.messages.last?.text == "Answer")
    model.remove(model.active.id)
    #expect(model.threads.isEmpty)
    #expect(model.failures.isEmpty)
}

@Test @MainActor func stopCancelsOutstandingWork() async {
    let model = WorkspaceModel()
    model.selected = [.claude]
    model.preview = "Test cancellation"
    let tasks = model.send(using: { _ in Connection(model: "sample", key: "sample") }, run: { _ in
        try await Task.sleep(for: .seconds(5))
        return Reply(text: "Late response")
    })
    model.stop()
    for task in tasks { await task.value }
    #expect(!model.locked)
    #expect(model.active.messages.count == 1)
    #expect(model.failures[.claude] == WorkspaceFailure.cancelled.message)
}
