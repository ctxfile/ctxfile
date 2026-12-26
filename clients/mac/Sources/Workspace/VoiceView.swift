import MetalKit
import SwiftUI

/// Where each agent currently is on screen, so its name can follow it.
@MainActor @Observable final class VoicePlaces {
    private(set) var at: [Agent: CGPoint] = [:]
    func follow(_ stage: VoiceStage, _ camera: VoiceCamera, size: CGSize) {
        for body in stage.bodies {
            guard let spot = camera.place(body.position - [0, 0.70, 0]) else { continue }
            let point = CGPoint(x: Double(spot.at.x) * size.width, y: Double(spot.at.y) * size.height)
            if let old = at[body.agent], hypot(old.x - point.x, old.y - point.y) < 0.2 { continue }
            at[body.agent] = point
        }
    }
}

/// What someone is doing in the voice room. Any change starts the time until it comes to rest again.
struct Idle: Equatable {
    var waiting = false, touring = false, typing = false, draft = "", stirred = 0
    /// Nobody uses the room while it waits for its name, so only the scene has to stay.
    var rests: Bool { waiting && !touring && !typing && draft.isEmpty }
}

struct VoiceView: View {
    @Bindable var model: WorkspaceModel
    /// How long nothing has to happen before only the scene stays.
    var patience = Duration.seconds(15)
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var places = VoicePlaces()
    @State private var draft = ""
    @State private var selected: Agent?
    @State private var stirred = Date.now
    @State private var resting = false
    @FocusState private var typing: Bool
    private var voice: VoiceModel { model.voice }
    private var idle: Idle {
        Idle(waiting: voice.waiting, touring: voice.showsTour, typing: typing, draft: draft, stirred: Int(stirred.timeIntervalSince1970))
    }

    var body: some View {
        @Bindable var voice = model.voice
        ZStack {
            VoiceScene(voice: voice, places: places, still: still).accessibilityHidden(true)
            AgentLabels(voice: voice, places: places, selected: selected) { selected = selected == $0 ? nil : $0 }
            VStack(spacing: 0) {
                top.opacity(resting ? 0 : 1)
                Spacer(minLength: 0)
                HStack(alignment: .bottom, spacing: 28) {
                    conversation.frame(maxWidth: 560, alignment: .leading)
                    Spacer(minLength: 0)
                    cards.frame(width: voice.showsTour ? 372 : 312)
                }
            }.padding(EdgeInsets(top: 14, leading: 26, bottom: 24, trailing: 24))
        }
        .background(Color.dusk)
        .animation(still ? nil : .smooth(duration: 0.35), value: voice.state?.phase)
        .animation(still ? nil : .smooth(duration: 0.4), value: voice.cards.map(\.id))
        .animation(still ? nil : .smooth(duration: 0.3), value: selected)
        .animation(still ? nil : .smooth(duration: 0.4), value: voice.showsTour)
        .animation(still ? nil : .smooth(duration: 0.3), value: voice.state?.request)
        .animation(still ? nil : .smooth(duration: 0.35), value: voice.waiting)
        .animation(still ? nil : .easeInOut(duration: 1.2), value: resting)
        .onContinuousHover { _ in stirred = .now }
        .task(id: idle) {
            resting = false
            guard idle.rests else { return }
            do { try await Task.sleep(for: patience) } catch { return }
            resting = idle.rests
        }
        .task {
            voice.open()
            typing = voice.settings.provider == "practice"
        }
        .sheet(isPresented: $voice.showingSetup) { VoiceSetup(model: model) }
    }

    private var top: some View {
        HStack(spacing: 8) {
            Button { model.screen = .workspace } label: { Label("Workspace", systemImage: "chevron.left") }
                .buttonStyle(GlassButton()).padding(.leading, 56)
            Spacer()
            if let phone = voice.state?.screens.first(where: { $0.kind == .phone }) {
                Label("\(phone.name) connected", systemImage: "iphone").font(.callout).foregroundStyle(Color.ink.opacity(0.7))
                    .padding(.trailing, 6).transition(.opacity)
            }
            Menu {
                ForEach(model.surroundings.folders, id: \.self) { folder in
                    Button(URL(filePath: folder).lastPathComponent) { model.work(in: folder) }
                }
                if !model.surroundings.folders.isEmpty { Divider() }
                Button("Choose folder…") { model.project(openWorkspace: false) }
            } label: {
                Label(voice.state?.project.map { URL(filePath: $0).lastPathComponent } ?? "No project", systemImage: "folder")
            }.menuStyle(.button).buttonStyle(GlassButton()).fixedSize().disabled(model.locked)
                .help(model.locked ? "You can change the project once the answer in your workspace has arrived" : "The project agents work in")
            Button("Voice settings", systemImage: "slider.horizontal.3") { voice.showingSetup = true }
                .labelStyle(.iconOnly).buttonStyle(GlassButton()).help("Voice settings and phone")
        }
    }

    // MARK: Conversation

    @ViewBuilder private var conversation: some View {
        let state = voice.state
        VStack(alignment: .leading, spacing: 20) {
            if let message = voice.problem ?? state?.notice {
                Text(message).font(.system(size: 15)).foregroundStyle(Color.ink)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(Color.ember.opacity(0.28), in: RoundedRectangle(cornerRadius: 12))
                    .transition(.opacity)
            }
            if let lines = state?.lines, !lines.isEmpty { Captions(lines: lines, name: voice.name) } else if !voice.showsTour { welcome }
            controls.opacity(resting ? 0 : 1)
        }
        .shadow(color: Color.dusk.opacity(0.8), radius: 12)
    }

    private var welcome: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(voice.needsKey ? "Add a voice key to start talking." : voice.waiting ? "Say “Hey \(voice.name)”." : "Say a name and what you need.")
                .font(.system(size: 27, weight: .medium)).tracking(-0.4)
            if !voice.needsKey, !resting {
                ForEach([
                    "Hey Claude, what should we do next on this project?",
                    "Hey Grok, partner with ChatGPT on a name for it",
                    voice.settings.control ? "Open my email" : "What’s everyone working on?",
                ], id: \.self) { line in
                    Button("“\(line)”") {
                        draft = line
                        typing = true
                    }.buttonStyle(.plain).font(.system(size: 15)).foregroundStyle(Color.frost.opacity(0.85))
                }
            }
        }.foregroundStyle(Color.ink)
    }

    private var controls: some View {
        HStack(spacing: 10) {
            if voice.needsKey {
                Button("Add key") { voice.showingSetup = true }.buttonStyle(MainButton())
                Button("Try it by typing") {
                    voice.change { $0.provider = "practice" }
                    typing = true
                }.buttonStyle(GlassButton(large: true))
            } else {
                talk
                HStack(spacing: 8) {
                    TextField("Message", text: $draft, prompt: Text("Or type it").foregroundStyle(Color.ink.opacity(0.55)))
                        .textFieldStyle(.plain).font(.system(size: 15)).focused($typing).onSubmit(send)
                    if !draft.isEmpty {
                        Button("Send", systemImage: "arrow.up", action: send).labelStyle(.iconOnly).buttonStyle(.plain)
                            .font(.system(size: 14, weight: .bold)).foregroundStyle(.white).frame(width: 28, height: 28).background(Color.ember, in: Circle())
                    }
                }
                .padding(.leading, 18).padding(.trailing, 8).frame(minHeight: 44).frame(maxWidth: 380)
                .background(typing ? Color.glassPressed : .glass, in: Capsule())
                .overlay(Capsule().strokeBorder(Color.ink.opacity(typing ? 0.34 : 0.14)))
            }
            Button("Interrupt") { voice.interrupt() }.keyboardShortcut(.cancelAction).opacity(0).frame(width: 0, height: 0)
                .accessibilityHidden(true)
        }.foregroundStyle(Color.ink)
    }

    @ViewBuilder private var talk: some View {
        let state = voice.state
        if !voice.live {
            Button(voice.provider?.typed == true ? "Start" : "Start talking") { Task { await voice.begin() } }
                .buttonStyle(MainButton()).disabled(state == nil)
            if voice.settings.wake, voice.provider?.typed == false {
                Text(voice.status).font(.system(size: 15, weight: .medium)).contentTransition(.opacity)
                mute
            }
        } else if let phone = state?.remote {
            Button("Move here from \(phone.name)") { Task { await voice.begin() } }.buttonStyle(MainButton())
        } else {
            Text(voice.status).font(.system(size: 15, weight: .medium)).contentTransition(.opacity)
                .frame(minWidth: 84, alignment: .leading)
            if state?.provider.typed == false { mute }
            Button("End") { voice.end() }.buttonStyle(GlassButton(large: true))
        }
    }

    private var mute: some View {
        Button(voice.muted ? "Unmute" : "Mute", systemImage: voice.muted ? "mic.slash.fill" : "mic.fill") { voice.mute() }
            .labelStyle(.iconOnly).buttonStyle(GlassButton(large: true, on: voice.muted)).help(voice.muted ? "Unmute" : "Mute")
    }

    private func send() {
        let text = draft
        // What they changed in the meantime is theirs, too.
        Task { if await voice.say(text), draft == text { draft = "" } }
    }

    // MARK: Work

    private var cards: some View {
        VStack(spacing: 10) {
            if let request = voice.state?.request {
                RequestCard(request: request) { voice.answer(request, allow: $0) }.id(request.id)
                    .transition(.move(edge: .trailing).combined(with: .opacity))
            }
            if voice.showsTour { TourCard(model: model).transition(.move(edge: .trailing).combined(with: .opacity)) }
            if let worker = voice.state?.agents.first(where: { $0.id == selected }) {
                AgentCard(worker: worker, preferences: voice.state?.preferences ?? [:]) {
                    draft = "Hey \(worker.id.name), "
                    typing = true
                    selected = nil
                } choose: {
                    model.panel = .settings(worker.id)
                } connect: {
                    model.screen = .connections
                } close: {
                    selected = nil
                }.id(worker.id).transition(.move(edge: .trailing).combined(with: .opacity))
            }
            ForEach(voice.cards) { job in
                let thread = job.thread.flatMap(model.conversation)
                JobCard(job: job, steps: voice.state?.agents.filter { $0.job == job.id } ?? [],
                        open: thread.map { thread in { model.visit(thread) } }) {
                    voice.cancel(job.id)
                } finish: {
                    voice.finish(job.id)
                } hide: {
                    voice.hide(job.id)
                }.transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
    }
}

/// The last thing each side said. Yours is quiet, the reply is what you came for.
struct Captions: View {
    let lines: [VoiceState.Line]
    var name = VoiceState.unnamed

    /// The latest sentences that fit. A caption follows the voice, and the whole reply is in the thread.
    nonisolated static func recent(_ text: String, limit: Int = 170) -> String {
        var sentences: [String] = []
        text.enumerateSubstrings(in: text.startIndex..., options: .bySentences) { sentence, _, _, _ in
            let sentence = (sentence ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !sentence.isEmpty { sentences.append(sentence) }
        }
        var kept = sentences.popLast() ?? ""
        while let sentence = sentences.popLast(), kept.count + sentence.count < limit { kept = sentence + " " + kept }
        return kept
    }

    /// What to show. A reply before the latest question has answered an earlier one, unless it is still being spoken.
    /// The order counts and not the numbers, because a question that is understood late still comes before its answer.
    nonisolated static func latest(_ lines: [VoiceState.Line]) -> (you: VoiceState.Line?, reply: VoiceState.Line?) {
        let you = lines.lastIndex { $0.who == .you }, reply = lines.lastIndex { $0.who == .voice }
        let shown = reply.flatMap { $0 > (you ?? -1) || !lines[$0].final ? lines[$0] : nil }
        return (you.map { lines[$0] }, shown)
    }

    var body: some View {
        let (you, reply) = Self.latest(lines)
        VStack(alignment: .leading, spacing: 10) {
            if let you {
                Text(you.text).font(.system(size: 16)).foregroundStyle(Color.frost).lineLimit(2).truncationMode(.head)
                    .accessibilityLabel("You said: \(you.text)")
            }
            if let reply {
                Text(Self.recent(reply.text)).font(.system(size: 25, weight: .medium)).tracking(-0.35).lineSpacing(3)
                    .foregroundStyle(Color.ink).lineLimit(4).truncationMode(.head).textSelection(.enabled)
                    .accessibilityLabel("\(name) said: \(reply.text)")
            }
        }.fixedSize(horizontal: false, vertical: true)
    }
}

private struct AgentLabels: View {
    let voice: VoiceModel
    let places: VoicePlaces
    let selected: Agent?
    let open: (Agent) -> Void

    var body: some View {
        ForEach(voice.state?.agents ?? [], id: \.id) { worker in
            if let point = places.at[worker.id] {
                let note = worker.note
                let model = worker.details?.model?.name
                Button { open(worker.id) } label: {
                    VStack(spacing: 2) {
                        Text(worker.id.name).font(.system(size: 13, weight: .semibold)).fontWidth(.expanded)
                            .foregroundStyle(Color.ink.opacity(worker.availability == .missing ? 0.5 : 0.92))
                        // What needs attention comes first. Otherwise, which model would answer.
                        if let line = note ?? model {
                            Text(line).font(.system(size: 12)).foregroundStyle(Color.ink.opacity(0.66)).lineLimit(1)
                                .contentTransition(.opacity)
                        }
                    }
                    .padding(.vertical, 5).frame(width: 170).frame(minHeight: 44, alignment: .top).contentShape(Rectangle())
                    .background(Color.ink.opacity(selected == worker.id ? 0.1 : 0), in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .accessibilityLabel([worker.id.name, note ?? "ready", model].compactMap(\.self).joined(separator: ", "))
                .accessibilityHint("Shows its model and details")
                .position(x: point.x, y: point.y + 22)
            }
        }
    }
}

struct MainButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)
            .padding(.horizontal, 22).frame(minHeight: 44)
            .background(LinearGradient(colors: [Color(red: 0.808, green: 0.286, blue: 0.071), Color(red: 0.737, green: 0.220, blue: 0.059)],
                                       startPoint: .top, endPoint: .bottom), in: Capsule())
            .overlay(Capsule().strokeBorder(Color.ink.opacity(0.25)))
            .opacity(enabled ? (configuration.isPressed ? 0.8 : 1) : 0.5)
            .scaleEffect(configuration.isPressed ? 0.97 : 1).animation(.snappy(duration: 0.15), value: configuration.isPressed)
    }
}

struct GlassButton: ButtonStyle {
    var large = false
    var on = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.system(size: large ? 15 : 13, weight: .medium)).foregroundStyle(on ? .white : Color.ink)
            .padding(.horizontal, large ? 16 : 11).frame(minHeight: large ? 44 : 30)
            .background(on ? Color.filled : configuration.isPressed ? .glassPressed : .glass, in: Capsule())
            .overlay(Capsule().strokeBorder(Color.ink.opacity(0.14))).contentShape(Capsule()).opacity(enabled ? 1 : 0.5)
            .animation(.snappy(duration: 0.15), value: configuration.isPressed)
    }
}

/// Shown on every other screen while a conversation is going, so it is never running unnoticed.
struct VoicePill: View {
    let voice: VoiceModel
    let open: () -> Void
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        HStack(spacing: 12) {
            Button(action: open) {
                HStack(spacing: 10) {
                    TimelineView(.animation(minimumInterval: 1 / 30, paused: still)) { frame in
                        let level = Double(max(voice.levels.you, voice.levels.voice))
                        let time = frame.date.timeIntervalSinceReferenceDate
                        HStack(spacing: 3) {
                            ForEach(0..<5, id: \.self) { bar in
                                Capsule().fill(voice.levels.you > voice.levels.voice ? Color.frost : Color.ember)
                                    .frame(width: 3, height: 5 + level * (10 + 7 * sin(time * 9 + Double(bar) * 1.4)))
                            }
                        }.frame(height: 24)
                    }
                    Text(voice.state?.remote.map { "\(voice.named ? voice.name : "Voice") on \($0.name)" } ?? (voice.live ? "\(voice.named ? voice.name : "Voice") is on" : voice.status)).font(.system(size: 13, weight: .medium))
                }
            }.buttonStyle(.plain).accessibilityHint("Opens voice mode")
            if voice.live { ConversationButton(voice: voice, short: true).buttonStyle(GlassButton()) } else {
                Button("Mute", systemImage: "mic.fill") { voice.mute() }.labelStyle(.iconOnly).buttonStyle(GlassButton()).help("Mute")
            }
        }
        .foregroundStyle(Color.ink).padding(.leading, 16).padding(.trailing, 7).padding(.vertical, 6)
        .background(Color.dusk.opacity(0.94), in: Capsule()).overlay(Capsule().strokeBorder(Color.ink.opacity(0.14)))
        .shadow(color: .black.opacity(0.22), radius: 14, y: 5)
    }
}

/// Starts the conversation or ends it. One on a phone can only be ended there, or moved here first.
struct ConversationButton: View {
    let voice: VoiceModel
    /// Next to a text that says where it is.
    var short = false
    var body: some View {
        if let phone = voice.state?.remote, voice.live {
            let move = "Move here from \(phone.name)"
            Button(short ? "Move here" : move) { Task { await voice.begin() } }.accessibilityLabel(move)
        } else if voice.live {
            Button(short ? "End" : "End conversation") { voice.end() }
        } else {
            Button("Start talking") { Task { await voice.begin() } }
        }
    }
}

// MARK: Scene

private struct VoiceScene: NSViewRepresentable {
    let voice: VoiceModel
    let places: VoicePlaces
    let still: Bool

    func makeNSView(context: Context) -> StageView { StageView() }
    func updateNSView(_ view: StageView, context: Context) {
        guard let renderer = view.renderer else { return }
        renderer.mood = { [voice, still] in VoiceMood(voice.state, levels: voice.levels, still: still) }
        renderer.moved = { [places, weak view] stage, camera in
            if let view { places.follow(stage, camera, size: view.bounds.size) }
        }
    }
}

/// Dragging turns the scene.
private final class StageView: SceneView {
    let renderer = VoiceRenderer.shared

    init() { super.init(renderer: renderer) }

    override func mouseDragged(with event: NSEvent) {
        renderer?.drag([Float(-event.deltaX) * 0.005, Float(event.deltaY) * 0.004])
    }
    override func mouseUp(with event: NSEvent) { renderer?.release() }
}
