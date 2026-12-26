import AppKit
import Testing
@testable import Workspace

@Test func desktopTargetsRespectInstalledApplications() throws {
    let available = [
        "com.openai.codex": "ChatGPT", "com.openai.chat": "ChatGPT Classic",
        "com.anthropic.claudefordesktop": "Claude", "com.google.antigravity": "Antigravity",
        "com.anysphere.sand": "Grok Bot", "com.meta.endo": "Muse"
    ]
    for agent in Agent.web {
        let apps = ProviderLinks.desktop(agent) { id in
            available[id].map { URL(fileURLWithPath: "/Applications/\($0).app") }
        }
        let names: [Agent: [String]] = [
            .chatgpt: ["ChatGPT", "ChatGPT Classic"], .gemini: ["Antigravity"],
            .claude: ["Claude"], .grok: ["Grok Bot"], .muse: ["Muse"]
        ]
        #expect(apps.map(\.title) == names[agent])
        #expect(ProviderLinks.desktop(agent) { _ in nil }.isEmpty)
        var launched = [URL]()
        for link in apps {
            #expect(link.open { launched.append($0); return true })
            #expect(!link.open { _ in false })
        }
        #expect(launched == apps.map { URL(fileURLWithPath: "/Applications/\($0.title).app") })
    }
    #expect(ProviderLinks.desktop(.custom) { _ in URL(fileURLWithPath: "/tmp/other.app") }.isEmpty)
}

@Test func launchUsesProviderHomeWithoutPassingPrivateData() throws {
    let homes = ["chatgpt.com", "claude.ai", "gemini.google.com", "grok.com", "muse.ai"]
    #expect(Agent.web.map { $0.site.host } == homes)
    for agent in Agent.web {
        let website = try #require(ProviderLinks.website(agent))
        var received: URL?
        #expect(website.open { received = $0; return true })
        #expect(received?.absoluteString == "https://\(agent.site.host ?? "")/")
        #expect(agent.permits(agent.site))
    }
    #expect(ProviderLinks.website(.custom) == nil)
    #expect(Agent.muse.permits(try #require(URL(string:"https://www.meta.ai/"))))
    #expect(!Agent.muse.permits(try #require(URL(string:"https://muse.ai.example.com/"))))
}

@Test func onlyKnownConversationPathsCanLeaveAnEmbeddedTab() throws {
    for (agent, path) in [(Agent.claude,"chat/abc-123"), (.gemini,"app/ab45"), (.chatgpt,"c/123-xyz"), (.grok,"c/ab-12")] {
        let url = agent.site.appendingPathComponent(path)
        let link = try #require(ProviderLinks.conversation(agent, url))
        #expect(link.open { $0 == url })
    }
    for url in ["https://claude.ai/", "https://claude.ai/chat/a?auth=secret", "https://claude.ai/chat/a#fragment",
                "https://claude.ai/login", "https://claude.ai/chat/a/b", "https://claude.ai/chat/a%2Fb",
                "https://claude.ai:443/chat/a", "https://claude.ai.example.org/chat/a", "https://accounts.google.com/chat/a",
                "http://claude.ai/chat/a", "https://username@claude.ai/chat/a", "https://claude.ai/chat/.."] {
        #expect(ProviderLinks.conversation(.claude, URL(string:url)) == nil)
    }
    #expect(ProviderLinks.conversation(.claude, nil) == nil)
    #expect(ProviderLinks.conversation(.muse, URL(string:"https://muse.ai/chat/x")) == nil)
}

@Test func providerArtworkIsReadableForEachWebAgent() throws {
    let assets = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().appendingPathComponent("Resources")
    for agent in Agent.web {
        let image = try #require(ProviderLinks.artwork(agent, resources: assets))
        #expect(image.isValid && image.size.width >= 96)
        let icon = try #require(ProviderLinks.artwork(agent, resources: assets, size: 20))
        #expect(icon.size == NSSize(width: 20, height: 20))
        #expect(image.size.width >= 96)
    }
    #expect(ProviderLinks.artwork(.custom, resources: assets) == nil)
    #expect(ProviderLinks.artwork(.claude, resources: nil) == nil)
}
