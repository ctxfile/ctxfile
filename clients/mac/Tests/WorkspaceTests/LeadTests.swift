import Foundation
import Testing

@testable import Workspace

private actor Trace {
    var requests: [Request] = []
    func log(_ value: Request) { requests.append(value) }
}

@Test @MainActor func switchingLeadsAutomaticallyIncludesThePreviousReplyWithoutUsingAPIKeys() async throws {
    let model = WorkspaceModel()
    model.accounts = [.chatgpt: .ready, .gemini: .ready]
    model.active.project = "Project brief"
    model.root = "/private/should-not-leak"
    model.draft = "Start here"
    model.chooseLead(.chatgpt)
    let first = try #require(
        model.beginTurn(question: model.draft) { request in
            #expect(request.action == "subscription")
            #expect(request.key == nil && request.endpoint == nil)
            #expect(request.agent == .chatgpt)
            return Reply(text: "Decision A")
        })
    await first.value
    model.draft = "Continue"
    let id = model.active.id
    model.chooseLead(.gemini)
    #expect(model.draft == "Continue")
    let next = try #require(
        model.beginTurn(question: model.draft) { request in
            #expect(request.agent == .gemini)
            #expect(request.context?.contains("Decision A") == true)
            #expect(request.context?.contains("Project brief") == true)
            #expect(request.context?.contains("Start here") == true)
            #expect(request.context?.contains("/private/") == false)
            return Reply(text: "Decision B")
        })
    await next.value
    #expect(model.active.id == id)
    #expect(model.active.messages.map(\.text) == ["Start here", "Decision A", "Continue", "Decision B"])
    let conversation = model.active
    model.open()
    #expect(model.active.context.isEmpty)
    model.open(conversation)
    #expect(model.lead == .gemini)
}

@Test func aLeadCanDelegateOnlyToApprovedAgentsAndThenReconcileEvidence() async throws {
    let trace = Trace()
    let turn = LeadTurn(lead: .chatgpt, team: [.claude, .gemini], question: "Launch?", context: "Existing constraints")
    let result = try await turn.run { request in
        await trace.log(request)
        #expect(request.action == "subscription")
        #expect(request.context?.contains("Existing constraints") == true)
        if request.agent == .claude { return Reply(text: "Trial feedback") }
        if request.agent == .gemini { throw WorkspaceFailure.signIn }
        if (await trace.requests).count == 1 {
            return Reply(
                text:
                    #"{"assignments":[{"agent":"claude","task":"Assess fit"},{"agent":"gemini","task":"Check risk"}]}"#)
        }
        #expect(request.context?.contains("Trial feedback") == true)
        #expect(request.context?.contains("unavailable") == true)
        return Reply(text: "Start with a pilot")
    }
    let calls = await trace.requests
    #expect(calls.count == 4)
    #expect(calls.first?.agent == .chatgpt && calls.last?.agent == .chatgpt)
    #expect(calls.filter { $0.agent == .claude }.count == 1)
    #expect(result.text == "Start with a pilot")
    #expect(result.contributions?.count == 2)
    #expect(result.contributions?.first?.answer == "Trial feedback")
    #expect(result.contributions?.last?.answer == nil)
    let thread = Conversation(messages: [result])
    #expect(thread.context.contains("Start with a pilot"))
    #expect(!thread.context.contains("Trial feedback"))
}

@Test func aLeadIsToldWhoTheUserPrefersAmongItsTeam() async throws {
    let trace = Trace()
    let preferences: [WorkKind: Preferred] = [.coding: .agent(.claude), .research: .agent(.grok), .review: .agent(.chatgpt), .writing: .ask]
    for team in [Set<Agent>([.claude, .gemini]), [.gemini]] {
        let turn = LeadTurn(lead: .chatgpt, team: team, question: "Launch?", context: "", preferences: preferences)
        _ = try await turn.run { request in
            await trace.log(request)
            return Reply(text: #"{"answer":"Yes"}"#)
        }
    }
    let prompts = await trace.requests.compactMap(\.text)
    #expect(prompts.count == 2)
    #expect(prompts[0].contains("prefers these assistants for: coding: claude."))
    #expect(!prompts[1].contains("prefers these assistants"))
    #expect(prompts[1].contains("Before delegating writing, ask the user"))
}

@Test func leaderCanSkipDelegation() async throws {
    let trace = Trace()
    let result = try await LeadTurn(lead: .muse, team: [.grok], question: "Say hello", context: "").run { request in
        await trace.log(request)
        return Reply(text: #"{"answer":"Hello!"}"#)
    }
    #expect(result.text == "Hello!")
    #expect(await trace.requests.count == 1)
}

@Test func badOrEscalatingPlansCannotTriggerAdditionalCalls() async {
    for plan in [
        #"{"assignments":[{"agent":"muse","task":"No consent"}]}"#,
        #"{"assignments":[{"agent":"grok","task":"Self"}]}"#,
        #"{"assignments":[{"agent":"gemini","task":"A"},{"agent":"gemini","task":"B"}]}"#,
        #"{"assignments":[{"agent":"gemini","task":"  "}]}"#,
        #"{"assignments":[{"agent":"custom","task":"use keys"}]}"#,
        "not a plan",
    ] {
        let trace = Trace()
        await #expect(throws: WorkspaceFailure.plan) {
            try await LeadTurn(lead: .grok, team: [.gemini], question: "Test", context: "").run { request in
                await trace.log(request)
                return Reply(text: plan)
            }
        }
        #expect(await trace.requests.count == 1)
    }
}

@Test @MainActor func unavailableLeadCannotFallBackToAPIMode() async {
    let model = WorkspaceModel()
    model.accounts = [.claude: .signIn]
    model.connected = [.claude: "paid"]
    model.chooseLead(.claude)
    model.draft = "Private draft"
    let trace = Trace()
    let task = model.beginTurn(question: model.draft) { request in
        await trace.log(request)
        return Reply(text: "unexpected")
    }
    await task?.value
    #expect(await trace.requests.isEmpty)
    #expect(model.draft == "Private draft")
    #expect(model.active.messages.isEmpty)
}

@Test @MainActor func cancellationKeepsDraftAndPreventsSynthesis() async throws {
    let model = WorkspaceModel()
    model.accounts = [.grok: .ready, .claude: .ready]
    model.chooseLead(.grok)
    model.active.team = [.claude]
    model.draft = "Question"
    let task = try #require(
        model.beginTurn(question: model.draft) { _ in
            try await Task.sleep(for: .seconds(10))
            return Reply(text: "Should never appear")
        })
    model.stop()
    await task.value
    #expect(model.draft == "Question")
    #expect(model.active.messages.isEmpty)
    #expect(!model.locked)
}

@Test @MainActor func pinnedDecisionsAndTeamSurviveLongThreadsAndEncryptedReload() throws {
    let model = WorkspaceModel()
    model.accounts = [.chatgpt: .ready, .gemini: .ready]
    model.chooseLead(.chatgpt)
    model.toggleHelper(.gemini)
    let decision = Message(author: .chatgpt, text: "Use local storage")
    model.active.messages = [decision, Message(author: nil, text: String(repeating: "x", count: 80000))]
    model.pin(decision.id)
    let key = Data(repeating: 4, count: 32)
    let data = try History.encode([model.active], key: key)
    let decoded = try #require(History.decode(data, key: key).first)
    #expect(decoded.context.contains("Use local storage"))
    #expect(decoded.context.utf16.count <= 64000)
    #expect(decoded.lead == .chatgpt)
    #expect(decoded.team == [.gemini])
    model.chooseLead(.gemini)
    #expect(model.active.team?.contains(.gemini) == false)
    model.pin(decision.id)
    #expect(!model.active.context.contains("Use local storage"))
}

@Test @MainActor func followedSourcesRefreshAtSendTimeAndStayScopedToOneProject() async throws {
    let model = WorkspaceModel()
    model.root = "/project-a"
    model.active.messages = [Message(author: .chatgpt, text: "Last answer")]
    model.active.links = ProjectLinks(memory: true, tasks: true, thread: CoreThread(id: 32, title: "Checkout"))
    let reference = try await model.active.reference { request in
        #expect(request.root == "/project-a")
        switch request.action {
        case "memory":
            #expect(request.projectOnly == true)
            return Reply(text: "Remember the decision")
        case "threads":
            return Reply(tasks: [ProjectTask(id: "1", title: "Confirm test", state: "pending", assignee: "any")])
        case "resume":
            #expect(request.id == 32)
            return Reply(text: "Latest external work")
        default: throw WorkspaceFailure.invalid
        }
    }
    for value in ["Remember the decision", "Confirm test", "Latest external work", "Last answer"] {
        #expect(reference.contains(value))
    }
    model.root = "/project-b"
    #expect(model.active.links == nil)
    let previous = try await model.active.reference { _ in throw WorkspaceFailure.invalid }
    #expect(!previous.contains("Latest external work"))
}

@Test func missingFollowedSourceFailsBeforeAnyAgentReceivesContent() async {
    var conversation = Conversation()
    conversation.root = "/project"
    conversation.links = ProjectLinks(memory: true)
    await #expect(throws: WorkspaceFailure.folder) {
        try await conversation.reference { _ in throw WorkspaceFailure.folder }
    }
}

@Test func olderSavedThreadsLoadWithNoImplicitSharing() throws {
    let data = Data(#"{"id":"AB40E282-B2BC-4005-9060-DBEC67DD980F","messages":[],"project":"Existing brief"}"#.utf8)
    let thread = try JSONDecoder().decode(Conversation.self, from: data)
    #expect(thread.lead == nil && thread.links == nil && thread.team == nil)
    #expect(thread.context == "Existing brief")
}

@Test @MainActor func bulkHandoffMovesOnlySelectedProjectsAndPreservesTheirWork() {
    let model = WorkspaceModel()
    model.root = "/one"
    model.active.messages = [Message(author: .chatgpt, text: "Keep this decision")]
    model.active.lead = .chatgpt
    model.active.team = [.gemini]
    model.recent = [Conversation(messages: [Message(author: nil, text: "Other project")], root: "/two", lead: .muse)]
    let before = model.active.id
    model.reassign([ProjectSummary(root: "/one", count: 1), ProjectSummary(root: "/three", count: 2)], to: .claude)
    #expect(model.active.id == before)
    #expect(model.active.context.contains("Keep this decision"))
    #expect(model.active.lead == .claude && model.active.team?.isEmpty == true)
    #expect(model.recent.first(where: { $0.root == "/two" })?.lead == .muse)
    #expect(model.threads.first(where: { $0.root == "/three" })?.lead == .claude)
    #expect(model.running.isEmpty)
    #expect(model.active.transfers?.last?.from == .chatgpt)
    #expect(model.active.transfers?.last?.to == .claude)
}

@Test @MainActor func normalizedWorkRecordKeepsTheTaskAndResultAfterAProviderSwitch() async throws {
    let model = WorkspaceModel()
    model.accounts = [.gemini: .ready, .chatgpt: .ready]
    model.chooseLead(.gemini)
    model.modelIDs[.gemini] = "gemini-test"
    let task = try #require(
        model.beginTurn(question: "Audit the fix") { input in
            #expect(input.model == "gemini-test")
            return Reply(text: "No new failures")
        })
    await task.value
    model.chooseLead(.chatgpt)
    let item = try #require(model.active.messages.last)
    let record = try #require(item.work)
    #expect(record.version == 1 && record.thread == model.active.id)
    #expect(record.agent == .gemini && record.model == "gemini-test")
    #expect(record.request == model.active.messages.first?.id)
    #expect(item.text == "No new failures")
}

@Test @MainActor func leaderUsesGeneralCapabilitiesAndCanOnlyOfferAReview() async throws {
    let model = WorkspaceModel()
    model.accounts = [.chatgpt: .ready]
    model.mode = .lead
    model.draft = "Which workstreams would benefit from a second opinion?"
    #expect(model.canAsk)
    let task = try #require(
        model.beginTurn(question: model.draft) { request in
            #expect(request.text?.contains("ctxfile_tool") == true)
            #expect(request.text?.contains("workstreams") == true)
            return Reply(
                text:
                    #"{"ctxfile_tool":"projects","agent":"claude","message":"Choose the projects you want to review."}"#
            )
        })
    await task.value
    #expect(model.screen == .workspace && model.pendingHandoff == nil)
    let message = try #require(model.active.messages.last)
    #expect(message.text == "Choose the projects you want to review.")
    let suggestion = try #require(message.suggestion)
    model.review(suggestion)
    #expect(model.screen == .projects && model.pendingHandoff == .claude)
    #expect(model.lead == .chatgpt)
    #expect(Proposal.parse(#"{"ctxfile_tool":"shell","message":"run this"}"#) == nil)
    #expect(Proposal.parse(#"{"ctxfile_tool":"projects","agent":"custom","message":"act"}"#) == nil)
    #expect(Proposal.parse(#"{"ctxfile_tool":"pull","message":" "}"#) == nil)
}

@Test @MainActor func tagsHaveClearBoundariesAndOnlyInviteNamedTeammatesForOneTurn() {
    let model = WorkspaceModel()
    model.accounts = [.chatgpt: .ready, .claude: .ready, .gemini: .ready, .muse: .signIn]
    model.chooseLead(.chatgpt)
    model.mode = .lead
    model.toggleHelper(.grok)
    model.draft = "@Codex compare ( @clAUde, @Claude ) with @Gemini. team@muse.com @grokker @grok.dev"
    #expect(model.participants == [.chatgpt, .claude, .gemini])
    #expect(model.canAsk && model.turnLimit == 5)
    model.tag(.muse)
    #expect(model.participants.last == .muse && !model.canAsk)
    model.draft = ""
    #expect(model.participants == [.chatgpt])
    #expect(model.turnLimit == 1)
}

@Test func peersReviewEachOtherOnceAndLeadGetsBothRounds() async throws {
    let trace = Trace()
    let turn = LeadTurn(
        lead: .gemini, team: [.chatgpt, .claude], question: "@Claude @Codex compare", context: "Brief", tagged: true)
    let reply = try await turn.run { request in
        await trace.log(request)
        let context = try #require(request.context)
        #expect(context.contains("Brief"))
        if request.agent == .gemini {
            #expect(context.contains("A revised") && context.contains("B revised"))
            return Reply(text: "Consensus with caveats")
        }
        let first = request.agent == .chatgpt
        if context.contains(first ? "B proposal" : "A proposal") {
            return Reply(text: first ? "A revised" : "B revised")
        }
        return Reply(text: first ? "A proposal" : "B proposal")
    }
    #expect(await trace.requests.count == 5)
    #expect(reply.contributions?.map(\.revision) == ["A revised", "B revised"])
    #expect(reply.text == "Consensus with caveats")
}

@Test func oneMissingPeerSkipsExtraRoundAndNeverAddsAnAgent() async throws {
    let trace = Trace()
    let turn = LeadTurn(lead: .gemini, team: [.muse, .grok], question: "Compare", context: "", tagged: true)
    let reply = try await turn.run { request in
        await trace.log(request)
        if request.agent == .muse { throw WorkspaceFailure.client }
        return Reply(text: "@Claude additional data")
    }
    #expect(await trace.requests.count == 3)
    #expect(await trace.requests.contains { $0.agent == .claude } == false)
    #expect(reply.contributions?.allSatisfy { $0.revision == nil } == true)
}

@Test func explicitlyConfiguredTeamAPIRoutesOnlyThatParticipant() async throws {
    let turn = LeadTurn(
        lead: .chatgpt, team: [.claude], question: "Evaluate", context: "", tagged: true,
        api: [.claude: Connection(model: "test", key: "fixture")])
    let result = try await turn.run { input in
        if input.agent == .claude {
            #expect(input.action == "ask" && input.model == "test" && input.key == "fixture")
            return Reply(text: "approved")
        }
        #expect(input.action == "subscription" && input.key == nil)
        return Reply(text: "result")
    }
    #expect(result.text == "result")
    #expect(!String(decoding: try JSONEncoder().encode(result), as: UTF8.self).contains("fixture"))
}

@Test @MainActor func attachingSelectedProjectsExcludesPathsAndUnselectedNames() {
    let model = WorkspaceModel()
    model.root = "/hidden/secret"
    let text = model.projectList([ProjectSummary(root: "/hidden/sample", count: 2)])
    #expect(text.contains("sample") && text.contains("2"))
    #expect(!text.contains("/hidden") && !text.contains("secret"))
}

@Test @MainActor func sharingRequiresAnExplicitTargetAndSavesOnlyQuestionAndFinalAnswer() async throws {
    let model = WorkspaceModel()
    model.root = "/one"
    let thread = CoreThread(id: 17, title: "Shared")
    model.follow(ProjectLinks(thread: thread))
    let answer = Message(
        author: .chatgpt, text: "Final",
        contributions: [Contribution(agent: .claude, task: "review", answer: "private")])
    let log = Trace()
    let write: ClientRun = { input in
        await log.log(input)
        return Reply(thread: thread)
    }
    await model.saveTurn(question: "Q", answer: answer, using: write)
    #expect(await log.requests.isEmpty)
    model.shareReplies = true
    await model.saveTurn(question: "Q", answer: answer, using: write)
    let request = try #require(await log.requests.first)
    #expect(request.action == "append" && request.id == 17 && request.root == "/one")
    #expect(request.text?.contains("Final") == true && request.text?.contains("private") == false)
    model.follow(ProjectLinks(thread: CoreThread(id: 18, title: "Changed")))
    #expect(!model.shareReplies)
    model.shareReplies = true
    await model.saveTurn(question: "Q", answer: answer) { _ in throw WorkspaceFailure.folder }
    #expect(model.notice != nil && !model.shareReplies)
    model.shareReplies = true
    model.open()
    #expect(!model.shareReplies)
}

@Test @MainActor func sharingLimitsLongMessagesAndStopsWhenTheProjectChanges() async throws {
    let model = WorkspaceModel()
    model.root = "/one"
    let thread = CoreThread(id: 1, title: "One")
    model.follow(ProjectLinks(thread: thread))
    model.shareReplies = true
    let value = String(repeating: "🙂", count: 16000)
    let log = Trace()
    await model.saveTurn(question: value, answer: Message(author: .gemini, text: value)) { input in
        await log.log(input)
        return Reply(thread: thread)
    }
    let text = try #require(await log.requests.first?.text)
    #expect(text.utf16.count <= 8000 && text.contains("excerpt"))
    model.root = "/two"
    #expect(!model.shareReplies)
}

@Test @MainActor func defaultLeadAffectsNewThreadsAndNeverSilentlySwitchesWhenUnavailable() {
    let model = WorkspaceModel()
    model.accounts = [.chatgpt: .ready, .gemini: .ready]
    model.defaultLead = .gemini
    model.open()
    #expect(model.lead == .gemini)
    model.chooseLead(.chatgpt)
    let previous = model.active
    model.accounts[.gemini] = .signIn
    model.open()
    #expect(model.lead == .gemini && !model.canAsk)
    model.open(previous)
    #expect(model.lead == .chatgpt && model.canAsk)
    model.draft = "Compare @Gemini,@Grok"
    #expect(model.participants == [.chatgpt, .gemini, .grok])
    #expect(model.unavailable == [.gemini, .grok])
}
