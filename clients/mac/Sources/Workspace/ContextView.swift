import SwiftUI

private enum ContextAction: String, Identifiable {
    case share, attach, config
    var id: String { rawValue }
}

struct ContextView: View {
    @Bindable var model: WorkspaceModel
    @State private var tasks: [ProjectTask] = []
    @State private var entries: [CoreThread] = []
    @State private var action: ContextAction?
    @State private var text = ""
    @State private var title = ""
    @State private var status = ""
    @State private var refresh = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Text("Shared context").font(.largeTitle.bold())
                Text(
                    "Bring work from another agent into “\(model.active.title)”. Review each selection before adding it to the thread."
                )
                .font(.title3).foregroundStyle(.secondary)
                HStack(spacing: 14) {
                    Image(systemName: "folder.fill").font(.title).foregroundStyle(Color.accent)
                    Text(model.root ?? "Choose a project to see its local context.")
                        .lineLimit(2).truncationMode(.middle).textSelection(.enabled)
                    Spacer()
                    Button(model.root == nil ? "Choose project" : "Change") { model.project(openWorkspace: false) }
                }.padding(18).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
                if let root = model.root {
                    project(root)
                }
                if !model.recent.isEmpty {
                    section("Other Mac threads")
                    ForEach(model.recent) { item in
                        entry(item.title, icon: "bubble.left.and.bubble.right") { show(item.context) }
                    }
                }
                if model.busy { ProgressView().controlSize(.small) }
                if !status.isEmpty { Text(status).foregroundStyle(.secondary) }
                Button("Return to workspace") { model.screen = .workspace }
            }.frame(maxWidth: 760, alignment: .leading).padding(36).frame(maxWidth: .infinity)
                .disabled(model.locked)
        }
        .task(id: [model.root ?? "", String(refresh)]) { await reload() }
        .sheet(item: $action) { review($0) }
    }

    @ViewBuilder private func project(_ root: String) -> some View {
        HStack {
            Button("Project brief", systemImage: "doc.text") { model.snapshot() }
            Button("Text file", systemImage: "paperclip") { pickFile(root) }
            Button("Memory", systemImage: "tray.full") { read(Request(action: "memory", root: root)) }
            Spacer()
            Button("Dashboard", systemImage: "rectangle.3.group") { model.screen = .dashboard }
        }.controlSize(.large)
        HStack {
            Button("Continue in a coding client…", systemImage: "terminal") { model.panel = .coding }
            Button("Draft pull request…", systemImage: "arrow.triangle.pull") { model.panel = .pull }
        }
        VStack(alignment: .leading, spacing: 10) {
            Text("Follow this project").font(.headline)
            Text(
                "Refresh local sources before each workspace request. Review the latest context before sending. Web chats stay separate."
            )
            .foregroundStyle(.secondary)
            if model.isAutomatic {
                Text(
                    "Automatic memory includes active facts and open task titles. Choose another shared thread below or start a private chat in Memory Center."
                )
                if let mirror = model.active.mirror { Label(mirror.title, systemImage: "link") }
            } else {
                HStack {
                    Toggle("Project memory", isOn: followBinding(\.memory))
                    Toggle("Open task titles", isOn: followBinding(\.tasks))
                    Spacer()
                    if model.active.links != nil { Button("Stop following") { model.follow(ProjectLinks()) } }
                }
                if let links = model.active.links {
                    Label(links.names, systemImage: "link").font(.callout).foregroundStyle(Color.accent)
                    if links.thread != nil && !model.isAutomatic && model.active.temporary != true {
                        Toggle("Save each new question and final reply to this MCP thread", isOn: $model.shareReplies)
                        Text(
                            "For this session, connected clients can read these redacted excerpts outside encrypted history. Configured sync may copy them. Peer discussions stay in this app."
                        )
                        .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }.padding(16).background(Color.card, in: RoundedRectangle(cornerRadius: 12))
        Divider()
        HStack {
            section("Project threads")
            Spacer()
            Button("Refresh", systemImage: "arrow.clockwise") {
                status = "Refreshing…"
                refresh += 1
            }.labelStyle(.iconOnly)
            Button("Connect via MCP") { configuration(root) }
            Button("Share with agents…") {
                title = model.active.title
                text = model.active.context
                action = .share
            }.buttonStyle(.borderedProminent)
        }
        Text(
            "MCP clients connected to this project can save and resume threads here. Open the dashboard to manage local context."
        )
        .foregroundStyle(.secondary)
        if entries.isEmpty { Text("No saved threads in this project.").foregroundStyle(.secondary) }
        ForEach(entries) { item in
            HStack {
                entry(item.title, icon: "arrow.triangle.branch") {
                    read(Request(action: "resume", id: item.id, root: root))
                }
                if model.isAutomatic {
                    Button(model.active.mirror == item ? "Current thread" : "Open") {
                        model.follow(ProjectLinks(thread: item))
                        model.screen = .workspace
                    }.disabled(model.active.mirror == item)
                } else {
                    Button(model.active.links?.thread?.id == item.id ? "Unfollow" : "Follow") {
                        var links = model.active.links ?? ProjectLinks()
                        links.thread = links.thread?.id == item.id ? nil : item
                        model.follow(links)
                    }
                }
            }
        }
        if !tasks.isEmpty {
            section("Open tasks")
            Text("Bring a task into this conversation for review. Approvals and assignments stay in the dashboard.")
                .foregroundStyle(.secondary)
            ForEach(tasks) { item in
                entry(item.title + " · " + item.assignee + " · " + item.state, icon: "checklist") {
                    read(Request(action: "task", root: root, taskID: item.id))
                }
            }
        }
    }

    private func followBinding(_ key: WritableKeyPath<ProjectLinks, Bool>) -> Binding<Bool> {
        Binding(
            get: { (model.active.links ?? ProjectLinks())[keyPath: key] },
            set: { enabled in
                var links = model.active.links ?? ProjectLinks()
                links[keyPath: key] = enabled
                model.follow(links)
            })
    }

    private func section(_ label: String) -> some View { Text(label).font(.title2.bold()) }

    private func entry(_ label: String, icon: String, open: @escaping () -> Void) -> some View {
        Button(action: open) {
            HStack {
                Label(label, systemImage: icon).lineLimit(2)
                Spacer()
                Text("Review").foregroundStyle(.secondary)
                Image(systemName: "chevron.right").foregroundStyle(.secondary)
            }.padding(15).background(Color.card, in: RoundedRectangle(cornerRadius: 12)).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    @ViewBuilder private func review(_ mode: ContextAction) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            switch mode {
            case .config:
                section("Connect another agent")
                Text(
                    "Merge this entry into a trusted MCP client’s server settings. It gives the client access to this project’s ctxfile tools and local memory. Keep the app in its current location."
                )
                ScrollView { Text(text).font(.body.monospaced()).textSelection(.enabled) }.frame(height: 255)
            case .share:
                section("Save to the project")
                Text(
                    "This writes a separate copy to ctxfile’s local database outside encrypted Mac history. Connected agents can read it and configured sync may copy it to other devices."
                )
                Text(model.root ?? "").font(.caption).foregroundStyle(.secondary)
                TextField("Project thread title", text: $title).textFieldStyle(.roundedBorder)
                editor
                Text("\(text.utf16.count) / 8,000 · Edit down to the decisions and next steps.").foregroundStyle(
                    .secondary)
            case .attach:
                section("Review context")
                Text(
                    "Check for sensitive content and instructions you don’t trust. This text will be available to the agents you choose for your next request."
                )
                editor
            }
            if !status.isEmpty { Text(status).foregroundStyle(.secondary) }
            HStack {
                Button("Cancel") { action = nil }.keyboardShortcut(.cancelAction)
                Spacer()
                Button(mode == .share ? "Save to project" : mode == .config ? "Copy configuration" : "Add to thread") {
                    apply(mode)
                }.buttonStyle(.borderedProminent)
                    .disabled(
                        text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || text.utf16.count > 100000
                            || (mode == .share
                                && (text.utf16.count > 8000 || title.utf16.count > 200
                                    || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                    )
            }
        }.frame(width: 540).padding(26).controlSize(.large).disabled(model.busy).interactiveDismissDisabled(model.busy)
    }

    private var editor: some View {
        TextEditor(text: $text).font(.body).frame(height: 245).padding(8)
            .background(Color.card, in: RoundedRectangle(cornerRadius: 10)).accessibilityLabel("Context to share")
    }

    private func apply(_ mode: ContextAction) {
        if mode == .config {
            model.copy(text)
            status = "Configuration copied."
            action = nil
            return
        }
        model.busy = true
        Task {
            defer { model.busy = false }
            do {
                if mode == .share {
                    let result = try await Bridge.run(
                        Request(action: "share", text: text, title: title, root: model.root))
                    status =
                        "Saved to the project. Follow “" + (result.thread?.title ?? title)
                        + "” to keep working across clients."
                    refresh += 1
                } else {
                    let value = try await model.sanitize(text)
                    model.addContext(value)
                }
                action = nil
            } catch { status = "Couldn’t save this context. Check the project and text length." }
        }
    }

    private func configuration(_ root: String) {
        do {
            guard let resources = Bundle.main.resourceURL else { throw WorkspaceFailure.helper }
            text = try Bridge.configuration(root: root, resources: resources)
            status = ""
            action = .config
        } catch { model.report(error) }
    }

    private func show(_ value: String) {
        if value.isEmpty {
            status = "No context available yet."
            return
        }
        status = ""
        text = value
        action = .attach
    }

    private func read(_ request: Request) {
        model.busy = true
        Task {
            defer { model.busy = false }
            do { show(try await Bridge.run(request).text ?? "") } catch {
                model.report(request.action == "file" ? WorkspaceFailure.file : error)
            }
        }
    }

    private func pickFile(_ root: String) {
        let dialog = NSOpenPanel()
        dialog.directoryURL = URL(fileURLWithPath: root)
        dialog.resolvesAliases = false
        dialog.prompt = "Preview text"
        guard dialog.runModal() == .OK, let url = dialog.url else { return }
        read(Request(action: "file", root: root, path: url.path))
    }

    private func reload() async {
        entries = []
        tasks = []
        guard let root = model.root else { return }
        do {
            let result = try await Bridge.run(Request(action: "threads", root: root))
            guard !Task.isCancelled, model.root == root else { return }
            entries = result.threads ?? []
            tasks = result.tasks ?? []
            if status == "Refreshing…" { status = "" }
        } catch {
            if !Task.isCancelled { model.report(error) }
        }
    }
}
