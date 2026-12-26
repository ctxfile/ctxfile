import Foundation
import Testing

@testable import Workspace

// Explicit opt-in. Uses real subscription quota, synthetic messages and a disposable MCP database.
@Test(.enabled(if: ProcessInfo.processInfo.environment["CTXFILE_LIVE_TEST"] == "1"))
@MainActor func liveContinuityWithSubscriptions() async throws {
    let manager = FileManager.default
    let home = manager.temporaryDirectory.resolvingSymlinksInPath().appending(path: UUID().uuidString)
    let root = home.appending(path: "Demo")
    try manager.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? manager.removeItem(at: home) }
    let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()
    let contents = repo.appending(path: "dist/ctxfile.app/Contents")
    let resources = contents.appending(path: "Resources")
    let helper =
        ProcessInfo.processInfo.environment["CTXFILE_TEST_HELPER"] ?? resources.appending(path: "bridge.cjs").path
    let realHome = manager.homeDirectoryForCurrentUser.path
    @Sendable func execute(_ args: [String], data: Data, provider: Bool) throws -> Data {
        let process = Process()
        process.executableURL = contents.appending(path: "Helpers/node")
        process.arguments = args
        process.environment = ["HOME": provider ? realHome : home.path, "PATH": "/usr/bin:/bin"]
        process.currentDirectoryURL = home
        let input = Pipe()
        let output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        try process.run()
        try input.fileHandleForWriting.write(contentsOf: data)
        try input.fileHandleForWriting.close()
        let response = try output.fileHandleForReading.readToEnd() ?? Data()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw WorkspaceFailure.helper }
        return response
    }
    let run: ClientRun = { request in
        let provider = ["accounts", "subscription"].contains(request.action)
        let data = try execute([helper], data: JSONEncoder().encode(request), provider: provider)
        let result = try JSONDecoder().decode(Reply.self, from: data)
        print("Live", request.action, request.agent?.name ?? "", result.error ?? "OK")
        if let error = result.error { throw WorkspaceFailure(rawValue: error) ?? .helper }
        return result
    }
    let model = WorkspaceModel()
    model.automatic = true
    model.root = Bridge.physicalRoot(root.path)
    await model.refreshAccounts(using: run)
    for agent in [Agent.chatgpt, .claude, .gemini] { try #require(model.accounts[agent] == .ready) }
    func ask(_ agent: Agent, _ text: String) async throws -> Message {
        model.chooseLead(agent)
        model.mode = .lead
        model.draft = text
        model.reviewedContext = try await model.prepareReview(using: run)
        model.panel = .turn
        let work = try #require(model.beginTurn(question: text, using: run))
        await work.value
        try #require(model.failures.isEmpty && model.syncErrors.isEmpty)
        let answer = try #require(model.active.messages.last)
        try #require(answer.author == agent && answer.queued != true)
        return answer
    }
    let first = try await ask(.chatgpt, "Our synthetic project is named Cedar. Reply with just its name.")
    try #require(first.text.contains("Cedar"))
    let thread = try #require(model.active.mirror)
    _ = try execute(
        [
            repo.appending(path: "scripts/live-mcp.mjs").path, resources.path, Bridge.physicalRoot(root.path),
            thread.title,
        ],
        data: Data(), provider: false)
    let final = try await ask(
        .claude, "@Gemini confirm the project name and checkpoint number. Both of you reply with those two values.")
    let specialist = try #require(final.contributions?.first?.answer)
    #expect(specialist.contains("Cedar") && specialist.contains("427"))
    #expect(final.text.contains("Cedar") && final.text.contains("427"))
    #expect(model.active.mirror == thread)
    let reopened = WorkspaceModel()
    reopened.automatic = true
    reopened.root = Bridge.physicalRoot(root.path)
    await reopened.refreshShared(using: run)
    #expect(reopened.active.mirror == thread)
    #expect(reopened.active.messages.count == 5)
    #expect(reopened.active.messages.last?.text == final.text)
}
