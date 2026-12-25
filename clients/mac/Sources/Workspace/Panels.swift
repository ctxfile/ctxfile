import SwiftUI

struct Connections: View {
    @Bindable var model: WorkspaceModel
    @State private var showAPI = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Text("Connections").font(.largeTitle.bold())
                    Spacer()
                    if model.checking { ProgressView().controlSize(.small) }
                    Button("Refresh", systemImage: "arrow.clockwise") {
                        Task { await model.refreshAccounts() }
                    }.disabled(model.checking || model.locked)
                }
                Text(
                    "Use the official clients on this Mac. Sign in once with the account that includes your plan. Direct and Lead use these clients by default. You can opt into API billing below."
                )
                .foregroundStyle(.secondary).font(.title3).fixedSize(horizontal: false, vertical: true)
                ForEach(Agent.web) { agent in accountRow(agent) }
                Label(
                    "Sign-in opens the provider’s client in Terminal. ctxfile checks your account automatically when Terminal finishes. A signed-in account may still have plan or usage limits.",
                    systemImage: "person.crop.circle.badge.checkmark"
                )
                .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Text(
                    "Check plan means the client is installed but doesn’t report its billing mode. Verify that client uses your subscription. Open visits an app or website. To share a task and sync new text back, use Continue in from Workspace with ChatGPT or Claude Code."
                )
                .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Divider()
                DisclosureGroup("Optional APIs and Ollama", isExpanded: $showAPI) {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(
                            "API keys stay in Keychain. API billing is separate. Enable a connection for Direct and Lead to use it for this app session."
                        )
                        .foregroundStyle(.secondary)
                        ForEach(Agent.allCases) { agent in
                            HStack {
                                AgentMark(agent: agent, size: 30)
                                Text(agent.name).font(.headline)
                                Text(model.connected[agent] ?? "").lineLimit(1).foregroundStyle(.secondary)
                                Spacer()
                                if agent != .custom && model.connected[agent] != nil {
                                    Toggle(
                                        "Direct & Lead",
                                        isOn: Binding(
                                            get: { model.useAPI.contains(agent) },
                                            set: { enabled in
                                                if enabled {
                                                    model.useAPI.insert(agent)
                                                } else {
                                                    model.useAPI.remove(agent)
                                                }
                                            }
                                        )
                                    ).disabled(model.locked)
                                }
                                Button(
                                    model.connected[agent] == nil
                                        ? (agent == .custom ? "Add endpoint" : "Add API key") : "Edit connection"
                                ) {
                                    model.panel = .connection(agent)
                                }.disabled(model.locked)
                            }
                        }
                    }.padding(.top, 10)
                }.onChange(of: showAPI) { if showAPI { model.loadAPI() } }
                Button("Return to workspace") { model.screen = .workspace }
            }.frame(maxWidth: 720).padding(36).frame(maxWidth: .infinity)
        }
        .onAppear { if model.mode == .api { showAPI = true } }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: model.accounts)
    }

    private func accountRow(_ agent: Agent) -> some View {
        let status = model.accounts[agent]
        return HStack(spacing: 12) {
            AgentMark(agent: agent, size: 36)
            VStack(alignment: .leading, spacing: 4) {
                Text(agent.name).font(.headline)
                Text(agent.clientName + " · " + (status?.label ?? "Checking…")).foregroundStyle(.secondary)
            }
            Spacer()
            ProviderMenu(model: model, agent: agent)
            Button("Model", systemImage: "gearshape") { model.panel = .settings(agent) }
                .labelStyle(.iconOnly).accessibilityLabel(agent.name + " model settings").disabled(model.locked)
            if status == .missing {
                Link("Get client ↗", destination: agent.installPage)
            } else if status != nil {
                if status != .ready {
                    Button("Sign in") { model.signIn(agent) }.disabled(model.locked)
                }
                if status?.usable == true {
                    Button("Use") { model.chooseLead(agent) }.disabled(model.locked)
                        .accessibilityLabel("Use " + agent.name)
                }
            }
        }.padding(14).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
    }
}

struct PanelView: View {
    @Bindable var model: WorkspaceModel
    let panel: Panel
    @State private var input = ""
    @State private var modelName = ""
    @State private var key = ""
    @State private var endpoint = ""
    @State private var removing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            switch panel {
            case .connection(let agent): configure(agent)
            case .pull: PullReview(model: model)
            case .coding: CodingReview(model: model)
            case .settings(let agent): ModelSettings(model: model, agent: agent)
            case .review: review
            case .turn:
                header(model.delegates.isEmpty ? "Review this turn" : "Review the team", model.reviewDescription)
                ForEach(model.participants) { agent in
                    HStack {
                        AgentMark(agent: agent, size: 24)
                        Text(agent.name).bold()
                        Text(
                            model.useAPI.contains(agent)
                                ? model.routeLabel(agent) : (model.modelIDs[agent] ?? agent.clientName)
                        ).lineLimit(1).foregroundStyle(.secondary)
                        Spacer()
                        Text(
                            agent == model.lead
                                ? (model.mode == .lead || model.tagged ? "Lead" : "Direct") : "Assistant")
                    }
                }
                if !model.useAPI.isDisjoint(with: model.participants) {
                    Text("API connections use separate billing.").foregroundStyle(.orange)
                }
                if model.participants.contains(where: { !model.useAPI.contains($0) && model.accounts[$0] == .installed }
                ) {
                    Text(
                        "Grok and Muse don’t report their billing mode. Check the client is signed in with your plan before sending. Other client settings may incur charges."
                    )
                    .foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
                }
                saveNotice
                projectCheck
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Question").font(.headline)
                        Text(model.preview)
                        Text("Context available to these agents").font(.headline)
                        Text(model.reviewedContext.isEmpty ? "No earlier messages." : model.reviewedContext)
                    }.frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
                }.frame(height: 190).id(model.checkedGitHub)
                HStack {
                    cancel
                    Spacer()
                    Button(model.delegates.isEmpty ? "Send to " + (model.lead?.name ?? "agent") : "Start with team") {
                        model.beginTurn(question: model.preview)
                    }.disabled(!model.canAsk || model.preview.utf16.count > 18000)
                        .buttonStyle(.borderedProminent)
                }
            case .desktop(let agent):
                header("Continue in " + agent.name,
                       "Create a saved " + agent.clientName + " chat on this Mac using one subscription request. The client receives the text below and a request to answer without taking actions.")
                Text(model.isAutomatic
                    ? "New questions and replies return to ctxfile and MCP while the app runs, even if you switch threads. The provider keeps its own copy."
                    : "New text returns while this thread is open. The provider keeps its own copy. Enable local history to keep the link after quitting.")
                    .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                ScrollView {
                    Text(model.preview).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }.frame(height: 224)
                HStack {
                    cancel
                    Spacer()
                    if model.busy { ProgressView().controlSize(.small) }
                    Button("Send and open " + agent.name) {
                        Task { await model.startDesktop(agent) }
                    }.buttonStyle(.borderedProminent)
                }
            case .project:
                header(
                    "Project brief",
                    "Review the local plan and file list. Edit anything sensitive before adding this to the current thread. No data has been sent."
                )
                editor.onAppear { input = model.preview }
                HStack {
                    cancel
                    if !model.active.project.isEmpty {
                        Button("Remove brief", role: .destructive) {
                            model.active.project = ""
                            model.persist()
                            model.panel = nil
                        }
                    }
                    Spacer()
                    Button("Attach to thread") { Task { await model.acceptText(input, project: true) } }
                        .disabled(input.isEmpty || input.utf8.count > 20000).buttonStyle(.borderedProminent)
                }
            case .handoff(let agent):
                header(
                    "Continue in " + agent.name,
                    "Copy this handoff and save the question in this thread. Paste it into the web chat when you’re ready."
                )
                ScrollView {
                    Text(model.preview).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(height: 300)
                HStack {
                    cancel
                    Spacer()
                    Button("Copy and open " + agent.name) {
                        model.finishHandoff(agent)
                    }.buttonStyle(.borderedProminent)
                }
            case .reply(let agent):
                header(
                    "Add a reply from " + agent.name,
                    "Review the selection or paste a reply. Your draft stays in the composer.")
                editor.onAppear { input = model.preview }
                HStack {
                    cancel
                    Spacer()
                    Button("Add to thread") { Task { await model.acceptText(input, agent: agent) } }
                        .disabled(
                            input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || input.utf16.count > 100000
                        )
                        .buttonStyle(.borderedProminent)
                }
            }
            if let message = model.notice {
                Text(message).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
            }
        }.frame(width: 530).padding(28).controlSize(.large)
            .disabled(model.busy).interactiveDismissDisabled(model.busy)
    }

    private func header(_ title: String, _ subtitle: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.title2.bold())
            Text(subtitle).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }
    private var editor: some View {
        TextEditor(text: $input).font(.body).frame(height: 265).accessibilityLabel("Shared text")
            .padding(8).background(Color.card, in: RoundedRectangle(cornerRadius: 10))
    }
    private var cancel: some View {
        Button("Cancel") { model.panel = nil }.keyboardShortcut(.cancelAction)
    }
    @ViewBuilder private var projectCheck: some View {
        if let repo = model.reviewRepository {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text(repo).lineLimit(1).truncationMode(.middle).help(repo)
                    Text(model.checkedGitHub ? "Local Git and merged pull requests" : "Local Git only")
                        .font(.callout).foregroundStyle(.secondary)
                }
                Spacer()
                if model.busy {
                    ProgressView().controlSize(.small)
                } else if model.checkedGitHub {
                    Label("GitHub checked", systemImage: "checkmark.circle").foregroundStyle(.green)
                } else {
                    Button("Check GitHub") { Task { await model.checkGitHub() } }
                        .help("Read recent merged pull requests using GitHub CLI on this Mac")
                }
            }
            .animation(.easeOut(duration: 0.18), value: model.checkedGitHub)
        }
    }
    @ViewBuilder private var saveNotice: some View {
        if model.isAutomatic {
            if model.syncErrors.contains(model.active.id) {
                Text("MCP is unavailable. This preview omits unverified MCP context. New messages will wait for sync.")
                    .foregroundStyle(.orange)
            } else {
                Label("New messages sync to local MCP after redaction.", systemImage: "arrow.triangle.2.circlepath")
                    .font(.callout).foregroundStyle(.secondary)
            }
        } else if model.shareReplies, let thread = model.active.links?.thread {
            Label(
                "Saving question and final replies to “\(thread.title)” for connected MCP clients.",
                systemImage: "arrow.triangle.2.circlepath"
            )
            .font(.callout).foregroundStyle(Color.accent).fixedSize(horizontal: false, vertical: true)
        }
    }
    private var review: some View {
        Group {
            header(
                "Review before sending",
                "The following agents will each receive this question and the context below. API charges may apply.")
            saveNotice
            projectCheck
            ForEach(model.recipients) { agent in
                HStack {
                    AgentMark(agent: agent, size: 22)
                    Text(agent.name).fontWeight(.medium)
                    Text(model.connected[agent] ?? "").foregroundStyle(.secondary)
                    if agent == .custom { Text(model.customEndpoint ?? "").font(.caption).textSelection(.enabled) }
                }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Question").font(.headline)
                    Text(model.preview)
                    Divider()
                    Text("Shared context").font(.headline)
                    Text(
                        model.reviewedContext.isEmpty ? "No earlier messages or project brief." : model.reviewedContext)
                }.frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
            }.frame(height: 245).id(model.checkedGitHub)
            HStack {
                cancel
                Spacer()
                Button("Send to \(model.recipients.count)") { model.send() }
                    .disabled(model.preview.utf16.count > 20000 || model.recipients.isEmpty)
                    .buttonStyle(.borderedProminent)
            }
        }
    }

    private func configure(_ agent: Agent) -> some View {
        Group {
            header(
                agent.name + " API",
                "Choose a model available to your provider account. Only the API key for this provider is sent with a request."
            )
            if agent == .custom {
                TextField("Base URL", text: $endpoint).textFieldStyle(.roundedBorder)
                    .onAppear { endpoint = model.customEndpoint ?? "http://127.0.0.1:11434/v1" }
                Text(
                    "Use HTTPS or a local endpoint. Leave the key blank for Ollama. Changing the URL clears the previous key."
                )
                .foregroundStyle(.secondary)
            }
            TextField("Model ID", text: $modelName).textFieldStyle(.roundedBorder)
                .onAppear { modelName = model.connected[agent] ?? agent.defaultModel }
            SecureField(model.connected[agent] == nil ? "API key" : "Leave blank to keep the current key", text: $key)
                .textFieldStyle(.roundedBorder)
            Link("Open provider key settings ↗", destination: agent.keyPage)
            HStack {
                cancel
                if model.connected[agent] != nil {
                    Button("Disconnect", role: .destructive) { removing = true }
                        .confirmationDialog("Remove this key from Keychain?", isPresented: $removing) {
                            Button("Remove key", role: .destructive) {
                                model.update(agent, model: "", key: "", remove: true)
                            }
                        }
                }
                Spacer()
                Button("Save connection") {
                    model.update(agent, model: modelName, key: key, endpoint: agent == .custom ? endpoint : nil)
                }
                .disabled(
                    modelName.isEmpty || modelName.count > 128
                        || (agent != .custom && key.isEmpty && model.connected[agent] == nil)
                )
                .buttonStyle(.borderedProminent)
            }
        }
    }
}
