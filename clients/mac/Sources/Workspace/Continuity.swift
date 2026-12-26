import Foundation

struct SharedEntry: Encodable, Sendable {
    let id: UUID
    let speaker: String
    let text: String
}

struct SharedEvent: Decodable, Sendable {
    let key: String
    let id: Int
    let revision: Int
    let speaker: String
    let text: String
    var localID: String?
}

struct MemoryFact: Identifiable, Codable, Equatable, Sendable {
    let id: Int
    let memoryId: String
    let text: String
    let scope: String
    let category: String
    let status: String
    let updatedAt: String
}

extension Conversation {
    var pending: [SharedEntry] {
        messages.lazy.filter { $0.queued == true }.prefix(32).map {
            SharedEntry(id: $0.id, speaker: $0.author?.name ?? "You", text: $0.text)
        }
    }

    mutating func reconcile(_ events: [SharedEvent], sent: Set<UUID>) -> Bool {
        let keys = Set(events.map(\.key))
        let count = messages.count
        messages.removeAll { item in
            if let key = item.sharedKey { return !keys.contains(key) }
            return false
        }
        var changed = count != messages.count
        var indices: [String: Int] = [:]
        for i in messages.indices {
            if let key = messages[i].sharedKey { indices[key] = i }
            if sent.contains(messages[i].id) {
                indices[messages[i].id.uuidString.lowercased()] = i
                messages[i].queued = nil
                changed = true
            }
        }
        for event in events {
            if let index = indices[event.key] ?? event.localID.flatMap({ indices[$0.lowercased()] }) {
                if messages[index].sharedKey != event.key || messages[index].text != event.text {
                    messages[index].sharedKey = event.key
                    messages[index].text = event.text
                    changed = true
                }
            } else {
                let agent = Agent.allCases.first { $0.name == event.speaker }
                messages.append(
                    Message(
                        author: agent, text: event.text, source: "MCP",
                        sharedKey: event.key, speaker: event.speaker))
                indices[event.key] = messages.count - 1
                changed = true
            }
        }
        return changed
    }
}

extension WorkspaceModel {
    var isAutomatic: Bool { automatic && active.temporary != true }
    var savedThreads: [Conversation] { threads.filter { $0.temporary != true } }
    var memoryStatus: String {
        if active.temporary == true { return "Private" }
        if paused { return "Sync paused" }
        guard automatic else { return saving ? "Encrypted on this Mac" : "Session only" }
        if syncErrors.contains(active.id) { return "Retry pending" }
        if syncing.contains(active.id) { return "Syncing…" }
        if !active.pending.isEmpty { return "Queued" }
        return lastSync[active.id] == nil ? "Auto sync on" : "MCP synced"
    }

    func setAutomatic(_ value: Bool) {
        if value {
            enableHistory()
            guard saving else {
                showingSetup = false
                return
            }
        }
        share(value, pausing: !value && (paused || automatic))
    }

    /// Ends sharing for good. Unlike after a pause nothing waits any more, and linked desktop chats go on.
    func stopSharing() {
        for index in active.messages.indices { active.messages[index].queued = nil }
        for thread in recent.indices {
            for index in recent[thread].messages.indices { recent[thread].messages[index].queued = nil }
        }
        share(false, pausing: false)
        persist()
    }

    private func share(_ value: Bool, pausing: Bool) {
        shareReplies = false
        paused = pausing
        automatic = value
        preferences.set(value ? "automatic" : paused ? "paused" : "off", forKey: "syncPreference")
        showingSetup = false
        hints.removeAll()
        syncErrors.removeAll()
        lastSync.removeAll()
    }

    func connectInstalled(using run: ClientRun = Bridge.run) async {
        guard automatic, !registering else { return }
        registering = true
        defer { registering = false }
        do {
            let reply = try await run(Request(action: "registerClients"))
            guard let results = reply.registrations else { throw WorkspaceFailure.sync }
            registrations = results
            preferences.set(results, forKey: "connectedClients")
        } catch { report(error, fallback: .sync) }
    }

    func capture(_ message: Message) -> Message {
        var entry = message
        if isAutomatic { entry.queued = true }
        return entry
    }

    func conversation(_ id: UUID) -> Conversation? {
        active.id == id ? active : recent.first { $0.id == id }
    }

    func replaceThread(_ value: Conversation) {
        if active.id == value.id {
            active = value
        } else if let index = recent.firstIndex(where: { $0.id == value.id }) {
            recent[index] = value
        } else {
            return
        }
        persist()
    }

    func exchange(id: UUID, using run: ClientRun = Bridge.run) async {
        guard automatic, let before = conversation(id), before.temporary != true,
            !Task.isCancelled, syncing.insert(id).inserted
        else { return }
        defer { syncing.remove(id) }
        let link = before.mirror ?? before.links?.thread
        let discover =
            link == nil && before.root != nil && before.separate != true && before.messages.isEmpty
            && !savedThreads.contains { $0.id != id && $0.root == before.root && $0.mirror != nil }
        let outgoing = before.pending
        do {
            let response = try await run(
                Request(
                    action: "exchange", root: before.root, thread: link,
                    entries: outgoing, discover: discover, threadID: id))
            guard automatic, var current = conversation(id), current.root == before.root,
                (current.mirror ?? current.links?.thread) == link, current.temporary != true
            else { return }
            guard let events = response.events, link == nil || link == response.thread,
                response.thread != nil || (outgoing.isEmpty && events.isEmpty)
            else { throw WorkspaceFailure.sync }
            let changed = current.reconcile(events, sent: Set(outgoing.map(\.id)))
            if changed || current.mirror != response.thread {
                current.mirror = response.thread
                replaceThread(current)
            }
            hints[id] = response.hints
            lastSync[id] = Date()
            syncErrors.remove(id)
        } catch {
            if automatic && !Task.isCancelled && conversation(id) != nil {
                syncErrors.insert(id)
                hints[id] = nil
            }
        }
    }

    func forgetMessage(_ message: Message, using run: ClientRun = Bridge.run) async {
        let id = active.id
        guard isAutomatic, let link = active.mirror, let key = message.sharedKey, !locked,
            active.messages.contains(where: { $0.id == message.id && $0.text == message.text })
        else { return }
        busy = true
        defer { busy = false }
        do {
            while syncing.contains(id) { try await Task.sleep(for: .milliseconds(50)) }
            let result = try await run(
                Request(
                    action: "forgetTurn", text: message.text, root: root,
                    thread: link, eventKey: key))
            guard active.id == id, link == result.thread, let events = result.events else {
                throw WorkspaceFailure.sync
            }
            _ = active.reconcile(events, sent: [])
            persist()
        } catch { report(error, fallback: .sync) }
    }

    func refreshShared(using run: @escaping ClientRun = Bridge.run) async {
        guard !locked, panel == nil, !showingSetup, !paused else { return }
        if !automatic && active.mirror != nil { return }
        await syncDesktop(using: run)
        guard automatic else { return }
        if vaultBinding != nil && Date().timeIntervalSince(vaultChecked ?? .distantPast) >= 60 {
            await syncVault(using: run)
        }
        for thread in savedThreads {
            guard !Task.isCancelled, automatic, !locked, panel == nil else { return }
            if thread.id != active.id && thread.pending.isEmpty {
                guard thread.mirror != nil, Date().timeIntervalSince(lastSync[thread.id] ?? .distantPast) >= 60 else {
                    continue
                }
            }
            await exchange(id: thread.id, using: run)
        }
    }
}
