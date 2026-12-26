import SwiftUI

/// The steps of setting up the voice, in the order they are shown.
enum TourStep: Int, CaseIterable, Comparable, Sendable {
    case hello, service, name, call, work, powers, look, done
    static func < (one: Self, other: Self) -> Bool { one.rawValue < other.rawValue }
}

/// Which steps this Mac needs, and where to go from each.
struct TourPath: Equatable {
    /// The voice service has no key yet.
    var needsKey = false
    /// Nothing to train when requests are typed, or when this Mac can't recognize a name.
    var hears = true

    func has(_ step: TourStep) -> Bool {
        switch step {
        case .service: needsKey
        case .call: hears
        default: true
        }
    }
    func next(after step: TourStep) -> TourStep { TourStep.allCases.first { $0 > step && has($0) } ?? .done }
    func back(from step: TourStep) -> TourStep { TourStep.allCases.last { $0 < step && has($0) } ?? .hello }
    var count: Int { TourStep.allCases.count(where: has) }
    func position(of step: TourStep) -> Int { TourStep.allCases.count { $0 < step && has($0) } }
}

/// Sets up the voice next to the conversation. Every step can be answered out loud or by hand, and moves on by itself.
struct TourCard: View {
    @Bindable var model: WorkspaceModel
    @State private var step: TourStep
    @State private var name = ""
    @State private var key = ""
    @FocusState private var writing: Bool
    @Environment(\.accessibilityReduceMotion) private var still
    private var voice: VoiceModel { model.voice }
    private var path: TourPath {
        TourPath(needsKey: voice.needsKey || step == .service, hears: voice.canListen && voice.provider?.typed != true)
    }
    private var calls: Int { voice.state?.setup?.calls ?? 0 }

    init(model: WorkspaceModel, from step: TourStep = .hello) {
        self.model = model
        _step = State(initialValue: step)
    }
    private var greeting: String { "Hey \(voice.name)" }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 5) {
                ForEach(0..<path.count, id: \.self) { index in
                    Capsule().fill(index <= path.position(of: step) ? Color.ember : Color.ink.opacity(0.16)).frame(height: 4)
                }
                Button("Close setup", systemImage: "xmark", action: voice.endTour).labelStyle(.iconOnly).buttonStyle(GlassButton()).padding(.leading, 8)
            }.accessibilityElement(children: .contain)
            page.id(step).transition(.asymmetric(insertion: .offset(x: 26).combined(with: .opacity), removal: .opacity))
            if let problem = voice.problem ?? voice.state?.notice {
                Text(problem).font(.system(size: 13)).foregroundStyle(Color.warning).fixedSize(horizontal: false, vertical: true)
            }
            footer
        }
        .foregroundStyle(Color.ink).padding(20).frame(maxWidth: .infinity, alignment: .leading)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
        .overlay(RoundedRectangle(cornerRadius: 22).strokeBorder(Color.ink.opacity(0.12)))
        .animation(still ? nil : .smooth(duration: 0.35), value: step)
        .animation(still ? nil : .bouncy(duration: 0.4), value: calls)
        .onAppear { name = voice.named ? voice.name : "" }
        // What was said or clicked elsewhere counts too, so the card keeps up with the conversation.
        .onChange(of: voice.name) {
            name = voice.name
            if voice.named, step <= .name { step = path.next(after: .name) }
        }
        .onChange(of: voice.needsKey) { if !voice.needsKey, step == .service { step = path.next(after: .service) } }
        .onChange(of: voice.settings.wake) { if voice.settings.wake, step == .call { step = path.next(after: .call) } }
        .onChange(of: voice.state?.preferences) { reach(.work) }
        .onChange(of: model.look) { reach(.look) }
    }

    /// Moves along when the voice is ahead of the card.
    private func reach(_ target: TourStep) { if voice.live, step != .hello, step < target { step = target } }
    private func forward() { step = path.next(after: step) }

    // MARK: Steps

    private func title(_ text: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(text).font(.system(size: 23, weight: .medium)).tracking(-0.4).accessibilityAddTraits(.isHeader)
            Text(detail).font(.system(size: 14)).lineSpacing(2).foregroundStyle(Color.ink.opacity(0.72))
        }.fixedSize(horizontal: false, vertical: true)
    }
    private func note(_ text: String) -> some View {
        Text(text).font(.system(size: 12)).foregroundStyle(Color.ink.opacity(0.62)).fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var page: some View {
        VStack(alignment: .leading, spacing: 16) {
            switch step {
            case .hello:
                title("Make this voice yours", "Give it a name, teach it how you say it, and tell it who does what. It takes about a minute, and you can change everything later.")
            case .service:
                title("Connect a voice", "Your voice agent speaks through \(voice.provider?.label ?? "a voice service") with your own key.")
                SecureField("API key", text: $key, prompt: Text("Paste your key")).textFieldStyle(.roundedBorder).onSubmit(saveKey)
                HStack(spacing: 14) {
                    if let page = voice.provider?.keyPage { Link("Get a key", destination: page) }
                    Button("Try it by typing") {
                        voice.change { $0.provider = "practice" }
                        step = .name
                    }.buttonStyle(.plain).foregroundStyle(Color.frost)
                }.font(.system(size: 13, weight: .medium))
                note("The key stays in this Mac’s Keychain.")
            case .name:
                title("What should it be called?", "“Hey” and this name always reach your voice agent. Claude, Grok and the others keep their own names.")
                TextField("Name", text: $name, prompt: Text("A name of your own")).textFieldStyle(.plain)
                    .font(.system(size: 21, weight: .medium)).focused($writing).onSubmit(saveName)
                    .padding(.horizontal, 14).frame(minHeight: 46).background(Color.glass, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color.ink.opacity(writing ? 0.4 : 0.16)))
                    .onAppear { writing = true }
                HStack(spacing: 7) {
                    ForEach(["Jarvis", "Nova", "Atlas", "Juno"], id: \.self) { idea in
                        Button(idea) { name = idea }.buttonStyle(GlassButton())
                    }
                }
            case .call: calling
            case .work:
                title("Who does what?", "For when you don’t name an agent. Pick one, or be asked each time.")
                VStack(spacing: 9) {
                    ForEach(WorkKind.allCases) { kind in
                        HStack {
                            Text(kind.title).font(.system(size: 14, weight: .medium)).accessibilityHidden(true)
                            Spacer()
                            PreferenceMenu(voice: voice, kind: kind).labelsHidden().fixedSize()
                        }
                    }
                }
            case .powers:
                title("What may agents do?", "They can always answer and read. The rest is up to you.")
                PowerToggle(title: "Change files in my projects", detail: "One agent at a time, when you ask for a change.", on: voice.binding(\.edits))
                PowerToggle(title: "Use this Mac", detail: "Claude or ChatGPT can open apps and websites, click and type. They ask before anything that sends, buys or deletes.", on: voice.binding(\.control))
            case .look:
                title("Light or dark?", "The whole app follows, with every animation.")
                LookPicker(look: $model.look)
            case .done:
                title(voice.named ? "\(voice.name) is ready" : "You’re ready", voice.attentive ? "Leave ctxfile running and just say it." : "Start talking with the button or ⌘J.")
                VStack(alignment: .leading, spacing: 9) {
                    ForEach(examples, id: \.self) { Text("“\($0)”").foregroundStyle(Color.frost) }
                }.font(.system(size: 15, weight: .medium)).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var examples: [String] {
        let call = voice.attentive ? greeting + ", " : ""
        return [call + (voice.settings.control ? "open my email" : call.isEmpty ? "What’s everyone working on?" : "what’s everyone working on?"), "Hey Grok, partner with ChatGPT on this", "\(voice.name), mute"]
    }

    @ViewBuilder private var calling: some View {
        let learned = calls >= VoiceState.Setup.calls
        title(learned ? "Okay, got it" : "Say “\(greeting)”", learned
            ? "This Mac knows how you say it. Should it always listen for “\(greeting)”?"
            : voice.live ? "Three times, the way you’d normally say it." : "Your voice agent listens and checks that it understands you. Say it three times.")
        HStack(spacing: 14) {
            ForEach(0..<VoiceState.Setup.calls, id: \.self) { index in
                let heard = index < calls
                Image(systemName: heard ? "checkmark" : "waveform").font(.system(size: 17, weight: .bold))
                    .foregroundStyle(heard ? .white : Color.ink.opacity(0.4)).frame(width: 52, height: 52)
                    .background(heard ? Color.ember : Color.glass, in: Circle())
                    .overlay(Circle().strokeBorder(Color.ink.opacity(heard ? 0 : 0.18)))
                    .scaleEffect(heard ? 1.06 : 1).contentTransition(.symbolEffect(.replace))
            }
        }.accessibilityElement().accessibilityLabel("Heard \(calls) of \(VoiceState.Setup.calls)")
        if learned {
            HStack(spacing: 8) {
                Button("Always listen") { listen(true) }.buttonStyle(MainButton())
                Button("Only when I start it") { listen(false) }.buttonStyle(GlassButton(large: true))
            }
            note("While it waits, this Mac recognizes the name by itself. Nothing is sent or billed until it hears it. The Mac stays awake, and macOS shows its orange microphone dot.")
        } else if !voice.live {
            Button("Start the test") { Task { await voice.begin() } }.buttonStyle(MainButton())
        }
    }

    // MARK: Moving on

    private var footer: some View {
        HStack(spacing: 8) {
            if step > .hello, step < .done { Button("Back") { step = path.back(from: step) }.buttonStyle(GlassButton(large: true)) }
            Spacer(minLength: 0)
            switch step {
            case .hello:
                if voice.needsKey || voice.provider?.typed != false {
                    Button("Get started", action: start).buttonStyle(MainButton())
                } else {
                    Button("Click through it", action: start).buttonStyle(GlassButton(large: true))
                    Button("Talk it through") {
                        Task { await voice.tour() }
                        forward()
                    }.buttonStyle(MainButton())
                }
            case .service: Button("Save key", action: saveKey).buttonStyle(MainButton()).disabled(key.isEmpty)
            case .name: Button("Continue", action: saveName).buttonStyle(MainButton()).disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
            case .call: if calls < VoiceState.Setup.calls { Button("Skip", action: forward).buttonStyle(GlassButton(large: true)) }
            case .work, .powers, .look: Button("Continue", action: forward).buttonStyle(MainButton())
            case .done: Button("Done", action: voice.endTour).buttonStyle(MainButton())
            }
        }
    }

    /// The choice may be the one that was made before, so the card doesn't wait for the setting to change.
    private func listen(_ on: Bool) {
        Task {
            if await voice.attend(on), step == .call { forward() }
        }
    }
    private func start() {
        Task { await voice.tour(aloud: false) }
        forward()
    }
    private func saveKey() {
        if voice.save(key: key) { key = "" }
    }
    private func saveName() {
        let words = name.trimmingCharacters(in: .whitespaces)
        guard !words.isEmpty else { return }
        // The card moves on when the station has taken the name.
        if words == voice.name { forward() } else { voice.rename(words) }
    }
}

// MARK: Parts shared with the settings

/// Who gets one kind of work.
struct PreferenceMenu: View {
    let voice: VoiceModel
    let kind: WorkKind
    var body: some View {
        Picker(kind.title, selection: Binding(get: { voice.state?.preferences?[kind] }, set: { voice.prefer($0, for: kind) })) {
            Text("No preference").tag(Preferred?.none)
            Text("Ask me").tag(Preferred?.some(.ask))
            ForEach(Agent.web) { Text($0.name).tag(Preferred?.some(.agent($0))) }
        }.disabled(voice.state == nil)
    }
}

private struct PowerToggle: View {
    let title, detail: String
    @Binding var on: Bool
    var body: some View {
        Toggle(isOn: $on) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.system(size: 15, weight: .medium))
                Text(detail).font(.system(size: 13)).foregroundStyle(Color.ink.opacity(0.66)).fixedSize(horizontal: false, vertical: true)
            }.frame(maxWidth: .infinity, alignment: .leading)
        }.toggleStyle(.switch).tint(Color.accent)
    }
}

extension VoiceModel {
    func binding(_ setting: WritableKeyPath<VoiceSettings, Bool>) -> Binding<Bool> {
        Binding(get: { self.settings[keyPath: setting] }, set: { on in self.change { $0[keyPath: setting] = on } })
    }
}

/// Small pictures of the scene by day, by night, and half of each.
struct LookPicker: View {
    @Binding var look: Look
    private static let day = LinearGradient(colors: [Color(red: 0.97, green: 0.93, blue: 0.90), Color(red: 0.82, green: 0.87, blue: 0.93)], startPoint: .top, endPoint: .bottom)
    private static let night = LinearGradient(colors: [Color(red: 0.05, green: 0.09, blue: 0.20), Color(red: 0.17, green: 0.09, blue: 0.13)], startPoint: .top, endPoint: .bottom)

    var body: some View {
        HStack(spacing: 10) {
            ForEach([Look.light, .dark, .system]) { choice in
                Button { look = choice } label: {
                    VStack(spacing: 7) {
                        ZStack {
                            Rectangle().fill(choice == .dark ? Self.night : Self.day)
                            if choice == .system { Rectangle().fill(Self.night).mask(alignment: .trailing) { GeometryReader { Rectangle().frame(width: $0.size.width / 2).offset(x: $0.size.width / 2) } } }
                            Circle().fill(Color.ember).frame(width: 22, height: 22)
                        }
                        .frame(height: 62).clipShape(RoundedRectangle(cornerRadius: 12))
                        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(look == choice ? Color.accent : Color.primary.opacity(0.15), lineWidth: look == choice ? 2.5 : 1))
                        Text(choice.title).font(.system(size: 13, weight: look == choice ? .semibold : .regular))
                    }.frame(maxWidth: .infinity).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel(choice.title).accessibilityAddTraits(look == choice ? .isSelected : [])
            }
        }
    }
}

/// An agent needs a yes before its next step. Nothing happens until someone answers.
struct RequestCard: View {
    let request: VoiceState.Request
    let answer: (Bool) -> Void
    /// How tall all the words are. They name everything that would be sent, so they scroll when they'd push the answers away.
    @State private var tall: CGFloat = 20
    private static let room: CGFloat = 240

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack(alignment: .top, spacing: 11) {
                AgentMark(agent: request.agent, size: 30)
                ScrollView {
                    Text(request.text).font(.system(size: 15, weight: .medium)).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
                        .onGeometryChange(for: CGFloat.self, of: \.size.height) { tall = $0 }
                }
                .frame(height: min(tall, Self.room)).scrollBounceBehavior(.basedOnSize).scrollIndicatorsFlash(onAppear: true)
            }
            if tall > Self.room {
                Label("Scroll to read all of it", systemImage: "arrow.down").font(.system(size: 13, weight: .medium)).foregroundStyle(Color.emberInk)
            }
            HStack(spacing: 8) {
                Button("Don’t allow") { answer(false) }.buttonStyle(GlassButton(large: true))
                Button("Allow") { answer(true) }.buttonStyle(GlassButton(large: true, on: true))
            }.frame(maxWidth: .infinity, alignment: .trailing)
        }
        .foregroundStyle(Color.ink).padding(15).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Color.accent.opacity(0.7), lineWidth: 1.5))
        .shadow(color: .black.opacity(0.18), radius: 16, y: 6)
        .accessibilityElement(children: .contain).accessibilityLabel("\(request.agent.name) needs your answer")
    }
}
