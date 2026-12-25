import Foundation
import simd

/// What the scene should express right now.
struct VoiceMood: Equatable, Sendable {
    struct Figure: Equatable, Sendable {
        let agent: Agent
        /// 0 when the agent isn't installed, 1 when it is ready.
        var presence: Float = 1
        var working = false
        var lead: Agent?
    }
    var phase: VoicePhase = .idle
    var you: Float = 0
    var voice: Float = 0
    /// False when a phone carries the sound, so there is nothing to measure here.
    var measured = true
    var figures: [Figure] = Agent.web.map { Figure(agent: $0) }
    var still = false

    init() {}
    init(_ state: VoiceState?, levels: VoiceLevels, still: Bool) {
        self.still = still
        guard let state else {
            figures = Agent.web.map { Figure(agent: $0, presence: 0.35) }
            return
        }
        phase = state.phase
        measured = state.isHere
        you = state.muted ? 0 : levels.you
        voice = levels.voice
        figures = state.agents.map { worker in
            let job = state.jobs.first { $0.id == worker.job }
            let presence: Float = switch worker.availability {
            case .ready, .installed: 1
            case .checking, .signIn: 0.4
            case .missing: 0.16
            }
            // In a discussion an agent rests between its turns, so you can see who is talking to whom.
            let talking = job?.discussion.map { _ in worker.step != nil || worker.to != nil }
            let lead = worker.to ?? (talking == nil ? job?.lead : worker.id)
            return Figure(agent: worker.id, presence: presence, working: talking ?? (job != nil), lead: job == nil ? nil : lead)
        }
    }
}

extension Agent {
    /// The light around each agent, taken from its icon's main color, in linear RGB. ChatGPT and Grok
    /// are both white, so ChatGPT leans toward the green its app has long used.
    var glow: SIMD3<Float> {
        switch self {
        case .chatgpt: [0.20, 0.85, 0.60]
        case .claude: [1.00, 0.24, 0.08]
        case .gemini: [0.06, 0.38, 1.00]
        case .grok: [0.62, 0.74, 0.95]
        case .muse: [0.05, 0.20, 1.00]
        case .custom: [0.6, 0.6, 0.6]
        }
    }
    /// Where each agent sits around the core. An arch, so no one hides the core or the captions.
    fileprivate var seat: SIMD3<Float> {
        switch self {
        case .chatgpt: [-3.55, 0.30, 0.8]
        case .claude: [-2.45, 1.95, -0.7]
        case .gemini: [0, 2.55, -1.6]
        case .grok: [2.45, 1.95, -0.7]
        case .muse: [3.55, 0.30, 0.8]
        case .custom: .zero
        }
    }
}

/// All movement in voice mode. It holds no drawing code, so it can be tested on its own.
struct VoiceStage {
    struct Body: Equatable {
        let agent: Agent
        var position: SIMD3<Float>
        var presence: Float = 0
        var working: Float = 0
        /// Jumps to 1 when work finishes, then fades.
        var flash: Float = 0
        var spin: Float = 0
        fileprivate var busy = false
    }
    struct Beam: Equatable {
        var from: SIMD3<Float>
        var to: SIMD3<Float>
        var start: SIMD3<Float>
        var end: SIMD3<Float>
        var strength: Float
    }
    private struct Link: Hashable { let from: Agent?, to: Agent }

    static let ember = SIMD3<Float>(1.0, 0.42, 0.14)
    static let samples = 96

    private(set) var time: Float = 0
    private(set) var bodies = Agent.web.map { Body(agent: $0, position: $0.seat) }
    /// How strongly each phase shows, so changes blend: asleep, hearing, thinking, speaking.
    private(set) var phase = SIMD4<Float>(1, 0, 0, 0)
    /// Starts at 1, so the core gathers itself the first time voice mode opens.
    private(set) var connecting: Float = 1
    private(set) var you: Float = 0
    private(set) var voice: Float = 0
    /// Recent loudness, newest first. The ring and the water both play it outward.
    private(set) var history = [SIMD2<Float>](repeating: .zero, count: samples)
    private(set) var turn = SIMD2<Float>.zero
    private var links: [Link: Float] = [:]
    private var pull = SIMD2<Float>.zero
    private var sampled: Float = 0

    var beams: [Beam] {
        links.compactMap { link, strength in
            guard strength > 0.01, let to = bodies.first(where: { $0.agent == link.to }) else { return nil }
            let from = link.from.flatMap { agent in bodies.first { $0.agent == agent } }
            return Beam(from: from?.position ?? .zero, to: to.position, start: link.from?.glow ?? Self.ember,
                        end: link.to.glow, strength: strength)
        }
    }

    /// The user turning the scene by hand. It drifts back on its own.
    mutating func drag(_ amount: SIMD2<Float>) {
        pull = simd_clamp(pull + amount, [-0.9, -0.3], [0.9, 0.45])
    }
    mutating func release() { pull = .zero }

    mutating func advance(by elapsed: Float, mood: VoiceMood) {
        let step = min(max(elapsed, 0), 0.1)
        // With reduced motion the scene still shows who is doing what, only without drift.
        time += step * (mood.still ? 0.12 : 1)
        func ease(_ value: Float, to target: Float, rate: Float) -> Float {
            target + (value - target) * exp(-rate * step)
        }
        let target: SIMD4<Float> = switch mood.phase {
        case .idle: [1, 0, 0, 0]
        case .connecting: [0.5, 0, 0, 0]
        case .listening: .zero
        case .hearing: [0, 1, 0, 0]
        case .thinking: [0, 0, 1, 0]
        case .speaking: [0, 0, 0, 1]
        }
        phase = target + (phase - target) * exp(-(mood.phase == .thinking ? 2.4 : 4.5) * step)
        connecting = ease(connecting, to: mood.phase == .connecting ? 1 : 0, rate: 2.5)

        let murmur = 0.45 + 0.35 * sin(time * 9) * sin(time * 5.3 + 1)
        let heard: Float = mood.measured ? mood.you : (mood.phase == .hearing ? murmur : 0)
        let said: Float = mood.measured ? mood.voice : (mood.phase == .speaking ? murmur : 0)
        // Rise fast, fall slowly, the way a meter reads naturally.
        you = ease(you, to: mood.phase.isLive ? heard : 0, rate: heard > you ? 26 : 7)
        voice = ease(voice, to: said, rate: said > voice ? 26 : 7)
        sampled += step
        while sampled > 1 / 45 {
            sampled -= 1 / 45
            history.removeLast()
            history.insert([mood.phase == .speaking ? 0 : you, voice], at: 0)
        }

        turn += (pull - turn) * (1 - exp(-6 * step))
        for index in bodies.indices {
            let agent = bodies[index].agent
            guard let figure = mood.figures.first(where: { $0.agent == agent }) else { continue }
            var body = bodies[index]
            if body.busy && !figure.working { body.flash = 1 }
            body.busy = figure.working
            body.flash = max(0, body.flash - step * 0.7)
            body.presence = ease(body.presence, to: figure.presence, rate: 3)
            body.working = ease(body.working, to: figure.working ? 1 : 0, rate: 3)
            body.spin += step * (mood.still ? 0.05 : 0.25 + body.working * 1.5)
            var home = agent.seat
            if figure.working { home *= 0.86 }
            // Partners lean toward their lead.
            if figure.working, let lead = figure.lead, lead != agent { home += (lead.seat - home) * 0.08 }
            home.y += sin(time * 0.7 + Float(index) * 1.7) * 0.07
            body.position += (home - body.position) * (1 - exp(-2.2 * step))
            bodies[index] = body
        }

        var wanted: Set<Link> = []
        for figure in mood.figures where figure.working {
            let lead = figure.lead ?? figure.agent
            wanted.insert(Link(from: lead == figure.agent ? nil : lead, to: figure.agent))
        }
        for link in wanted.union(links.keys) {
            let strength = ease(links[link] ?? 0, to: wanted.contains(link) ? 1 : 0, rate: 3)
            links[link] = strength < 0.005 && !wanted.contains(link) ? nil : strength
        }
    }
}

/// The scene's viewpoint, shared by the renderer and the labels so names stay on their agents.
struct VoiceCamera: Equatable {
    static let field: Float = 38 * .pi / 180
    let eye: SIMD3<Float>
    let forward: SIMD3<Float>
    let right: SIMD3<Float>
    let up: SIMD3<Float>
    let aspect: Float
    let distance: Float
    let projection: simd_float4x4

    init(turn: SIMD2<Float>, time: Float, aspect: Float) {
        // A slow sway shows the depth even when nothing is happening. Looking below the core lifts the scene
        // clear of the captions.
        self.init(target: [0, 0.05, 0], yaw: turn.x + sin(time * 0.13) * 0.09, pitch: 0.17 + turn.y + sin(time * 0.17 + 1) * 0.02,
                  distance: 9.6 * max(1, 1.5 / aspect), aspect: aspect)
    }

    init(target: SIMD3<Float>, yaw: Float, pitch: Float, distance: Float, aspect: Float) {
        let eye = target + distance * SIMD3(sin(yaw) * cos(pitch), sin(pitch), cos(yaw) * cos(pitch))
        let forward = normalize(target - eye)
        let right = normalize(cross(forward, [0, 1, 0]))
        let up = cross(right, forward)
        let scale = 1 / tan(Self.field / 2), near: Float = 0.1, far: Float = 100
        let view = simd_float4x4(rows: [
            SIMD4(right, -dot(right, eye)), SIMD4(up, -dot(up, eye)),
            SIMD4(-forward, dot(forward, eye)), [0, 0, 0, 1],
        ])
        let lens = simd_float4x4(rows: [
            [scale / aspect, 0, 0, 0], [0, scale, 0, 0],
            [0, 0, far / (near - far), near * far / (near - far)], [0, 0, -1, 0],
        ])
        self.eye = eye
        self.forward = forward
        self.right = right
        self.up = up
        self.aspect = aspect
        self.distance = distance
        projection = lens * view
    }

    /// A point in the view, from (0, 0) at the top left to (1, 1), and how much closer it is than the middle of the view.
    func place(_ point: SIMD3<Float>) -> (at: SIMD2<Float>, scale: Float)? {
        let clip = projection * SIMD4(point, 1)
        guard clip.w > 0.1 else { return nil }
        return ([(clip.x / clip.w + 1) / 2, (1 - clip.y / clip.w) / 2], distance / clip.w)
    }
}
