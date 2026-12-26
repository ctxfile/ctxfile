import SwiftUI

/// Who gets a kind of work when nobody is named.
enum Preferred: Hashable, Codable, Sendable {
    case agent(Agent)
    /// The user wants to be asked each time.
    case ask

    init?(_ name: String) {
        if name == "ask" { self = .ask } else if let agent = Agent(rawValue: name) { self = .agent(agent) } else { return nil }
    }
    init(from decoder: any Decoder) throws {
        let name = try decoder.singleValueContainer().decode(String.self)
        guard let value = Self(name) else { throw WorkspaceFailure.invalid }
        self = value
    }
    func encode(to encoder: any Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .agent(let agent): try value.encode(agent)
        case .ask: try value.encode("ask")
        }
    }
}

/// A kind of work that can have a preferred agent, for when nobody is named.
enum WorkKind: String, Codable, CodingKeyRepresentable, CaseIterable, Identifiable, Sendable {
    case coding, review, research, writing, other
    var id: String { rawValue }
    var title: String {
        switch self {
        case .coding: "Coding"
        case .review: "Reviews"
        case .research: "Research"
        case .writing: "Writing"
        case .other: "Everything else"
        }
    }

    static var file: URL { URL.homeDirectory.appending(path: ".ctxfile/preferences.json") }
    /// The station writes this file. Lead mode reads it, so a choice made by voice also counts in a typed chat.
    static func preferences(_ file: URL = file) -> [WorkKind: Preferred] {
        guard let data = try? Data(contentsOf: file),
            let saved = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { return [:] }
        return Dictionary(uniqueKeysWithValues: allCases.compactMap { kind in
            (saved[kind.rawValue] as? String).flatMap(Preferred.init).map { (kind, $0) }
        })
    }
}

// What the voice screen says about an agent.
extension VoiceState.Worker {
    /// What it is doing, or why it can't.
    var note: String? {
        if job != nil { return step ?? (with.isEmpty ? "Working" : "Working together") }
        switch availability {
        case .checking: return "Checking"
        case .missing: return "Not installed"
        case .signIn: return "Needs sign-in"
        case .installed, .ready: break
        }
        return switch details?.trouble {
        case .update: "Needs an update"
        case .signIn: "Needs sign-in"
        case .limit: "At its limit"
        case .blocked: "Couldn’t start"
        case nil: nil
        }
    }

    var status: String {
        if let note { return with.isEmpty || job == nil ? note : "Working with " + with.map(\.name).formatted(.list(type: .and)) }
        // Some apps never say whether they are signed in. A reply proves it.
        return availability == .ready || details?.last?.failed == false ? "Ready" : "Installed. The first task shows whether it’s signed in."
    }

    /// The model, or how it will become known.
    var modelLine: String {
        details?.model?.name ?? (availability == .missing ? "No model yet" : "Named with its first reply")
    }

    var advice: String? {
        switch details?.trouble {
        case .update: "Its last task failed because its app on this Mac is outdated. Update it, then try again."
        case .signIn: "Its last task failed because it needs you to sign in again."
        case .limit: "Its last task failed because it reached its usage limit."
        case .blocked: "It couldn’t start. This Mac may be showing a question that needs an answer."
        case nil: nil
        }
    }

    func facts(_ preferences: [WorkKind: Preferred]) -> [(name: String, value: String)] {
        let work = WorkKind.allCases.filter { preferences[$0] == .agent(id) }.map { $0 == .other ? "everything else" : $0.title.lowercased() }
        let replies = details?.replies ?? 0
        let speed = details?.average.map { ", about \(VoiceState.took($0)) each" } ?? ""
        return [
            ("Preferred for", work.formatted(.list(type: .and))),
            ("Plan", details?.plan ?? ""),
            ("App version", details?.version ?? ""),
            ("This session", replies == 0 ? "No replies yet" : "\(replies) \(replies == 1 ? "reply" : "replies")\(speed)"),
        ].filter { !$0.value.isEmpty }
    }
}

extension VoiceState {
    static func took(_ milliseconds: Double) -> String {
        Duration.seconds(max(1, (milliseconds / 1000).rounded())).formatted(.units(allowed: [.minutes, .seconds], width: .abbreviated))
    }
}

extension VoiceState.Job {
    /// Who has replied so far, with which model and how fast.
    var credits: [String] {
        (replies ?? []).map { reply in
            let time = VoiceState.took(reply.ms)
            if reply.failed { return "\(reply.agent.name) couldn’t answer, \(time)" }
            if agents.count == 1 { return [reply.model, time].compactMap(\.self).joined(separator: ", ") }
            return reply.agent.name + (reply.model.map { " with " + $0 } ?? "") + ", " + time
        }
    }
}

/// Everything known about one agent. Opens when its name in the scene is clicked.
struct AgentCard: View {
    let worker: VoiceState.Worker
    let preferences: [WorkKind: Preferred]
    let talk: () -> Void
    let choose: () -> Void
    let connect: () -> Void
    let close: () -> Void

    private var details: VoiceState.Worker.Details? { worker.details }
    private var usable: Bool { worker.availability != .missing && worker.availability != .signIn }

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack(alignment: .top, spacing: 11) {
                AgentMark(agent: worker.id, size: 36)
                VStack(alignment: .leading, spacing: 2) {
                    Text(worker.id.name).font(.system(size: 16, weight: .semibold))
                    Text(worker.status).font(.system(size: 13)).foregroundStyle(Color.ink.opacity(0.66))
                        .contentTransition(.opacity).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 4)
                Button("Close", systemImage: "xmark", action: close).labelStyle(.iconOnly).buttonStyle(GlassButton())
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(worker.modelLine).font(.system(size: details?.model == nil ? 15 : 22, weight: .medium)).tracking(-0.3)
                    .textSelection(.enabled)
                if details?.model != nil {
                    Text(details?.picked == true ? "The model you picked" : "Its default model")
                        .font(.system(size: 13)).foregroundStyle(Color.ink.opacity(0.66))
                }
            }
            if let advice = worker.advice {
                Label(advice, systemImage: "exclamationmark.triangle.fill").font(.system(size: 13))
                    .symbolRenderingMode(.monochrome).foregroundStyle(Color.warning)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 14, verticalSpacing: 6) {
                ForEach(worker.facts(preferences), id: \.name) { fact in
                    GridRow {
                        Text(fact.name).foregroundStyle(Color.ink.opacity(0.6))
                        Text(fact.value).fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }.font(.system(size: 13))
            if let last = details?.last {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Last asked: " + last.task).lineLimit(2).foregroundStyle(Color.ink.opacity(0.6))
                    Text(last.excerpt).lineLimit(4).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                }.font(.system(size: 13))
            }
            HStack(spacing: 8) {
                if usable {
                    Button("Talk to " + worker.id.name, action: talk).buttonStyle(GlassButton())
                    Button("Change model", action: choose).buttonStyle(GlassButton())
                } else {
                    Button("Open Connections", action: connect).buttonStyle(GlassButton())
                }
            }
        }
        .foregroundStyle(Color.ink).padding(15).frame(maxWidth: .infinity, alignment: .leading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Color.ink.opacity(0.12)))
        .accessibilityElement(children: .contain).accessibilityLabel(worker.id.name + " details")
    }
}
