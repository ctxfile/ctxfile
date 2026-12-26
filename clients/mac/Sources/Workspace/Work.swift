import Foundation

// IDs link a normalized result to its exact request without duplicating the conversation.
struct WorkRecord: Codable, Sendable {
    var version = 1
    let thread: UUID
    let request: UUID
    let agent: Agent
    let model: String?
    let mode: ChatMode
    let sources: ProjectLinks?
    let assistants: [Agent]
    var apiAgents: [Agent]? = nil
}

struct Transfer: Codable, Sendable {
    let from: Agent?
    let to: Agent
    var at = Date()
}

struct ProjectSummary: Identifiable, Decodable, Sendable {
    var id: String { root }
    let root: String
    let count: Int
    var name: String { URL(fileURLWithPath: root).lastPathComponent }
}

struct BranchReview: Codable, Sendable {
    let repo: String
    let head: String
    let base: String
    let sha: String
    let login: String
}

extension Conversation {
    mutating func assign(_ agent: Agent) {
        if lead != agent {
            transfers = (transfers ?? []) + [Transfer(from: lead, to: agent)]
            lead = agent
        }
        chatMode = .direct
        team = []
    }
}

extension WorkspaceModel {
    func projectList(_ projects: [ProjectSummary]) -> String {
        let rows = projects.map { item in
            let name = item.name.components(separatedBy: .newlines).joined(separator: " ")
            let local = threads.filter { $0.root == item.root }
            let leads = Set(local.compactMap(\.lead).map(\.name)).sorted().joined(separator: ", ")
            return "• \(name) · \(item.count) MCP threads · \(local.count) Mac threads"
                + (leads.isEmpty ? "" : " · " + leads)
        }
        return "Selected projects (names, counts and leads)\n" + rows.joined(separator: "\n")
    }

    func attachProjects(_ projects: [ProjectSummary]) {
        guard !locked, !projects.isEmpty else { return }
        let text = projectList(projects)
        busy = true
        Task {
            defer { busy = false }
            do { addContext(try await sanitize(text)) } catch { report(error) }
        }
    }

    func knownProjects(_ indexed: [ProjectSummary]) -> [ProjectSummary] {
        var projects = Dictionary(uniqueKeysWithValues: indexed.map { ($0.root, $0) })
        for path in ([active] + recent).compactMap(\.root) where projects[path] == nil {
            projects[path] = ProjectSummary(root: path, count: 0)
        }
        return projects.values.sorted { $0.root.localizedStandardCompare($1.root) == .orderedAscending }
    }

    func reassign(_ projects: [ProjectSummary], to agent: Agent) {
        guard !locked, Agent.web.contains(agent) else { return }
        let paths = Set(projects.map(\.root))
        let existing = Set(([active] + recent).compactMap(\.root))
        if let path = root, paths.contains(path) {
            active.assign(agent)
            mode = .direct
            failures = [:]
        }
        for index in recent.indices {
            if let path = recent[index].root, paths.contains(path) { recent[index].assign(agent) }
        }
        for path in paths.subtracting(existing).sorted() {
            var thread = Conversation(root: path)
            thread.assign(agent)
            recent.append(thread)
        }
        pendingHandoff = nil
        persist()
    }

    func newProjectThread(_ root: String) -> Conversation {
        Conversation(root: root, lead: lead, chatMode: mode == .lead ? .lead : .direct)
    }

    /// Makes this the project agents work in, even if the voice has been told to use another one meanwhile.
    func work(in folder: String) {
        if root == folder { voice.returnToProject() } else { root = folder }
    }

    /// The projects agents asked by voice may be sent to. The station takes at most 200, so the latest come first.
    var voiceFolders: [String] {
        var known = Set<String>()
        return threads.compactMap(\.root).filter { known.insert($0).inserted }.prefix(200).sorted()
    }

    func openProject(_ project: ProjectSummary) {
        guard !locked else { return }
        let chosen = ([active] + recent).first(where: { $0.root == project.root }) ?? newProjectThread(project.root)
        if active.id != chosen.id { open(chosen) }
        screen = .workspace
    }
}
