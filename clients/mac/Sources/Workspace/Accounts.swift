import AppKit
import SwiftUI

enum ChatMode: String, Codable, CaseIterable {
    case direct = "Direct"
    case lead = "Lead"
    case api = "API"
}

enum AccountStatus: String, Decodable, Sendable {
    case missing, installed, signIn, ready
    var usable: Bool { self == .ready || self == .installed }
    var label: String {
        switch self {
        case .ready: "Signed in"
        case .installed: "Check plan"
        case .signIn: "Sign in"
        case .missing: "Install"
        }
    }
}

extension Agent {
    var clientName: String {
        switch self {
        case .chatgpt: "Codex"
        case .claude: "Claude Code"
        case .gemini: "Antigravity CLI"
        case .muse: "Muse Code"
        case .grok: "Grok Build"
        case .custom: "Custom API"
        }
    }
    var installPage: URL {
        switch self {
        case .chatgpt: URL(string: "https://developers.openai.com/codex/cli/")!
        case .claude: URL(string: "https://code.claude.com/docs/en/setup")!
        case .gemini: URL(string: "https://antigravity.google/cli")!
        case .muse: URL(string: "https://dev.meta.ai/docs/muse-code")!
        case .grok: URL(string: "https://grok.com/build")!
        case .custom: keyPage
        }
    }
}

extension WorkspaceModel {
    var lead: Agent? { active.lead ?? defaultLead ?? Agent.web.first { accounts[$0] == .ready } }
    var helpers: Set<Agent> { active.team ?? [] }
    func available(_ agent: Agent) -> Bool {
        useAPI.contains(agent) ? connected[agent] != nil : accounts[agent]?.usable == true
    }

    func routeLabel(_ agent: Agent) -> String {
        if useAPI.contains(agent) { return "API · " + (connected[agent] ?? "Unconfigured") }
        return accounts[agent]?.label ?? "Checking…"
    }

    var mentions: Set<Agent> {
        guard mode != .api else { return [] }
        let tokens = draft.lowercased().split { $0.isWhitespace || $0 == "," }
        let names = Set(
            tokens.map {
                String($0).trimmingCharacters(in: CharacterSet(charactersIn: "()[]{}.,!?;:"))
            })
        return Set(
            Agent.web.filter {
                names.contains("@" + $0.rawValue) || ($0 == .chatgpt && names.contains("@codex"))
            })
    }

    func tag(_ agent: Agent) {
        guard !locked, mode != .api, Agent.web.contains(agent), !mentions.contains(agent) else { return }
        draft += (draft.isEmpty || draft.last?.isWhitespace == true ? "" : " ") + "@" + agent.name + " "
    }

    var tagged: Bool { !mentions.isEmpty }
    var delegates: Set<Agent> {
        let explicit = mentions
        let team = explicit.isEmpty && mode == .lead ? helpers : explicit
        return team.filter { $0 != lead }
    }
    var unavailable: [Agent] { participants.filter { !available($0) } }
    var canAsk: Bool {
        guard let lead, available(lead), !checking else { return false }
        return delegates.allSatisfy { available($0) }
    }
    var participants: [Agent] {
        guard let lead else { return [] }
        let team = delegates
        return [lead] + Agent.web.filter(team.contains)
    }
    var turnLimit: Int {
        let count = delegates.count
        if count == 0 { return 1 }
        if tagged { return count == 1 ? 2 : 2 * count + 1 }
        return count + 2
    }
    var reviewDescription: String {
        let usage = " Up to \(turnLimit) requests."
        if delegates.isEmpty { return "Only the selected agent receives this question and context." }
        if !tagged { return "Your lead can answer directly or consult each approved assistant once." + usage }
        if delegates.count == 1 { return "Your tagged assistant responds first. Your lead reviews its answer." + usage }
        return "Tagged assistants exchange first replies, then your lead checks both rounds." + usage
    }
    var needsReview: Bool {
        isAutomatic || root != nil || mode == .lead || tagged || active.links != nil || active.messages.contains { $0.desktopID != nil }
            || participants.contains {
                useAPI.contains($0) || accounts[$0] == .installed
            }
    }

    func submitAccountTurn() {
        guard canAsk, !locked, mode != .api else { return }
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf16.count <= 18000 else {
            report(WorkspaceFailure.invalid)
            return
        }
        if needsReview {
            prepare()
            return
        }
        busy = true
        Task {
            do {
                let question = try await sanitize(text)
                busy = false
                beginTurn(question: question)
            } catch {
                busy = false
                report(error)
            }
        }
    }

    func chooseLead(_ agent: Agent) {
        guard !locked, Agent.web.contains(agent) else { return }
        active.lead = agent
        if mode == .api { mode = .direct }
        active.team = helpers.subtracting([agent])
        failures = [:]
        screen = .workspace
        persist()
    }

    func toggleHelper(_ agent: Agent) {
        guard !locked, agent != lead, Agent.web.contains(agent) else { return }
        var team = helpers
        if team.contains(agent) { team.remove(agent) } else if available(agent) { team.insert(agent) }
        active.team = team
        persist()
    }

    func pin(_ id: UUID) {
        guard !locked, let index = active.messages.firstIndex(where: { $0.id == id }) else { return }
        active.messages[index].pinned = active.messages[index].pinned != true
        if active.pins.utf8.count > 14000 {
            active.messages[index].pinned = false
            notice = "Your pins are full. Unpin a message or add a shorter note."
            return
        }
        persist()
    }

    func refreshAccounts(using run: ClientRun = Bridge.run) async {
        guard !checking, !locked else { return }
        checking = true
        defer { checking = false }
        do {
            let status = try await run(Request(action: "accounts")).accounts ?? [:]
            accounts = Dictionary(uniqueKeysWithValues: Agent.web.map { ($0, status[$0.rawValue] ?? .missing) })
            if active.lead == nil { active.lead = lead }
        } catch { if !Task.isCancelled { report(error) } }
    }

    @discardableResult
    func signIn(
        _ agent: Agent, using run: @escaping ClientRun = Bridge.run,
        open: @escaping (URL) throws -> Bool = { NSWorkspace.shared.open($0) }
    ) -> Task<Void, Never>? {
        guard !locked, Agent.web.contains(agent) else { return nil }
        busy = true
        return Task {
            let file: URL
            do {
                defer { busy = false }
                guard let command = try await run(Request(action: "login", agent: agent)).text else {
                    throw WorkspaceFailure.missing
                }
                file = try terminalScript(agent, command: command, login: true)
                try openScript(file, using: open)
            } catch {
                if !Task.isCancelled { report(error, fallback: .client) }
                return
            }

            // Terminal runs outside the app. Wait for the script to exit even if
            // the user returns early or a previous status request is still running.
            let deadline = ContinuousClock.now + .seconds(600)
            while FileManager.default.fileExists(atPath: file.path) || checking || locked {
                guard ContinuousClock.now < deadline else { return }
                do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            }
            guard !Task.isCancelled else { return }
            await refreshAccounts(using: run)
        }
    }

    func launchTerminal(_ agent: Agent, command: String) throws {
        let file = try terminalScript(agent, command: command, login: false)
        try openScript(file) { NSWorkspace.shared.open($0) }
    }

    private func openScript(_ file: URL, using open: (URL) throws -> Bool) throws {
        do {
            guard try open(file) else { throw WorkspaceFailure.client }
        } catch {
            try FileManager.default.removeItem(at: file)
            throw error
        }
    }

    private func terminalScript(_ agent: Agent, command: String, login: Bool) throws -> URL {
        let manager = FileManager.default
        let directory = manager.temporaryDirectory.appending(path: UUID().uuidString)
        try manager.createDirectory(
            at: directory, withIntermediateDirectories: false,
            attributes: [.posixPermissions: 0o700])
        let file = directory.appending(path: "ctxfile · \(agent.clientName).command")
        let remove = #"/bin/rm -f -- "$0""#
        let cleanup = login ? "trap '\(remove)' EXIT" : remove
        let script = """
            #!/bin/bash
            cd "$(dirname "$0")" || exit 1
            \(cleanup)
            \(command)
            result=$?
            if [ "$result" -eq 0 ]; then
                printf '\\nReturn to ctxfile to continue.\\n'
            else
                printf '\\nThe client closed before finishing.\\n'
            fi
            """
        try Data(script.utf8).write(to: file, options: .withoutOverwriting)
        try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: file.path)
        return file
    }
}
