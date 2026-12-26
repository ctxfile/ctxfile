import Foundation

// Mirrors shared/voice.ts. The station owns this state. The app only draws it.

enum VoicePhase: String, Decodable, Sendable {
    case idle, connecting, listening, hearing, thinking, speaking
    var isLive: Bool { self != .idle }
}

struct VoiceState: Decodable, Equatable, Sendable {
    /// Showing the user around.
    struct Setup: Decodable, Equatable, Sendable {
        /// How often they are asked to say the name.
        static let calls = 3
        let named: Bool
        let calls: Int
    }
    struct Provider: Decodable, Equatable, Sendable {
        let id, label, model, voice: String
        let ready, typed: Bool
    }
    struct Worker: Decodable, Equatable, Sendable {
        enum Availability: String, Decodable, Sendable {
            case checking, missing, installed, signIn, ready
        }
        struct Details: Decodable, Equatable, Sendable {
            struct Model: Decodable, Equatable, Sendable { let id, name: String }
            /// Why its last task failed, until someone does something about it or a task works.
            enum Trouble: String, Decodable, Sendable { case update, signIn, limit, blocked }
            struct Last: Decodable, Equatable, Sendable {
                let task: String
                let failed: Bool
                let excerpt: String
            }
            var model: Model?
            let picked: Bool
            var version: String?
            var plan: String?
            var trouble: Trouble?
            let replies: Int
            /// In milliseconds.
            var average: Double?
            var last: Last?
        }
        let id: Agent
        let availability: Availability
        var job: String?
        var with: [Agent] = []
        var step: String?
        /// The agent on the same job it is talking to or working for right now.
        var to: Agent?
        var details: Details?
    }
    struct Job: Decodable, Equatable, Identifiable, Sendable {
        enum Kind: String, Decodable, Sendable { case solo, team }
        enum Access: String, Decodable, Sendable { case answer, read, edit, control }
        enum Status: String, Decodable, Sendable { case working, done, failed, stopped }
        struct Reply: Decodable, Equatable, Sendable {
            let agent: Agent
            var model: String?
            /// How long it took, in milliseconds.
            let ms: Double
            let failed: Bool
        }
        /// Agents talking a task through. The station words it, so the phone says the same.
        struct Discussion: Decodable, Equatable, Sendable {
            struct Stand: Decodable, Equatable, Sendable {
                let agent: Agent
                let text: String
            }
            struct Turn: Decodable, Equatable, Sendable {
                /// Missing when the person said it.
                var agent: Agent?
                var model: String?
                /// 0 holds the first views.
                let round: Int
                let text: String
                var stand: String?
            }
            /// Where it is, or how it ended. Empty when there is nothing to say about that.
            let status: String
            /// Whether it can still be told to finish.
            let open: Bool
            let stands: [Stand]
            /// Empty for older jobs.
            let turns: [Turn]
        }
        let id: String
        /// The thread it came from.
        var thread: UUID?
        let kind: Kind
        let lead: Agent
        let agents: [Agent]
        let task: String
        let access: Access
        let state: Status
        let startedAt: Double
        var endedAt: Double?
        var excerpt: String?
        var replies: [Reply]?
        var discussion: Discussion?
    }
    struct Line: Decodable, Equatable, Identifiable, Sendable {
        enum Speaker: String, Decodable, Sendable { case you, voice }
        let id: Int
        let who: Speaker
        let text: String
        let final: Bool
    }
    /// Something an agent may only do after a yes.
    struct Request: Decodable, Equatable, Identifiable, Sendable {
        let id: String
        let agent: Agent
        let text: String
    }
    struct Viewer: Decodable, Equatable, Identifiable, Sendable {
        enum Kind: String, Decodable, Sendable { case mac, phone }
        let id: String
        let kind: Kind
        let name: String
    }
    let phase: VoicePhase
    let muted: Bool
    /// What the user calls the voice.
    var name: String?
    var setup: Setup?
    /// It speaks up by itself to give news. What the microphone hears stays on this Mac meanwhile.
    var announcing: Bool?
    let station: String
    let provider: Provider
    let agents: [Worker]
    let jobs: [Job]
    let lines: [Line]
    var project: String?
    let edits: Bool
    /// Whether agents may use this Mac.
    var control: Bool?
    var request: Request?
    var floor: String?
    let screens: [Viewer]
    var preferences: [WorkKind: Preferred]?
    var notice: String?

    static let mac = "mac"
    static let unnamed = "ctxfile"
    /// Whether this Mac's microphone and speaker carry the conversation.
    var isHere: Bool { floor == Self.mac }
    /// The phone that carries it instead.
    var remote: Viewer? { floor.flatMap { id in screens.first { $0.id == id && $0.kind == .phone } } }
}

struct VoiceProviderInfo: Decodable, Equatable, Identifiable, Sendable {
    let id, label, model, voice, about: String
    let needsKey, typed: Bool
    let voices: [String]
    var keyPage: URL?
}

struct FinishedJob: Decodable, Equatable, Sendable {
    struct Answer: Decodable, Equatable, Sendable {
        /// Missing when the person said it during a discussion.
        var agent: Agent?
        let text: String
        var model: String?
    }
    let id: String
    var thread: UUID?
    /// The folder the agents worked in. Missing without a project.
    var root: String?
    let lead: Agent
    let task: String
    let state: VoiceState.Job.Status
    let replies: [Answer]
}

enum StationFrame: Decodable, Sendable {
    case state(VoiceState)
    case audio(Data)
    case clear
    case show(Screen)
    case providers([VoiceProviderInfo])
    case pairing(link: String?, problem: String?)
    case finished(FinishedJob)
    case theme(Look)
    case rest(VoiceRest)
    /// Whether this Mac should always listen for the voice's name.
    case listen(Bool)
    /// Something a newer station sends that this version doesn't know.
    case unknown

    private enum Key: CodingKey { case type, state, data, screen, providers, link, problem, job, theme, how, on }
    private static let screens: [String: Screen] = [
        "workspace": .workspace, "projects": .projects, "memory": .memory,
        "context": .context, "connections": .connections, "voice": .voice,
    ]

    init(from decoder: any Decoder) throws {
        let frame = try decoder.container(keyedBy: Key.self)
        self = switch try frame.decode(String.self, forKey: .type) {
        case "state": .state(try frame.decode(VoiceState.self, forKey: .state))
        case "audio": .audio(try frame.decode(Data.self, forKey: .data))
        case "clear": .clear
        case "providers": .providers(try frame.decode([VoiceProviderInfo].self, forKey: .providers))
        case "finished": .finished(try frame.decode(FinishedJob.self, forKey: .job))
        case "theme": .theme(try frame.decode(Look.self, forKey: .theme))
        case "rest": .rest(try frame.decode(VoiceRest.self, forKey: .how))
        case "listen": .listen(try frame.decode(Bool.self, forKey: .on))
        case "show": Self.screens[try frame.decode(String.self, forKey: .screen)].map(Self.show) ?? .unknown
        case "pairing":
            .pairing(link: try frame.decodeIfPresent(String.self, forKey: .link),
                     problem: try frame.decodeIfPresent(String.self, forKey: .problem))
        default: .unknown
        }
    }
}

struct VoiceConfiguration: Encodable, Equatable, Sendable {
    /// The names of models and voices are at most this long. The station counts in UTF-16.
    static func takes(_ name: String) -> Bool { name.utf16.count <= 128 }
    let type = "configure"
    var provider: String
    var key = ""
    var model: String?
    var voice: String?
    var edits = false
    /// Whether agents may use this Mac.
    var control = false
    /// Whether agents may be given the saved memory, as in a typed chat.
    var memory = false
    var models: [String: String] = [:]
    var root: String?
    var folders: [String] = []
    var reference = ""
    /// The open thread. Work remembers which one it came from.
    var thread: UUID?
    /// What happens in a private chat stays out of other work.
    var isPrivate = false
    var phone = false
    /// Whether this Mac listens for the voice's name between conversations. The station may then speak up by itself.
    var attentive = false
    /// Whether it could, if the user wanted it to.
    var hears = false
    private enum CodingKeys: String, CodingKey {
        case type, provider, key, model, voice, edits, control, memory, models, root, folders, reference, thread, isPrivate = "private", phone, attentive, hears
    }
}

enum VoiceCommand: Encodable, Equatable, Sendable {
    /// The station drops longer ones without a word. It counts in UTF-16.
    static let longestName = 60, longestText = 6_000
    case start, stop, interrupt, renew
    case mute(Bool)
    case text(String)
    case cancel(String)
    /// Has agents who are discussing something give their final answer after this round.
    case finish(String)
    case audio(Data)
    /// Without a choice, the preference is forgotten.
    case prefer(WorkKind, Preferred?)
    case name(String)
    /// `hears`: this Mac can recognize the name by itself.
    case setup(Bool, hears: Bool)
    /// The Mac recognized the name while the user was practicing it.
    case called
    /// The user's yes or no to a request.
    case answer(String, Bool)

    private enum Key: CodingKey { case type, on, text, job, data, kind, agent, name, hears, request, allow }
    func encode(to encoder: any Encoder) throws {
        var frame = encoder.container(keyedBy: Key.self)
        switch self {
        case .start: try frame.encode("start", forKey: .type)
        case .stop: try frame.encode("stop", forKey: .type)
        case .interrupt: try frame.encode("interrupt", forKey: .type)
        case .renew: try frame.encode("renew", forKey: .type)
        case .mute(let on):
            try frame.encode("mute", forKey: .type)
            try frame.encode(on, forKey: .on)
        case .text(let text):
            try frame.encode("text", forKey: .type)
            try frame.encode(text, forKey: .text)
        case .cancel(let job):
            try frame.encode("cancel", forKey: .type)
            try frame.encode(job, forKey: .job)
        case .finish(let job):
            try frame.encode("finish", forKey: .type)
            try frame.encode(job, forKey: .job)
        case .audio(let data):
            try frame.encode("audio", forKey: .type)
            try frame.encode(data, forKey: .data)
        case .name(let name):
            try frame.encode("name", forKey: .type)
            try frame.encode(name, forKey: .name)
        case .setup(let on, let hears):
            try frame.encode("setup", forKey: .type)
            try frame.encode(on, forKey: .on)
            try frame.encode(hears, forKey: .hears)
        case .called: try frame.encode("called", forKey: .type)
        case .answer(let request, let allow):
            try frame.encode("answer", forKey: .type)
            try frame.encode(request, forKey: .request)
            try frame.encode(allow, forKey: .allow)
        case .prefer(let kind, let agent):
            try frame.encode("prefer", forKey: .type)
            try frame.encode(kind, forKey: .kind)
            try frame.encodeIfPresent(agent, forKey: .agent)
        }
    }
}
