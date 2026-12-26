import SwiftUI

/// Only known provider destinations. Workspace text, tokens and CLI output never form links.
struct ProviderLinks {
    let title: String
    private let url: URL

    func open(_ launch: (URL) -> Bool) -> Bool { launch(url) }

    static func website(_ agent: Agent) -> Self? {
        guard Agent.web.contains(agent) else { return nil }
        return Self(title: "Open website", url: agent.site)
    }

    static func desktop(_ agent: Agent, lookup: (String) -> URL?) -> [Self] {
        let identifiers: [String] = switch agent {
        case .chatgpt: ["com.openai.codex", "com.openai.chat"]
        case .claude: ["com.anthropic.claudefordesktop"]
        case .gemini: ["com.google.GeminiMacOS", "com.google.antigravity"]
        case .grok: ["com.anysphere.sand"]
        case .muse: ["com.meta.endo"]
        case .custom: []
        }
        return identifiers.compactMap { id in
            guard let app = lookup(id), app.isFileURL, app.pathExtension == "app" else { return nil }
            return Self(title: app.deletingPathExtension().lastPathComponent, url: app)
        }
    }

    static func conversation(_ agent: Agent, _ url: URL?) -> Self? {
        let prefix: String
        switch agent {
        case .chatgpt, .grok: prefix = "c/"
        case .claude: prefix = "chat/"
        case .gemini: prefix = "app/"
        case .muse, .custom: return nil
        }
        let root = agent.site.absoluteString + prefix
        guard let url, url.absoluteString.hasPrefix(root) else { return nil }
        let id = url.absoluteString.dropFirst(root.count)
        guard (1...128).contains(id.count),
              id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }) else { return nil }
        return Self(title: "Open this web chat in browser", url: url)
    }

    static func artwork(_ agent: Agent, resources: URL? = Bundle.main.resourceURL, size: CGFloat? = nil) -> NSImage? {
        guard agent != .custom, let resources else { return nil }
        let file = agent.rawValue + (agent == .muse ? ".svg" : ".png")
        let icon = NSImage(contentsOf: resources.appendingPathComponent("Providers").appendingPathComponent(file))
        if let size { icon?.size = NSSize(width: size, height: size) }
        return icon
    }
}

struct ProviderMenu: View {
    let model: WorkspaceModel
    let agent: Agent
    var compact = false
    var tab: BrowserTab?

    private func launch(_ link: ProviderLinks) {
        if !link.open({ NSWorkspace.shared.open($0) }) {
            model.notice = "Couldn’t open \(agent.name). Check your Mac app or browser and try again."
        }
    }

    var body: some View {
        Menu {
            let apps = ProviderLinks.desktop(agent) { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) }
            if apps.isEmpty {
                Button("No Mac app found") {}.disabled(true)
            }
            ForEach(apps, id: \.title) { app in
                Button("Open \(app.title) on Mac", systemImage: "macwindow") { launch(app) }
            }
            if let site = ProviderLinks.website(agent) {
                Button(site.title, systemImage: "safari") { launch(site) }
            }
            if let tab {
                if let chat = ProviderLinks.conversation(agent, tab.view.url) {
                    Button(chat.title, systemImage: "arrow.up.right.square") { launch(chat) }
                }
            } else {
                Button("Web chat in ctxfile", systemImage: "bubble.left") { model.screen = .web(agent) }
            }
            Divider()
            Text("Use Continue in to link a workspace task.")
        } label: {
            if compact { Image(systemName: "ellipsis.circle") } else { Text("Open") }
        }
        .menuStyle(.borderlessButton).menuIndicator(compact ? .hidden : .visible)
        .fixedSize()
        .accessibilityLabel("Open " + agent.name)
        .help("Open " + agent.name + " without sending your thread")
    }
}
