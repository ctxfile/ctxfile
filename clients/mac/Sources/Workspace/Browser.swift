import SwiftUI
import WebKit

@MainActor final class BrowserPool {
    private var tabs: [Agent: BrowserTab] = [:]
    func get(_ agent: Agent) -> BrowserTab {
        if let tab = tabs[agent] { return tab }
        let tab = BrowserTab(agent)
        tabs[agent] = tab
        return tab
    }
    func close(_ agent: Agent) { tabs.removeValue(forKey: agent)?.view.stopLoading() }
}

@MainActor final class BrowserTab: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
    let agent: Agent
    let view: WKWebView
    @Published var issue: String?
    @Published var waiting = true
    @Published var host = ""
    @Published var back = false

    init(_ agent: Agent) {
        self.agent = agent
        let config = WKWebViewConfiguration()
        // Isolate cookies by provider. No JavaScript bridge to native data, files or credentials.
        config.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: .zero, configuration: config)
        super.init()
        view.uiDelegate = self
        view.navigationDelegate = self
        view.allowsBackForwardNavigationGestures = true
        view.load(URLRequest(url: agent.site))
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        let asking = frame.securityOrigin
        guard frame.isMainFrame, agent.takesFiles(at: WebOrigin(scheme: asking.protocol, host: asking.host, port: asking.port)) else {
            issue = "Files can only be shared with the \(agent.name) chat itself here. Use your browser for other pages."
            completionHandler(nil)
            return
        }
        let panel = NSOpenPanel()
        panel.title = "Choose files for " + asking.host
        panel.prompt = "Share with " + asking.host
        panel.message = "These files go directly to \(asking.host) without ctxfile redaction."
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        completionHandler(panel.runModal() == .OK ? panel.urls : nil)
    }

    func selectedReply() async -> String {
        guard let url = view.url, url.host == agent.site.host else { return "" }
        do {
            let selected = try await view.callAsyncJavaScript(
                "return window.getSelection()?.toString().slice(0, 100000) ?? ''",
                arguments: [:], in: nil, contentWorld: .defaultClient)
            return selected as? String ?? ""
        } catch {
            issue = "Couldn’t read the selection. Paste the reply into the review window."
            return ""
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if action.targetFrame?.isMainFrame == false { return url.scheme == "https" || url.scheme == "about" ? .allow : .cancel }
        guard agent.permits(url) else {
            issue = "This page opens outside the chat service. Use your browser to continue."
            waiting = false
            return .cancel
        }
        if action.targetFrame == nil { webView.load(action.request); return .cancel }
        return .allow
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        waiting = true
        issue = nil
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        host = webView.url?.host ?? ""
        back = webView.canGoBack
        waiting = false
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func failed(_ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        waiting = false
        issue = "This chat couldn’t load. Retry or sign in through your browser."
    }
}

struct BrowserView: NSViewRepresentable {
    let tab: BrowserTab
    func makeNSView(context: Context) -> WKWebView { tab.view }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}

struct ChatScreen: View {
    @Bindable var model: WorkspaceModel
    @ObservedObject var tab: BrowserTab
    var agent: Agent { tab.agent }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 14) {
                AgentMark(agent: agent, size: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(agent.name).font(.headline)
                    Text(tab.host.isEmpty ? "Private web session" : tab.host).font(.caption).foregroundStyle(.secondary)
                }
                if tab.waiting { ProgressView().controlSize(.small) }
                Spacer()
                Button("Back", systemImage: "chevron.left") { tab.view.goBack() }
                    .labelStyle(.iconOnly).disabled(!tab.back)
                Button("Reload", systemImage: "arrow.clockwise") {
                    tab.view.load(URLRequest(url: agent.site))
                }.labelStyle(.iconOnly)
                ProviderMenu(model: model, agent: agent, tab: tab)
                Button("Close session", systemImage: "xmark.circle") {
                    model.screen = .workspace
                    model.browser.close(agent)
                }.labelStyle(.iconOnly).help("Clear this web session and its cookies")
            }.padding(.horizontal, 22).padding(.vertical, 14)
            if let issue = tab.issue {
                Text(issue).foregroundStyle(.secondary).padding(.bottom, 12)
            }
            Divider()
            BrowserView(tab: tab).id(agent)
            Divider()
            HStack {
                Text("Select a reply or paste it to share with your thread.")
                    .font(.callout).foregroundStyle(.secondary)
                Spacer()
                Button("Copy handoff…") { model.prepare(agent) }
                    .disabled(model.locked || model.active.handoff(prompt: model.draft).isEmpty)
                Button("Add reply…") {
                    model.busy = true
                    Task {
                        defer { model.busy = false }
                        model.preview = await tab.selectedReply()
                        if model.screen == .web(agent) { model.panel = .reply(agent) }
                    }
                }.disabled(model.locked)
                    .buttonStyle(.borderedProminent)
            }.padding(16)
        }
    }
}
