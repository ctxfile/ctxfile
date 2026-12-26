import Foundation

extension WorkspaceModel {
    func clearReview() {
        reviewedContext = ""
        checkedGitHub = false
        reviewRepository = nil
    }

    func prepareReview(using run: @escaping ClientRun = Bridge.run) async throws -> String {
        clearReview()
        notice = nil
        let id = active.id
        var memory = ""
        if isAutomatic {
            if active.desktop?.isEmpty == false {
                while syncingDesktop { try await Task.sleep(for: .milliseconds(50)) }
                await syncDesktop(preparing: true, using: run)
            }
            while syncing.contains(id) { try await Task.sleep(for: .milliseconds(50)) }
            await exchange(id: id, using: run)
            guard active.id == id else { throw WorkspaceFailure.cancelled }
            memory = hints[id] ?? ""
        }
        var thread = active
        if isAutomatic {
            thread.links = nil
            if syncErrors.contains(id) {
                thread.messages.removeAll { $0.sharedKey != nil && $0.source == "MCP" }
            }
        }
        guard let path = thread.root else { return try await thread.reference(activity: memory, using: run) }
        let result = try await run(Request(action: "activity", root: path))
        guard let text = result.text, !text.isEmpty else { throw WorkspaceFailure.folder }
        let reference = try await thread.reference(
            activity: [text, memory].filter { !$0.isEmpty }.joined(separator: "\n\n"), using: run)
        guard root == path, active.id == thread.id else { throw WorkspaceFailure.cancelled }
        reviewRepository = result.repository
        return reference
    }

    func checkGitHub(using run: ClientRun = Bridge.run) async {
        guard !locked, !checkedGitHub, panel?.id == Panel.turn.id || panel?.id == Panel.review.id,
            let path = root, let repository = reviewRepository
        else { return }
        busy = true
        notice = nil
        defer { busy = false }
        do {
            let result = try await run(Request(action: "merged", root: path, repository: repository))
            guard root == path, reviewRepository == repository else { return }
            guard let text = result.text, !text.isEmpty else { throw WorkspaceFailure.github }
            let updated = text + "\n\n" + reviewedContext
            guard updated.utf16.count <= 64000 else { throw WorkspaceFailure.limit }
            reviewedContext = updated
            checkedGitHub = true
        } catch { report(error, fallback: .github) }
    }
}
