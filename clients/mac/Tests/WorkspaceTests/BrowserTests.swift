import Foundation
import Testing

@testable import Workspace

@Test func filesGoToTheChatItselfAndToNobodyElse() {
    for agent in Agent.web {
        let host = agent.site.host ?? ""
        #expect(agent.takesFiles(at: WebOrigin(scheme: "https", host: host, port: 0)))
        #expect(agent.takesFiles(at: WebOrigin(scheme: "https", host: host.uppercased(), port: 443)))
        #expect(!agent.takesFiles(at: WebOrigin(scheme: "http", host: host, port: 0)))
        #expect(!agent.takesFiles(at: WebOrigin(scheme: "https", host: host, port: 8443)))
        #expect(!agent.takesFiles(at: WebOrigin(scheme: "https", host: host + ".example.com", port: 0)))
        #expect(!agent.takesFiles(at: WebOrigin(scheme: "https", host: "files." + host, port: 0)))
        #expect(!agent.takesFiles(at: WebOrigin(scheme: "https", host: "accounts.google.com", port: 0)))
        #expect(!agent.takesFiles(at: WebOrigin(scheme: "", host: "", port: 0)))
    }
    #expect(Agent.muse.takesFiles(at: WebOrigin(scheme: "https", host: "www.meta.ai", port: 0)))
}

@Test func pagesThatMayOpenAreNotAllMeantForFiles() throws {
    for (agent, host) in [(Agent.grok, "x.com"), (.muse, "www.facebook.com"), (.muse, "instagram.com"), (.gemini, "consent.google.com"), (.chatgpt, "auth.openai.com")] {
        #expect(agent.permits(try #require(URL(string: "https://" + host + "/"))))
        #expect(!agent.takesFiles(at: WebOrigin(scheme: "https", host: host, port: 0)))
    }
    #expect(!Agent.custom.takesFiles(at: WebOrigin(scheme: "https", host: "ollama.com", port: 0)))
}
