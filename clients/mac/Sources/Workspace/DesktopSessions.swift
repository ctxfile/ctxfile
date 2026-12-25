import SwiftUI

struct DesktopSession: Equatable, Codable, Identifiable, Sendable {
  let id: UUID
  let agent: Agent
  var cursor: String?

  var url: URL? {
    guard agent == .chatgpt else { return nil }
    return URL(string: "codex://threads/" + id.uuidString.lowercased())
  }
}

struct DesktopText: Decodable, Sendable {
  enum Role: String, Decodable, Sendable { case user, assistant }
  let role: Role
  let text: String
}

extension WorkspaceModel {
  func reviewDesktop(_ agent: Agent, using run: @escaping ClientRun = Bridge.run) async throws {
    guard !locked, panel == nil, [.chatgpt, .claude].contains(agent),
      active.desktop?.contains(where: { $0.agent == agent }) != true
    else { throw WorkspaceFailure.invalid }
    guard accounts[agent] == .ready else { throw WorkspaceFailure.signIn }
    busy = true
    defer { busy = false }
    desktopDraft = draft
    let question = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    let reference = try await prepareReview(using: run)
    let value = [reference, question.isEmpty ? "" : "Next request:\n" + question]
      .filter { !$0.isEmpty }.joined(separator: "\n\n")
    guard !value.isEmpty, value.utf16.count <= 90000,
      let clean = try await run(Request(action: "sanitize", text: value)).text,
      let request = try await run(Request(action: "sanitize", text: question)).text
    else { throw WorkspaceFailure.invalid }
    preview = clean
    handoffQuestion = request
    notice = nil
    panel = .desktop(agent)
  }

  func startDesktop(
    _ agent: Agent, using run: @escaping ClientRun = Bridge.run,
    launch: ((DesktopSession) async throws -> Void)? = nil
  ) async {
    guard !locked, panel?.id == Panel.desktop(agent).id, !preview.isEmpty else { return }
    busy = true
    defer { busy = false }
    notice = nil
    do {
      let result = try await run(
        Request(
          action: "linkSession", agent: agent, model: modelIDs[agent],
          text: preview, threadID: active.id))
      guard let id = result.sessionID, let text = result.text, !text.isEmpty else {
        throw WorkspaceFailure.session
      }
      let link = DesktopSession(id: id, agent: agent)
      active.desktop = (active.desktop ?? []) + [link]
      if !handoffQuestion.isEmpty {
        active.messages.append(capture(Message(author: nil, text: handoffQuestion)))
      }
      active.messages.append(
        capture(Message(author: agent, text: text, source: agent.clientName, desktopID: id)))
      if draft == desktopDraft { draft = "" }
      handoffQuestion = ""
      desktopDraft = ""
      preview = ""
      panel = nil
      screen = .workspace
      persist()
      if let launch { try await launch(link) } else { try await openDesktop(link) }
    } catch { report(error, fallback: .session) }
  }

  func openDesktop(_ link: DesktopSession) async throws {
    guard active.desktop?.contains(where: { $0.id == link.id && $0.agent == link.agent }) == true
    else {
      throw WorkspaceFailure.session
    }
    if let url = link.url {
      guard let handler = NSWorkspace.shared.urlForApplication(toOpen: url),
        Bundle(url: handler)?.bundleIdentifier == "com.openai.codex",
        NSWorkspace.shared.open(url)
      else { throw WorkspaceFailure.session }
    } else if link.agent == .claude {
      _ = try await Bridge.run(
        Request(
          action: "openClaude", agent: .claude,
          threadID: active.id, sessionID: link.id))
    } else {
      throw WorkspaceFailure.session
    }
  }

  func disconnectDesktop(_ link: DesktopSession) {
    guard !locked else { return }
    active.desktop?.removeAll { $0.id == link.id }
    if active.desktop?.isEmpty == true { active.desktop = nil }
    syncIssues.remove(link.id)
    persist()
  }

  func syncDesktop(preparing: Bool = false, using run: @escaping ClientRun = Bridge.run) async {
    guard (!locked || preparing), !syncingDesktop, (panel == nil || preparing), !paused else { return }
    syncingDesktop = true
    defer { syncingDesktop = false }
    let targets = automatic && !preparing ? savedThreads : [active]
    for item in targets where item.desktop != nil {
      await syncLinks(item.id, links: item.desktop ?? [], preparing: preparing, using: run)
    }
  }

  private func syncLinks(_ thread: UUID, links: [DesktopSession], preparing: Bool, using run: ClientRun) async {
    let background = automatic
    for link in links {
      guard !Task.isCancelled, automatic == background, (background || active.id == thread), (preparing || (panel == nil && !locked)),
        conversation(thread)?.desktop?.contains(link) == true
      else { return }
      do {
        let reply = try await run(
          Request(
            action: "readSession", agent: link.agent, threadID: thread,
            sessionID: link.id, cursor: link.cursor))
        guard !Task.isCancelled, automatic == background, (background || active.id == thread), (preparing || (panel == nil && !locked)),
          var current = conversation(thread), let index = current.desktop?.firstIndex(of: link)
        else { return }
        guard let cursor = reply.cursor, !cursor.isEmpty, let messages = reply.messages else {
          throw WorkspaceFailure.session
        }
        syncIssues.remove(link.id)
        guard cursor != link.cursor else { continue }
        current.messages += messages.map { item in
          Message(
            author: item.role == .user ? nil : link.agent, text: item.text,
            source: link.agent.name + " on Mac", desktopID: link.id, queued: background ? true : nil)
        }
        current.desktop?[index].cursor = cursor
        replaceThread(current)
      } catch {
        if !Task.isCancelled, active.id == thread, conversation(thread)?.desktop?.contains(link) == true {
          syncIssues.insert(link.id)
        }
      }
    }
  }
}

struct DesktopMenu: View {
  @Bindable var model: WorkspaceModel
  private var links: [DesktopSession] { model.active.desktop ?? [] }
  private var title: String {
    if !model.syncIssues.isEmpty { return "Check sync" }
    return links.isEmpty ? "Continue in" : "Linked chats"
  }

  var body: some View {
    Menu {
      ForEach(links) { link in
        Section(link.agent.name) {
          Button("Open linked " + link.agent.name + " chat") {
            Task {
              do { try await model.openDesktop(link) } catch {
                model.report(error, fallback: .session)
              }
            }
          }
          if model.syncIssues.contains(link.id) {
            Text("Can’t read this chat. Check the client and session.")
          }
          Button("Stop syncing " + link.agent.name) { model.disconnectDesktop(link) }
        }
      }
      if !links.isEmpty {
        Button("Sync now", systemImage: "arrow.clockwise") {
          Task { await model.syncDesktop() }
        }.disabled(model.syncingDesktop)
        Text(model.isAutomatic ? "Linked text syncs while ctxfile runs." : "New text returns while this thread is open.")
        Divider()
      }
      ForEach([Agent.chatgpt, .claude]) { agent in
        if !links.contains(where: { $0.agent == agent }) {
          if model.accounts[agent] == .ready {
            Button("Continue in " + agent.name + "…") {
              Task {
                do { try await model.reviewDesktop(agent) } catch {
                  model.report(error, fallback: .session)
                }
              }
            }.disabled(
              model.active.context.isEmpty && model.draft.isEmpty && model.active.links == nil)
          } else {
            Button("Connect " + agent.clientName + "…") { model.screen = .connections }
          }
        }
      }
    } label: {
      Label(
        title,
        systemImage: model.syncIssues.isEmpty ? "arrow.up.forward.app" : "exclamationmark.triangle")
    }
    .fixedSize().disabled(model.locked || model.active.temporary == true || model.paused)
    .help("Continue this task in ChatGPT or Claude Code on your Mac")
  }
}
