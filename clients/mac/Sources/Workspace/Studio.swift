import SwiftUI

struct Studio: View {
    @Bindable var model: WorkspaceModel
    @FocusState private var typing: Bool
    @State private var copied: UUID?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var isWelcome: Bool {
        model.active.messages.isEmpty && model.running.isEmpty && model.failures.isEmpty
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text(model.active.title).font(.headline).lineLimit(1)
                Spacer()
                DesktopMenu(model: model)
                Button { model.screen = .memory } label: {
                    Label(model.memoryStatus, systemImage: model.isAutomatic ? "arrow.triangle.2.circlepath" : "clock")
                        .font(.callout)
                }.buttonStyle(.plain).help("Open Memory Center")
                Button("Connections", systemImage: "slider.horizontal.3") { model.screen = .connections }
                    .labelStyle(.iconOnly).help("Manage subscriptions and API connections")
            }.foregroundStyle(.secondary).padding(.horizontal, 24).padding(.vertical, 17)
            Divider()
            if isWelcome {
                Spacer(minLength: 16)
                welcome
                Spacer(minLength: 18).frame(maxHeight: 54)
            } else {
                messages
            }
            composer.frame(maxWidth: 780).padding(.horizontal, 30)
            Text(footnote)
                .font(.caption).foregroundStyle(.secondary).padding(.vertical, 14)
            if isWelcome { Spacer(minLength: 0) }
        }
        .background(
            RadialGradient(colors: [Color.accent.opacity(0.065), .clear], center: .top, startRadius: 0, endRadius: 540))
    }

    private var footnote: String {
        if model.mode != .api && !model.checking && !model.unavailable.isEmpty {
            return "Check Connections for " + model.unavailable.map(\.name).joined(separator: ", ") + " before sending."
        }
        if model.root != nil {
            return "Review local Git changes and history before sending. Check GitHub there for live merges."
        }
        if model.tagged { return model.reviewDescription }
        return switch model.mode {
        case .api: "API providers may charge separately. Review recipients before sending."
        case .lead: "Tag agents with @ to have them discuss the task. Otherwise your lead chooses who to consult."
        case .direct: "Context follows your next question. Switching agents sends nothing."
        }
    }

    private var welcome: some View {
        VStack(spacing: 14) {
            HStack(spacing: 6) {
                ForEach(0..<7, id: \.self) { index in
                    Capsule().fill(index == 3 ? Color.accent : Color.accent.opacity(0.4 + Double(index % 3) * 0.17))
                        .frame(width: 7, height: [16, 31, 24, 51, 36, 24, 12][index])
                }
            }.accessibilityHidden(true)
            Text("One thread. Any agent.").font(.system(size: 36, weight: .semibold)).tracking(-1.2)
            Text(
                model.mode == .lead
                    ? "Choose a lead and the assistants it can consult."
                    : "Switch agents and keep the same conversation."
            )
            .font(.system(size: 15)).foregroundStyle(.secondary)
            HStack(spacing: 10) {
                ForEach(Agent.web) { agent in
                    Button {
                        model.chooseLead(agent)
                    } label: {
                        VStack(spacing: 8) {
                            AgentMark(agent: agent, size: 38)
                            Text(agent.name).fontWeight(.medium)
                            Text(model.routeLabel(agent)).font(.caption)
                                .foregroundStyle(model.accounts[agent] == .ready ? Color.green : Color.secondary)
                        }.frame(maxWidth: .infinity).padding(.vertical, 16)
                            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 15))
                            .overlay(
                                RoundedRectangle(cornerRadius: 15).stroke(
                                    model.mode != .api && model.lead == agent
                                        ? Color.accent : Color.primary.opacity(0.1), lineWidth: 1.5)
                            )
                            .contentShape(Rectangle())
                    }.buttonStyle(.plain)
                        .help("Use " + agent.name + " with " + agent.clientName)
                        .disabled(model.locked)
                }
            }.frame(maxWidth: 650).padding(.top, 16)
            Button("Manage subscriptions and sign-ins →") { model.screen = .connections }
                .buttonStyle(.link).padding(.top, 5)
        }.padding(.horizontal, 25)
    }

    private var messages: some View {
        ScrollViewReader { proxy in
            ScrollView {
                // Selectable text uses AppKit overlays. Keep row geometry stable as the
                // last message moves into view, including during background MCP updates.
                VStack(alignment: .leading, spacing: 18) {
                    ForEach(model.active.messages) { message in
                        VStack(alignment: .leading, spacing: 10) {
                            HStack {
                                if message.isLead {
                                    Brand(size: 26)
                                } else if let agent = message.author {
                                    AgentMark(agent: agent, size: 26)
                                } else {
                                    Image(systemName: "person.crop.circle.fill").font(.title2).foregroundStyle(
                                        .secondary)
                                }
                                Text(message.isLead ? "ctxfile" : message.label).fontWeight(.semibold)
                                Text(message.work?.model ?? message.source ?? "").lineLimit(1).font(.caption)
                                    .foregroundStyle(.secondary)
                                Spacer()
                                Button(
                                    message.pinned == true ? "Unpin from context" : "Pin to context",
                                    systemImage: message.pinned == true ? "pin.fill" : "pin"
                                ) {
                                    model.pin(message.id)
                                }.labelStyle(.iconOnly).buttonStyle(.plain).disabled(model.locked)
                                    .help("Keep this message in context even in long conversations")
                                Button("Copy message", systemImage: copied == message.id ? "checkmark" : "doc.on.doc") {
                                    model.copy(message.text)
                                    copied = message.id
                                }.labelStyle(.iconOnly).buttonStyle(.plain)
                            }
                            Text(message.text).textSelection(.enabled).font(.system(size: 15)).lineSpacing(4)
                                .fixedSize(horizontal: false, vertical: true)
                            if let suggestion = message.suggestion {
                                Button(suggestion.tool.label, systemImage: "arrow.up.right.square") {
                                    model.review(suggestion)
                                }.disabled(model.locked)
                            }
                            if let replies = message.contributions { Reports(replies: replies) }
                        }.padding(17).background(
                            message.author == nil ? Color.accent.opacity(0.07) : Color.card,
                            in: RoundedRectangle(cornerRadius: 16))
                    }
                    ForEach(Agent.allCases) { agent in
                        if model.running.contains(agent) {
                            HStack {
                                ProgressView().controlSize(.small)
                                Text(model.phase?.title ?? ("Waiting for " + agent.name + "…"))
                            }
                        }
                        if let failure = model.failures[agent] {
                            HStack {
                                AgentMark(agent: agent, size: 23)
                                Text(agent.name).bold()
                                Text(failure).foregroundStyle(.secondary)
                            }
                        }
                    }
                    Color.clear.frame(height: 1).id("end")
                }.frame(maxWidth: 780).padding(24).frame(maxWidth: .infinity)
            }
            .task(id: model.active.messages.last?.id) {
                // Wait for the new rows to be laid out before positioning the scroll view.
                await Task.yield()
                guard !Task.isCancelled else { return }
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) {
                    proxy.scrollTo("end", anchor: .bottom)
                }
            }
        }
    }

    @ViewBuilder private var projectControl: some View {
        if let root = model.root {
            Menu {
                Text(root)
                Button("Change folder…") { model.project() }
                Button("Add project brief…") { model.snapshot() }
                if !model.active.project.isEmpty {
                    Button("Edit or remove brief…") {
                        model.preview = model.active.project
                        model.panel = .project
                    }
                }
                Divider()
                Button("Remove project") {
                    model.root = nil
                    model.persist()
                }
            } label: {
                Label(URL(fileURLWithPath: root).lastPathComponent, systemImage: "folder.fill")
                    .lineLimit(1).truncationMode(.middle)
            }
            .frame(maxWidth: 215).help(root + " · Change folder or manage the project brief")
        } else {
            Button("Project", systemImage: "folder.badge.plus") { model.project() }
                .help("Choose a folder to review Git history and changed paths with your question")
        }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 12) {
            AgentControls(model: model)
            if model.root == nil && !model.active.project.isEmpty {
                Button("Project brief · review or remove", systemImage: "folder.fill") {
                    model.preview = model.active.project
                    model.panel = .project
                }.disabled(model.locked)
            }
            ZStack(alignment: .topLeading) {
                TextEditor(text: $model.draft).font(.system(size: 16)).focused($typing)
                    .scrollContentBackground(.hidden).frame(minHeight: 65, idealHeight: 78, maxHeight: 104)
                    .accessibilityLabel("Question or handoff").disabled(model.locked && model.mode != .api)
                if model.draft.isEmpty {
                    Text(
                        model.mode == .lead
                            ? "What should ctxfile coordinate?" : "Ask a question or pick up where you left off…"
                    ).foregroundStyle(.tertiary)
                        .font(.system(size: 16)).padding(.leading, 5).allowsHitTesting(false)
                }
            }
            Divider()
            HStack(spacing: 12) {
                projectControl.disabled(model.locked)
                if model.mode != .api {
                    Menu("Tag", systemImage: "at") {
                        ForEach(Agent.web.filter { $0 != model.lead }) { agent in
                            Button("@" + agent.name + " · " + model.routeLabel(agent)) {
                                model.tag(agent)
                                typing = true
                            }
                        }
                    }.fixedSize().disabled(model.locked).help("Ask these agents to collaborate on this turn")
                }
                Menu("More", systemImage: "ellipsis.circle") {
                    Button("Projects and handoffs") { model.screen = .projects }
                    Button("Continue in a coding client…") { model.panel = .coding }.disabled(model.root == nil)
                    Button("Draft pull request…") { model.panel = .pull }.disabled(model.root == nil)
                    Button("Add shared context") { model.screen = .context }
                    Button("Save draft to thread") { Task { await model.acceptText(model.draft) } }
                        .disabled(model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    Divider()
                    ForEach(Agent.web) { agent in
                        Button("Copy for " + agent.name + " web chat") { model.prepare(agent) }
                            .disabled(model.active.handoff(prompt: model.draft).isEmpty)
                    }
                }.fixedSize().disabled(model.locked)
                Spacer()
                if model.busy { ProgressView().controlSize(.small) }
                SendControl(model: model)
            }.controlSize(.large)
        }.padding(17).background(Color.card, in: RoundedRectangle(cornerRadius: 21))
            .overlay(
                RoundedRectangle(cornerRadius: 21).stroke(typing ? Color.accent.opacity(0.65) : .primary.opacity(0.12))
            )
            .shadow(color: .black.opacity(0.07), radius: 16, y: 6)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: model.root)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: typing)
    }
}
