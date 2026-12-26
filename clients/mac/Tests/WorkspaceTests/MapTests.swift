import AppKit
import Foundation
import Metal
import Testing
import simd
@testable import Workspace

private let fixture = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../Fixtures/memory-map.json")
private func sample() throws -> MemoryMap { try JSONDecoder().decode(MemoryMap.self, from: Data(contentsOf: fixture)) }
private func settle(_ stage: inout MapStage, seconds: Float = 6, aspect: Float = 1.43, still: Bool = false) {
    for _ in 0..<Int(seconds * 60) { stage.advance(by: 1 / 60, aspect: aspect, still: still) }
}

@MainActor private func picture(_ stage: MapStage, day: Float = 0, name: String) throws -> NSBitmapImageRep? {
    guard let renderer = MapRenderer(painter: painter) else { return nil }
    renderer.day = Daylight(day)
    renderer.stage = stage
    let large = ProcessInfo.processInfo.environment["VOICE_STILLS"]
    let size = large == nil ? (480, 335) : (1680, 1172)
    let bitmap = NSBitmapImageRep(cgImage: try #require(renderer.still(width: size.0, height: size.1)))
    if let large { try bitmap.representation(using: .png, properties: [:])?.write(to: URL(filePath: large).appending(path: "map-\(name).png")) }
    return bitmap
}

private func index(_ title: String, in stage: MapStage) throws -> Int {
    try #require(stage.map.points.firstIndex { $0.title == title })
}
private func shown(_ map: MemoryMap, aspect: Float = 1.43) -> MapStage {
    var stage = MapStage()
    stage.show(map)
    settle(&stage, aspect: aspect)
    return stage
}

@Test @MainActor func theMapDrawsWhatIsChosen() throws {
    var stage = MapStage()
    stage.show(try sample())
    settle(&stage)
    guard let overview = try picture(stage, name: "overview") else { return }
    var stills = [overview.tiffRepresentation]
    for title in ["storefront", "Checkout redesign", "Claude", "Prices are in shillings"] {
        var chosen = stage
        chosen.choose(stage.map.points.firstIndex { $0.title == title })
        settle(&chosen, seconds: 3)
        stills.append(try picture(chosen, name: title)?.tiffRepresentation)
    }
    #expect(Set(stills).count == 5)
}

@Test @MainActor func theMapHasALightTheme() throws {
    var stage = MapStage()
    stage.show(try sample())
    settle(&stage)
    guard let day = try picture(stage, day: 1, name: "day-overview"), let night = try picture(stage, name: "overview") else { return }
    func corner(_ picture: NSBitmapImageRep) -> CGFloat { picture.colorAt(x: 6, y: 6)?.brightnessComponent ?? 0 }
    #expect(corner(day) > 0.8 && corner(night) < 0.4)
    stage.choose(stage.map.points.firstIndex { $0.title == "Checkout redesign" })
    settle(&stage, seconds: 3)
    #expect(try picture(stage, day: 1, name: "day-chosen")?.tiffRepresentation != day.tiffRepresentation)
}

@Test func everythingTravelsFromTheCoreToItsPlace() throws {
    let map = try sample()
    var stage = MapStage()
    stage.show(map)
    #expect(stage.places.allSatisfy { $0 == .zero } && stage.gathered == 0)
    settle(&stage, seconds: 0.7)
    let last = try #require(stage.lights.last)
    #expect(stage.lights[0] > 0.5 && last < 0.1, "The middle comes first")
    settle(&stage)
    for (place, point) in zip(stage.places, map.points) { #expect(distance(place, point.place) < 0.01) }
    #expect(stage.lights.allSatisfy { $0 > 0.95 } && stage.gathered == 1)
    // With reduced motion everything is simply there.
    var calm = MapStage()
    calm.show(map)
    calm.advance(by: 1 / 60, aspect: 1.43, still: true)
    for (place, point) in zip(calm.places, map.points) { #expect(distance(place, point.place) < 0.001) }
    #expect(calm.gathered == 1)
    // A choice is simply in front, without walking there.
    let thread = try index("Checkout redesign", in: calm)
    calm.choose(thread)
    calm.advance(by: 1 / 60, aspect: 1.43, still: true)
    let camera = calm.camera
    #expect(distance(try #require(camera.place(calm.places[thread])).at, [0.5, 0.5]) < 0.03)
    settle(&calm, seconds: 20, still: true)
    #expect(calm.camera.eye == camera.eye, "And nothing drifts afterwards")
}

@Test func theWholeMapFitsInEveryShape() throws {
    let map = try sample()
    for aspect: Float in [0.5, 1.1, 1.43, 1.9] {
        let stage = shown(map, aspect: aspect)
        for (point, place) in zip(map.points, stage.places) {
            let at = try #require(stage.camera.place(place)).at
            #expect((0.01...0.99).contains(at.x) && (0.01...0.99).contains(at.y), "\(point.title) at \(aspect)")
        }
    }
}

@Test func choosingLightsUpWhatBelongsTogether() throws {
    var stage = shown(try sample())
    let thread = try index("Checkout redesign", in: stage)
    stage.choose(thread)
    settle(&stage, seconds: 4)
    for title in ["storefront", "Pay first, sign up after", "Check the totals on a slow phone", "Claude", "ChatGPT"] {
        #expect(stage.lights[try index(title, in: stage)] > 0.95, "\(title)")
    }
    for title in ["field-app", "Offline maps", "Launch is on 3 March"] {
        #expect(stage.lights[try index(title, in: stage)] < 0.2, "\(title)")
    }
    #expect(stage.links.contains { $0.flow > 0.95 } && stage.links.contains { $0.flow < 0.01 })
    // The choice ends up in the middle, and closer than anything that isn't tied to it.
    let at = try #require(stage.camera.place(stage.places[thread])).at
    #expect(distance(at, [0.5, 0.5]) < 0.03)
    #expect(simd_length(stage.camera.eye) > simd_length(stage.places[thread]), "Seen from outside, with the core behind it")

    // A card covers the right side, so the choice moves to the middle of what is left.
    stage.covered = [0.32, 0]
    settle(&stage, seconds: 3)
    let aside = try #require(stage.camera.place(stage.places[thread])).at
    #expect(abs(aside.x - 0.34) < 0.04)

    stage.covered = .zero
    stage.choose(0)
    #expect(stage.chosen == nil, "The middle shows everything")
    settle(&stage, seconds: 3)
    #expect(stage.lights.allSatisfy { $0 > 0.95 } && stage.links.allSatisfy { $0.flow < 0.01 })
    stage.choose(9_999)
    #expect(stage.chosen == nil)
}

@Test func searchingDimsTheRest() throws {
    var stage = shown(try sample())
    let hit = try index("Offline maps", in: stage)
    stage.matches = [hit]
    settle(&stage, seconds: 2)
    let rest = try index("storefront", in: stage)
    #expect(stage.lights[hit] > 0.95 && stage.lights[rest] < 0.15)
}

@Test func whatIsSwitchedOffIsGoneAndComesBack() throws {
    var stage = shown(try sample())
    let threads = Set(stage.map.points.indices.filter { stage.map.points[$0].kind == .thread })
    stage.hidden = threads
    stage.hovered = threads.first
    settle(&stage, seconds: 3)
    #expect(stage.hovered == nil && threads.allSatisfy { stage.lights[$0] < 0.001 && stage.presence($0) < 0.01 })
    #expect(stage.links.filter { threads.contains($0.from) || threads.contains($0.to) }.allSatisfy { $0.light < 0.001 })
    let camera = stage.camera
    for thread in threads {
        let spot = try #require(camera.place(stage.places[thread]))
        #expect(!threads.contains(stage.pick(spot.at, camera: camera, height: 800) ?? -1))
    }
    // Neither a choice that ties to them nor a search shows them.
    stage.choose(try index("storefront", in: stage))
    stage.matches = threads
    settle(&stage, seconds: 2)
    #expect(threads.allSatisfy { stage.lights[$0] < 0.001 })
    #expect(stage.name(camera: stage.camera, size: CGSize(width: 1200, height: 800), elapsed: 1).allSatisfy { !threads.contains($0.id) })
    stage.choose(nil)
    (stage.matches, stage.hidden) = (nil, [])
    settle(&stage, seconds: 3)
    #expect(threads.allSatisfy { stage.lights[$0] > 0.95 && stage.presence($0) == 1 })
}

@Test func turningAndZoomingStayWithinReason() throws {
    var stage = shown(try sample())
    let far = stage.camera.distance
    stage.zoom(by: 0.5)
    settle(&stage, seconds: 2)
    #expect(abs(stage.camera.distance - far / 2) < 0.1)
    for _ in 0..<50 { stage.zoom(by: 0.5) }
    settle(&stage, seconds: 2)
    #expect(stage.camera.distance > 1)
    for _ in 0..<50 { stage.zoom(by: 2) }
    for _ in 0..<50 { stage.orbit([0.3, -1]) }
    settle(&stage, seconds: 2)
    #expect(stage.camera.distance < far * 2 && stage.camera.eye.y > -1, "Never under the water")
    stage.orbit([0, 50])
    settle(&stage, seconds: 2)
    #expect(stage.camera.up.y > 0.1, "Never upside down")
}

@Test func whatIsUnderThePointerIsFound() throws {
    var stage = shown(try sample())
    let camera = stage.camera
    for title in ["Claude", "Gemini", "storefront", "Checkout redesign"] {
        let wanted = try index(title, in: stage)
        let at = try #require(camera.place(stage.places[wanted])).at
        let hit = try #require(stage.pick(at, camera: camera, height: 700))
        let family = stage.family(of: wanted)
        #expect(family.contains(hit), "\(title) found \(stage.map.points[hit].title)")
    }
    #expect(stage.pick([0.02, 0.98], camera: camera, height: 700) == nil)
    // What is lit wins over something dimmed in front of it.
    let claude = try index("Claude", in: stage)
    stage.choose(claude)
    settle(&stage, seconds: 4)
    let now = stage.camera
    let center = try #require(now.place(stage.places[claude])).at
    #expect(stage.pick(center, camera: now, height: 700) == claude)
}

@Test func namesNeverCoverEachOther() throws {
    var stage = shown(try sample())
    let size = CGSize(width: 960, height: 670)
    var names: [MapLabel] = []
    for _ in 0..<60 { names = stage.name(camera: stage.camera, size: size, elapsed: 1 / 60) }
    let titles = Set(names.map(\.title))
    #expect(titles.isSuperset(of: ["storefront", "field-app", "Claude", "Grok"]) && !titles.contains("Every project"))
    let clear = names.filter { $0.light > 0.9 }
    for (place, a) in clear.enumerated() { for b in clear[(place + 1)...] {
        let apart = abs(a.at.y - b.at.y) >= 17.9 || abs(a.at.x - b.at.x) > 30
        #expect(apart, "\(a.title) and \(b.title)")
    } }
    #expect(!titles.contains("Drop the address step"), "Small things are named when they matter")
    stage.choose(try index("Checkout redesign", in: stage))
    settle(&stage, seconds: 3)
    for _ in 0..<60 { names = stage.name(camera: stage.camera, size: size, elapsed: 1 / 60) }
    let decisions = ["Pay first, sign up after", "Drop the address step", "Keep the cart for 30 days"]
    let seen = names.filter { decisions.contains($0.title) && $0.light > 0.5 }
    #expect(seen.count >= 2, "\(names.map { ($0.title, $0.at, $0.light) })")
}

@Test func newMemoryGrowsOutOfWhereItBelongs() throws {
    let map = try sample()
    var stage = shown(map)
    let kept = try index("Checkout redesign", in: stage)
    stage.choose(kept)
    settle(&stage, seconds: 3)
    let fresh = MemoryMap.Point(id: "decision:new", kind: .decision, title: "New", note: "", place: map.points[kept].place + [0.2, 0, 0], size: 0.036)
    // Broken links, such as from a newer engine, are left out instead of crashing.
    let next = MemoryMap(points: [map.points[0]] + [fresh] + map.points[1...], links: [[kept + 1, 1], [0, 999], [3]], reach: map.reach, hidden: 0)
    stage.show(next)
    #expect(stage.chosen == kept + 1, "The choice survives, though its number changed")
    #expect(distance(stage.places[1], map.points[kept].place) < 0.02 && stage.lights[1] == 0)
    #expect(stage.links.count == 1)
    settle(&stage, seconds: 3)
    #expect(distance(stage.places[1], fresh.place) < 0.02 && stage.lights[1] > 0.9)
    stage.show(.empty)
    settle(&stage, seconds: 0.2)
    #expect(stage.chosen == nil && stage.places.isEmpty)
}

@MainActor private func memory(_ replies: @escaping @Sendable (Request) throws -> Reply) -> MapModel {
    MapModel(painter: painter, run: { try replies($0) })
}

/// Without a graphics card there is no picture, but that must be the only reason. Shaders that don't compile are a mistake.
@Test @MainActor func onlyAMacWithoutGraphicsHasNoPicture() {
    #expect((painter == nil) == (MTLCreateSystemDefaultDevice() == nil))
}

@Test @MainActor func theMapScreenSearchesFiltersAndFollowsTies() async throws {
    let map = try sample()
    // The words work the same on a Mac that can't draw the map.
    let screen = MapModel(painter: nil, run: { _ in Reply(map: map) })
    #expect(screen.renderer == nil)
    await screen.load()
    #expect(screen.loaded && screen.map == map && screen.problem == nil)
    screen.query = "phone"
    #expect(screen.found.map { map.points[$0].title }.first == "Battery drain on old phones")
    screen.query = "zebra"
    #expect(screen.found.isEmpty)
    screen.query = ""
    screen.toggle(.fact)
    #expect(screen.off == [.fact])
    screen.toggle(.fact)
    #expect(screen.off.isEmpty)

    screen.choose(map.points.firstIndex { $0.title == "Checkout redesign" })
    #expect(screen.point?.kind == .thread)
    #expect(Set(screen.ties.map { map.points[$0].title }).isSuperset(of: ["storefront", "Claude", "Drop the address step"]))
    screen.choose(nil)
    #expect(screen.point == nil && screen.ties.isEmpty)

    // Going to something of a kind that was switched off shows that kind again.
    screen.toggle(.agent)
    screen.toggle(.fact)
    screen.choose(map.points.firstIndex { $0.title == "Claude" })
    #expect(screen.point?.title == "Claude" && screen.off == [.fact])
}

@Test(.enabled(if: MTLCreateSystemDefaultDevice() != nil, "Needs a graphics card")) @MainActor
func thePictureOfTheMapFollowsTheScreen() async throws {
    let map = try sample()
    let screen = memory { _ in Reply(map: map) }
    #expect(screen.renderer != nil)
    await screen.load()
    #expect(screen.loaded && screen.map == map && screen.problem == nil)
    screen.query = "phone"
    #expect(screen.found.map { map.points[$0].title }.first == "Battery drain on old phones")
    #expect(screen.renderer?.stage.matches == Set(screen.found))
    screen.query = "zebra"
    #expect(screen.found.isEmpty && screen.renderer?.stage.matches == [])
    screen.query = ""
    #expect(screen.renderer?.stage.matches == nil)
    screen.toggle(.fact)
    let facts = map.points.indices.filter { map.points[$0].kind == .fact }
    #expect(screen.renderer?.stage.hidden == Set(facts) && screen.renderer?.stage.matches == nil && screen.off == [.fact])
    screen.query = "phone"
    #expect(screen.renderer?.stage.hidden == Set(facts), "Searching doesn't bring them back")
    screen.query = ""
    screen.toggle(.fact)
    #expect(screen.renderer?.stage.hidden.isEmpty == true)

    screen.choose(map.points.firstIndex { $0.title == "Checkout redesign" })
    #expect(screen.point?.kind == .thread)
    #expect(Set(screen.ties.map { map.points[$0].title }).isSuperset(of: ["storefront", "Claude", "Drop the address step"]))
    screen.choose(nil)
    #expect(screen.point == nil && screen.ties.isEmpty)

    // Going to something of a kind that was switched off shows that kind again.
    screen.toggle(.agent)
    screen.toggle(.fact)
    screen.choose(map.points.firstIndex { $0.title == "Claude" })
    #expect(screen.point?.title == "Claude" && screen.off == [.fact])
    #expect(screen.renderer?.stage.hidden == Set(facts))
}

@Test(arguments: [true, false]) @MainActor func onlyWhatIsOnTheMapCanBeChosen(drawn: Bool) async throws {
    let map = try sample(), last = map.points.count - 1
    let first = MapModel(painter: drawn ? painter : nil, run: { _ in Reply(map: map) })
    await first.load()
    first.choose(last)
    #expect(first.point == map.points[last])

    // The screen opens again. Its map isn't there yet, or can't be read at all.
    let next = MapModel(painter: drawn ? painter : nil, run: { _ in throw WorkspaceFailure.sync })
    #expect(next.renderer?.stage.map.points.isEmpty ?? true, "Nothing to click on from the last time")
    for index in [0, last, -1] {
        next.choose(index)
        #expect(next.chosen == nil && next.point == nil && next.ties.isEmpty)
    }
    await next.load()
    next.choose(last)
    #expect(next.chosen == nil && next.point == nil)

    // The middle is no memory.
    first.choose(map.points.firstIndex { $0.kind == .core })
    #expect(first.chosen == nil && first.point == nil)
    first.choose(map.points.count)
    #expect(first.point == nil)
}

@Test @MainActor func aMapThatWasLeftIsForgotten() async throws {
    let map = try sample(), renderer = MapRenderer(painter: painter)
    var screen: MapModel? = MapModel(renderer: renderer, run: { _ in Reply(map: map) })
    weak let left = screen
    await screen?.load()
    screen?.followNames { CGSize(width: 800, height: 560) }
    if let renderer {
        for _ in 0..<40 { renderer.stage.advance(by: 0.1, aspect: 1.43, still: true) }
        renderer.moved(&renderer.stage, renderer.stage.camera, 0.1)
        #expect(screen?.labels.isEmpty == false)
    }
    screen = nil
    #expect(left == nil, "Not even the renderer keeps it")
}

@Test @MainActor func everythingOnTheMapCanBeReachedWithoutSeeingIt() async throws {
    let map = try sample()
    let screen = memory { _ in Reply(map: map) }
    await screen.load()
    let titles = screen.spoken.map { map.points[$0].title }
    #expect(Set(screen.spoken).count == screen.spoken.count && screen.spoken.count == map.points.count - 1, "Everything but the middle, once")
    // What belongs together is read together.
    let project = try #require(titles.firstIndex(of: "storefront")), thread = try #require(titles.firstIndex(of: "Checkout redesign"))
    let decision = try #require(titles.firstIndex(of: "Drop the address step"))
    #expect(project < thread && thread < decision && decision < titles.count && !titles[thread...decision].contains("field-app"))
    screen.toggle(.fact)
    #expect(screen.spoken.allSatisfy { map.points[$0].kind != .fact })
    screen.toggle(.fact)
    screen.query = "phone"
    #expect(Set(screen.spoken) == Set(screen.found))
    screen.query = ""
}

@Test @MainActor func factsAreChangedFromTheMapOnlyWhenTheyStillExist() async throws {
    let map = try sample()
    let point = try #require(map.points.first { $0.title == "Answer in plain English first" })
    let fact = MemoryFact(id: try #require(point.ref), memoryId: "m", text: point.title, scope: "global", category: "instruction", status: "pending", updatedAt: "2026-12-20T09:00:00.000Z")
    let sent = Sent()
    let screen = memory { request in
        sent.add(request)
        // An edited fact is stored as a new one.
        return request.action == "map" ? Reply(map: map) : Reply(facts: request.operation == "edit" ? [] : [fact])
    }
    await screen.load()
    #expect(await screen.change(point, "approve"))
    let approval = try #require(sent.all.first { $0.operation == "approve" })
    #expect(approval.fact == fact && approval.scope == "global" && approval.root == nil)
    #expect(await screen.change(point, "edit", text: "Answer plainly"))
    #expect(sent.all.contains { $0.operation == "edit" && $0.text == "Answer plainly" })

    // Someone changed it, or it is another fact by now. Nobody has read that one here.
    for changed in [
        MemoryFact(id: fact.id, memoryId: "m", text: "answer in Plain English first", scope: "global", category: "instruction", status: "pending", updatedAt: "2026-12-20T09:00:00.001Z"),
        MemoryFact(id: fact.id, memoryId: "m", text: fact.text, scope: "project", category: "instruction", status: "pending", updatedAt: fact.updatedAt),
        MemoryFact(id: fact.id, memoryId: "m", text: fact.text, scope: "global", category: "instruction", status: "pending", updatedAt: "yesterday"),
    ] {
        let asked = Sent()
        let other = memory { request in
            asked.add(request)
            return request.action == "map" ? Reply(map: map) : Reply(facts: [changed])
        }
        for operation in ["approve", "edit", "forget"] { #expect(await !other.change(point, operation, text: "Answer plainly")) }
        #expect(other.problem == "That change couldn’t be saved. The fact may have changed since. Try again.")
        #expect(asked.all.allSatisfy { ["map", "library"].contains($0.action) && [nil, "list"].contains($0.operation) })
        #expect(asked.all.last?.action == "map", "What it says now is on the map")
    }

    // The helper answers, but the fact still says the same.
    let kept = Sent()
    let unchanged = memory { request in
        kept.add(request)
        return request.action == "map" ? Reply(map: map) : Reply(facts: [fact])
    }
    #expect(await !unchanged.change(point, "edit", text: fact.text.lowercased()))
    // Never "forget it and add it again": the same words are refused once they were forgotten.
    #expect(unchanged.problem == "That wasn’t saved, because only capital letters, spaces or the end are different. Change a word as well.")
    #expect(kept.all.last?.action == "map", "Its time may be new, and the next try needs that")
    // Nothing to change is no mistake.
    #expect(await unchanged.change(point, "edit", text: fact.text))
    #expect(unchanged.problem == nil)

    let gone = memory { $0.action == "map" ? Reply(map: map) : Reply(facts: []) }
    #expect(await !gone.change(point, "forget"))
    #expect(gone.problem?.contains("couldn’t be saved") == true)
    let project = try #require(map.points.first { $0.kind == .project })
    #expect(await !screen.change(project, "forget"), "Only facts can be changed here")
}

@Test @MainActor func anUnreadableMemorySaysSo() async {
    let screen = memory { _ in throw WorkspaceFailure.sync }
    await screen.load()
    #expect(screen.loaded && screen.problem == "Your saved memory couldn’t be read. Try again in a moment.")
}

private final class Sent: @unchecked Sendable {
    private let lock = NSLock()
    private var requests: [Request] = []
    var all: [Request] { lock.withLock { requests } }
    func add(_ request: Request) { lock.withLock { requests.append(request) } }
}
