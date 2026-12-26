import Foundation
import SwiftUI
import os

struct VoiceSettings: Codable, Equatable {
    struct Choice: Codable, Equatable {
        var model = "", voice = ""
        /// Why the station can't use it.
        var problem: String? {
            let long = VoiceConfiguration.takes(model) ? VoiceConfiguration.takes(voice) ? nil : "voice" : "model"
            return long.map { "The name of that \($0) is too long. Check it in voice settings." }
        }
    }
    var provider = "grok"
    /// Model and voice, remembered per provider. Empty means the provider's default.
    var choices: [String: Choice] = [:]
    var edits = false
    /// Agents may use this Mac's apps. Only a click on this Mac turns it on.
    var control = false
    var phone = false
    /// Listen for the voice's name between conversations.
    var wake = false
    /// Turned off by hand or by voice. Nothing listens until the user turns it on again.
    var muted = false
    /// How this Mac spells each name when the user says it, learned during setup.
    var spellings: [String: [String]] = [:]
    /// Whether the user has been shown around.
    var welcomed = false

    init() {}
    /// Settings saved by an older version miss what came later.
    init(from decoder: any Decoder) throws {
        let saved = try decoder.container(keyedBy: CodingKeys.self)
        provider = try saved.decodeIfPresent(String.self, forKey: .provider) ?? provider
        choices = try saved.decodeIfPresent([String: Choice].self, forKey: .choices) ?? choices
        edits = try saved.decodeIfPresent(Bool.self, forKey: .edits) ?? edits
        control = try saved.decodeIfPresent(Bool.self, forKey: .control) ?? control
        phone = try saved.decodeIfPresent(Bool.self, forKey: .phone) ?? phone
        wake = try saved.decodeIfPresent(Bool.self, forKey: .wake) ?? wake
        muted = try saved.decodeIfPresent(Bool.self, forKey: .muted) ?? muted
        spellings = try saved.decodeIfPresent([String: [String]].self, forKey: .spellings) ?? spellings
        welcomed = try saved.decodeIfPresent(Bool.self, forKey: .welcomed) ?? welcomed
    }

    private static let name = "voice"
    static func load(_ store: UserDefaults) -> VoiceSettings {
        store.data(forKey: name).flatMap { try? JSONDecoder().decode(VoiceSettings.self, from: $0) } ?? VoiceSettings()
    }
    func save(_ store: UserDefaults) {
        if let data = try? JSONEncoder().encode(self) { store.set(data, forKey: Self.name) }
    }
}

/// What agents should know about the app at this moment.
struct VoiceSurroundings: Equatable {
    var thread = UUID()
    var models: [String: String] = [:]
    var root: String?
    var folders: [String] = []
    var reference = ""
    var memory = false
    var isPrivate = false
}

/// Each voice provider's key, kept in the Keychain. Tests keep them in memory.
struct VoiceKeys: Sendable {
    var read: @Sendable (String) throws -> String?
    var write: @Sendable (String?, String) throws -> Void
    static let keychain = VoiceKeys(
        read: { try Keychain.read("voice." + $0).map { String(decoding: $0, as: UTF8.self) } },
        write: { try Keychain.set($0.map { Data($0.utf8) }, for: "voice." + $1) })
}

/// The app's side of voice mode. The station holds the conversation. This starts it, tells it about
/// the workspace, and lends it this Mac's microphone and speaker.
@MainActor @Observable final class VoiceModel {
    private(set) var state: VoiceState?
    private(set) var providers: [VoiceProviderInfo] = []
    private(set) var link: String?
    private(set) var linkProblem: String?
    private(set) var problem: String?
    private(set) var settings: VoiceSettings
    private(set) var hasKey = false
    private(set) var hidden: Set<String> = []
    /// The sheet with every setting.
    var showingSetup = false
    /// The guided tour in the voice room.
    private(set) var touring = false

    @ObservationIgnored var surroundings: () -> VoiceSurroundings = { VoiceSurroundings() }
    @ObservationIgnored var show: (Screen) -> Void = { _ in }
    @ObservationIgnored var finished: (FinishedJob) -> Void = { _ in }
    @ObservationIgnored var restyle: (Look) -> Void = { _ in }
    /// An agent waits for a yes or no.
    @ObservationIgnored var asked: () -> Void = {}

    /// Who gets what the microphone hears.
    private struct Route { var station = false, name = false }
    private struct Listening: Equatable { let matcher: NameMatcher, practicing: Bool }
    /// Missing when this Mac can't recognize a name by itself.
    @ObservationIgnored private let names: (any NameListening)?
    @ObservationIgnored private let route = OSAllocatedUnfairLock(initialState: Route())
    @ObservationIgnored private var listening: Listening?
    /// The microphone may be used. Asked when the user turns listening on.
    private var microphone = false
    /// Listening failed. It is tried again when the user asks for it.
    private var deaf = false
    /// When the name was called, until the station has taken over.
    @ObservationIgnored private var answering: Date?
    /// Counts the choices about listening for the name, because macOS may still be asking about an earlier one.
    @ObservationIgnored private var choices = 0
    /// A typed message waits for macOS to ask about the microphone.
    @ObservationIgnored private var sending = false
    @ObservationIgnored private let sound: any VoiceSound
    @ObservationIgnored private let launch: () throws -> any VoiceConnection
    @ObservationIgnored private let allowed: () async -> Bool
    @ObservationIgnored private let keys: VoiceKeys
    @ObservationIgnored private let store: UserDefaults
    private var connection: (any VoiceConnection)?
    @ObservationIgnored private var started = Date.distantPast
    @ObservationIgnored private let clock: () -> Date
    @ObservationIgnored private var sent: VoiceConfiguration?
    /// The provider whose key macOS wouldn't hand over. Not asked for again until the user starts.
    @ObservationIgnored private var refused: String?
    @ObservationIgnored private var use: VoiceUse?
    /// Count what the hardware and the recognizer were asked to do. They fail later, when it may be about something else by now.
    @ObservationIgnored private var sounds = 0
    @ObservationIgnored private var hearings = 0
    @ObservationIgnored private var awake: (options: ProcessInfo.ActivityOptions, token: any NSObjectProtocol)?

    init(sound: any VoiceSound = VoiceAudio(), names: (any NameListening)? = VoiceModel.listener, launch: @escaping () throws -> any VoiceConnection = VoiceStation.bundled,
         allowed: @escaping () async -> Bool = VoiceAudio.allowed, keys: VoiceKeys = .keychain, store: UserDefaults = .standard, clock: @escaping () -> Date = { .now }) {
        self.sound = sound
        self.names = names
        self.launch = launch
        self.allowed = allowed
        self.keys = keys
        self.store = store
        self.clock = clock
        settings = VoiceSettings.load(store)
    }

    var running: Bool { connection != nil }
    var live: Bool { state?.phase.isLive == true }
    var levels: VoiceLevels { sound.levels }
    var provider: VoiceProviderInfo? { providers.first { $0.id == settings.provider } }
    var choice: VoiceSettings.Choice { settings.choices[settings.provider] ?? .init() }
    var needsKey: Bool { provider?.needsKey == true && !hasKey }

    static var listener: (any NameListening)? {
        if #available(macOS 26.0, *) { NameListener(recognize: LocalSpeech.recognize) } else { nil }
    }
    var canListen: Bool { names != nil }
    var name: String { state?.name ?? VoiceState.unnamed }
    var named: Bool { name != VoiceState.unnamed }
    /// Whether calling the name starts a conversation whenever none is going on.
    var attentive: Bool {
        settings.wake && !settings.muted && names != nil && microphone && !deaf && named && !needsKey && provider?.typed == false
    }
    /// Listening for the name right now.
    var waiting: Bool { attentive && running && !live }
    /// What the station hears of it. A station that knows this Mac listens speaks up by itself when work is done, and
    /// between conversations that would open a paid one and send the result before anyone called the name.
    private var maySpeakUp: Bool { attentive && live }
    var muted: Bool { settings.muted || state?.muted == true }
    /// What it is doing, in a word or two.
    var status: String {
        if !live { return settings.wake && settings.muted ? "Muted" : waiting ? "Waiting for “Hey \(name)”" : "Off" }
        if muted { return "Muted" }
        return switch state?.phase ?? .idle {
        case .idle: "Off"
        case .connecting: "Connecting"
        case .listening: state?.provider.typed == true ? "Ready" : "Listening"
        case .hearing: "Hearing you"
        case .thinking: "Thinking"
        case .speaking: "Speaking"
        }
    }
    /// Working jobs first, then the latest results that haven't been put away.
    var cards: [VoiceState.Job] {
        let jobs = state?.jobs ?? []
        let done = jobs.filter { $0.state != .working && $0.state != .stopped && !hidden.contains($0.id) }
        return jobs.filter { $0.state == .working } + done.suffix(2).reversed()
    }

    // MARK: Station

    func open() {
        guard connection == nil else { return }
        do {
            let connection = try launch()
            self.connection = connection
            started = clock()
            sent = nil
            problem = nil
            // A new station numbers its jobs from one again.
            hidden = []
            refresh()
            if settings.wake { Task { await allowListening() } }
            Task { [weak self] in
                for await frame in connection.frames { self?.receive(frame) }
                self?.ended()
            }
        } catch {
            problem = (error as? WorkspaceFailure ?? .helper).message
        }
    }

    /// Sends the current settings and workspace, if anything changed since last time.
    func refresh() {
        guard let connection else { return }
        let now = surroundings()
        var value = VoiceConfiguration(provider: settings.provider)
        if refused != settings.provider {
            refused = nil
            do { value.key = try keys.read(settings.provider) ?? "" } catch { refused = settings.provider }
        }
        if refused != nil { problem = WorkspaceFailure.keychain.message }
        hasKey = !value.key.isEmpty
        // The settings after these may take a right away, so a name the station can't take is left out.
        if let unusable = choice.problem { problem = unusable }
        value.model = choice.model.isEmpty || !VoiceConfiguration.takes(choice.model) ? nil : choice.model
        value.voice = choice.voice.isEmpty || !VoiceConfiguration.takes(choice.voice) ? nil : choice.voice
        value.edits = settings.edits
        value.control = settings.control
        value.models = now.models.filter { !$0.value.isEmpty && VoiceConfiguration.takes($0.value) }
        value.root = now.root
        value.folders = now.folders
        value.reference = now.reference
        value.memory = now.memory
        value.thread = now.thread
        value.isPrivate = now.isPrivate
        value.phone = settings.phone
        value.attentive = maySpeakUp
        value.hears = canListen
        guard value != sent else { return }
        sent = value
        connection.send(value)
    }

    /// Brings agents back to the project that is open here, after the voice was told to use another one.
    /// The station follows the app only when its project changes, so it hears of no project first.
    func returnToProject() {
        guard let connection, var value = sent, value.root != nil else { return }
        value.root = nil
        sent = value
        connection.send(value)
        refresh()
    }

    func receive(_ frame: StationFrame) {
        switch frame {
        case .state(let next):
            // The voice can start and finish the tour too.
            if (next.setup != nil) != (state?.setup != nil) {
                touring = next.setup != nil
                if touring, next.isHere { show(.voice) }
            }
            if let request = next.request, request.id != state?.request?.id { asked() }
            state = next
            if next.phase.isLive { answering = nil }
            adjust()
        case .audio(let data):
            // The reply can arrive before the news that it is coming.
            if use == .waiting { tune(replying: true) }
            sound.play(data)
        case .theme(let look): restyle(look)
        case .rest(let how):
            if how == .muted { change { $0.muted = true } }
        case .listen(let on): Task { await attend(on, byHand: false) }
        case .clear: sound.flush()
        case .show(let screen): show(screen)
        case .providers(let list):
            providers = list
            adjust()
        case .pairing(let link, let problem): (self.link, linkProblem) = (link, problem)
        case .finished(let job): finished(job)
        case .unknown: break
        }
    }

    private func ended() {
        connection = nil
        state = nil
        link = nil
        tune()
        // One quick restart covers a crash. Failing again straight away means it won't help.
        if clock().timeIntervalSince(started) > 20 { open() } else { problem = "Voice stopped unexpectedly. Try again." }
    }

    /// The station speaks up and pauses differently when this Mac listens for the name.
    private func adjust() {
        if var value = sent, value.attentive != maySpeakUp {
            value.attentive = maySpeakUp
            sent = value
            connection?.send(value)
        }
        tune()
    }

    /// Matches the microphone, speaker and sleep settings to what the station says is happening.
    private func tune(replying: Bool = false) {
        let here = state?.isHere == true && live, typed = state?.provider.typed == true
        let announcing = here && state?.announcing == true
        // Until the reply begins the microphone stays as it is. Switching it would swallow part of the first sentence.
        let opening = use == .waiting && !announcing && !replying && [.connecting, .listening, .hearing].contains(state?.phase)
        // Typing never opens a microphone that was switched off. One that is open already only falls silent, or the reply would be cut.
        let silent = typed || (settings.muted && use != .talking)
        let wanted: VoiceUse? = here ? (silent ? .playing : opening ? .waiting : .talking) : waiting ? .waiting : nil
        let practicing = here && !typed && names != nil && (state?.setup.map { $0.named && $0.calls < VoiceState.Setup.calls } ?? false)
        let next = Route(
            station: !muted && ((here && !announcing) || answering != nil),
            name: !muted && (waiting || announcing || practicing || (opening && state?.phase == .connecting)))
        route.withLock { $0 = next }
        listen(for: next.name && named ? Listening(matcher: matcher, practicing: practicing) : nil)
        sound.mute(muted)
        if wanted != use {
            use = wanted
            sounds += 1
            if let wanted { start(wanted) } else { sound.stop() }
        }
        let options: ProcessInfo.ActivityOptions? =
            running && (settings.phone || attentive) ? [.userInitiated, .idleSystemSleepDisabled] : live ? .userInitiated : nil
        if options != awake?.options {
            if let awake { ProcessInfo.processInfo.endActivity(awake.token) }
            awake = options.map { ($0, ProcessInfo.processInfo.beginActivity(options: $0, reason: "Voice mode")) }
        }
    }

    private func start(_ wanted: VoiceUse) {
        let connection = connection, names = names, route = route, mine = sounds
        sound.start(wanted) { data in
            route.withLock {
                if $0.name { names?.hear(data) }
                if $0.station { connection?.send(VoiceCommand.audio(data)) }
            }
        } failed: { [weak self] in
            Task { @MainActor in self?.lostSound(mine) }
        }
    }

    private func lostSound(_ start: Int) {
        guard start == sounds else { return }
        problem = "Couldn’t use the microphone or speaker. Check them in System Settings, Sound."
        deaf = true
        connection?.send(VoiceCommand.stop)
        adjust()
    }

    // MARK: Name

    private var matcher: NameMatcher { NameMatcher(name: name, spellings: settings.spellings[name.lowercased()] ?? []) }

    private func listen(for wanted: Listening?) {
        guard let names, wanted != listening else { return }
        listening = wanted
        hearings += 1
        let mine = hearings
        guard let wanted else { return names.stop() }
        names.start(wanted.matcher, practicing: wanted.practicing) { [weak self] event in
            Task { @MainActor in self?.noticed(event, mine) }
        } failed: { [weak self] in
            Task { @MainActor in self?.lostName(mine) }
        }
    }

    private func lostName(_ start: Int) {
        guard start == hearings else { return }
        problem = "This Mac can’t listen for a name right now. Try again when it’s online, so macOS can get its speech files."
        deaf = true
        adjust()
    }

    private func noticed(_ event: NameEvent, _ start: Int) {
        // Someone who asked for quiet gets it, however late that comes. A call is about what was remembered back then.
        if case .rest(let how) = event { return rest(how) }
        guard start == hearings else { return }
        switch event {
        case .called(let at):
            if listening?.practicing == true { connection?.send(VoiceCommand.called) } else if waiting || state?.announcing == true { answer(at) }
        case .rest: break
        case .almost(let said):
            guard listening?.practicing == true, matcher.resembles(said) else { return }
            connection?.send(VoiceCommand.called)
            change { $0.spellings[name.lowercased(), default: []].append(said) }
        }
    }

    /// Starts a conversation with what was said from the name on.
    private func answer(_ position: Int) {
        guard let connection, let names, answering == nil else { return }
        problem = nil
        let now = Date.now
        answering = now
        connection.send(VoiceCommand.start)
        route.withLock {
            var early = names.audio(from: position)
            while !early.isEmpty {
                connection.send(VoiceCommand.audio(Data(early.prefix(48_000))))
                early = Data(early.dropFirst(48_000))
            }
            $0.station = true
        }
        // Should the station not start, what the microphone hears goes nowhere again.
        Task {
            try? await Task.sleep(for: .seconds(4))
            guard answering == now else { return }
            answering = nil
            tune()
        }
    }

    private func allowListening() async {
        microphone = await allowed()
        adjust()
    }

    /// Turns listening for the name on or off, and returns whether that worked. Only turning it on by hand
    /// also turns a muted microphone on again.
    @discardableResult func attend(_ on: Bool, byHand: Bool = true) async -> Bool {
        choices += 1
        let mine = choices
        deaf = false
        if on {
            await allowListening()
            guard mine == choices else { return false }
            guard microphone else {
                problem = WorkspaceFailure.microphone.message
                return false
            }
        }
        change {
            $0.wake = on
            if on, byHand { $0.muted = false }
        }
        return true
    }

    func rest(_ how: VoiceRest) {
        if how == .muted { change { $0.muted = true } }
        if answering != nil || (live && state?.isHere == true) { connection?.send(VoiceCommand.stop) }
        guard answering != nil else { return }
        // The next call may come right away, and until then nothing goes to the station.
        answering = nil
        tune()
    }
    /// The station decides which names it takes. It doesn't answer to one that is far too long, so that is said here.
    @discardableResult func rename(_ name: String) -> Bool {
        let fits = name.utf16.count <= VoiceCommand.longestName
        problem = fits ? nil : "Use a name of 2 to 24 letters."
        guard fits else { return false }
        connection?.send(VoiceCommand.name(name))
        return true
    }

    // MARK: Tour

    /// Whether to show the user around: the first time, and whenever they ask for it.
    var showsTour: Bool { touring || (!settings.welcomed && provider != nil) }
    /// Shows the user around. `aloud`: the voice does it, if it can talk.
    func tour(aloud: Bool = true) async {
        open()
        touring = true
        change { $0.welcomed = true }
        connection?.send(VoiceCommand.setup(true, hears: canListen && provider?.typed == false))
        if aloud, !needsKey, provider?.typed == false { await begin() }
    }
    func endTour() {
        touring = false
        if !settings.welcomed { change { $0.welcomed = true } }
        connection?.send(VoiceCommand.setup(false, hears: false))
    }

    // MARK: Conversation

    /// `speaking`: by hand, which also turns a muted microphone on again.
    func begin(speaking: Bool = true) async {
        if speaking, settings.muted { change { $0.muted = false } }
        refused = nil
        deaf = false
        problem = nil
        open()
        refresh()
        guard problem == nil, let provider else { return }
        if needsKey {
            showingSetup = true
            return
        }
        if !provider.typed, !(await allowed()) {
            problem = WorkspaceFailure.microphone.message
            return
        }
        connection?.send(VoiceCommand.start)
    }

    func end() { connection?.send(VoiceCommand.stop) }
    /// Muting lasts until the user turns the microphone on again, also for a conversation that is typed later.
    /// With a name to listen for it ends this one, because the microphone is off altogether.
    func mute() {
        let on = !muted
        if on, settings.wake { return rest(.muted) }
        // The station knows about a mute only while it has the conversation that was muted.
        if on || state?.muted == true { connection?.send(VoiceCommand.mute(on)) }
        settings.muted = on
        settings.save(store)
        adjust()
    }
    func interrupt() { connection?.send(VoiceCommand.interrupt) }
    func cancel(_ job: String) { connection?.send(VoiceCommand.cancel(job)) }
    func finish(_ job: String) { connection?.send(VoiceCommand.finish(job)) }
    func answer(_ request: VoiceState.Request, allow: Bool) { connection?.send(VoiceCommand.answer(request.id, allow)) }
    func hide(_ job: String) { hidden.insert(job) }
    /// The station keeps the choice, so voice, phone and settings always agree.
    func prefer(_ choice: Preferred?, for kind: WorkKind) { connection?.send(VoiceCommand.prefer(kind, choice)) }

    /// Typed words start a conversation on their own, so the microphone question has to come first here too.
    /// Returns whether they are on their way. Until then they belong in the field they were typed into.
    @discardableResult func say(_ text: String) async -> Bool {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, !sending else { return false }
        guard words.utf16.count <= VoiceCommand.longestText else {
            problem = "That message is too long. Shorten it to 6,000 characters."
            return false
        }
        problem = nil
        if state?.isHere != true || !live {
            sending = true
            defer { sending = false }
            await begin(speaking: false)
            guard problem == nil, !needsKey, provider != nil else { return false }
        }
        guard let connection else { return false }
        connection.send(VoiceCommand.text(words))
        return true
    }

    // MARK: Settings

    func change(_ edit: (inout VoiceSettings) -> Void) {
        edit(&settings)
        settings.save(store)
        problem = nil
        refresh()
        tune()
    }

    /// Returns whether the names can be used. Others aren't kept.
    @discardableResult func choose(model: String? = nil, voice: String? = nil) -> Bool {
        var choice = choice
        if let model { choice.model = model.trimmingCharacters(in: .whitespacesAndNewlines) }
        if let voice { choice.voice = voice.trimmingCharacters(in: .whitespacesAndNewlines) }
        if let unusable = choice.problem {
            problem = unusable
            return false
        }
        change { $0.choices[$0.provider] = choice }
        return true
    }

    /// Returns whether the key was stored. An empty value removes it.
    @discardableResult func save(key: String) -> Bool {
        let value = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard value.utf8.count <= 4096, value.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else {
            problem = "That doesn’t look like a key. Copy it again without spaces."
            return false
        }
        do {
            try keys.write(value.isEmpty ? nil : value, settings.provider)
            refused = nil
            problem = nil
            refresh()
            return true
        } catch {
            problem = WorkspaceFailure.keychain.message
            return false
        }
    }

    /// Replaces the pairing code. Every phone that used the old one is disconnected.
    func renew() {
        link = nil
        connection?.send(VoiceCommand.renew)
    }
}

extension WorkspaceModel {
    var surroundings: VoiceSurroundings {
        VoiceSurroundings(
            thread: active.id, models: Dictionary(uniqueKeysWithValues: modelIDs.map { ($0.rawValue, $1) }), root: root,
            folders: voiceFolders,
            // A private chat stays out of what agents and the voice service are told.
            // Many long pins could exceed what the station takes, and it would refuse everything sent along.
            reference: active.temporary == true ? "" : String(decoding: active.context.utf8.prefix(100_000), as: UTF8.self),
            memory: isAutomatic,
            isPrivate: active.temporary == true)
    }

    func connectVoice() {
        voice.surroundings = { [weak self] in self?.surroundings ?? VoiceSurroundings() }
        voice.show = { [weak self] in self?.screen = $0 }
        voice.finished = { [weak self] in self?.record($0) }
        voice.restyle = { [weak self] in self?.look = $0 }
        AppDelegate.staysOpen = { [weak self] in self.map { $0.voice.settings.wake && !$0.voice.settings.muted || $0.voice.live } ?? false }
        // Someone working in another app should notice that an agent is waiting for them.
        voice.asked = { if !NSApplication.shared.isActive { NSApplication.shared.requestUserAttention(.criticalRequest) } }
        // A phone should find this Mac, and the voice hear its name, without anyone opening voice mode first.
        if voice.settings.phone || voice.settings.wake { voice.open() }
    }

    /// Keeps what was asked and answered by voice in the thread it came from. If that thread was
    /// removed in the meantime, the result is only on the voice screen.
    func record(_ job: FinishedJob) {
        guard !job.replies.isEmpty, var thread = job.thread.flatMap(origin) else { return }
        var entries = [Message(author: nil, text: job.task, source: "Voice")]
        entries += job.replies.map { reply in
            Message(author: reply.agent, text: reply.text, source: "Voice" + (reply.model.map { " · " + $0 } ?? ""))
        }
        // The thread decides whether it is shared, not whichever one happens to be open now. Like a typed turn,
        // that is the question and the final answer. Work done in another project stays on this Mac.
        let home = job.root.map(Bridge.physicalRoot), here = thread.root.map(Bridge.physicalRoot)
        if automatic, thread.temporary != true, job.state == .done, job.replies.last?.agent == job.lead, home == nil || home == here {
            entries[0].queued = true
            entries[entries.count - 1].queued = true
        }
        thread.messages += entries
        replaceThread(thread)
    }
}
