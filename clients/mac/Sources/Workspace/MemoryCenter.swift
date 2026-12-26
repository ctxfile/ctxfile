import SwiftUI
import UniformTypeIdentifiers

struct SyncSetup: View {
    @State private var connect = true
    @Bindable var model: WorkspaceModel
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Brand(size: 44)
            Text("Keep your place across agents").font(.largeTitle.bold())
            Label("Save history on this Mac", systemImage: "lock").font(.headline)
            Text(
                "ctxfile encrypts your history with a key in Keychain. Private chats stay out of history and automatic sync."
            )
            Label("Share new turns with MCP", systemImage: "arrow.triangle.2.circlepath").font(.headline)
            Text(
                "New questions, final replies and linked desktop updates are redacted and copied to the separate, unencrypted local MCP database. Connected clients and any configured project sync can read those copies."
            )
            Text(
                "Choosing a folder can resume its latest shared thread. Review shared memory, tasks and messages before sending them to a provider. Cloud sync needs a separate unlock."
            )
            .foregroundStyle(.secondary)
            Toggle("Connect installed MCP clients", isOn: $connect)
            Text(
                "Adds ctxfile to user settings for Codex, Claude Code, Gemini CLI and Cursor. Claude Desktop uses the shared Workspace. Existing entries stay in place. Restart clients to load changes."
            )
            .font(.callout).foregroundStyle(.secondary)
            HStack {
                if model.automatic || model.paused { Button("Cancel") { model.showingSetup = false } }
                if !model.automatic {
                    Button(model.saving ? "Keep local history only" : "Use session only") { model.stopSharing() }
                }
                Spacer()
                Button("Enable automatic memory") {
                    if model.automatic { model.showingSetup = false } else { model.setAutomatic(true) }
                    if connect { Task { await model.connectInstalled() } }
                }
                .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
            }.controlSize(.large)
        }.padding(30).frame(width: 520).fixedSize(horizontal: false, vertical: true)
    }
}

struct MemoryCenter: View {
    @Bindable var model: WorkspaceModel
    @State private var facts: [MemoryFact] = []
    @State private var query = ""
    @State private var text = ""
    @State private var editing: MemoryFact?
    @State private var deleting: MemoryFact?
    @State private var removing: Message?
    @State private var global = false
    @State private var working = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("Memory Center").font(.largeTitle.bold())
                controls
                HStack {
                    Text("MCP clients").font(.headline)
                    Spacer()
                    Button(model.registering ? "Connecting…" : "Connect installed clients…") {
                        model.showingSetup = true
                    }
                    .disabled(model.registering)
                }
                if !model.registrations.isEmpty {
                    ForEach(model.registrations.keys.sorted(), id: \.self) { name in
                        HStack {
                            Text(name)
                            Spacer()
                            switch model.registrations[name] {
                            case "connected": Text("Added · Restart client")
                            case "existing": Text("Existing setup preserved")
                            default: Text("Check client settings").foregroundStyle(.orange)
                            }
                        }
                    }
                    Text(
                        "Client registrations stay in place when you pause the app. You can remove ctxfile in each client’s MCP settings."
                    ).foregroundStyle(.secondary)
                }
                Divider()
                VaultControls(model: model)
                if model.isAutomatic, let linked = model.active.mirror {
                    Divider()
                    DisclosureGroup("Shared messages · " + linked.title) {
                        ForEach(model.active.messages.filter { $0.sharedKey != nil }) { message in
                            HStack {
                                Text(message.label).font(.headline)
                                Text(message.text).lineLimit(3).textSelection(.enabled)
                                Spacer()
                                Button("Remove", role: .destructive) { removing = message }
                            }.padding(.vertical, 6)
                        }
                    }
                }
                Divider()
                HStack {
                    Text("Shared memory").font(.title2.bold())
                    Spacer()
                    Button("Refresh") { Task { await update("list") } }
                    Button("Export JSON…") { export() }.disabled(facts.isEmpty && shared.isEmpty)
                }
                Text(model.root ?? "Workspace · No project selected").foregroundStyle(.secondary).textSelection(
                    .enabled)
                Text(
                    "Global facts follow you across projects. Project facts stay with this folder. Only active facts enter send previews. Exports include these facts and the current thread’s shared messages as plain text."
                )
                .foregroundStyle(.secondary)
                HStack {
                    if editing == nil && model.root != nil {
                        Picker("Scope", selection: $global) {
                            Text("Project").tag(false)
                            Text("Global").tag(true)
                        }.frame(width: 150)
                    }
                    TextField("What should agents remember?", text: $text, axis: .vertical).lineLimit(1...6)
                    if editing != nil { Button("Cancel") { reset() } }
                    Button(editing == nil ? "Remember" : "Save edit") {
                        Task { await update(editing == nil ? "add" : "edit", fact: editing) }
                    }.buttonStyle(.borderedProminent)
                        .disabled(
                            text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || text.utf16.count > 1000)
                }.textFieldStyle(.roundedBorder)
                TextField("Search saved facts", text: $query).textFieldStyle(.roundedBorder)
                if facts.isEmpty { Text("No shared facts here yet.").foregroundStyle(.secondary) }
                ForEach(facts.filter { query.isEmpty || $0.text.localizedCaseInsensitiveContains(query) }) { item in
                    HStack {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(item.scope.capitalized + " · " + item.status).font(.caption).foregroundStyle(
                                .secondary)
                            Text(item.text).textSelection(.enabled)
                        }
                        Spacer()
                        if item.status == "pending" {
                            Button("Approve") { Task { await update("approve", fact: item) } }
                        }
                        Button("Edit") {
                            editing = item
                            text = item.text
                        }
                        Button("Forget", role: .destructive) { deleting = item }
                    }.padding().background(.thinMaterial, in: RoundedRectangle(cornerRadius: 14))
                }
            }.padding(32).frame(maxWidth: 860, alignment: .leading)
                .disabled(working || model.locked)
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: facts)
        }
        .onChange(of: model.lastSync[model.active.id]) {
            guard !working, text.isEmpty, editing == nil, deleting == nil else { return }
            Task { await update("list", background: true) }
        }
        .task(id: model.root) {
            reset()
            global = false
            facts = []
            await update("list")
        }
        .confirmationDialog(
            "Remove this fact from shared memory?",
            isPresented: Binding(
                get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting
        ) { fact in
            Button("Forget fact", role: .destructive) { Task { await update("forget", fact: fact) } }
        } message: { _ in
            Text("Existing chats and previous exports will keep their copies.")
        }
        .confirmationDialog(
            "Remove this message from the Mac thread and MCP?",
            isPresented: Binding(
                get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing
        ) { message in
            Button("Remove shared message", role: .destructive) {
                Task { await model.forgetMessage(message) }
            }
        } message: { _ in
            Text(
                "This removal will sync to the connected vault. Provider histories and earlier exports keep their copies."
            )
        }
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label(model.memoryStatus, systemImage: "arrow.triangle.2.circlepath").font(.headline)
                Spacer()
                Button("New private chat") { model.open(Conversation(temporary: true)) }
                    .disabled(!model.draft.isEmpty)
                if model.automatic {
                    Button("Sync now") { Task { await model.refreshShared() } }
                    Button("Pause") { model.setAutomatic(false) }
                } else {
                    Button(model.paused ? "Resume" : "Enable sync…") {
                        if model.paused { model.setAutomatic(true) } else { model.showingSetup = true }
                    }
                }
            }
            if let thread = model.active.mirror {
                Text("MCP thread · " + thread.title).textSelection(.enabled)
            }
            if let last = model.lastSync[model.active.id] {
                Text("Last local check \(last.formatted())").font(.caption)
            }
            if !model.syncErrors.isEmpty {
                Text("Waiting to retry \(model.syncErrors.count) thread(s). Check folder access and MCP privacy.")
                    .foregroundStyle(.orange)
            }
            Text(
                "Automatic sync runs while ctxfile is open. Linked Codex and Claude Code sessions can return new text. Separate web chats stay with their provider. Pausing keeps encrypted history and pending turns."
            )
            .foregroundStyle(.secondary)
        }.padding(18).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
    }

    private func reset() {
        editing = nil
        text = ""
    }

    private func update(_ operation: String, fact: MemoryFact? = nil, background: Bool = false) async {
        let folder = model.root
        if !background { working = true }
        defer { if !background { working = false } }
        do {
            let request = Request(
                action: "library", text: ["add", "edit"].contains(operation) ? text : nil,
                root: folder, operation: operation, scope: global || folder == nil ? "global" : "project",
                fact: fact)
            let result = try await Bridge.run(request)
            guard let values = result.facts else { throw WorkspaceFailure.sync }
            guard model.root == folder && !Task.isCancelled else { return }
            if background && (working || !text.isEmpty || editing != nil || deleting != nil) { return }
            facts = values
            if !background { reset() }
        } catch {
            if !background && !Task.isCancelled { model.report(error, fallback: .sync) }
        }
    }

    private struct Export: Encodable {
        let facts: [MemoryFact]
        let messages: [SharedEntry]
    }

    private var shared: [SharedEntry] {
        guard model.isAutomatic else { return [] }
        return model.active.messages.compactMap {
            guard $0.sharedKey != nil else { return nil }
            return SharedEntry(id: $0.id, speaker: $0.label, text: $0.text)
        }
    }

    private func export() {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.json]
        panel.nameFieldStringValue = "ctxfile-memory.json"
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            try encoder.encode(Export(facts: facts, messages: shared)).write(to: url, options: .atomic)
        } catch { model.report(error, fallback: .file) }
    }
}
