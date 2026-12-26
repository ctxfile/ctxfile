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
        guard !checkingVault else { return }
        // The passphrase goes first. While it is still there, so is the button that removes it.
        do { if let forget { try forget() } else { try secrets.write(nil, "vault-sync") } } catch {
            vaultStatus = "The passphrase is still saved. Allow Keychain access, then disconnect again."
            return report(error, fallback: .keychain)
        }
        preferences.removeObject(forKey: "vaultBinding")
        vaultBinding = nil
        vaultChecked = nil
        vaultStatus = "Disconnected"
    }

    func syncVault(
        connect: VaultBinding? = nil, passphrase: String? = nil,
        using run: ClientRun = Bridge.run
    ) async {
        guard automatic, !checkingVault, let target = connect ?? vaultBinding else { return }
        guard connect == nil || (isAutomatic && target.root == root && vaultBinding == nil) else { return }
        checkingVault = true
        vaultStatus = "Checking vault…"
        defer {
            checkingVault = false
            vaultChecked = Date()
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
            guard let applied = response.applied, let pushed = response.pushed else { throw WorkspaceFailure.sync }
            if connect != nil && automatic {
                let data = try JSONEncoder().encode(target)
                try secrets.write(Data(secret.utf8), "vault-sync")
                preferences.set(data, forKey: "vaultBinding")
                vaultBinding = target
            }
            if applied > 0 { lastSync.removeAll() }
            vaultStatus = "Received \(applied) · Sent \(pushed) · \(Date().formatted(date: .omitted, time: .shortened))"
            if let conflicts = response.conflicts, conflicts > 0 {
                vaultStatus += " · \(conflicts) conflicts. Review shared tasks."
            }
        } catch {
            vaultStatus = "Couldn’t sync. Check your connection, project and vault unlock."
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
