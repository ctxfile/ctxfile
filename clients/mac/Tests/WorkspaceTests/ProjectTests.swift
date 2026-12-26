import Foundation
import Testing

@testable import Workspace

@Test @MainActor func whatWaitsToBeSharedStaysInItsProjectWhilePaused() async {
    let model = WorkspaceModel()
    model.automatic = true
    model.root = "/tmp/first"
    model.active.messages = [model.capture(Message(author: nil, text: "About the first"))]
    let first = model.active.id
    model.automatic = false
    model.paused = true
    model.root = "/tmp/second"
    #expect(model.active.id != first && model.active.messages.isEmpty)
    #expect(model.conversation(first)?.root == "/tmp/first")
    model.automatic = true
    model.paused = false
    await model.exchange(id: model.active.id) { request in
        #expect(request.root == "/tmp/second" && request.entries?.isEmpty == true)
        return Reply(events: [])
    }
}

@Test @MainActor func aLinkedDesktopChatStaysInItsProjectWhilePaused() {
    let model = WorkspaceModel()
    model.paused = true
    model.active = Conversation(root: "/tmp/first", desktop: [DesktopSession(id: UUID(), agent: .claude)])
    let first = model.active.id
    model.root = "/tmp/second"
    #expect(model.active.desktop == nil && model.conversation(first)?.desktop?.count == 1)
}

@Test @MainActor func aSessionOnlyConversationMayStillChangeItsProject() {
    let model = WorkspaceModel()
    model.active = Conversation(messages: [Message(author: nil, text: "Plan")], root: "/tmp/first")
    let first = model.active.id
    model.root = "/tmp/second"
    #expect(model.active.id == first && model.active.root == "/tmp/second" && model.threads.count == 1)
}
