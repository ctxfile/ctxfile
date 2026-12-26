import AppKit
import OSLog
import SwiftUI

enum Screen: Equatable {
    case workspace
    case web(Agent)
    case connections, context, dashboard, projects, memory, voice
}
enum Panel: Identifiable {
    case review, turn, pull, coding
    case settings(Agent)
    case desktop(Agent)
    case handoff(Agent)
    case reply(Agent)
    case project
    case connection(Agent)
    var id: String { String(describing: self) }
}
struct CoreThread: Identifiable, Codable, Equatable, Sendable {
    let id: Int
    let title: String
}

struct Connection: Codable {
    let model: String
    let key: String
    var endpoint: String?

    static func validated(agent: Agent, model: String, key: String, endpoint: String?, previous: Connection?) throws
        -> Connection
    {
        let name = model.trimmingCharacters(in: .whitespacesAndNewlines)
        let value = key.trimmingCharacters(in: .whitespacesAndNewlines)
        let secret = value.isEmpty && previous?.endpoint == endpoint ? previous?.key ?? "" : value
        if agent == .custom {
            guard let endpoint, let url = URL(string: endpoint), let host = url.host, !host.isEmpty,
                url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
                url.scheme == "https" || (url.scheme == "http" && ["localhost", "127.0.0.1", "[::1]"].contains(host))
            else { throw WorkspaceFailure.invalid }
        } else if endpoint != nil || secret.isEmpty {
            throw WorkspaceFailure.invalid
        }
        guard !name.isEmpty, name.utf16.count <= 128, secret.utf16.count <= 4096,
            secret.rangeOfCharacter(from: .newlines) == nil
        else { throw WorkspaceFailure.invalid }
        return Connection(model: name, key: secret, endpoint: endpoint)
    }
}

@MainActor @Observable final class WorkspaceModel {
    var root: String? {
        get { active.root }
        set {
            if active.root != newValue {
                // An answer on its way belongs to the project it was asked in.
                guard !locked else { return }
                if belongsToProject {
                    let pending = draft
                    open(Conversation(root: newValue, lead: lead, team: active.team, chatMode: mode, temporary: active.temporary))
                    draft = pending
                    return
                }
                // An agent asked by voice may still answer here, so this thread's identity stays with its project.
                if voice.running, active.messages.isEmpty {
                    left[active.id] = active
                    active.id = UUID()
                }
                if active.root != nil { active.project = "" }
                active.mirror = nil
                hints[active.id] = nil
                clearReview()
                active.links = nil
                shareReplies = false
            }
            active.root = newValue
        }
    }
    var syncingDesktop = false
    var syncIssues: Set<UUID> = []
    /// The draft as it was when its review began. What gets sent is trimmed and redacted.
    var reviewedDraft = ""
    var handoffQuestion = ""
    var customEndpoint: String?
    var screen: Screen = .workspace
    var panel: Panel?
    var notice: String?
    var shareReplies = false
    var active = Conversation() {
        didSet {
            if oldValue.id != active.id { syncIssues.removeAll() }
            if oldValue.id != active.id || oldValue.root != active.root
                || oldValue.links?.thread != active.links?.thread
            {
                shareReplies = false
            }
        }
    }
    var recent: [Conversation] = []
    var draft = ""
    /// The thread that opens once the person agrees to discard the draft.
    var next: Conversation?
    var defaultLead: Agent?
    var mode: ChatMode {
        get { active.chatMode ?? (active.team?.isEmpty == false ? .lead : .direct) }
        set { active.chatMode = newValue }
    }
    var reviewRepository: String?
    var checkedGitHub = false
    var accounts: [Agent: AccountStatus] = [:]
    var checking = false
    var phase: TurnPhase?
    var pendingHandoff: Agent?
    var modelIDs: [Agent: String] = [:]
    var useAPI: Set<Agent> = []
    var selected: Set<Agent> = []
    var connected: [Agent: String] = [:]
    var running: Set<Agent> = []
    var failures: [Agent: String] = [:]
    var busy = false
    var preview = ""
    var reviewedContext = ""
    var vaultBinding: VaultBinding?
    var vaultStatus = ""
    var vaultChecked: Date?
    var checkingVault = false
    /// Counts up when a vault is disconnected.
    @ObservationIgnored var vaultSession = 0
    var saving = false
    var registering = false
    var registrations: [String: String] = [:]
    var automatic = false
    var paused = false
    var showingSetup = false
    var syncing: Set<UUID> = []
    var syncErrors: Set<UUID> = []
    var hints: [UUID: String] = [:]
    var lastSync: [UUID: Date] = [:]
    private var loaded = false
    private var loadedAPI = false
    /// Why saved threads can't be opened or updated until the app starts again.
    private var historyProblem: WorkspaceFailure?
    private var tasks: [Agent: Task<Void, Never>] = [:]
    /// Empty threads the person moved on from while the voice was on. They aren't shown unless an agent answers in one.
    private var left: [UUID: Conversation] = [:]
    let browser = BrowserPool()
    let voice: VoiceModel
    @ObservationIgnored private let history: History
    @ObservationIgnored let secrets: Secrets
    @ObservationIgnored let preferences: UserDefaults
    var look = Look.saved() { didSet { look.save(); look.wear() } }

    var locked: Bool { busy || !running.isEmpty }
    var recipients: [Agent] { Agent.allCases.filter(selected.contains) }
    /// Whether the conversation holds something that would end up in the wrong project if its folder changed:
    /// what is or may still be shared, a linked chat, or the question an agent is working on. A pause changes none of that.
    private var belongsToProject: Bool {
        if active.mirror != nil || active.messages.contains(where: { $0.queued == true }) { return true }
        if active.messages.isEmpty { return (automatic || paused) && active.desktop != nil }
        return automatic || paused || voice.state?.jobs.contains { $0.thread == active.id && $0.state == .working } == true
    }
    var threads: [Conversation] {
        ([active] + recent).filter { !$0.messages.isEmpty || !$0.project.isEmpty || $0.root != nil }
    }

    func report(_ error: Error, fallback: WorkspaceFailure = .helper) {
        let reason = error as? WorkspaceFailure ?? fallback
        Logger(subsystem: "dev.ctxfile", category: "workspace").error(
            "Workspace operation failed: \(reason.rawValue, privacy: .public)")
        notice = reason.message
    }

    /// Tests hand in their own file, secrets and preferences.
    init(voice: VoiceModel = VoiceModel(), history: History = History(), secrets: Secrets = Secrets(), preferences: UserDefaults = .standard) {
        self.voice = voice
        self.history = history
        self.secrets = secrets
        self.preferences = preferences
    }

    func load() {
        guard !loaded else { return }
        loaded = true
        if let name = preferences.string(forKey: "defaultLead"),
            let value = Agent(rawValue: name), Agent.web.contains(value)
        {
            defaultLead = value
        }
        for agent in Agent.web {
            modelIDs[agent] = preferences.string(forKey: "model." + agent.rawValue)
        }
        do {
            recent = try history.load()
            saving = history.exists
            restoreVault()
            let preference = preferences.string(forKey: "syncPreference")
            automatic = saving && preference == "automatic"
            // Without saved threads there is nothing a pause could keep waiting.
            paused = saving && preference == "paused"
            if automatic, !recent.isEmpty { active = recent.removeFirst() }
            registrations = preferences.dictionary(forKey: "connectedClients") as? [String: String] ?? [:]
            showingSetup = preference == nil || (!saving && preference == "automatic")
        } catch { stopSaving(error) }
        connectVoice()
    }

    func loadAPI() {
        guard !loadedAPI else { return }
        loadedAPI = true
        for agent in Agent.allCases {
            do {
                let saved = try connection(for: agent)
                connected[agent] = saved?.model
                if agent == .custom { customEndpoint = saved?.endpoint }
            } catch { report(error, fallback: .keychain) }
        }
        if let first = Agent.allCases.first(where: { connected[$0] != nil }) { selected = [first] }
    }

    func connection(for agent: Agent) throws -> Connection? {
        guard let data = try secrets.read(agent.rawValue) else { return nil }
        return try JSONDecoder().decode(Connection.self, from: data)
    }

    /// Whether a connection is still the one the review shows. Another copy of the app may have changed it.
    /// If so, the next review shows the new one.
    private func isAsShown(_ agent: Agent, _ found: Connection) -> Bool {
        let sameModel = connected[agent] == nil || connected[agent] == found.model
        guard sameModel && (agent != .custom || customEndpoint == found.endpoint) else {
            connected[agent] = found.model
            if agent == .custom { customEndpoint = found.endpoint }
            return false
        }
        return true
    }

    func update(_ agent: Agent, model: String, key: String, endpoint: String? = nil, remove: Bool = false) {
        do {
            if remove {
                try secrets.write(nil, agent.rawValue)
                connected[agent] = nil
                if agent == .custom { customEndpoint = nil }
                useAPI.remove(agent)
                selected.remove(agent)
            } else {
                let value = try Connection.validated(
                    agent: agent, model: model, key: key, endpoint: endpoint,
                    previous: connection(for: agent))
                try secrets.write(JSONEncoder().encode(value), agent.rawValue)
                connected[agent] = value.model
                if agent == .custom { customEndpoint = endpoint }
                selected.insert(agent)
                mode = .api
            }
            panel = nil
        } catch { report(error, fallback: .keychain) }
    }

    func enableHistory() {
        if let historyProblem {
            notice = historyProblem.message
            return
        }
        do {
            try history.save(savedThreads)
            saving = true
        } catch { saveFailed(error) }
    }

    private func stopSaving(_ error: Error) {
        saving = false
        historyProblem = error as? WorkspaceFailure ?? .history
        report(error, fallback: .history)
    }

    private func saveFailed(_ error: Error) {
        if error as? WorkspaceFailure == .historyInUse { stopSaving(error) } else { report(error, fallback: .history) }
    }

    func eraseHistory() {
        do {
            try history.erase()
            saving = false
            stopSharing()
            disconnectVault()
            recent = []
            left = [:]
            active = Conversation(temporary: draft.isEmpty ? nil : active.temporary)
            failures = [:]
            historyProblem = nil
        } catch { report(error, fallback: .history) }
    }

    func persist() {
        guard saving else { return }
        do { try history.save(savedThreads) } catch { saveFailed(error) }
    }

    func open(_ conversation: Conversation = Conversation()) {
        guard !locked else { return }
        let shown = threads
        if voice.running, !shown.contains(where: { $0.id == active.id }) { left[active.id] = active }
        recent = shown.filter { $0.id != conversation.id }
        active = conversation
        if active.lead == nil { active.lead = lead }
        failures = [:]
        draft = ""
        clearReview()
        screen = .workspace
    }

    /// The thread something was asked in by voice, wherever the person has gone since.
    func origin(_ id: UUID) -> Conversation? {
        if let thread = left.removeValue(forKey: id) { recent.insert(thread, at: 0) }
        return conversation(id)
    }

    /// Goes to a thread, but asks first when that would cost the person an unsent draft.
    func visit(_ thread: Conversation) {
        if thread.id == active.id {
            screen = .workspace
        } else if !locked {
            if draft.isEmpty { open(thread) } else { next = thread }
        }
    }

    /// Opens the thread as it is now: an agent may have answered in it while the question was on screen.
    func discardDraft(for thread: Conversation) {
        next = nil
        open(conversation(thread.id) ?? thread)
    }

    /// Clears what has just been sent or saved, unless the person typed on in the meantime.
    func clearDraft(_ sent: String) {
        if [sent, reviewedDraft].contains(draft) { draft = "" }
        reviewedDraft = ""
    }

    func remove(_ id: UUID) {
        guard !locked else { return }
        recent = recent.filter { $0.id != id }
        if id == active.id {
            // What isn't sent yet stays, and stays private if it was written for a private chat.
            active = Conversation(temporary: draft.isEmpty ? nil : active.temporary)
            failures = [:]
        }
        persist()
    }

    func sanitize(_ text: String, using run: ClientRun = Bridge.run) async throws -> String {
        guard let result = try await run(Request(action: "sanitize", text: text)).text else {
            throw WorkspaceFailure.invalid
        }
        return result
    }

    func project(openWorkspace: Bool = true, newThread: Bool = false) {
        guard !locked else { return }
        let dialog = NSOpenPanel()
        dialog.canChooseFiles = false
        dialog.canChooseDirectories = true
        dialog.prompt = "Choose project"
        guard dialog.runModal() == .OK, let root = dialog.url else { return }
        let directory = root.resolvingSymlinksInPath()
        guard directory.path != "/", directory != FileManager.default.homeDirectoryForCurrentUser,
            !directory.path.contains("\n")
        else {
            report(WorkspaceFailure.folder)
            return
        }
        let path = Bridge.physicalRoot(directory.path)
        if newThread {
            var thread = newProjectThread(path)
            thread.separate = true
            open(thread)
        } else if isAutomatic, self.root != path,
            let existing = recent.first(where: { $0.root == path && $0.temporary != true }) {
            let pending = draft
            let chosen = active.lead
            let preferredMode = mode
            open(existing)
            if let chosen { chooseLead(chosen) }
            mode = preferredMode
            draft = pending
        }
        work(in: path)
        persist()
        if openWorkspace || newThread { screen = .workspace }
    }

    func snapshot() {
        guard let root else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                preview = try await Bridge.run(Request(action: "snapshot", root: root)).text ?? ""
                panel = .project
            } catch { report(error) }
        }
    }

    func addContext(_ text: String) {
        active.messages.append(Message(author: nil, text: text, source: "ctxfile"))
        persist()
        screen = .workspace
    }

    func finishHandoff(_ agent: Agent, to pasteboard: NSPasteboard = .general) {
        copy(preview, to: pasteboard)
        if !handoffQuestion.isEmpty {
            active.messages.append(capture(Message(author: nil, text: handoffQuestion)))
            clearDraft(handoffQuestion)
            persist()
        }
        handoffQuestion = ""
        panel = nil
        screen = .web(agent)
    }

    @discardableResult
    func prepare(_ agent: Agent? = nil, using run: @escaping ClientRun = Bridge.run) -> Task<Void, Never>? {
        guard !locked else { return nil }
        busy = true
        reviewedDraft = draft
        return Task {
            defer { busy = false }
            do {
                let prompt = try await sanitize(draft.trimmingCharacters(in: .whitespacesAndNewlines), using: run)
                if let agent {
                    handoffQuestion = prompt
                    let reference = try await prepareReview(using: run)
                    preview = active.handoff(prompt: prompt, reference: reference)
                    panel = .handoff(agent)
                } else {
                    preview = prompt
                    reviewedContext = try await prepareReview(using: run)
                    panel = mode == .api ? .review : .turn
                }
            } catch { report(error) }
        }
    }

    func acceptText(_ text: String, agent: Agent? = nil, project: Bool = false, using run: ClientRun = Bridge.run) async {
        busy = true
        defer { busy = false }
        do {
            let value = try await sanitize(text.trimmingCharacters(in: .whitespacesAndNewlines), using: run)
            if project {
                guard value.utf8.count <= 20000 else { throw WorkspaceFailure.invalid }
                active.project = value
                screen = .workspace
            } else if let agent {
                active.messages.append(capture(Message(author: agent, text: value, source: "Web chat")))
                screen = .workspace
            } else {
                active.messages.append(capture(Message(author: nil, text: value)))
                clearDraft(text)
            }
            panel = nil
            persist()
        } catch { report(error) }
    }

    func send() { send(using: connection(for:), run: Bridge.run) }

    @discardableResult
    func send(
        using lookup: @escaping @MainActor (Agent) throws -> Connection?,
        run: @escaping @Sendable (Request) async throws -> Reply
    ) -> [Task<Void, Never>] {
        let question = preview
        let context = panel?.id == Panel.review.id ? reviewedContext : active.context
        guard !locked, !recipients.isEmpty, !question.isEmpty else { return [] }
        panel = nil
        // Read once, so that what was checked is what gets used.
        let found = Dictionary(uniqueKeysWithValues: recipients.map { agent in (agent, Result { try lookup(agent) }) })
        let changed = found.filter { agent, result in
            guard let connection = try? result.get() else { return false }
            return !isAsShown(agent, connection)
        }
        guard changed.isEmpty else {
            notice = WorkspaceFailure.connection.message
            return []
        }
        clearDraft(question)
        failures = [:]
        let questionMessage = Message(author: nil, text: question)
        active.messages.append(capture(questionMessage))
        persist()
        for agent in recipients {
            running.insert(agent)
            tasks[agent] = Task {
                defer {
                    running.remove(agent)
                    tasks[agent] = nil
                }
                do {
                    try Task.checkCancellation()
                    guard let item = try found[agent]?.get() else { throw WorkspaceFailure.keychain }
                    let request = Request(
                        action: "ask", agent: agent, key: item.key, model: item.model, text: question, context: context,
                        endpoint: item.endpoint)
                    guard let answer = try await run(request).text else { throw WorkspaceFailure.provider }
                    try Task.checkCancellation()
                    let work = WorkRecord(
                        thread: active.id, request: questionMessage.id, agent: agent,
                        model: item.model, mode: .api, sources: active.links, assistants: [])
                    let message = Message(author: agent, text: answer, source: item.model, work: work)
                    active.messages.append(capture(message))
                    persist()
                    await saveTurn(question: question, answer: message, using: run)
                } catch {
                    let failure = Task.isCancelled ? .cancelled : (error as? WorkspaceFailure ?? .helper)
                    failures[agent] = failure.message
                }
            }
        }
        return Array(tasks.values)
    }

    @discardableResult
    func beginTurn(question: String, using client: @escaping ClientRun = Bridge.run) -> Task<Void, Never>? {
        guard !locked, mode != .api, let agent = lead, canAsk,
            !question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { return nil }
        var api: [Agent: Connection] = [:]
        do {
            for person in participants where useAPI.contains(person) {
                guard let value = try connection(for: person) else { throw WorkspaceFailure.keychain }
                guard isAsShown(person, value) else { throw WorkspaceFailure.connection }
                api[person] = value
            }
        } catch {
            panel = nil
            report(error, fallback: .keychain)
            return nil
        }
        let turn = LeadTurn(
            lead: agent, team: delegates, question: question,
            context: panel?.id == Panel.turn.id ? reviewedContext : active.context,
            models: modelIDs.merging(api.mapValues(\.model)) { _, chosen in chosen },
            tagged: tagged, api: api, coordinating: mode == .lead, preferences: WorkKind.preferences())
        panel = nil
        failures = [:]
        running = [agent]
        phase = .asking
        let task = Task {
            defer {
                running = []
                phase = nil
                tasks[agent] = nil
            }
            do {
                var answer = try await turn.run(progress: { [weak self] value in self?.phase = value }, using: client)
                try Task.checkCancellation()
                let prompt = Message(author: nil, text: question)
                answer.work = WorkRecord(
                    thread: active.id, request: prompt.id, agent: agent, model: answer.model ?? turn.models[agent],
                    mode: mode, sources: active.links, assistants: answer.contributions?.map(\.agent) ?? [],
                    apiAgents: Agent.web.filter { turn.api[$0] != nil })
                active.messages.append(contentsOf: [capture(prompt), capture(answer)])
                clearDraft(question)
                persist()
                await saveTurn(question: question, answer: answer, using: client)
            } catch {
                let reason = Task.isCancelled ? .cancelled : (error as? WorkspaceFailure ?? .client)
                if reason == .signIn { accounts[agent] = .signIn }
                failures[agent] = reason.message
            }
        }
        tasks[agent] = task
        return task
    }

    func stop() { for task in tasks.values { task.cancel() } }
    func copy(_ text: String, to pasteboard: NSPasteboard = .general) {
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
    }
}
