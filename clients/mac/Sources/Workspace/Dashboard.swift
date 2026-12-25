import SwiftUI
import WebKit

@MainActor final class LocalDashboard: NSObject, ObservableObject, WKNavigationDelegate {
    let view: WKWebView
    @Published var ready = false
    @Published var failed = false
    private var server: Process?
    private var input: Pipe?
    private var port: Int?

    override init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: .zero, configuration: config)
        super.init()
        view.navigationDelegate = self
    }

    nonisolated static func permits(_ url: URL, port: Int?) -> Bool {
        port != nil && url.scheme == "http" && url.host == "127.0.0.1" &&
            url.port == port && url.user == nil && url.password == nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url, Self.permits(url, port: port) else { return .cancel }
        return .allow
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { failed = true }
    }

    func start(root: String?) async {
        guard let root, let resources = Bundle.main.resourceURL else { failed = true; return }
        let process = Process()
        let sink = Pipe(), source = Pipe()
        process.executableURL = resources.deletingLastPathComponent().appending(path: "Helpers/node")
        process.arguments = [resources.appending(path: "dashboard.mjs").path, root]
        process.currentDirectoryURL = resources
        process.environment = ["HOME": FileManager.default.homeDirectoryForCurrentUser.path, "PATH": "/usr/bin:/bin"]
        process.standardInput = sink
        process.standardOutput = source
        process.standardError = FileHandle.nullDevice
        server = process
        input = sink
        do {
            try process.run()
            let bytes = await Task.detached { source.fileHandleForReading.availableData }.value
            guard !Task.isCancelled, server === process else { return }
            let line = String(decoding: bytes, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            guard let url = URL(string: line), Self.permits(url, port: url.port),
                  url.fragment?.hasPrefix("token=") == true else { throw WorkspaceFailure.helper }
            port = url.port
            view.load(URLRequest(url: url))
            ready = true
        } catch { failed = true; stop() }
    }

    func stop() {
        view.stopLoading()
        input?.fileHandleForWriting.closeFile()
        input = nil
        if let server, server.isRunning { server.terminate() }
        server = nil
        port = nil
        ready = false
    }
}

private struct DashboardWebView: NSViewRepresentable {
    let view: WKWebView
    func makeNSView(context: Context) -> WKWebView { view }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}

struct Dashboard: View {
    @Bindable var model: WorkspaceModel
    @StateObject private var session = LocalDashboard()

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button("Shared context", systemImage: "chevron.left") { model.screen = .context }
                Spacer()
                Label("Local dashboard", systemImage: "lock").foregroundStyle(.secondary)
            }.padding(16)
            Divider()
            if session.failed {
                ContentUnavailableView("Dashboard unavailable", systemImage: "rectangle.3.group",
                    description: Text("Check your project folder and reopen the dashboard."))
            } else if session.ready {
                DashboardWebView(view: session.view)
            } else {
                Spacer()
                ProgressView("Starting local dashboard…")
                Spacer()
            }
        }.task { await session.start(root: model.root) }.onDisappear { session.stop() }
    }
}
