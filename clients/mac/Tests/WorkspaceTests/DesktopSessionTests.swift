import Foundation
import Testing

@testable import Workspace

@Test @MainActor func reviewedLinkSendsOnlyOneHandoffAndPreservesTheDraftOnFailure() async throws {
  let model = WorkspaceModel()
  model.draft = "What next?"
  model.active.messages = [Message(author: .gemini, text: "Cedar Pulse")]
  model.accounts[.chatgpt] = .ready
  try await model.reviewDesktop(.chatgpt) { request in
    #expect(request.action == "sanitize")
    return Reply(text: request.text)
  }
  #expect(model.active.desktop == nil)
  #expect(model.preview.contains("Cedar Pulse"))
  let thread = model.active.id
  let session = UUID()
  await model.startDesktop(
    .chatgpt, using: { _ in throw WorkspaceFailure.signIn },
    launch: { _ in
      Issue.record("Failed seed must not open a session")
    })
  #expect(model.notice == WorkspaceFailure.signIn.message)
  #expect(model.draft == "What next?")
  #expect(model.active.desktop == nil)
  var opened: UUID?
  await model.startDesktop(
    .chatgpt,
    using: { request in
      #expect(request.threadID == thread && request.action == "linkSession")
      #expect(request.key == nil && request.agent == .chatgpt)
      #expect(request.text?.contains("Cedar Pulse") == true)
      return Reply(text: "One more test", sessionID: session)
    }, launch: { link in opened = link.id })
  #expect(opened == session)
  #expect(model.active.desktop?.first?.id == session)
  #expect(model.draft.isEmpty)
  #expect(model.active.messages.map(\.text) == ["Cedar Pulse", "What next?", "One more test"])
  #expect(model.needsReview)
  #expect(
    model.active.desktop?.first?.url?.absoluteString == "codex://threads/"
      + session.uuidString.lowercased())
}

@Test @MainActor func completedProviderTextSyncsOnlyOnceAndSurvivesEncryptedReload() async throws {
  let model = WorkspaceModel()
  let link = DesktopSession(id: UUID(), agent: .claude)
  model.active.desktop = [link]
  model.draft = "local draft"
  let read: ClientRun = { request in
    #expect(request.action == "readSession" && request.sessionID == link.id)
    let delta = [
      DesktopText(role: .user, text: "Continue"), DesktopText(role: .assistant, text: "Done"),
    ]
    return Reply(messages: delta, cursor: "new")
  }
  await model.syncDesktop(using: read)
  await model.syncDesktop(using: read)
  #expect(model.active.messages.map(\.text) == ["Continue", "Done"])
  #expect(model.active.messages.last?.author == .claude)
  #expect(model.active.messages.first?.author == nil)
  #expect(model.active.desktop?.first?.cursor == "new")
  #expect(model.draft == "local draft")
  #expect(model.active.context.contains("Claude:\nDone"))
  let key = Data(repeating: 8, count: 32)
  let restored = try History.decode(History.encode([model.active], key: key), key: key)
  #expect(restored.first?.desktop == model.active.desktop)
  #expect(link.url == nil)
  model.disconnectDesktop(link)
  #expect(model.active.desktop == nil)
  #expect(model.active.messages.count == 2)
  #expect(model.needsReview)
}

@Test @MainActor func syncCannotOverwriteAnotherThreadOrChangeAnOpenReview() async {
  let model = WorkspaceModel()
  let link = DesktopSession(id: UUID(), agent: .chatgpt)
  model.active.desktop = [link]
  model.panel = .turn
  await model.syncDesktop { _ in
    Issue.record("Review must stay frozen")
    return Reply()
  }
  model.panel = nil
  await model.syncDesktop { _ in
    await MainActor.run { model.open() }
    return Reply(messages: [DesktopText(role: .assistant, text: "stale")], cursor: "cursor")
  }
  #expect(model.active.messages.isEmpty)
  #expect(model.active.desktop == nil)
  model.active.desktop = [link]
  await model.syncDesktop { _ in throw WorkspaceFailure.session }
  #expect(model.syncIssues.contains(link.id))
  #expect(model.active.messages.isEmpty)
  model.disconnectDesktop(link)
  #expect(model.syncIssues.isEmpty)
}
