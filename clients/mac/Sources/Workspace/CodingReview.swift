import SwiftUI

struct CodingReview: View {
    @Bindable var model: WorkspaceModel
    @State private var agent = Agent.claude
    @State private var digest = ""
    @State private var ready = false

    var body: some View {
        Text("Continue in a coding client").font(.title2.bold())
        Text(
            "Review a handoff, then open an interactive session in this folder. The client will have access to the project and its MCP tools. Review commands and edits there."
        )
        .fixedSize(horizontal: false, vertical: true).foregroundStyle(.secondary)
        Text(model.root ?? "").font(.caption).textSelection(.enabled)
        Picker("Client", selection: $agent) {
            ForEach([Agent.claude, .chatgpt]) { item in
                Text(item.clientName + " · " + (model.accounts[item]?.label ?? "Checking…")).tag(item)
            }
        }
        TextEditor(text: $digest).frame(height: 195).accessibilityLabel("Coding handoff")
        Text(
            "\(digest.utf16.count) / 8,000 · This copy goes to the local MCP store outside encrypted history. Configured sync may share it. This thread will follow the client’s saved updates."
        )
        .fixedSize(horizontal: false, vertical: true).foregroundStyle(.secondary)
        HStack {
            Button("Cancel") { model.panel = nil }.keyboardShortcut(.cancelAction)
            Spacer()
            if model.accounts[agent] == .ready {
                Button("Save and open " + agent.clientName) { start() }
                    .disabled(
                        !ready || digest.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            || digest.utf16.count > 8000
                    )
                    .buttonStyle(.borderedProminent)
            } else {
                Button("Manage sign-ins") {
                    model.panel = nil
                    model.screen = .connections
                }
            }
        }
        .task {
            if let lead = model.lead, [.claude, .chatgpt].contains(lead) { agent = lead }
            do {
                let reference: String
                if model.isAutomatic { reference = try await model.prepareReview() }
                else { reference = try await model.active.reference() }
                let body = [reference, model.draft].filter { !$0.isEmpty }.joined(separator: "\n\n")
                digest =
                    body.utf16.count <= 8000
                    ? body : "[Recent excerpt]\n" + String(decoding: body.utf8.suffix(7900), as: UTF8.self)
                ready = true
            } catch { if !Task.isCancelled { model.report(error) } }
        }
    }

    private func start() {
        model.busy = true
        Task {
            defer { model.busy = false }
            do {
                let request = Request(
                    action: "coding", agent: agent, text: digest, root: model.root, thread: model.isAutomatic ? model.active.mirror : nil, threadID: model.active.id)
                let result = try await Bridge.run(request)
                guard let command = result.text, let thread = result.thread else { throw WorkspaceFailure.client }
                var links = model.active.links ?? ProjectLinks()
                links.thread = thread
                model.active.links = links
                model.persist()
                try model.launchTerminal(agent, command: command)
                model.active.assign(agent)
                model.mode = .direct
                model.persist()
                model.panel = nil
                model.screen = .workspace
            } catch { model.report(error) }
        }
    }
}

struct ModelSettings: View {
    @Bindable var model: WorkspaceModel
    let agent: Agent
    @State private var identifier = ""
    @State private var preferred = false
    var body: some View {
        Text(agent.name + " model").font(.title2.bold())
        Text(
            "Use an ID available in \(agent.clientName). Leave this empty to use its default. This setting applies to Direct, Lead and Voice."
        )
        .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        TextField("Automatic", text: $identifier).textFieldStyle(.roundedBorder)
            .onAppear {
                identifier = model.modelIDs[agent] ?? ""
                preferred = model.defaultLead == agent
            }
        Toggle("Use " + agent.name + " by default in new threads", isOn: $preferred)
        HStack {
            Button("Cancel") { model.panel = nil }.keyboardShortcut(.cancelAction)
            Button("Reset") { identifier = "" }
            Spacer()
            Button("Save") {
                let value: String? = identifier.isEmpty ? nil : identifier
                if preferred || model.defaultLead == agent {
                    model.defaultLead = preferred ? agent : nil
                    UserDefaults.standard.set(model.defaultLead?.rawValue, forKey: "defaultLead")
                }
                model.modelIDs[agent] = value
                UserDefaults.standard.set(value, forKey: "model." + agent.rawValue)
                model.panel = nil
            }.disabled(!identifier.isEmpty && identifier.wholeMatch(of: /[A-Za-z0-9][A-Za-z0-9._:\/-]{0,127}/) == nil)
                .buttonStyle(.borderedProminent)
        }
    }
}
