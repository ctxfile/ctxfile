import Foundation

struct ProjectLinks: Codable, Equatable, Sendable {
    var memory = false
    var tasks = false
    var thread: CoreThread?
    var enabled: Bool { memory || tasks || thread != nil }
    var names: String {
        [memory ? "Project memory" : nil, tasks ? "Open tasks" : nil, thread?.title]
            .compactMap { $0 }.joined(separator: " · ")
    }
}

extension Conversation {
    func reference(activity: String = "", using read: @escaping ClientRun = Bridge.run) async throws -> String {
        guard let links, links.enabled else { return context(including: activity) }
        guard let root else { throw WorkspaceFailure.folder }
        var requests: [Request] = []
        if links.memory { requests.append(Request(action: "memory", root: root, projectOnly: true)) }
        if links.tasks { requests.append(Request(action: "threads", root: root)) }
        if let thread = links.thread { requests.append(Request(action: "resume", id: thread.id, root: root)) }
        return try await withThrowingTaskGroup(of: (String, String).self) { group in
            for request in requests {
                group.addTask {
                    let reply = try await read(request)
                    let item: String
                    if request.action == "threads" {
                        let lines = (reply.tasks ?? []).map { "• \($0.title) · \($0.state) · \($0.assignee)" }
                        item = "Open task titles (no action authorized)\n" + lines.joined(separator: "\n")
                    } else {
                        guard let text = reply.text else { throw WorkspaceFailure.folder }
                        let label =
                            request.action == "memory"
                            ? "Project memory" : "MCP thread · " + (links.thread?.title ?? "")
                        item = label + "\n" + text
                    }
                    return (request.action, item)
                }
            }
            var results: [String: String] = [:]
            for try await (key, item) in group { results[key] = item }
            let limit = (15000 - min(activity.utf8.count, 11000)) / requests.count
            let sources = requests.compactMap { results[$0.action] }.map { value in
                value.utf8.count <= limit
                    ? value
                    : String(decoding: value.utf8.prefix(200), as: UTF8.self) + "\n[Excerpt]\n"
                        + String(decoding: value.utf8.suffix(limit - 250), as: UTF8.self)
            }
            return context(including: ([activity] + sources).filter { !$0.isEmpty }.joined(separator: "\n\n"))
        }
    }
}

extension WorkspaceModel {
    func follow(_ updated: ProjectLinks) {
        guard root != nil, !locked else { return }
        if isAutomatic {
            let pending = draft
            // What was followed during a pause isn't what the conversation is saved to. That is the mirror.
            if let target = updated.thread, target != active.mirror ?? active.links?.thread {
                open(recent.first(where: { $0.root == root && $0.mirror == target && $0.temporary != true })
                    ?? Conversation(root: root, lead: lead, chatMode: mode, mirror: target))
            } else if updated.thread == nil, active.links?.thread != nil {
                open(Conversation(root: root, lead: lead, chatMode: mode, separate: true))
            }
            draft = pending
        }
        active.links = updated.enabled ? updated : nil
        persist()
    }

    /// Opens a shared thread from anywhere in the app, in the project it belongs to.
    func openShared(_ id: Int, in root: String, using read: ClientRun = Bridge.run) async {
        guard !locked, draft.isEmpty else { return }
        do {
            // Its real title comes from the store. What a screen shows may be friendlier.
            let threads = try await read(Request(action: "threads", root: root)).threads
            guard let thread = threads?.first(where: { $0.id == id }) else { throw WorkspaceFailure.folder }
            guard !locked, draft.isEmpty else { return }
            openProject(ProjectSummary(root: root, count: 1))
            if isAutomatic { follow(ProjectLinks(thread: thread)) } else { screen = .context }
        } catch { report(error) }
    }

    func saveTurn(question: String, answer: Message, using write: ClientRun) async {
        if isAutomatic {
            await exchange(id: active.id, using: write)
            return
        }
        guard active.temporary != true, shareReplies, let root, let thread = active.links?.thread else { return }
        func excerpt(_ value: String, limit: Int) -> String {
            guard value.utf16.count > limit else { return value }
            return String(decoding: value.utf8.prefix(limit), as: UTF8.self) + " [excerpt]"
        }
        let text =
            "You\n" + excerpt(question, limit: 2000) + "\n\n" + answer.label + "\n" + excerpt(answer.text, limit: 5800)
        do {
            try Task.checkCancellation()
            let reply = try await write(
                Request(action: "append", text: text, title: thread.title, id: thread.id, root: root))
            guard reply.thread == thread else { throw WorkspaceFailure.folder }
        } catch {
            shareReplies = false
            if error as? WorkspaceFailure == .paused { return report(error) }
            notice =
                "Your answer is in this chat. Couldn’t confirm the MCP copy. Review the shared thread before enabling saves again."
        }
    }
}
