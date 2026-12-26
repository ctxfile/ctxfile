import Foundation

/// The website a part of a page belongs to. Port 0 is the usual one.
struct WebOrigin: Equatable, Sendable {
    let scheme: String
    let host: String
    let port: Int
}

enum Agent: String, Codable, CaseIterable, Identifiable, Sendable {
    case chatgpt, claude, gemini, grok, muse, custom
    static let web = allCases.filter { $0 != .custom }
    var id: String { rawValue }
    var name: String {
        switch self {
        case .chatgpt: "ChatGPT"
        case .claude: "Claude"
        case .gemini: "Gemini"
        case .grok: "Grok"
        case .muse: "Muse"
        case .custom: "Custom API"
        }
    }
    var defaultModel: String {
        switch self {
        case .chatgpt: "gpt-5.4-mini"
        case .claude: "claude-sonnet-5-5"
        case .gemini: "gemini-helium"
        case .grok: "grok-4.7"
        case .muse: "muse-spark-1.3"
        case .custom: "llama3.2"
        }
    }
    private var domains: [String] {
        switch self {
        case .chatgpt: ["chatgpt.com", "openai.com"]
        case .claude: ["claude.ai", "anthropic.com"]
        case .gemini: ["gemini.google.com", "accounts.google.com", "consent.google.com"]
        case .grok: ["grok.com", "x.ai", "x.com"]
        case .custom: []
        case .muse: ["muse.ai", "www.meta.ai", "meta.ai", "meta.com", "facebook.com", "instagram.com"]
        }
    }
    var site: URL { URL(string: "https://" + (domains.first ?? "ollama.com") + "/")! }
    var keyPage: URL {
        switch self {
        case .chatgpt: URL(string: "https://platform.openai.com/api-keys")!
        case .claude: URL(string: "https://platform.claude.com/settings/keys")!
        case .gemini: URL(string: "https://aistudio.google.com/apikey")!
        case .grok: URL(string: "https://console.x.ai/")!
        case .custom: URL(string: "https://ollama.com/")!
        case .muse: URL(string: "https://dev.meta.ai/")!
        }
    }
    /// Where the chat itself lives. Sign-in pages and a company's other sites may open too, but never receive files.
    private var chatHosts: [String] {
        switch self {
        case .chatgpt: ["chatgpt.com"]
        case .claude: ["claude.ai"]
        case .gemini: ["gemini.google.com"]
        case .grok: ["grok.com"]
        case .muse: ["muse.ai", "meta.ai", "www.meta.ai"]
        case .custom: []
        }
    }
    func takesFiles(at origin: WebOrigin) -> Bool {
        origin.scheme == "https" && [0, 443].contains(origin.port) && chatHosts.contains(origin.host.lowercased())
    }
    func permits(_ url: URL) -> Bool {
        guard url.scheme == "https", let host = url.host?.lowercased(), url.user == nil, url.password == nil else {
            return false
        }
        let allowed =
            domains + ["accounts.google.com", "appleid.apple.com", "login.microsoftonline.com", "login.live.com"]
        return allowed.contains { host == $0 || host.hasSuffix("." + $0) }
    }
}

struct Message: Identifiable, Codable, Sendable {
    var id = UUID()
    let author: Agent?
    var text: String
    var date = Date()
    var source: String? = nil
    /// The model that wrote it, when its client says.
    var model: String? = nil
    var work: WorkRecord? = nil
    var suggestion: Proposal? = nil
    var contributions: [Contribution]? = nil
    var pinned: Bool? = nil
    var desktopID: UUID? = nil
    var sharedKey: String?
    var queued: Bool?
    var speaker: String?
    /// What other programs have instead, when the text is longer than what can be shared.
    var sharedText: String?
    var isLead: Bool { source?.hasPrefix("Lead · ") == true }
    var label: String { speaker ?? author?.name ?? (source == "ctxfile" ? "Shared context" : "You") }
}

struct Conversation: Identifiable, Codable, Sendable {
    var id = UUID()
    var messages: [Message] = []
    var project = ""
    var root: String?
    var lead: Agent?
    var team: Set<Agent>?
    var chatMode: ChatMode?
    var links: ProjectLinks?
    var transfers: [Transfer]?
    var desktop: [DesktopSession]?
    var mirror: CoreThread?
    var temporary: Bool?
    var separate: Bool?
    var pins: String {
        messages.filter { $0.pinned == true }.map { $0.label + ":\n" + $0.text }.joined(separator: "\n\n")
    }
    var title: String {
        let line = messages.first?.text.split(separator: "\n").first.map(String.init)
        let projectName = root.map { URL(fileURLWithPath: $0).lastPathComponent }
        return String((line ?? projectName ?? (project.isEmpty ? "New thread" : "Project brief")).prefix(55))
    }
    var context: String { context(including: "") }
    func context(including sources: String) -> String {
        let history = messages.filter { $0.pinned != true }.map { $0.label + ":\n" + $0.text }.joined(separator: "\n\n")
        let budget = max(0, 40000 - pins.utf8.count - sources.utf8.count)
        let body =
            history.utf8.count > budget
            ? "[Earlier context omitted]\n" + String(decoding: history.utf8.suffix(budget), as: UTF8.self) : history
        let brief = String(decoding: project.utf8.prefix(20000), as: UTF8.self)
        return [sources, brief, pins.isEmpty ? "" : "Pinned decisions\n" + pins, body].filter { !$0.isEmpty }.joined(
            separator: "\n\n")
    }
    func handoff(prompt: String, reference: String? = nil) -> String {
        [reference ?? context, prompt.isEmpty ? "" : "Next request:\n" + prompt].filter { !$0.isEmpty }.joined(separator: "\n\n")
    }
}

enum WorkspaceFailure: String, Error, Sendable {
    case sync, paused, github, branch, publish, session, sessionInUse
    case missing, signIn, client, plan, timeout, blocked
    case file, limit, update, microphone, provider, credential, folder, invalid, offline, helper, keychain, connection, history, historyInUse, cancelled
    var message: String {
        switch self {
        case .sync: "Couldn’t update shared memory. Check the project and retry in Memory Center."
        case .paused: "ctxfile is paused, so this answer stays in this chat only. Resume ctxfile, then turn saving to the MCP thread on again."
        case .sessionInUse: "This chat is already open in Claude or Terminal. Continue there. Sync stays connected."
        case .session: "Couldn’t access the linked chat. Check the desktop app and client version, then retry."
        case .branch:
            "Choose a GitHub repository with a published feature branch, an origin default branch and a signed-in GitHub CLI."
        case .publish:
            "Couldn’t confirm the draft. Check GitHub for an existing pull request, then review the branch again."
        case .missing: "Install the provider’s client from Connections, then refresh."
        case .signIn: "Sign in with your provider in Connections, then retry."
        case .client: "The client couldn’t finish. Check sign-in, plan access and client updates."
        case .plan: "The lead couldn’t make a valid plan. Try again or choose Direct."
        case .timeout: "The agent took too long. Try a shorter question."
        case .blocked: "The agent couldn’t start. If macOS is asking about access to a folder, answer it, then retry."
        case .limit: "This provider is busy or out of credit. Check your plan and retry."
        case .update: "This provider’s app is out of date. Update it, then retry."
        case .microphone: "Allow microphone access in System Settings, Privacy & Security, then start again."
        case .credential: "Check the API key and model access in Connections."
        case .provider: "The model couldn’t answer. Check the model name or try again."
        case .file:
            "Choose a regular text file under 256 KB inside this project. Hidden files and credentials are excluded."
        case .github: "Couldn’t check GitHub. Check GitHub CLI sign-in and repository access, or send with local history."
        case .folder: "Choose a smaller project folder without linked ignore files."
        case .invalid: "Check the input and try again with less text."
        case .offline: "Couldn’t reach the provider. Check your connection and retry."
        case .helper: "The local helper couldn’t start. Reopen ctxfile or reinstall the app."
        case .keychain: "Allow Keychain access to use this connection."
        case .history: "Couldn’t open or update saved threads. Your previous file is preserved."
        case .connection:
            "The model or address of an API connection was changed by another copy of ctxfile. Nothing was sent. Review your question again to see where it goes now."
        case .historyInUse:
            "Your saved threads are in use or were changed by another copy of ctxfile. Quit the other one, then reopen this one. Until then new threads here aren’t saved."
        case .cancelled: "Request stopped."
        }
    }
}
