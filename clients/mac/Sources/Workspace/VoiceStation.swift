import Foundation
import OSLog

/// What the voice model needs from a station. Tests use one that runs no process.
protocol VoiceConnection: Sendable {
    var frames: AsyncStream<StationFrame> { get }
    func send(_ value: some Encodable & Sendable)
    func stop()
}

/// Runs the voice station beside the app and exchanges newline-delimited JSON with it.
/// Nothing listens on the network unless the user turns on phone access.
final class VoiceStation: VoiceConnection {
    private let process: Process
    private let input: FileHandle
    private let queue = DispatchQueue(label: "dev.ctxfile.voice.station")
    let frames: AsyncStream<StationFrame>

    static func bundled() throws -> VoiceStation {
        guard let resources = Bundle.main.resourceURL else { throw WorkspaceFailure.helper }
        let node = resources.deletingLastPathComponent().appending(path: "Helpers/node")
        let script = resources.appending(path: "voice.cjs")
        guard FileManager.default.isExecutableFile(atPath: node.path),
            FileManager.default.fileExists(atPath: script.path)
        else { throw WorkspaceFailure.helper }
        return try VoiceStation(executable: node, arguments: [script.path, "--stdio"], directory: resources)
    }

    init(executable: URL, arguments: [String], directory: URL) throws {
        let process = Process()
        process.executableURL = executable
        process.arguments = arguments
        process.currentDirectoryURL = directory
        process.environment = ["HOME": FileManager.default.homeDirectoryForCurrentUser.path, "PATH": "/usr/bin:/bin"]
        let input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.standardError
        // Writing to a station that just quit should fail, not end the app.
        _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        self.process = process
        self.input = input.fileHandleForWriting

        let (frames, feed) = AsyncStream.makeStream(of: StationFrame.self)
        self.frames = frames
        let reader = LineReader { line in
            do { feed.yield(try JSONDecoder().decode(StationFrame.self, from: line)) } catch {
                Logger(subsystem: "dev.ctxfile", category: "voice").error("Unreadable frame from the station")
            }
        }
        output.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            guard !data.isEmpty else {
                handle.readabilityHandler = nil
                feed.finish()
                return
            }
            reader.append(data)
        }
        try process.run()
    }

    func send(_ value: some Encodable & Sendable) {
        queue.async { [input] in
            guard var data = try? JSONEncoder().encode(value) else { return }
            data.append(0x0A)
            try? input.write(contentsOf: data)
        }
    }

    /// Closing its input lets the station stop agents cleanly before it exits.
    func stop() {
        queue.async { [input] in try? input.close() }
    }

    deinit {
        try? input.close()
    }
}

/// Splits a byte stream into lines. Only ever used from one pipe's reader queue.
final class LineReader: @unchecked Sendable {
    private var buffer = Data()
    private let line: @Sendable (Data) -> Void

    init(line: @escaping @Sendable (Data) -> Void) { self.line = line }

    func append(_ data: Data) {
        buffer.append(data)
        while let end = buffer.firstIndex(of: 0x0A) {
            let row = buffer[buffer.startIndex..<end]
            if !row.isEmpty { line(Data(row)) }
            buffer = Data(buffer[buffer.index(after: end)...])
        }
    }
}
