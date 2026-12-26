import SwiftUI

struct ProjectsView: View {
    @Bindable var model: WorkspaceModel
    @State private var indexed: [ProjectSummary] = []
    @State private var selection = Set<String>()
    @State private var recipient: Agent = .claude
    @State private var filter = ""
    @State private var status = ""
    @State private var reviewing = false
    @State private var loading = true

    private var visible: [ProjectSummary] {
        model.knownProjects(indexed).filter { filter.isEmpty || $0.root.localizedCaseInsensitiveContains(filter) }
    }
    private var selected: [ProjectSummary] { visible.filter { selection.contains($0.root) } }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack {
                    Text("Projects").font(.largeTitle.bold())
                    Spacer()
                    if loading { ProgressView().controlSize(.small) }
                    Button("Add project", systemImage: "folder.badge.plus") {
                        model.project(newThread: true)
                    }.disabled(!model.draft.isEmpty || model.locked)
                }
                Text(
                    "Projects from your Mac threads and local ctxfile store. Choose a new lead for one or more projects. Context stays on this Mac until you send a request."
                )
                .foregroundStyle(.secondary).font(.title3).fixedSize(horizontal: false, vertical: true)
                TextField("Find a project", text: $filter).textFieldStyle(.roundedBorder)
                HStack {
                    Button(selection.isEmpty ? "Select all" : "Clear") {
                        selection = selection.isEmpty ? Set(visible.map(\.id)) : []
                    }
                    Spacer()
                    Picker("New lead", selection: $recipient) {
                        ForEach(Agent.web) { agent in Text(agent.name).tag(agent) }
                    }.fixedSize()
                    Button("Add to chat") { model.attachProjects(selected) }
                        .help("Include selected project names, thread counts and leads in this chat")
                        .disabled(selected.isEmpty || loading || model.locked)
                    Button("Hand off \(selected.count)…") { reviewing = true }
                        .disabled(selected.isEmpty || loading || model.locked).buttonStyle(.borderedProminent)
                }
                if !status.isEmpty { Text(status).foregroundStyle(.secondary) }
                if !model.draft.isEmpty {
                    Text("Your draft is still in the workspace. Save it there before opening another project.")
                }
                if visible.isEmpty && !loading {
                    ContentUnavailableView(
                        "No matching projects", systemImage: "folder",
                        description: Text("Choose a folder to bring it into ctxfile."))
                }
                ForEach(visible) { item in row(item) }
            }.frame(maxWidth: 790).padding(36).frame(maxWidth: .infinity)
        }
        .task {
            defer { loading = false }
            do { indexed = try await Bridge.run(Request(action: "projects")).projects ?? [] } catch {
                if !Task.isCancelled { status = "Couldn’t load the MCP index. Showing local threads." }
            }
            if let agent = model.pendingHandoff {
                recipient = agent
                model.pendingHandoff = nil
            }
        }
        .onChange(of: filter) { selection.removeAll() }
        .confirmationDialog(
            "Use \(recipient.name) for \(selected.count) projects?", isPresented: $reviewing,
            titleVisibility: .visible
        ) {
            Button("Change lead") {
                let number = selected.count
                model.reassign(selected, to: recipient)
                selection.removeAll()
                status = "\(number) assigned to \(recipient.name). No chats or files were sent."
            }
        } message: {
            Text(
                "All Mac threads in these projects keep their messages and pins. Each switches to Direct mode with the new lead. MCP threads remain in the project. Enable encrypted history to keep assignments after quitting."
            )
        }
    }

    private func row(_ item: ProjectSummary) -> some View {
        let threads = model.threads.filter { $0.root == item.root }
        let leads = Set(threads.compactMap(\.lead).map(\.name)).sorted()
        return HStack(spacing: 12) {
            Toggle(
                "Select " + item.name,
                isOn: Binding(
                    get: { selection.contains(item.root) },
                    set: { enabled in
                        if enabled { selection.insert(item.root) } else { selection.remove(item.root) }
                    })
            ).labelsHidden().toggleStyle(.checkbox)
            VStack(alignment: .leading, spacing: 5) {
                Text(item.name).font(.headline)
                Text(item.root).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                Text("\(threads.count) Mac · \(item.count) MCP   " + leads.joined(separator: ", ")).font(.caption)
            }
            Spacer()
            Button("Open") { model.openProject(item) }
                .disabled(model.locked || (!model.draft.isEmpty && model.root != item.root))
        }.padding(16).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
    }
}

struct PullReview: View {
    @Bindable var model: WorkspaceModel
    @State private var branch: BranchReview?
    @State private var title = ""
    @State private var bodyText = ""
    @State private var submitted: URL?
    @State private var publishing = false

    var body: some View {
        Text("Draft pull request").font(.title2.bold())
        if let submitted {
            Link("Open draft on GitHub ↗", destination: submitted)
            Button("Done") { model.panel = nil }
        } else {
            Text(
                "Only an already published feature branch is eligible. This uses GitHub CLI and leaves your local edits and commits untouched."
            )
            .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if let branch {
                Text("\(branch.login) · \(branch.repo)").bold()
                Text("\(branch.head) → \(branch.base) · \(branch.sha.prefix(8))").font(.body.monospaced())
                TextField("Title", text: $title).textFieldStyle(.roundedBorder)
                TextEditor(text: $bodyText).frame(height: 175).accessibilityLabel("Pull request description")
                Text("Only the title and description below will be posted. Review them for private details.")
                    .foregroundStyle(.secondary)
                HStack {
                    Button("Cancel") { model.panel = nil }.keyboardShortcut(.cancelAction)
                    Spacer()
                    Button("Create draft on GitHub…") { publishing = true }
                        .disabled(
                            title.isEmpty || title.utf16.count > 200 || bodyText.isEmpty || bodyText.utf16.count > 30000
                        )
                        .confirmationDialog(
                            "Publish this draft pull request to \(branch.repo)?", isPresented: $publishing,
                            titleVisibility: .visible
                        ) {
                            Button("Create draft") { publish(branch) }
                        }
                }
            } else {
                HStack {
                    Button("Cancel") { model.panel = nil }.keyboardShortcut(.cancelAction)
                    Spacer()
                    Button("Check branch and GitHub account") { review() }.disabled(model.root == nil)
                }
            }
        }
        if model.busy { ProgressView().controlSize(.small) }
    }

    private func review() {
        model.notice = nil
        model.busy = true
        Task {
            defer { model.busy = false }
            do {
                branch = try await Bridge.run(Request(action: "reviewBranch", root: model.root)).branch
                title = model.active.title
            } catch { model.report(error) }
        }
    }

    private func publish(_ review: BranchReview) {
        model.notice = nil
        model.busy = true
        Task {
            defer { model.busy = false }
            do {
                let request = Request(
                    action: "draftPull", title: title, root: model.root, approved: review, body: bodyText)
                guard let text = try await Bridge.run(request).text, let url = URL(string: text) else {
                    throw WorkspaceFailure.publish
                }
                submitted = url
                model.addContext("Draft pull request · " + text)
            } catch {
                branch = nil
                model.report(error)
            }
        }
    }
}
