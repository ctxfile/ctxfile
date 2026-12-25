import Foundation
import Security
import CryptoKit
import os

/// Remembers each secret after its first read. When the user answers "Allow" and not "Always Allow",
/// macOS asks again for every single read, which looks like a prompt that never goes away.
final class KeyMemory: Sendable {
    private let held = OSAllocatedUnfairLock(initialState: [String: (data: Data, changed: Date)]())

    func read(_ name: String, changed: Date?, load: () throws -> Data?) rethrows -> Data? {
        if let known = held.withLock({ $0[name] }), known.changed == changed { return known.data }
        let data = try load()
        keep(name, data, changed: changed)
        return data
    }
    func keep(_ name: String, _ data: Data?, changed: Date?) {
        held.withLock { $0[name] = data.flatMap { data in changed.map { (data, $0) } } }
    }
}

enum Keychain {
    private static let memory = KeyMemory()
    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: Bundle.main.bundleIdentifier ?? "dev.ctxfile.tests",
         kSecAttrAccount as String: account]
    }
    /// Unlike the secret itself, the date it last changed can be read without asking the user.
    private static func changed(_ name: String) -> Date? {
        var attributes = query(name)
        attributes[kSecReturnAttributes as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(attributes as CFDictionary, &item) == errSecSuccess else { return nil }
        return (item as? [String: Any])?[kSecAttrModificationDate as String] as? Date
    }
    static func read(_ name: String) throws -> Data? {
        try memory.read(name, changed: changed(name)) { try load(name) }
    }
    private static func load(_ name: String) throws -> Data? {
        var attributes = query(name)
        attributes[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let result = item as? Data else { throw WorkspaceFailure.keychain }
        return result
    }
    static func set(_ data: Data?, for name: String) throws {
        let attributes = query(name)
        guard let data else {
            let status = SecItemDelete(attributes as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw WorkspaceFailure.keychain }
            return
        }
        let value = [kSecValueData as String: data]
        var status = SecItemUpdate(attributes as CFDictionary, value as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(attributes.merging(value) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw WorkspaceFailure.keychain }
        memory.keep(name, data, changed: changed(name))
    }
}

enum History {
    static var file: URL {
        FileManager.default.homeDirectoryForCurrentUser.appending(path: ".ctxfile")
            .appending(path: (Bundle.main.bundleIdentifier ?? "workspace") + ".sealed")
    }
    static func encode(_ threads: [Conversation], key: Data) throws -> Data {
        let data = try JSONEncoder().encode(threads)
        guard let box = try AES.GCM.seal(data, using: SymmetricKey(data: key)).combined else { throw WorkspaceFailure.history }
        return box
    }
    static func decode(_ data: Data, key: Data) throws -> [Conversation] {
        let content = try AES.GCM.open(AES.GCM.SealedBox(combined: data), using: SymmetricKey(data: key))
        return try JSONDecoder().decode([Conversation].self, from: content)
    }
    static func load() throws -> [Conversation] {
        guard FileManager.default.fileExists(atPath: file.path) else { return [] }
        guard let key = try Keychain.read("threads") else { throw WorkspaceFailure.history }
        return try decode(Data(contentsOf: file), key: key)
    }
    static func save(_ threads: [Conversation]) throws {
        let manager = FileManager.default
        let target = file
        var stored = try Keychain.read("threads")
        if stored == nil && !manager.fileExists(atPath: target.path) {
            stored = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
            try Keychain.set(stored, for: "threads")
        }
        guard let key = stored else { throw WorkspaceFailure.history }
        try manager.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true,
                                    attributes: [.posixPermissions: 0o700])
        try encode(threads, key: key).write(to: target, options: .atomic)
    }
}
