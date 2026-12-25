import SwiftUI

struct AgentControls: View {
    @Bindable var model: WorkspaceModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showingContext = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                Picker("Conversation mode", selection: $model.mode) {
                    ForEach(ChatMode.allCases, id: \.self) { item in Text(item.rawValue).tag(item) }
                }.labelsHidden().pickerStyle(.segmented).frame(width: 200)
                    .onChange(of: model.mode) {
                        model.failures = [:]
                        model.persist()
                        if model.mode == .api { model.loadAPI() }
                    }
                if model.mode != .api {
                    // AppKit extracts a menu label's image at its intrinsic size, ignoring SwiftUI frames.
                    HStack(spacing: 6) {
                        if let lead = model.lead { AgentMark(agent: lead, size: 20) }
                        Menu {
                            ForEach(Agent.web) { agent in
                                Button(agent.name + " · " + model.routeLabel(agent)) { model.chooseLead(agent) }
                            }
                        } label: {
                            Text((model.mode == .lead ? "Lead · " : "") + (model.lead?.name ?? "Choose agent"))
                                .fontWeight(.medium)
                        }
                        .fixedSize().accessibilityLabel("Change agent")
                    }
                }
                Spacer()
                if model.active.links != nil {
                    Button("Following", systemImage: "link") { model.screen = .context }.buttonStyle(.borderless)
                }
                if !model.active.context.isEmpty {
                    Button {
                        showingContext = true
                    } label: {
                        Label("Thread", systemImage: "square.stack.3d.up.fill")
                    }.buttonStyle(.borderless).help("Review the context for your next request")
                }
            }
            if model.mode == .lead && !model.tagged {
                HStack(spacing: 8) {
                    Text("May consult").foregroundStyle(.secondary).font(.callout)
                    ForEach(Agent.web.filter { $0 != model.lead }) { agent in
                        let included = model.helpers.contains(agent)
                        Toggle(agent.name, isOn: Binding(get: { included }, set: { _ in model.toggleHelper(agent) }))
                            .toggleStyle(.button).disabled(!included && !model.available(agent))
                            .help(model.routeLabel(agent))
                    }
                    Spacer()
                    Button("Manage") { model.screen = .connections }.buttonStyle(.link)
                }
            }
            if model.mode == .api {
                if model.connected.isEmpty {
                    Button("Configure optional API connections") { model.screen = .connections }.buttonStyle(.link)
                } else {
                    HStack {
                        ForEach(Agent.allCases.filter { model.connected[$0] != nil }) { agent in
                            Toggle(
                                agent.name,
                                isOn: Binding(
                                    get: { model.selected.contains(agent) },
                                    set: { on in
                                        if on { model.selected.insert(agent) } else { model.selected.remove(agent) }
                                    })
                            ).toggleStyle(.button)
                        }
                    }
                }
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: model.mode)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: model.lead)
        .disabled(model.locked)
        .sheet(isPresented: $showingContext) {
            VStack(alignment: .leading, spacing: 16) {
                Text("Thread history").font(.title2.bold())
                Text(
                    "Pinned decisions and the project brief stay with this thread. Review & send shows refreshed Git details for a selected folder."
                )
                .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                ScrollView {
                    Text(model.active.context).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }.frame(height: 300)
                HStack {
                    Button("Add context") {
                        showingContext = false
                        model.screen = .context
                    }
                    Spacer()
                    Button("Done") { showingContext = false }.keyboardShortcut(.cancelAction)
                }
            }.frame(width: 510).padding(24)
        }
    }
}

struct SendControl: View {
    @Bindable var model: WorkspaceModel

    private var empty: Bool { model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var title: String {
        if !model.delegates.isEmpty { return "Review team" }
        if model.needsReview { return "Review & send" }
        return "Send to " + (model.lead?.name ?? "agent")
    }

    var body: some View {
        if !model.running.isEmpty {
            Button("Stop", systemImage: "stop.fill") { model.stop() }
        } else if model.mode == .api {
            if model.selected.isEmpty {
                Button("Save to thread", systemImage: "plus") {
                    Task { await model.acceptText(model.draft) }
                }.disabled(empty || model.locked)
            } else {
                Button("Review & send · \(model.selected.count)", systemImage: "arrow.up.circle.fill") {
                    model.prepare()
                }
                .disabled(empty || model.locked).keyboardShortcut(.return, modifiers: .command)
                .buttonStyle(.borderedProminent)
            }
        } else if !model.canAsk {
            Button(model.checking ? "Checking…" : "Connections") { model.screen = .connections }
                .disabled(model.locked || model.checking)
        } else {
            Button(title, systemImage: "arrow.up.circle.fill") { model.submitAccountTurn() }
                .disabled(empty || model.locked)
                .keyboardShortcut(.return, modifiers: .command).buttonStyle(.borderedProminent)
        }
    }
}

struct Reports: View {
    let replies: [Contribution]
    @State private var expanded = false
    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(replies) { part in
                    Divider()
                    Label(
                        part.agent.name, systemImage: part.answer == nil ? "exclamationmark.circle" : "checkmark.circle"
                    )
                    .font(.headline)
                    Text(part.task).foregroundStyle(.secondary)
                    Text(part.answer ?? "This assistant couldn’t respond. Check its connection and plan.")
                        .textSelection(.enabled)
                    if let revision = part.revision {
                        Text("After peer review").font(.subheadline.bold())
                        Text(revision).textSelection(.enabled)
                    }
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        } label: {
            let completed = replies.filter { $0.answer != nil }.count
            Text("Team replies · \(completed) of \(replies.count)").font(.callout.weight(.medium))
        }
    }
}
