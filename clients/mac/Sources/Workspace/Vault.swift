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
    /// Forgets a secret as soon as it has really been deleted.
    func remove(_ name: String, delete: () throws -> Void) rethrows {
        try delete()
        keep(name, nil, changed: nil)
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
            return try memory.remove(name) {
                let status = SecItemDelete(attributes as CFDictionary)
                guard status == errSecSuccess || status == errSecItemNotFound else { throw WorkspaceFailure.keychain }
            }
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

/// Where secrets are kept. Tests keep them in memory.
struct Secrets: Sendable {
    var read: @Sendable (String) throws -> Data? = { try Keychain.read($0) }
    var write: @Sendable (Data?, String) throws -> Void = { try Keychain.set($0, for: $1) }
}

/// The encrypted file with the saved threads. One running copy of the app owns it: a second one would
/// overwrite newer threads with its older ones, and bring back what was erased.
final class History {
    /// Tells whether the file on disk is still the one this app read or wrote last.
    private struct Version: Equatable {
        let number: UInt64, size: Int64, seconds: Int, nanoseconds: Int
        init?(_ file: URL) {
            var info = stat()
            guard stat(file.path, &info) == 0 else { return nil }
            (number, size) = (info.st_ino, info.st_size)
            (seconds, nanoseconds) = (info.st_mtimespec.tv_sec, info.st_mtimespec.tv_nsec)
        }
    }
    private let file: URL
    private let secrets: Secrets
    /// Held as long as the app runs. macOS lets go of it even after a crash.
    private var lock: Int32?
    private var known: Version?

    static var standard: URL {
        FileManager.default.homeDirectoryForCurrentUser.appending(path: ".ctxfile")
            .appending(path: (Bundle.main.bundleIdentifier ?? "workspace") + ".sealed")
    }
    init(file: URL = History.standard, secrets: Secrets = Secrets()) {
        self.file = file
        self.secrets = secrets
    }
    deinit { release() }

    private func claim() throws {
        guard lock == nil else { return }
        let handle = Darwin.open(file.path + ".lock", O_RDWR | O_CREAT | O_CLOEXEC, 0o600)
        // Where locks don't work, comparing versions still protects the file.
        guard handle >= 0 else { return }
        if flock(handle, LOCK_EX | LOCK_NB) == 0 {
            lock = handle
            return
        }
        let taken = errno == EWOULDBLOCK
        close(handle)
        if taken { throw WorkspaceFailure.historyInUse }
    }
    private func release() {
        if let lock { close(lock) }
        lock = nil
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

    var exists: Bool { FileManager.default.fileExists(atPath: file.path) }
    func load() throws -> [Conversation] {
        guard exists else { return [] }
        try claim()
        known = Version(file)
        guard let key = try secrets.read("threads") else { throw WorkspaceFailure.history }
        return try Self.decode(Data(contentsOf: file), key: key)
    }
    func save(_ threads: [Conversation]) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        try claim()
        guard Version(file) == known else { throw WorkspaceFailure.historyInUse }
        var stored = try secrets.read("threads")
        if stored == nil && !exists {
            stored = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
            try secrets.write(stored, "threads")
        }
        guard let key = stored else { throw WorkspaceFailure.history }
        try Self.encode(threads, key: key).write(to: file, options: .atomic)
        known = Version(file)
    }
    func erase() throws {
        if exists {
            try claim()
            try FileManager.default.removeItem(at: file)
        }
        known = nil
        release()
    }
}
