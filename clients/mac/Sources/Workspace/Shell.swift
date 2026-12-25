import SwiftUI

enum Edition {
    static let title = "ctxfile"
    static let label = "MAC"
}

/// Closing the window doesn't end ctxfile while it listens for its name. It stays in the menu bar.
final class AppDelegate: NSObject, NSApplicationDelegate {
    @MainActor static var staysOpen: () -> Bool = { false }
    func applicationDidFinishLaunching(_ notification: Notification) { Look.saved().wear() }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { !Self.staysOpen() }
}

@main struct WorkspaceApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model = WorkspaceModel()
    var body: some Scene {
        Window(Edition.title, id: "main") {
            RootView(model: model)
                .frame(minWidth: 960, minHeight: 670)
                .tint(Color.accent)
        }
        .defaultSize(width: 1190, height: 790)
        .windowStyle(.hiddenTitleBar)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New thread") { model.open() }
                    .keyboardShortcut("n").disabled(model.locked || !model.draft.isEmpty)
                Button("Voice mode") { model.screen = .voice }
                    .keyboardShortcut("j")
                Button("Connections") { model.screen = .connections }
                    .keyboardShortcut(",")
            }
            CommandGroup(before: .toolbar) {
                Picker("Appearance", selection: $model.look) { ForEach(Look.allCases) { Text($0.title).tag($0) } }
                Divider()
            }
        }
        MenuBarExtra(isInserted: Binding(get: { model.voice.settings.wake }, set: { _ in })) {
            VoiceMenu(model: model)
        } label: {
            Image(systemName: model.voice.state?.request != nil ? "exclamationmark.bubble.fill" : model.voice.muted ? "mic.slash" : model.voice.live ? "waveform.circle.fill" : "waveform")
                .accessibilityLabel("\(model.voice.name), \(model.voice.status)")
        }
    }
}

/// The voice from the menu bar, for when the window is closed or behind something else.
private struct VoiceMenu: View {
    let model: WorkspaceModel
    @Environment(\.openWindow) private var openWindow
    private var voice: VoiceModel { model.voice }

    var body: some View {
        Text(voice.status)
        if let request = voice.state?.request {
            Section(request.text) {
                Button("Allow") { voice.answer(request, allow: true) }
                Button("Don’t allow") { voice.answer(request, allow: false) }
            }
        }
        Divider()
        if voice.live { Button("End conversation") { voice.end() } } else { Button("Start talking") { Task { await voice.begin() } } }
        Button(voice.muted ? "Unmute" : "Mute") { voice.mute() }
        Divider()
        Button("Open voice mode") { open() }
        Button("Voice settings…") {
            open()
            voice.showingSetup = true
        }
        Divider()
        Button("Quit ctxfile") { NSApplication.shared.terminate(nil) }
    }

    private func open() {
        model.screen = .voice
        openWindow(id: "main")
        NSApplication.shared.activate()
    }
}

extension Color {
    static let accent = Color(red: 0.90, green: 0.32, blue: 0.09)
    static let card = Color(nsColor: .controlBackgroundColor)
}

struct Brand: View {
    let size: CGFloat
    var body: some View {
        Image(systemName: "doc.text.fill")
            .resizable().scaledToFit().padding(size * 0.23)
            .frame(width: size, height: size)
            .foregroundStyle(.white)
            .background(LinearGradient(colors: [.orange, .accent], startPoint: .topLeading, endPoint: .bottomTrailing),
                        in: RoundedRectangle(cornerRadius: size * 0.27))
            .shadow(color: .accent.opacity(0.18), radius: 6, y: 3)
            .accessibilityHidden(true)
    }
}

struct AgentMark: View {
    let agent: Agent
    let size: CGFloat
    private var style: (String, Color) {
        switch agent {
        case .chatgpt: ("circle.hexagongrid.fill", Color(red: 0.07, green: 0.54, blue: 0.44))
        case .claude: ("sun.max.fill", Color(red: 0.83, green: 0.39, blue: 0.24))
        case .gemini: ("sparkle", .blue)
        case .grok: ("circle.slash", .primary)
        case .muse: ("infinity", .indigo)
        case .custom: ("cpu", .purple)
        }
    }
    var body: some View {
        Group {
            if let mark = ProviderLinks.artwork(agent, size: size) {
                Image(nsImage: mark).resizable().scaledToFit().padding(size * 0.11)
                    .background(.white, in: RoundedRectangle(cornerRadius: size * 0.26))
            } else {
                Image(systemName: style.0).font(.system(size: size * 0.54, weight: .semibold))
                    .foregroundStyle(style.1).frame(width: size, height: size)
                    .background(style.1.opacity(0.11), in: RoundedRectangle(cornerRadius: size * 0.31))
            }
        }.frame(width: size, height: size).clipped().accessibilityHidden(true)
    }
}

struct RootView: View {
    @Bindable var model: WorkspaceModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        ZStack {
            HStack(spacing: 0) {
                Sidebar(model: model).frame(width: 228).background(.ultraThinMaterial)
                Divider()
                Group {
                    switch model.screen {
                    case .memory: MemoryScreen(model: model)
                    case .workspace: Studio(model: model)
                    case .projects: ProjectsView(model: model)
                    case .context: ContextView(model: model)
                    case .dashboard: Dashboard(model: model)
                    case .connections: Connections(model: model)
                    case .voice: Color.clear
                    case .web(let agent): ChatScreen(model: model, tab: model.browser.get(agent)).id(agent)
                    }
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
            }.accessibilityHidden(model.screen == .voice)
            if model.screen == .voice {
                VoiceView(model: model).ignoresSafeArea().transition(.opacity)
            } else {
                VStack(spacing: 12) {
                    if let request = model.voice.state?.request {
                        RequestCard(request: request) { model.voice.answer(request, allow: $0) }.id(request.id).frame(width: 380)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                    if model.voice.live || model.voice.waiting {
                        VoicePill(voice: model.voice) { model.screen = .voice }.transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }.frame(maxHeight: .infinity, alignment: .bottom).padding(.bottom, 18)
            }
        }
        .background(Color(nsColor: .windowBackgroundColor))
        .animation(reduceMotion ? nil : .easeInOut(duration: model.screen == .voice ? 0.6 : 0.2), value: model.screen)
        .animation(reduceMotion ? nil : .smooth(duration: 0.3), value: model.voice.live || model.voice.waiting)
        .animation(reduceMotion ? nil : .smooth(duration: 0.3), value: model.voice.state?.request)
        .onChange(of: model.voice.running ? model.surroundings : nil) { model.voice.refresh() }
        .task { model.load(); await model.refreshAccounts() }
        .sheet(isPresented: $model.showingSetup) { SyncSetup(model: model).interactiveDismissDisabled() }
        .task(id: "\(model.automatic)-\(model.active.id)-\(model.root ?? "")-\(model.active.desktop?.count ?? 0)") {
            while !Task.isCancelled {
                await model.refreshShared()
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            Task { await model.refreshShared() }
            if model.screen == .connections || model.accounts.values.contains(.signIn) {
                Task { await model.refreshAccounts() }
            }
        }
        .sheet(item: $model.panel) { panel in
            PanelView(model: model, panel: panel)
        }
        .alert("ctxfile", isPresented: Binding(get: { model.notice != nil && model.panel == nil }, set: { if !$0 { model.notice = nil } })) {
            Button("OK") { model.notice = nil }
        } message: { Text(model.notice ?? "") }
    }
}

struct Sidebar: View {
    @Bindable var model: WorkspaceModel
    @State private var deleting: Conversation?
    @State private var erase = false
    @State private var next: Conversation?
    @State private var filter = ""

    private func switchTo(_ thread: Conversation) {
        if model.draft.isEmpty { model.open(thread) } else { next = thread }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 10) {
                Brand(size: 30)
                Text("ctxfile").font(.system(size: 21, weight: .semibold)).tracking(-0.7)
                Text(Edition.label).font(.system(size: 10, weight: .bold, design: .rounded))
                    .padding(.horizontal, 6).padding(.vertical, 3)
                    .background(Color.accent.opacity(0.15), in: Capsule())
            }.padding(.vertical, 18).padding(.leading, 7)
            Button { switchTo(Conversation()) } label: {
                HStack {
                    Image(systemName: "square.and.pencil")
                    Text("New thread").fontWeight(.medium)
                    Spacer()
                    Text("⌘N").foregroundStyle(.secondary)
                }.padding(11).background(.background, in: RoundedRectangle(cornerRadius: 10))
            }.buttonStyle(.plain).disabled(model.locked)
            Button { switchTo(Conversation(temporary: true)) } label: {
                Label("New private chat", systemImage: "eye.slash").padding(9)
            }.buttonStyle(.plain).disabled(model.locked)
            row("Voice", icon: "waveform", target: .voice)
            row("Workspace", icon: "rectangle.split.2x1", target: .workspace)
            row("Projects", icon: "folder", target: .projects)
            row("Memory Center", icon: "brain", target: .memory)
            row("Shared context", icon: "square.stack.3d.up", target: .context)
            section("Web chats")
            ForEach(Agent.web) { agent in
                HStack(spacing: 2) {
                    row(agent.name, agent: agent, target: .web(agent))
                    ProviderMenu(model: model, agent: agent, compact: true).padding(.horizontal, 7)
                }
            }
            section("Threads")
            if !model.threads.isEmpty {
                TextField("Search threads", text: $filter).textFieldStyle(.roundedBorder)
            }
            ScrollView {
                LazyVStack(spacing: 4) {
                    if model.threads.isEmpty {
                        Text("Your conversations will appear here.").foregroundStyle(.secondary).font(.callout)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(9)
                    }
                    ForEach(model.threads.filter { filter.isEmpty || $0.title.localizedCaseInsensitiveContains(filter) || $0.messages.contains { $0.text.localizedCaseInsensitiveContains(filter) } }) { thread in
                        HStack {
                            Button { switchTo(thread) } label: {
                                Text(thread.title).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                            }.buttonStyle(.plain)
                            Button("Delete thread", systemImage: "trash") { deleting = thread }
                                .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary)
                        }.disabled(model.locked).padding(9)
                            .background(Color.primary.opacity(thread.id == model.active.id ? 0.075 : 0), in: RoundedRectangle(cornerRadius: 8))
                    }
                }
            }
            Divider()
            row("Connections", icon: "slider.horizontal.3", target: .connections)
            Button {
                if model.saving { erase = true } else { model.enableHistory() }
            } label: {
                Label(model.saving ? "Encrypted history on" : "Enable local history",
                      systemImage: model.saving ? "lock.fill" : "lock.open")
                    .font(.callout).foregroundStyle(.secondary).padding(10)
            }.buttonStyle(.plain).disabled(model.locked)
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .confirmationDialog("Erase Mac history? MCP and provider copies will remain.", isPresented: $erase) {
            Button("Erase threads and disable history", role: .destructive) { model.eraseHistory() }
        }
        .confirmationDialog("Delete this Mac copy? MCP and provider copies will remain.", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { thread in
            Button("Delete", role: .destructive) { model.remove(thread.id) }
        }
        .confirmationDialog("Discard your unsent draft?", isPresented: Binding(get: { next != nil }, set: { if !$0 { next = nil } }), presenting: next) { thread in
            Button("Discard draft", role: .destructive) { model.open(thread) }
        }
    }
    private func section(_ name: String) -> some View {
        Text(name.uppercased()).font(.system(size: 10, weight: .semibold)).tracking(1.25)
            .foregroundStyle(.secondary).padding(.top, 13).padding(.bottom, 3).padding(.leading, 10)
    }
    private func row(_ name: String, icon: String = "", agent: Agent? = nil, target: Screen) -> some View {
        Button { model.screen = target } label: {
            HStack(spacing: 10) {
                if let agent { AgentMark(agent: agent, size: 25) }
                else { Image(systemName: icon).frame(width: 25, height: 25) }
                Text(name).fontWeight(model.screen == target ? .semibold : .regular)
                Spacer()
            }
            .padding(.horizontal, 8).padding(.vertical, 5)
            .background(model.screen == target ? Color.accent.opacity(0.14) : .clear, in: RoundedRectangle(cornerRadius: 8))
            .contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}
