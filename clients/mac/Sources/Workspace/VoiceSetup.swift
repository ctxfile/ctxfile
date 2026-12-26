import CoreImage.CIFilterBuiltins
import SwiftUI

struct VoiceSetup: View {
    @Bindable var model: WorkspaceModel
    private var voice: VoiceModel { model.voice }
    @State private var name = ""
    @Environment(\.dismiss) private var dismiss
    @State private var key = ""
    @State private var modelName = ""
    @State private var otherVoice = ""
    @State private var renewing = false
    @State private var copied = false
    private static let other = "\u{0}other"

    var body: some View {
        VStack(spacing: 0) {
            Form {
                identity
                service
                agents
                preferences
                phone
            }.formStyle(.grouped)
            Divider()
            HStack {
                if let problem = voice.problem { Text(problem).font(.callout).foregroundStyle(.orange) }
                Spacer()
                Button("Done") { if apply() { dismiss() } }.keyboardShortcut(.defaultAction)
            }.padding(16)
        }
        .frame(width: 500, height: 640)
        .onAppear(perform: fill)
        .onChange(of: voice.settings.provider) { fill() }
        .onChange(of: voice.name) { name = voice.named ? voice.name : "" }
        .confirmationDialog("Replace the pairing code?", isPresented: $renewing) {
            Button("Replace code", role: .destructive) { voice.renew() }
        } message: { Text("Paired phones are disconnected and need to scan the new code.") }
    }

    private var identity: some View {
        Section {
            HStack {
                TextField("Name", text: $name, prompt: Text("ctxfile")).onSubmit { apply() }
                Button("Set up again…") {
                    dismiss()
                    Task { await voice.tour(aloud: false) }
                }
            }
            Toggle("Always listen for “Hey \(voice.named ? voice.name : "…")”", isOn: Binding(get: { voice.settings.wake }, set: { on in Task { await voice.attend(on) } }))
                .disabled(!voice.canListen || !voice.named || voice.provider?.typed == true)
            LabeledContent("Appearance") { LookPicker(look: $model.look).frame(width: 280) }
        } header: { Text("Your voice agent") } footer: {
            Text(voice.canListen
                ? "This Mac recognizes the name by itself, and nothing is sent or billed until it hears it. “\(voice.name), mute” turns the microphone off until you turn it on again. ctxfile stays in the menu bar while it listens."
                : "Listening for a name needs macOS 26 or later. Until then, start talking with the button or ⌘J.")
        }
    }

    private var service: some View {
        Section {
            Picker("Voice service", selection: Binding(get: { voice.settings.provider }, set: { id in
                key = ""
                voice.change { $0.provider = id }
            })) {
                ForEach(voice.providers) { Text($0.label).tag($0.id) }
            }
            if let provider = voice.provider {
                if provider.needsKey {
                    HStack {
                        SecureField("API key", text: $key, prompt: Text(voice.hasKey ? "Saved in your Keychain" : "Paste your key"))
                            .onSubmit { apply() }
                        if voice.hasKey { Button("Remove") { key = ""; voice.save(key: "") } }
                    }
                    if let page = provider.keyPage { Link("Get a key", destination: page).font(.callout) }
                    TextField("Model", text: $modelName, prompt: Text(provider.model)).onSubmit { apply() }
                }
                Picker("Voice", selection: Binding(get: { selectedVoice(provider) }, set: { value in
                    if value == Self.other { otherVoice = " " } else {
                        otherVoice = ""
                        voice.choose(voice: value)
                    }
                })) {
                    ForEach(provider.voices, id: \.self) { Text($0.capitalized).tag($0) }
                    if provider.needsKey { Text("Another voice…").tag(Self.other) }
                }
                if selectedVoice(provider) == Self.other {
                    TextField("Voice name", text: $otherVoice).onSubmit { apply() }
                }
            }
        } header: { Text("Voice") } footer: {
            if let about = voice.provider?.about { Text(about) }
        }
    }

    private var agents: some View {
        Section {
            Toggle("Let agents change files", isOn: voice.binding(\.edits))
            Toggle("Let agents use this Mac", isOn: voice.binding(\.control))
        } header: { Text("Agents") } footer: {
            Text("Changing files: one agent at a time can edit projects you’ve opened in ctxfile when you ask for a change, including from your phone.\n\nUsing this Mac: Claude or ChatGPT can open apps and websites. To click and type they also need Cua Driver, a separate free app, with Accessibility allowed in System Settings. They ask you before anything that sends, buys, deletes or agrees, and never touch passwords, terminals or System Settings.")
        }
    }

    private var preferences: some View {
        Section {
            ForEach(WorkKind.allCases) { PreferenceMenu(voice: voice, kind: $0) }
        } header: { Text("Who does what") } footer: {
            Text("Used when you don’t name an agent. You can also say “use Claude for coding and reviews” at any time. Lead chats follow it too.")
        }
    }

    private var phone: some View {
        Section {
            Toggle("Use from your phone", isOn: voice.binding(\.phone))
            if voice.settings.phone {
                if let problem = voice.linkProblem {
                    Text(problem).foregroundStyle(.orange)
                } else if let link = voice.link, let code = Self.code(link) {
                    HStack(alignment: .top, spacing: 18) {
                        Image(nsImage: code).interpolation(.none).resizable().frame(width: 168, height: 168)
                            .padding(10).background(.white, in: RoundedRectangle(cornerRadius: 12))
                            .accessibilityLabel("Pairing code for the ctxfile phone app")
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Scan this in the ctxfile phone app.")
                            Button(copied ? "Copied" : "Copy link") {
                                NSPasteboard.general.clearContents()
                                NSPasteboard.general.setString(link, forType: .string)
                                copied = true
                            }
                            Button("Replace code…") { renewing = true }
                            ForEach(voice.state?.screens.filter { $0.kind == .phone } ?? []) {
                                Label($0.name, systemImage: "iphone").foregroundStyle(.secondary)
                            }
                        }
                    }.padding(.vertical, 6)
                } else {
                    ProgressView().controlSize(.small)
                }
            }
        } header: { Text("Phone") } footer: {
            Text("The phone needs to be on the same Wi-Fi or Tailscale network. Anyone with this code can use your agents. The Mac stays awake while this is on.")
        }
    }

    private func selectedVoice(_ provider: VoiceProviderInfo) -> String {
        if !otherVoice.isEmpty { return Self.other }
        return voice.choice.voice.isEmpty ? provider.voice : voice.choice.voice
    }

    private func fill() {
        name = voice.named ? voice.name : ""
        modelName = voice.choice.model
        let chosen = voice.choice.voice
        otherVoice = chosen.isEmpty || voice.provider?.voices.contains(chosen) != false ? "" : chosen
        key = ""
    }

    @discardableResult private func apply() -> Bool {
        if !key.isEmpty {
            guard voice.save(key: key) else { return false }
            key = ""
        }
        let words = name.trimmingCharacters(in: .whitespaces)
        if !words.isEmpty, words != voice.name, !voice.rename(words) { return false }
        let other = otherVoice.trimmingCharacters(in: .whitespaces)
        if modelName != voice.choice.model || (!other.isEmpty && other != voice.choice.voice) {
            return voice.choose(model: modelName, voice: other.isEmpty ? nil : other)
        }
        return true
    }

    static func code(_ text: String) -> NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "L"
        guard let output = filter.outputImage, let image = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return NSImage(cgImage: image, size: output.extent.size)
    }
}
