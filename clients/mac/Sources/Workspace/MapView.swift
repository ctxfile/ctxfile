import MetalKit
import SwiftUI

/// Memory as a place to walk around in, or as a list to work through.
struct MemoryScreen: View {
    @Bindable var model: WorkspaceModel
    @AppStorage("memory.map") private var map = true
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        ZStack {
            if map, ScenePainter.shared != nil {
                MapView(model: model) { map = false }.transition(.opacity)
            } else {
                MemoryCenter(model: model).transition(.opacity)
            }
        }
        .overlay(alignment: .topTrailing) {
            if ScenePainter.shared != nil {
                Picker("Show memory as", selection: $map) {
                    Label("Map", systemImage: "point.3.connected.trianglepath.dotted").tag(true)
                    Label("List", systemImage: "list.bullet").tag(false)
                }
                .pickerStyle(.segmented).labelsHidden().labelStyle(.titleOnly).fixedSize()
                .padding(EdgeInsets(top: 20, leading: 0, bottom: 0, trailing: 24))
            }
        }
        .animation(still ? nil : .smooth(duration: 0.35), value: map)
    }
}

/// What the map knows between frames: the loaded memory, the choice, and the names on screen.
@MainActor @Observable final class MapModel {
    private(set) var map = MemoryMap.empty
    private(set) var chosen: Int?
    private(set) var labels: [MapLabel] = []
    private(set) var loaded = false
    private(set) var working = false
    var problem: String?
    var query = "" { didSet { filter() } }
    /// Kinds the person switched off in the legend.
    private(set) var off: Set<MemoryMap.Kind> = []
    @ObservationIgnored let renderer: MapRenderer?
    @ObservationIgnored private let run: ClientRun

    init(renderer: MapRenderer?, run: @escaping ClientRun = Bridge.run) {
        self.renderer = renderer
        self.run = run
    }
    /// Every map gets a renderer of its own. A shared one would still show, and offer to click, what the last map had.
    convenience init(painter: ScenePainter? = .shared, run: @escaping ClientRun = Bridge.run) {
        self.init(renderer: MapRenderer(painter: painter), run: run)
    }

    var point: MemoryMap.Point? { chosen.flatMap { map.points.indices.contains($0) ? map.points[$0] : nil } }
    /// Points whose words contain what was typed, best first.
    var found: [Int] {
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return [] }
        let hits = map.points.indices.filter { index in
            let point = map.points[index]
            return point.kind != .core && [point.title, point.text ?? ""].contains { $0.localizedCaseInsensitiveContains(words) }
        }
        return hits.filter { map.points[$0].title.localizedCaseInsensitiveContains(words) }
            + hits.filter { !map.points[$0].title.localizedCaseInsensitiveContains(words) }
    }

    /// What the choice belongs to and what hangs from it, for the card.
    var ties: [Int] {
        guard let chosen else { return [] }
        let near = map.links.compactMap { pair -> Int? in
            guard pair.count == 2, pair.contains(chosen) else { return nil }
            return pair[0] == chosen ? pair[1] : pair[0]
        }
        return near.filter { map.points.indices.contains($0) && map.points[$0].kind != .core }
    }

    /// Everything but the middle, with what belongs together side by side, for whoever listens to the map.
    var spoken: [Int] {
        var children: [Int: [Int]] = [:]
        for pair in map.links where pair.count == 2 { children[pair[0], default: []].append(pair[1]) }
        var seen: Set<Int> = [], order: [Int] = []
        func visit(_ index: Int) {
            guard map.points.indices.contains(index), seen.insert(index).inserted else { return }
            order.append(index)
            // An agent belongs to many threads, so it comes after all of them.
            for child in children[index] ?? [] where map.points.indices.contains(child) && map.points[child].kind != .agent { visit(child) }
        }
        map.points.indices.forEach(visit)
        let shown = shown
        return order.filter { map.points[$0].kind != .core && shown?.contains($0) ?? true }
    }

    func load() async {
        defer { loaded = true }
        do {
            guard let next = try await run(Request(action: "map")).map else { throw WorkspaceFailure.sync }
            guard !Task.isCancelled else { return }
            problem = nil
            guard next != map else { return }
            let kept = point?.id
            map = next
            chosen = kept.flatMap { id in next.points.firstIndex { $0.id == id } }
            renderer?.stage.show(next)
            filter()
        } catch {
            if !Task.isCancelled { problem = "Your saved memory couldn’t be read. Try again in a moment." }
        }
    }

    /// Chooses something on this map, but not its middle.
    func choose(_ index: Int?) {
        let index = index.flatMap { map.points.indices.contains($0) && map.points[$0].kind != .core ? $0 : nil }
        // Going to something hidden shows its kind again.
        if let index, off.remove(map.points[index].kind) != nil { filter() }
        renderer?.stage.choose(index)
        chosen = index
    }

    func toggle(_ kind: MemoryMap.Kind) {
        if off.remove(kind) == nil { off.insert(kind) }
        filter()
    }

    /// What is left after searching and switching kinds off, or nothing while everything shows.
    private var shown: Set<Int>? {
        let words = !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        guard words || !off.isEmpty else { return nil }
        return (words ? Set(found) : Set(map.points.indices)).filter { !off.contains(map.points[$0].kind) }
    }
    private func filter() {
        renderer?.stage.matches = query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : Set(found)
        renderer?.stage.hidden = Set(map.points.indices.filter { off.contains(map.points[$0].kind) })
    }

    /// Keeps the names where their points are, in a view of this size.
    func followNames(in size: @escaping @MainActor () -> CGSize?) {
        // This model holds the renderer, so the renderer must not hold the model.
        renderer?.moved = { [weak self] stage, camera, elapsed in
            guard let self, let size = size() else { return }
            let next = stage.name(camera: camera, size: size, elapsed: elapsed)
            if next != labels { labels = next }
        }
    }

    /// Changes a fact the same way the list does, after making sure it is still the one that was shown.
    func change(_ point: MemoryMap.Point, _ operation: String, text: String? = nil) async -> Bool {
        guard point.kind == .fact, let id = point.ref else { return false }
        working = true
        defer { working = false }
        let scope = point.root == nil ? "global" : "project"
        do {
            let list = try await run(Request(action: "library", root: point.root, operation: "list", scope: scope))
            // A number stays when a fact changes, so its time has to tell whether this is what they read.
            guard let fact = list.facts?.first(where: { $0.id == id && $0.scope == scope }), fact.changed == point.at else { throw WorkspaceFailure.sync }
            let reply = try await run(Request(action: "library", text: text, root: point.root, operation: operation, scope: scope, fact: fact))
            guard let facts = reply.facts else { throw WorkspaceFailure.sync }
            if operation == "edit", text != fact.text, facts.contains(where: { $0.id == id && $0.text == fact.text }) {
                problem = "That wasn’t saved, because only capital letters, spaces or the end are different. Change a word as well."
                await loadQuietly()
                return false
            }
            await load()
            return true
        } catch {
            problem = "That change couldn’t be saved. The fact may have changed since. Try again."
            await loadQuietly()
            return false
        }
    }

    private func loadQuietly() async {
        let message = problem
        await load()
        problem = message
    }
}

private extension MemoryFact {
    /// Milliseconds since 1970, as on the map.
    var changed: Double? {
        (try? Date(updatedAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))).map { ($0.timeIntervalSince1970 * 1000).rounded() }
    }
}

struct MapView: View {
    @Bindable var model: WorkspaceModel
    let list: () -> Void
    @State private var memory = MapModel()
    @State private var results = false
    @FocusState private var searching: Bool
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        ZStack {
            MapScene(memory: memory, still: still).accessibilityHidden(true)
            MapNames(memory: memory).allowsHitTesting(false)
            VStack(alignment: .leading, spacing: 0) {
                top
                Spacer(minLength: 0)
                HStack(alignment: .bottom) {
                    if memory.map.points.count > 1 { legend.transition(.opacity) }
                    Spacer(minLength: 24)
                }
            }.padding(EdgeInsets(top: 18, leading: 26, bottom: 24, trailing: 24))
            if let point = memory.point {
                MapCard(model: model, memory: memory, point: point).id(point.id)
                    .frame(width: 330).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
                    .padding(EdgeInsets(top: 66, leading: 0, bottom: 24, trailing: 24))
                    .transition(.move(edge: .trailing).combined(with: .opacity))
            }
            if memory.loaded, memory.map.points.count <= 1 { empty.transition(.opacity) }
        }
        .foregroundStyle(Color.ink).background(Color.dusk)
        .animation(still ? nil : .smooth(duration: 0.35), value: memory.chosen)
        .animation(still ? nil : .smooth(duration: 0.25), value: memory.found)
        .animation(still ? nil : .smooth(duration: 0.4), value: memory.map.points.count)
        .task(id: model.lastSync.values.max()) { await memory.load() }
        .onChange(of: memory.chosen) { memory.renderer?.stage.covered = memory.chosen == nil ? .zero : [0.32, 0] }
        .onDisappear {
            memory.choose(nil)
            memory.renderer?.stage.covered = .zero
        }
        .onExitCommand {
            if !memory.query.isEmpty { memory.query = "" } else { memory.choose(nil) }
        }
    }

    private var top: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Memory").font(.system(size: 27, weight: .medium)).tracking(-0.4)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Color.ink.opacity(0.6)).accessibilityHidden(true)
                TextField("Search memory", text: $memory.query, prompt: Text("Search memory").foregroundStyle(Color.ink.opacity(0.55)))
                    .textFieldStyle(.plain).focused($searching)
                    .onSubmit { if let first = memory.found.first { open(first) } }
                if !memory.query.isEmpty {
                    Button("Clear search", systemImage: "xmark.circle.fill") { memory.query = "" }
                        .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(Color.ink.opacity(0.6))
                }
            }
            .font(.system(size: 14)).padding(.horizontal, 14).frame(width: 300).frame(minHeight: 36)
            .background(searching ? Color.glassPressed : .glass, in: Capsule())
            .overlay(Capsule().strokeBorder(Color.ink.opacity(searching ? 0.34 : 0.14)))
            if !memory.query.isEmpty { matches }
            if let problem = memory.problem {
                HStack(spacing: 10) {
                    Text(problem).fixedSize(horizontal: false, vertical: true)
                    Button("Try again") { Task { await memory.load() } }.buttonStyle(GlassButton())
                }
                .font(.system(size: 13)).padding(.leading, 14).padding(.trailing, 8).padding(.vertical, 8).frame(maxWidth: 380, alignment: .leading)
                .background(Color.ember.opacity(0.28), in: RoundedRectangle(cornerRadius: 12))
            }
        }
    }

    private func open(_ index: Int) {
        memory.query = ""
        searching = false
        memory.choose(index)
    }

    private var matches: some View {
        let found = memory.found
        return VStack(alignment: .leading, spacing: 2) {
            if found.isEmpty { Text("Nothing saved matches that.").foregroundStyle(Color.ink.opacity(0.66)).padding(10) }
            ForEach(found.prefix(7), id: \.self) { index in
                Button { open(index) } label: {
                    HStack(spacing: 10) {
                        MapSymbol(point: memory.map.points[index])
                        VStack(alignment: .leading, spacing: 1) {
                            Text(memory.map.points[index].title).lineLimit(1)
                            Text(memory.map.points[index].note).font(.system(size: 12)).foregroundStyle(Color.ink.opacity(0.6)).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }.padding(.horizontal, 10).frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
            if found.count > 7 { Text("And \(found.count - 7) more").font(.system(size: 12)).foregroundStyle(Color.ink.opacity(0.6)).padding(.horizontal, 10).padding(.bottom, 6) }
        }
        .font(.system(size: 13)).padding(5).frame(width: 340, alignment: .leading)
        .background(Color.dusk.opacity(0.88), in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Color.ink.opacity(0.14)))
    }

    private var legend: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 6) {
                ForEach([MemoryMap.Kind.project, .thread, .decision, .fact, .task, .agent], id: \.self) { kind in
                    let count = memory.map.points.count { $0.kind == kind }
                    if count > 0 {
                        let hidden = memory.off.contains(kind)
                        Button { memory.toggle(kind) } label: {
                            HStack(spacing: 6) {
                                MapSymbol(kind: kind).scaleEffect(0.8)
                                Text("\(count) \(kind.name(count))")
                            }
                        }
                        .buttonStyle(GlassButton()).opacity(hidden ? 0.45 : 1)
                        .help(hidden ? "Show \(kind.name(2))" : "Hide \(kind.name(2))")
                        .accessibilityValue(hidden ? "Hidden" : "Shown")
                    }
                }
            }
            Text(memory.map.hidden > 0 ? "\(memory.map.hidden) older items aren’t shown. Drag to turn, scroll to zoom." : "Drag to turn, scroll to zoom, click anything to open it.")
                .font(.system(size: 12)).foregroundStyle(Color.ink.opacity(0.6))
        }
    }

    private var empty: some View {
        VStack(spacing: 14) {
            Spacer()
            Text("Nothing is saved yet.").font(.system(size: 22, weight: .medium)).tracking(-0.3)
            Text("Add a fact for your agents to share, or start a chat in a project. Each one appears here with the agent it came from.")
                .font(.system(size: 14)).foregroundStyle(Color.ink.opacity(0.72)).multilineTextAlignment(.center).frame(maxWidth: 400)
            Button("Add a fact", action: list).buttonStyle(MainButton())
        }.padding(.bottom, 54)
    }
}

extension MemoryMap.Kind {
    func name(_ count: Int) -> String {
        let one = switch self {
        case .core: "center"
        case .project: "project"
        case .thread: "thread"
        case .decision: "decision"
        case .fact: "fact"
        case .task: "task"
        case .agent: "agent"
        }
        return count == 1 ? one : one + "s"
    }
}

/// The same shapes as on the map, small enough for a legend.
struct MapSymbol: View {
    let kind: MemoryMap.Kind
    var agent: Agent?
    init(kind: MemoryMap.Kind) { self.kind = kind }
    init(point: MemoryMap.Point) {
        kind = point.kind
        agent = point.agent
    }

    var body: some View {
        Group {
            if let agent {
                AgentMark(agent: agent, size: 20)
            } else {
                switch kind {
                case .core, .project:
                    Circle().fill(Color.ember).frame(width: 10, height: 10)
                        .overlay(Ellipse().stroke(Color.ember.opacity(0.9), lineWidth: 1.2).frame(width: 20, height: 7).rotationEffect(.degrees(-18)))
                case .thread: Circle().fill(Color.adaptive(light: (0.80, 0.52, 0.26), dark: (1, 0.88, 0.74))).frame(width: 9, height: 9)
                case .decision: Image(systemName: "diamond.fill").foregroundStyle(Color.adaptive(light: (0.16, 0.50, 0.90), dark: (0.56, 0.80, 1)))
                case .fact: Image(systemName: "sparkle").foregroundStyle(Color.adaptive(light: (0.68, 0.52, 0.22), dark: (1, 0.93, 0.79)))
                case .task: Image(systemName: "circle.dashed").foregroundStyle(Color.ink)
                case .agent: Image(systemName: "person.crop.circle").foregroundStyle(Color.ink.opacity(0.85))
                }
            }
        }.font(.system(size: 13, weight: .semibold)).frame(width: 22, height: 20).accessibilityHidden(true)
    }
}

/// The map in words. Screen readers and full keyboard access find these in place of the picture.
private struct MapWords: View {
    let memory: MapModel
    var body: some View {
        VStack {
            ForEach(memory.spoken, id: \.self) { index in
                let point = memory.map.points[index]
                Button(point.title) { memory.choose(index) }
                    .accessibilityLabel("\(point.kind.name(1)), \(point.title)").accessibilityValue(point.note)
                    .accessibilityAddTraits(index == memory.chosen ? .isSelected : [])
            }
        }
    }
}

/// Names float on the map. Drawing them in one go keeps the scene smooth.
struct MapNames: View {
    let memory: MapModel
    var body: some View {
        Canvas { context, _ in
            context.addFilter(.shadow(color: Color.dusk.opacity(0.9), radius: 4))
            for label in memory.labels {
                let text = Text(label.title).font(.system(size: label.strong ? 13 : 12, weight: label.strong ? .semibold : .regular))
                    .foregroundStyle(Color.ink.opacity((label.strong ? 0.95 : 0.78) * label.light))
                context.draw(text, at: label.at)
            }
        }
        .accessibilityLabel("Map of your memory").accessibilityChildren { MapWords(memory: memory) }
    }
}

private struct MapCard: View {
    let model: WorkspaceModel
    let memory: MapModel
    let point: MemoryMap.Point
    @State private var draft: String?
    @State private var forgetting = false
    @FocusState private var editing: Bool
    @AccessibilityFocusState private var heard: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack(alignment: .top, spacing: 11) {
                if let agent = point.agent { AgentMark(agent: agent, size: 34) } else { MapSymbol(point: point).scaleEffect(1.35).frame(width: 30, height: 30) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(point.kind.name(1).capitalized).font(.system(size: 13)).foregroundStyle(Color.ink.opacity(0.66))
                    if point.kind != .fact && point.kind != .decision {
                        Text(point.title).font(.system(size: 17, weight: .semibold)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    }
                }.accessibilityElement(children: .combine).accessibilityFocused($heard)
                Spacer(minLength: 4)
                Button("Close", systemImage: "xmark") { memory.choose(nil) }.labelStyle(.iconOnly).buttonStyle(GlassButton())
            }
            if draft != nil { editor } else if let text = point.text, text != point.title || point.kind == .fact || point.kind == .decision {
                // Long ones scroll. Nobody should approve words they can't read to the end.
                if text.count > 280 {
                    ScrollView { words(text) }.scrollIndicators(.visible).frame(height: 210)
                } else {
                    words(text)
                }
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(point.note)
                if let at = point.at { Text("Last changed " + Date(timeIntervalSince1970: at / 1000).formatted(.relative(presentation: .named))) }
            }.font(.system(size: 13)).foregroundStyle(Color.ink.opacity(0.66)).fixedSize(horizontal: false, vertical: true)
            ties
            actions
        }
        .padding(15).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.dusk.opacity(0.82), in: RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Color.ink.opacity(0.14)))
        .onAppear { heard = true }
        .confirmationDialog("Remove this fact from shared memory?", isPresented: $forgetting) {
            Button("Forget fact", role: .destructive) { change("forget") }
        } message: {
            Text("Existing chats and previous exports will keep their copies.")
        }
    }

    private func words(_ text: String) -> some View {
        Text(text).font(.system(size: point.kind == .thread ? 13 : 17)).lineSpacing(2)
            .foregroundStyle(Color.ink.opacity(point.kind == .thread ? 0.8 : 1))
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
    }

    private var editor: some View {
        TextField("Fact", text: Binding(get: { draft ?? "" }, set: { draft = $0 }), axis: .vertical)
            .textFieldStyle(.plain).font(.system(size: 15)).lineLimit(2...8).focused($editing).padding(11)
            .background(Color.ink.opacity(0.09), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.ink.opacity(0.22))).onAppear { editing = true }
    }

    /// Everything one step away. Clicking walks there.
    @ViewBuilder private var ties: some View {
        let near = memory.ties
        if !near.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(near.prefix(6), id: \.self) { index in
                    let item = memory.map.points[index]
                    Button { memory.choose(index) } label: {
                        HStack(spacing: 9) {
                            MapSymbol(point: item)
                            Text(item.title).lineLimit(1)
                            Spacer(minLength: 0)
                        }.frame(minHeight: 30).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityLabel("\(item.kind.name(1)), \(item.title)")
                }
                if near.count > 6 { Text("And \(near.count - 6) more").foregroundStyle(Color.ink.opacity(0.6)).padding(.leading, 31).padding(.top, 4) }
            }.font(.system(size: 13))
        }
    }

    @ViewBuilder private var actions: some View {
        HStack(spacing: 8) {
            switch point.kind {
            case .fact:
                if let draft {
                    let words = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                    Button("Save") { change("edit", text: words) }.buttonStyle(GlassButton(on: true))
                        .disabled(words.isEmpty || words.utf16.count > 1000 || words == point.text)
                    Button("Cancel") { self.draft = nil }.buttonStyle(GlassButton())
                } else {
                    if point.waiting == true { Button("Approve") { change("approve") }.buttonStyle(GlassButton(on: true)) }
                    Button("Edit") { draft = point.text }.buttonStyle(GlassButton())
                    Button("Forget…") { forgetting = true }.buttonStyle(GlassButton())
                }
            case .project:
                if let root = point.root {
                    Button("Open project") { model.openProject(ProjectSummary(root: root, count: 0)) }.buttonStyle(GlassButton())
                }
            case .thread:
                if let root = point.root, let id = point.ref, FileManager.default.fileExists(atPath: root) {
                    Button("Open thread") { Task { await model.openShared(id, in: root) } }.buttonStyle(GlassButton())
                }
            case .task:
                if let root = point.root, FileManager.default.fileExists(atPath: root) {
                    Button("See tasks") {
                        model.openProject(ProjectSummary(root: root, count: 0))
                        model.screen = .context
                    }.buttonStyle(GlassButton())
                }
            case .core, .decision, .agent: EmptyView()
            }
        }
        .disabled(memory.working || model.locked || (point.kind != .fact && !model.draft.isEmpty))
    }

    private func change(_ operation: String, text: String? = nil) {
        Task { if await memory.change(point, operation, text: text) { draft = nil } }
    }
}

// MARK: Scene

private struct MapScene: NSViewRepresentable {
    let memory: MapModel
    let still: Bool

    func makeNSView(context: Context) -> MapSurface { MapSurface(memory: memory) }
    func updateNSView(_ view: MapSurface, context: Context) {
        guard let renderer = memory.renderer else { return }
        renderer.still = still
        memory.followNames { [weak view] in view?.bounds.size }
    }
}

/// Drag to walk around, scroll or pinch to come closer, click to choose.
private final class MapSurface: SceneView {
    private let memory: MapModel
    private var dragged = false

    init(memory: MapModel) {
        self.memory = memory
        super.init(renderer: memory.renderer)
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
    }

    private func pick(_ event: NSEvent) -> Int? {
        guard let renderer = memory.renderer, bounds.width > 0, bounds.height > 0 else { return nil }
        let spot = convert(event.locationInWindow, from: nil)
        let at = SIMD2(Float(spot.x / bounds.width), 1 - Float(spot.y / bounds.height))
        return renderer.stage.pick(at, camera: renderer.stage.camera, height: Float(bounds.height))
    }

    override func mouseDown(with event: NSEvent) { dragged = false }
    override func mouseDragged(with event: NSEvent) {
        // A click with a small slip is still a click.
        if !dragged, hypot(event.deltaX, event.deltaY) < 1.5 { return }
        dragged = true
        memory.renderer?.stage.orbit([Float(-event.deltaX) * 0.006, Float(event.deltaY) * 0.004])
    }
    override func mouseUp(with event: NSEvent) {
        if !dragged { memory.choose(pick(event)) }
    }
    override func scrollWheel(with event: NSEvent) {
        let amount = Float(event.scrollingDeltaY) * (event.hasPreciseScrollingDeltas ? 0.004 : 0.05)
        memory.renderer?.stage.zoom(by: exp(-amount))
    }
    override func magnify(with event: NSEvent) { memory.renderer?.stage.zoom(by: exp(-Float(event.magnification) * 1.4)) }
    override func mouseMoved(with event: NSEvent) {
        let hit = pick(event)
        memory.renderer?.stage.hovered = hit
        (hit == nil ? NSCursor.arrow : .pointingHand).set()
    }
    override func mouseExited(with event: NSEvent) {
        memory.renderer?.stage.hovered = nil
        NSCursor.arrow.set()
    }
}
