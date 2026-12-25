import Foundation
import Testing
@testable import Workspace

private actor AuthClient {
    let command: String
    let status: AccountStatus
    private(set) var calls: [String] = []

    init(_ command: String, status: AccountStatus = .ready) {
        self.command = command
        self.status = status
    }

    func run(_ request: Request) throws -> Reply {
        calls.append(request.action)
        switch request.action {
        case "login":
            #expect(request.agent == .claude)
            return Reply(text: command)
        case "accounts":
            return Reply(accounts: ["claude": status, "chatgpt": .ready])
        default:
            throw WorkspaceFailure.invalid
        }
    }
}

private func executeScript(_ file: URL) throws -> Process {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/bin/bash")
    process.arguments = [file.path]
    process.standardOutput = FileHandle.nullDevice
    process.environment = ["PATH": "/usr/bin:/bin"]
    try process.run()
    return process
}

@Test @MainActor func loginRefreshesWithoutReactivatingConnections() async throws {
    let model = WorkspaceModel()
    model.accounts = [.claude: .signIn, .chatgpt: .ready]
    model.active.lead = .chatgpt
    model.draft = "Unsent"
    let client = AuthClient("/bin/sleep 0.15")
    var process: Process?
    let task = try #require(model.signIn(.claude, using: { try await client.run($0) }) { file in
        process = try executeScript(file)
        return true
    })
    await task.value
    let terminal = try #require(process)
    terminal.waitUntilExit()
    #expect(terminal.terminationStatus == 0)
    #expect(await client.calls == ["login", "accounts"])
    #expect(model.accounts[.claude] == .ready)
    #expect(model.available(.claude))
    #expect(model.active.lead == .chatgpt && model.draft == "Unsent")
    #expect(!model.locked && !model.checking)
}

@Test @MainActor func terminalExitNeverCountsAsAuthentication() async throws {
    let model = WorkspaceModel()
    let client = AuthClient("/usr/bin/false", status: .signIn)
    let task = try #require(model.signIn(.claude, using: { try await client.run($0) }) { file in
        let process = try executeScript(file)
        process.waitUntilExit()
        return true
    })
    await task.value
    #expect(await client.calls == ["login", "accounts"])
    #expect(model.accounts[.claude] == .signIn)
    #expect(!model.available(.claude))
}

@Test @MainActor func failedTerminalLaunchDoesNotWaitOrLeaveAnExecutable() async throws {
    let model = WorkspaceModel()
    let client = AuthClient("true")
    var script: URL?
    let task = try #require(model.signIn(.claude, using: { try await client.run($0) }) { file in
        script = file
        return false
    })
    await task.value
    let path = try #require(script).path
    #expect(!FileManager.default.fileExists(atPath: path))
    #expect(await client.calls == ["login"])
    #expect(model.notice == WorkspaceFailure.client.message)
    #expect(!model.locked)
}

@Test @MainActor func earlyRefreshCannotHideTheCompletedLogin() async throws {
    let model = WorkspaceModel()
    let client = AuthClient("true")
    var terminal: Process?
    let task = try #require(model.signIn(.claude, using: { try await client.run($0) }) { file in
        model.checking = true
        terminal = try executeScript(file)
        return true
    })
    defer { task.cancel() }
    while model.busy { await Task.yield() }
    let process = try #require(terminal)
    process.waitUntilExit()
    #expect(!model.locked)
    #expect(await client.calls == ["login"])
    model.accounts[.claude] = .signIn
    model.checking = false
    await task.value
    #expect(await client.calls == ["login", "accounts"])
    #expect(model.accounts[.claude] == .ready)
}

@Test @MainActor func cancellingLoginWatchDoesNotRequestAccountsOrLeaveTheAppBusy() async throws {
    let model = WorkspaceModel()
    let client = AuthClient("/bin/sleep 0.15")
    var terminal: Process?
    let task = try #require(model.signIn(.claude, using: { try await client.run($0) }) { file in
        terminal = try executeScript(file)
        return true
    })
    while model.busy { await Task.yield() }
    task.cancel()
    await task.value
    let process = try #require(terminal)
    process.waitUntilExit()
    #expect(!model.locked && !model.checking)
    #expect(await client.calls == ["login"])
    #expect(model.notice == nil)
}
