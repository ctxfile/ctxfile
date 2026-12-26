import SwiftUI

struct VaultInfo: Codable, Sendable, Equatable {
    let vaultId: String
    let relayUrl: String
    let mode: String
}

struct VaultBinding: Codable, Equatable {
    let root: String
    let vault: VaultInfo
}

extension WorkspaceModel {
    func restoreVault() {
        guard let data = preferences.data(forKey: "vaultBinding") else { return }
        do { vaultBinding = try JSONDecoder().decode(VaultBinding.self, from: data) } catch {
            report(error, fallback: .sync)
        }
    }

    func disconnectVault(forget: (() throws -> Void)? = nil) {
        // The passphrase goes first. While it is still there, so is the button that removes it.
        do { if let forget { try forget() } else { try secrets.write(nil, "vault-sync") } } catch {
            report(error, fallback: .keychain)
            vaultStatus = "The vault passphrase is still saved. Allow Keychain access, then disconnect again in Memory Center."
            notice = vaultStatus
            return
        }
        preferences.removeObject(forKey: "vaultBinding")
        vaultBinding = nil
        vaultChecked = nil
        vaultStatus = "Disconnected"
        // A check still under way belongs to the vault that is gone now. It has nothing more to say or save.
        vaultSession += 1
        checkingVault = false
    }

    /// What becomes of the other copies when a shared message is removed. The vault covers one project.
    var removalNote: String {
        let synced = vaultBinding != nil && vaultBinding?.root == root
        return (synced ? "This removal will sync to the connected vault. " : "") + "Provider histories and earlier exports keep their copies."
    }

    func syncVault(
        connect: VaultBinding? = nil, passphrase: String? = nil,
        using run: ClientRun = Bridge.run
    ) async {
        guard automatic, !checkingVault, let target = connect ?? vaultBinding else { return }
        guard connect == nil || (isAutomatic && target.root == root && vaultBinding == nil) else { return }
        let session = vaultSession
        checkingVault = true
        vaultStatus = "Checking vault…"
        defer {
            if session == vaultSession {
                checkingVault = false
                vaultChecked = Date()
            }
        }
        do {
            let secret: String
            if let passphrase {
                secret = passphrase
            } else {
                guard let data = try secrets.read("vault-sync"),
                    let value = String(data: data, encoding: .utf8)
                else { throw WorkspaceFailure.keychain }
                secret = value
            }
            let response = try await run(
                Request(action: "vaultSync", key: secret, root: target.root, vault: target.vault))
            guard session == vaultSession else { return }
            guard let applied = response.applied, let pushed = response.pushed else { throw WorkspaceFailure.sync }
            if applied > 0 { lastSync.removeAll() }
            vaultStatus = "Received \(applied) · Sent \(pushed) · \(Date().formatted(date: .omitted, time: .shortened))"
            if let conflicts = response.conflicts, conflicts > 0 {
                vaultStatus += " · \(conflicts) conflicts. Review shared tasks."
            }
            if let count = response.tooLarge { vaultStatus += " · \(count) too large to share" }
            if let count = response.unreadable { vaultStatus += " · \(count) unreadable, left out" }
            if connect != nil && automatic { keepUnlocked(target, secret: secret) }
        } catch {
            guard session == vaultSession else { return }
            vaultStatus = "Couldn’t sync. Check your connection, project and vault unlock."
        }
    }

    /// The records have already been exchanged, whatever comes of saving the passphrase.
    private func keepUnlocked(_ target: VaultBinding, secret: String) {
        do {
            let data = try JSONEncoder().encode(target)
            try secrets.write(Data(secret.utf8), "vault-sync")
            preferences.set(data, forKey: "vaultBinding")
            vaultBinding = target
        } catch {
            vaultStatus += "\nThe passphrase couldn’t be saved, so the vault won’t keep syncing. Allow Keychain access, then unlock it again."
        }
    }
}

struct VaultControls: View {
    @Bindable var model: WorkspaceModel
    @State private var detected: VaultInfo?
    @State private var key = ""
    @State private var failed = false
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Encrypted vault").font(.headline)
            if let current = model.vaultBinding {
                Text(current.root).textSelection(.enabled)
                Text(current.vault.mode.capitalized + " · " + current.vault.relayUrl)
                HStack {
                    Button("Sync vault now") { Task { await model.syncVault() } }.disabled(!model.automatic)
                    Button("Disconnect and forget unlock") { model.disconnectVault() }
                }
            } else if let vault = detected {
                Text(vault.mode.capitalized + " · " + vault.relayUrl)
                Text(
                    "Unlock once to sync this project’s public MCP records and global memory every minute. The passphrase stays in Keychain. Use a separate vault for each project."
                )
                if vault.mode == "standard" {
                    Text("This Standard relay can read synced records.").foregroundStyle(.orange)
                }
                if let path = model.root, model.isAutomatic {
                    Text(path).textSelection(.enabled)
                    HStack {
                        SecureField("Vault passphrase", text: $key).textFieldStyle(.roundedBorder)
                        Button("Unlock and sync") {
                            let value = key
                            key = ""
                            Task {
                                await model.syncVault(
                                    connect: VaultBinding(root: path, vault: vault), passphrase: value)
                            }
                        }.disabled(key.isEmpty)
                    }
                } else {
                    Text("Enable automatic memory and select a project to connect.")
                }
            } else {
                Text(
                    failed
                        ? "Check the local vault configuration."
                        : "No vault connected. Local MCP sync works without one.")
            }
            Text(model.automatic ? model.vaultStatus : "Vault sync paused").foregroundStyle(.secondary)
        }.disabled(model.checkingVault)
            .task(id: model.vaultBinding == nil) {
                guard model.vaultBinding == nil else { return }
                do { detected = try await Bridge.run(Request(action: "vaultInfo")).vault } catch {
                    if !Task.isCancelled { failed = true }
                }
            }
    }
}
