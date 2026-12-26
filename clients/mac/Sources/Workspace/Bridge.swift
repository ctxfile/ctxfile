import Foundation

struct Request: Encodable, Sendable {
    let action: String
    var agent: Agent?
    var key: String?
    var model: String?
    var text: String?
    var context: String?
    var endpoint: String?
    var title: String?
    var id: Int?
    var root: String?
    var path: String?
    var taskID: String?
    var projectOnly: Bool?
    var thread: CoreThread?
    var entries: [SharedEntry]?
    var eventKey: String?
    var discover: Bool?
    var operation: String?
    var scope: String?
    var fact: MemoryFact?
    var vault: VaultInfo?
    var approved: BranchReview?
    var body: String?
    var threadID: UUID?
    var sessionID: UUID?
    var cursor: String?
    var repository: String?
}

struct ProjectTask: Identifiable, Decodable, Sendable {
    let id: String
    let title: String
    let state: String
    let assignee: String
}

/// The model that wrote an answer. It can be another one than was asked for, when that one is busy.
struct AnsweringModel: Decodable, Sendable {
    let id: String
    let name: String
}

struct Reply: Decodable, Sendable {
    var text: String?
    var model: AnsweringModel?
    var accounts: [String: AccountStatus]?
    var registrations: [String: String]?
    var projects: [ProjectSummary]?
    var map: MemoryMap?
    var branch: BranchReview?
    var threads: [CoreThread]?
    var thread: CoreThread?
    var events: [SharedEvent]?
    var hints: String?
    var facts: [MemoryFact]?
    var vault: VaultInfo?
    var pushed: Int?
    var applied: Int?
    var conflicts: Int?
    var unreadable: Int?
    var tooLarge: Int?
    var tasks: [ProjectTask]?
    var error: String?
    var sessionID: UUID?
    var messages: [DesktopText]?
    var cursor: String?
    var repository: String?
}

enum Bridge {
    // Foundation shortens /private/var and /private/tmp. MCP keys use the physical path.
    static func physicalRoot(_ path: String) -> String {
        guard let pointer = realpath(path, nil) else { return path }
        defer { free(pointer) }
        return String(cString: pointer)
    }
    static func configuration(root: String, resources: URL) throws -> String {
        let server: [String: Any] = [
            "command": resources.deletingLastPathComponent().appending(path: "Helpers/node").path,
            "args": [resources.appending(path: "node_modules/ctxfile/dist/cli.js").path,
                     "--root", physicalRoot(root), "--config", resources.appending(path: "defaults.json").path]
        ]
        let json = try JSONSerialization.data(withJSONObject: ["mcpServers": ["ctxfile": server]],
                                              options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        return String(decoding: json, as: UTF8.self)
    }

    static func run(_ request: Request) async throws -> Reply {
        guard let resources = Bundle.main.resourceURL else { throw WorkspaceFailure.helper }
        let process = Process()
        process.executableURL = resources.deletingLastPathComponent().appending(path: "Helpers/node")
        process.arguments = [resources.appending(path: "bridge.cjs").path]
        process.currentDirectoryURL = resources
        process.environment = ["HOME": FileManager.default.homeDirectoryForCurrentUser.path, "PATH": "/usr/bin:/bin"]
        let input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.standardError
        let data = try JSONEncoder().encode(request)
        let task = Task.detached { () throws -> Reply in
            try Task.checkCancellation()
            try process.run()
            defer { if process.isRunning { process.terminate() } }
            try Task.checkCancellation()
            try input.fileHandleForWriting.write(contentsOf: data)
            try input.fileHandleForWriting.close()
            let response = try output.fileHandleForReading.readToEnd() ?? Data()
            process.waitUntilExit()
            try Task.checkCancellation()
            guard process.terminationStatus == 0 else { throw WorkspaceFailure.helper }
            let reply = try JSONDecoder().decode(Reply.self, from: response)
            if let code = reply.error { throw WorkspaceFailure(rawValue: code) ?? .helper }
            return reply
        }
        return try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            task.cancel()
            if process.isRunning { process.terminate() }
        }
    }
}
