import SwiftUI

/// One piece of work: who has it, what was asked, and what came of it.
struct JobCard: View {
    let job: VoiceState.Job
    let steps: [VoiceState.Worker]
    /// Missing once the thread it came from is gone.
    let open: (() -> Void)?
    let stop: () -> Void
    let finish: () -> Void
    let hide: () -> Void
    @State private var reading = false

    private var working: Bool { job.state == .working }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 9) {
                HStack(spacing: -6) { ForEach(job.agents) { AgentMark(agent: $0, size: 24) } }
                Text(job.who).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                Spacer(minLength: 4)
                if working {
                    Button("Stop", action: stop).buttonStyle(GlassButton())
                } else {
                    Button("Dismiss", systemImage: "xmark", action: hide).labelStyle(.iconOnly).buttonStyle(GlassButton())
                }
            }
            Text(job.task).font(.system(size: 13)).foregroundStyle(Color.ink.opacity(0.66)).lineLimit(2)
            if working {
                HStack(spacing: 10) {
                    Text(Date(timeIntervalSince1970: job.startedAt / 1000), style: .timer).monospacedDigit().foregroundStyle(Color.ink.opacity(0.6))
                    if job.access == .edit { Label("Can change files", systemImage: "pencil").foregroundStyle(Color.emberInk) }
                }.font(.system(size: 12))
            }
            if let talk = job.discussion { discussion(talk) } else { solo }
            if !working, let excerpt = job.excerpt {
                Text(excerpt).font(.system(size: 14)).lineLimit(6).textSelection(.enabled)
            }
            actions
        }
        .foregroundStyle(Color.ink).padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Color.ink.opacity(0.12)))
        .animation(.smooth(duration: 0.3), value: job.discussion)
    }

    @ViewBuilder private var solo: some View {
        if working {
            ForEach(steps, id: \.id) { worker in
                if let step = worker.step {
                    Text(job.agents.count > 1 ? "\(worker.id.name): \(step)" : step).font(.system(size: 13)).lineLimit(1)
                }
            }
        }
        ForEach(job.credits, id: \.self) { credit in
            Text(credit).font(.system(size: 12)).foregroundStyle(Color.ink.opacity(0.6)).transition(.opacity)
        }
    }

    @ViewBuilder private func discussion(_ talk: VoiceState.Job.Discussion) -> some View {
        if !talk.status.isEmpty {
            Text(talk.status).font(.system(size: 13, weight: .medium)).foregroundStyle(Color.frost).contentTransition(.opacity)
        }
        if working {
            ForEach(talk.stands, id: \.agent) { stand in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(stand.agent.name).fontWeight(.medium)
                    Text(stand.text).foregroundStyle(Color.ink.opacity(0.7)).lineLimit(2).contentTransition(.opacity)
                }.font(.system(size: 13)).accessibilityElement(children: .combine)
            }
        }
    }

    @ViewBuilder private var actions: some View {
        let talk = job.discussion
        HStack(spacing: 8) {
            if let talk, !talk.turns.isEmpty {
                Button(working ? "Follow along" : "Read the discussion") { reading = true }.buttonStyle(GlassButton())
                    .popover(isPresented: $reading, arrowEdge: .leading) { DiscussionPage(job: job, talk: talk, open: open) }
            }
            if talk?.open == true {
                Button("Finish up", action: finish).buttonStyle(GlassButton()).help("Get the final answer after this round")
            }
            // The discussion has its own way to the thread.
            if job.state == .done, talk?.turns.isEmpty ?? true, let open {
                Button("Read it in the thread", action: open).buttonStyle(.plain).font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Color.frost)
            }
        }
    }
}

/// What agents said to each other, round by round. It follows along while they talk.
struct DiscussionPage: View {
    let job: VoiceState.Job
    let talk: VoiceState.Job.Discussion
    let open: (() -> Void)?
    /// Someone who followed the talk also wants to see how it ends. A finished one is read from the start.
    @State private var follows: Bool

    init(job: VoiceState.Job, talk: VoiceState.Job.Discussion, open: (() -> Void)?) {
        self.job = job
        self.talk = talk
        self.open = open
        _follows = State(initialValue: job.state == .working)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(job.task).font(.system(size: 16, weight: .semibold)).lineLimit(3)
                    if !talk.status.isEmpty { Text(talk.status).font(.system(size: 13)).foregroundStyle(Color.frost).contentTransition(.opacity) }
                }
                ForEach(talk.rounds, id: \.number) { round in
                    VStack(alignment: .leading, spacing: 14) {
                        Text(round.number == 0 ? "First views" : "Round \(round.number)").font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Color.ink.opacity(0.6)).accessibilityAddTraits(.isHeader)
                        ForEach(Array(round.turns.enumerated()), id: \.offset) { TurnRow(turn: $1).transition(.opacity) }
                    }
                }
                if job.state != .working, let excerpt = job.excerpt {
                    VStack(alignment: .leading, spacing: 14) {
                        Text("Final answer").font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.ink.opacity(0.6))
                            .accessibilityAddTraits(.isHeader)
                        TurnRow(turn: .init(agent: job.lead, model: job.replies?.last?.model, round: 0, text: excerpt))
                        if let open { Button("Read it in the thread", action: open).buttonStyle(GlassButton()).padding(.leading, 36) }
                    }
                }
            }
            .padding(20).frame(maxWidth: .infinity, alignment: .leading)
        }
        .defaultScrollAnchor(follows ? .bottom : .top)
        .foregroundStyle(Color.ink).frame(width: 460, height: 520).background(Color.dusk)
        .animation(.smooth(duration: 0.3), value: talk)
    }
}

private struct TurnRow: View {
    let turn: VoiceState.Job.Discussion.Turn

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            if let agent = turn.agent {
                AgentMark(agent: agent, size: 24)
            } else {
                Image(systemName: "person.fill").font(.system(size: 12)).foregroundStyle(Color.frost).frame(width: 24, height: 24)
                    .background(Color.frost.opacity(0.14), in: Circle()).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    Text(turn.agent?.name ?? "You").font(.system(size: 13, weight: .semibold))
                    if let model = turn.model { Text(model).font(.system(size: 12)).foregroundStyle(Color.ink.opacity(0.6)) }
                }
                Text(turn.text).font(.system(size: 14)).lineSpacing(2.5).textSelection(.enabled)
                    .foregroundStyle(turn.agent == nil ? Color.frost : Color.ink).fixedSize(horizontal: false, vertical: true)
                if let stand = turn.stand {
                    Text(stand).font(.system(size: 13, weight: .medium)).foregroundStyle(Color.frost).padding(.top, 2)
                }
            }
        }.accessibilityElement(children: .combine)
    }
}

extension VoiceState.Job {
    var who: String {
        let partners = agents.filter { $0 != lead }.map(\.name)
        guard !partners.isEmpty else { return lead.name }
        return lead.name + (kind == .team ? " with " : " and ") + partners.formatted(.list(type: .and))
    }
}

extension VoiceState.Job.Discussion {
    var rounds: [(number: Int, turns: [Turn])] {
        Dictionary(grouping: turns, by: \.round).sorted { $0.key < $1.key }.map { (number: $0.key, turns: $0.value) }
    }
}
