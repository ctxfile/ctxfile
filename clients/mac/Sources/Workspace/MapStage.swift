import Foundation
import simd

/// Everything ctxfile remembers, already placed by the engine so every screen shows the same map.
struct MemoryMap: Decodable, Equatable, Sendable {
    enum Kind: String, Decodable, CaseIterable, Sendable { case core, project, thread, decision, fact, task, agent }
    struct Point: Decodable, Equatable, Identifiable, Sendable {
        let id: String
        let kind: Kind
        let title: String
        let note: String
        var text: String?
        var agent: Agent?
        var waiting: Bool?
        /// Milliseconds since 1970.
        var at: Double?
        let place: SIMD3<Float>
        let size: Float
        var root: String?
        var ref: Int?
    }
    let points: [Point]
    /// Pairs of places in the list above. Whatever a point belongs to comes first.
    let links: [[Int]]
    let reach: Float
    let hidden: Int
    static let empty = MemoryMap(points: [], links: [], reach: 1, hidden: 0)
}

struct MapLabel: Equatable, Identifiable {
    let id: Int
    let title: String
    let at: CGPoint
    /// Projects, agents and whatever is chosen stand out from the rest.
    let strong: Bool
    let light: Double
}

/// All movement on the map. It holds no drawing code, so it can be tested on its own.
struct MapStage {
    struct Link: Equatable {
        let from: Int, to: Int
        var light: Float = 0
        /// How much is moving along it. Only links to what is chosen carry anything.
        var flow: Float = 0
    }
    private struct View {
        var target: SIMD3<Float> = [0, 0.3, 0]
        var yaw: Float = 0.35
        var pitch: Float = 0.30
        var distance: Float = 9
        var aside = SIMD2<Float>.zero
    }

    private(set) var map = MemoryMap.empty
    private(set) var places: [SIMD3<Float>] = []
    /// How brightly each point shines. 0 is almost gone and 1 is normal.
    private(set) var lights: [Float] = []
    private(set) var links: [Link] = []
    private(set) var time: Float = 0
    private(set) var chosen: Int?
    /// 0 when nothing is chosen, for the ring that settles around a choice.
    private(set) var ring: Float = 0
    var hovered: Int?
    /// When set, only these stay lit.
    var matches: Set<Int>?
    /// Switched off by the person, so neither drawn nor found.
    var hidden: Set<Int> = []
    /// How much of an icon is there: all of it even when it is dimmed, and nothing once it is switched off.
    func presence(_ index: Int) -> Float { min(max(lights[index] / 0.1, 0), 1) }
    /// How much of the view something covers, such as a card. The map moves out of its way.
    var covered = SIMD2<Float>.zero

    private var parents: [[Int]] = []
    private var children: [[Int]] = []
    private var related: Set<Int> = []
    private var labels: [Int: Float] = [:]
    /// Which side of its point each name was last on, so it stays there.
    private var sides: [Int: Int] = [:]
    /// Everything starts inside the core and travels out to its place once.
    private var arrival: Float = 0
    /// 1 once the core has pulled itself together.
    var gathered: Float { let left = 1 - min(arrival * 1.8, 1); return 1 - left * left }
    private var view = View()
    private var wanted = View()
    private var zoom: Float = 1
    private var aspect: Float = 1.5
    private var touched: Float = -100
    private var held: Float = -100
    private var started = false

    // MARK: Content

    mutating func show(_ next: MemoryMap) {
        guard next != map else { return }
        let old = Dictionary(zip(map.points.map(\.id), zip(places, lights)), uniquingKeysWith: { first, _ in first })
        let kept = chosen.map { map.points[$0].id }
        map = next
        let known = next.points.indices
        let pairs = next.links.filter { $0.count == 2 && $0.allSatisfy(known.contains) }
        parents = known.map { _ in [] }
        children = parents
        for pair in pairs {
            children[pair[0]].append(pair[1])
            parents[pair[1]].append(pair[0])
        }
        links = pairs.map { Link(from: $0[0], to: $0[1]) }
        // What is new grows out of whatever it belongs to.
        places = known.map { index in
            old[next.points[index].id]?.0 ?? parents[index].first.flatMap { old[next.points[$0].id]?.0 } ?? .zero
        }
        lights = next.points.map { old[$0.id]?.1 ?? 0 }
        hovered = nil
        matches = nil
        hidden = []
        labels = [:]
        sides = [:]
        chosen = nil
        choose(kept.flatMap { id in next.points.firstIndex { $0.id == id } })
    }

    /// Everything tied to a point: what it belongs to, what hangs from it, and the agents behind it.
    func family(of index: Int) -> Set<Int> {
        guard map.points.indices.contains(index), map.points[index].kind != .core else { return Set(map.points.indices) }
        var found: Set<Int> = [index]
        for next in [parents, children] {
            var open = next[index]
            while let point = open.popLast() { if found.insert(point).inserted { open += next[point] } }
        }
        return found
    }

    // MARK: Viewpoint

    mutating func choose(_ index: Int?) {
        chosen = index.flatMap { map.points.indices.contains($0) && map.points[$0].kind != .core ? $0 : nil }
        related = chosen.map(family) ?? []
        zoom = 1
        if let chosen {
            ring = 0
            // Walks around until the choice is in front, with the middle behind it and a little to the side.
            let place = map.points[chosen].place
            let turn = atan2(place.x, place.z) + 0.42 - wanted.yaw
            wanted.yaw += turn - (turn / (2 * .pi)).rounded() * 2 * .pi
            wanted.pitch = min(max(wanted.pitch, 0.2), 0.42)
        }
        touched = time
    }

    mutating func orbit(_ amount: SIMD2<Float>) {
        wanted.yaw += amount.x
        wanted.pitch = min(max(wanted.pitch + amount.y, 0.05), 1.35)
        touched = time
        held = time
    }

    mutating func zoom(by factor: Float) {
        zoom = min(max(zoom * factor, 0.22), 1.9)
        touched = time
    }

    /// How far away the eye has to be for a ball of this size to fit.
    private func distance(across radius: Float, up height: Float) -> Float {
        let half = VoiceCamera.field / 2, side = atan(tan(half) * aspect * max(1 - covered.x, 0.4))
        return max(radius / sin(side), height / sin(half) / max(1 - covered.y, 0.4))
    }

    /// Where the eye wants to be for what is chosen, before the person turns or zooms.
    private func framing() -> (target: SIMD3<Float>, distance: Float) {
        // A little further than it takes, so the agents at the top stay clear of the title and the search field.
        let overview = max(distance(across: map.reach * 1.06, up: 2.0) * 1.12, 6)
        guard let chosen else { return ([0, 0.3, 0], overview) }
        let point = map.points[chosen], center = point.place
        let held = children[chosen].filter { map.points[$0].kind != .agent }.flatMap { [$0] + children[$0].filter { map.points[$0].kind != .agent } }
        let radius = held.map { simd_length(map.points[$0].place - center) }.max() ?? 0
        switch point.kind {
        case .core: return ([0, 0.3, 0], overview)
        case .agent: return (center * 0.3, overview)
        case .project: return (center, min(overview, max(distance(across: radius * 1.35 + 0.35, up: radius * 1.1 + 0.3), 2.6)))
        case .thread: return (center, max(distance(across: radius * 1.6 + 0.3, up: radius * 1.5 + 0.3), 2.0))
        case .decision, .fact, .task: return (center, 1.9)
        }
    }

    // MARK: Time

    mutating func advance(by elapsed: Float, aspect: Float, still: Bool = false) {
        let step = min(max(elapsed, 0), 0.1)
        self.aspect = aspect
        if !still { time += step }
        func ease<Value: SIMD>(_ value: Value, to target: Value, rate: Float) -> Value where Value.Scalar == Float {
            target + (value - target) * exp(-rate * step)
        }
        func ease(_ value: Float, to target: Float, rate: Float) -> Float { target + (value - target) * exp(-rate * step) }

        guard !map.points.isEmpty else { return }
        arrival = still ? 1 : min(1, arrival + step / 1.9)
        // Turns by itself until someone takes hold of it, and again once they have let it be for a while.
        if !still, chosen == nil, time - touched > 6 { wanted.yaw += step * 0.045 }
        let (target, distance) = framing()
        wanted.target = target
        wanted.distance = distance * zoom
        wanted.aside = covered
        if !started {
            started = true
            view = wanted
            view.distance *= 1.5
        }
        if still {
            view = wanted
        } else {
            view.target = ease(view.target, to: wanted.target, rate: 3.4)
            view.aside = ease(view.aside, to: wanted.aside, rate: 3.4)
            view.distance = ease(view.distance, to: wanted.distance, rate: 3.4)
            // Turning by hand follows the hand closely. Walking to a choice takes its time.
            let grip: Float = time - held < 0.3 ? 12 : 3.4
            view.yaw = ease(view.yaw, to: wanted.yaw, rate: grip)
            view.pitch = ease(view.pitch, to: wanted.pitch, rate: grip)
        }
        ring = ease(ring, to: chosen == nil ? 0 : 1, rate: 5)
        if let hovered, hidden.contains(hovered) { self.hovered = nil }

        for index in map.points.indices {
            let point = map.points[index]
            // The middle lights up first, then projects, then what hangs from them.
            let order: Float = switch point.kind {
            case .core: 0
            case .project: 0.08
            case .thread: 0.2
            case .agent: 0.32
            case .decision, .fact, .task: 0.38
            }
            let progress = min(max((arrival - order) / 0.5, 0), 1)
            let out = progress * progress * (3 - 2 * progress)
            places[index] = still ? point.place : arrival < 1 ? point.place * out : ease(places[index], to: point.place, rate: 3)
            var light: Float = 1
            if hidden.contains(index) { light = 0 }
            else if let matches { light = matches.contains(index) ? 1 : point.kind == .core ? 0.5 : 0.1 }
            else if chosen != nil { light = !related.contains(index) ? 0.13 : point.kind == .core ? 0.42 : 1 }
            if index == hovered { light += 0.35 }
            lights[index] = ease(lights[index], to: light * out, rate: 7)
        }
        for index in links.indices {
            let link = links[index]
            let gone = hidden.contains(link.from) || hidden.contains(link.to)
            let active = !gone && chosen.map { choice in
                (related.contains(link.from) && related.contains(link.to))
                    && (link.from == choice || link.to == choice || map.points[link.to].kind != .agent || map.points[choice].kind != .agent)
            } ?? false
            let quiet: Float = gone ? 0 : matches != nil ? 0.10 : chosen == nil ? 0.34 : 0.05
            let near = min(lights[link.from], lights[link.to], 1)
            links[index].light = ease(link.light, to: active ? 1 : quiet * near, rate: 6)
            links[index].flow = ease(link.flow, to: active && !still ? 1 : 0, rate: 4)
        }
    }

    var camera: VoiceCamera {
        func looking(at target: SIMD3<Float>) -> VoiceCamera {
            VoiceCamera(target: target, yaw: view.yaw + sin(time * 0.13) * 0.03, pitch: view.pitch, distance: view.distance, aspect: aspect)
        }
        guard view.aside != .zero else { return looking(at: view.target) }
        // Sliding the whole view sideways keeps the choice in the middle of the part that isn't covered.
        let straight = looking(at: view.target), half = tan(VoiceCamera.field / 2) * view.distance
        return looking(at: view.target + straight.right * half * aspect * view.aside.x - straight.up * half * view.aside.y)
    }

    // MARK: Finding things on screen

    /// The point at a place in the view, from (0, 0) at the top left to (1, 1).
    func pick(_ at: SIMD2<Float>, camera: VoiceCamera, height: Float) -> Int? {
        let ruler = SIMD2<Float>(height * camera.aspect, height), unit = height / (2 * tan(VoiceCamera.field / 2)) / camera.distance
        var best: (index: Int, score: Float)?
        for index in map.points.indices where lights[index] > 0.05 && !hidden.contains(index) {
            guard let spot = camera.place(places[index]) else { continue }
            let radius = map.points[index].size * unit * spot.scale, off = simd_length((spot.at - at) * ruler)
            // How far outside of it the pointer is. Little things can be missed by a few points.
            let miss = max(off - radius, 0) / 13
            guard miss < 1 else { continue }
            // What the pointer is really on wins, then the one in front. Dimmed points give way.
            let score = miss * 1.5 + 0.2 * off / (radius + 13) - spot.scale * 0.6 - min(lights[index], 1) * 0.8 + (map.points[index].kind == .core ? 1 : 0)
            if score < best?.score ?? .infinity { best = (index, score) }
        }
        return best?.index
    }

    /// Names that fit without covering each other, most important first.
    mutating func name(camera: VoiceCamera, size: CGSize, elapsed: Float) -> [MapLabel] {
        let height = Float(size.height), unit = height / (2 * tan(VoiceCamera.field / 2)) / camera.distance
        struct Candidate { let index: Int; let at: SIMD2<Float>; let radius: Float; let width: Float; let rank: Float; let strong: Bool }
        var candidates: [Candidate] = []
        for index in map.points.indices {
            let point = map.points[index]
            let direct = chosen.map { $0 == index || children[$0].contains(index) || parents[$0].contains(index) } ?? false
            let strong = index == chosen || index == hovered || point.kind == .project || point.kind == .agent
            guard point.kind != .core, lights[index] > 0.4 || index == hovered, let spot = camera.place(places[index]) else { continue }
            let pixels = point.size * unit * spot.scale
            let small = [.decision, .fact, .task].contains(point.kind)
            // Little things are named once they matter: found, chosen, pointed at, or close enough to read.
            guard strong || (small ? direct || matches?.contains(index) == true || pixels > 17 : direct || pixels > 11) else { continue }
            let at = SIMD2(spot.at.x * Float(size.width), spot.at.y * height)
            guard at.x > 0, at.x < Float(size.width), at.y > 0, at.y < height else { continue }
            var rank = spot.scale
            if index == hovered { rank += 100 }
            if index == chosen { rank += 50 }
            if direct { rank += 20 }
            switch point.kind {
            case .agent: rank += 12
            case .project: rank += 10
            case .thread: rank += 4
            case .core, .decision, .fact, .task: break
            }
            // Whatever is showing keeps its place, so names don't flicker as the map turns.
            rank += (labels[index] ?? 0) * 3
            candidates.append(Candidate(index: index, at: at, radius: pixels * (point.kind == .agent ? 1.25 : 1.15) + 11,
                                        width: Float(min(point.title.count, 32)) * (strong ? 7.4 : 6.4) + 14, rank: rank, strong: strong))
        }
        // Below its point, then above it, then to either side.
        func center(_ item: Candidate, side: Int) -> SIMD2<Float> {
            let across = item.radius - 6 + item.width / 2
            return item.at + [[0, item.radius], [0, -item.radius], [across, 0], [-across, 0]][side]
        }
        var taken: [(low: SIMD2<Float>, high: SIMD2<Float>)] = [], winners: Set<Int> = []
        for item in candidates.sorted(by: { $0.rank > $1.rank }) where winners.count < 34 {
            let half = SIMD2<Float>(item.width / 2, 9), usual = sides[item.index] ?? 0
            for side in [usual] + (0..<4).filter({ $0 != usual }) {
                let low = center(item, side: side) - half, high = low + half * 2
                guard !taken.contains(where: { $0.low.x < high.x && $0.high.x > low.x && $0.low.y < high.y && $0.high.y > low.y }) else { continue }
                // A name that is showing fades out before it comes back somewhere else.
                if side != usual, labels[item.index] ?? 0 > 0.05 { break }
                sides[item.index] = side
                taken.append((low, high))
                winners.insert(item.index)
                break
            }
        }
        let step = 1 - exp(-9 * min(max(elapsed, 0), 0.1))
        return candidates.compactMap { item in
            let light = (labels[item.index] ?? 0) + ((winners.contains(item.index) ? 1 : 0) - (labels[item.index] ?? 0)) * step
            labels[item.index] = light < 0.02 ? nil : light
            guard light >= 0.02 else { return nil }
            let title = map.points[item.index].title, at = center(item, side: sides[item.index] ?? 0)
            return MapLabel(id: item.index, title: title.count > 34 ? title.prefix(32).trimmingCharacters(in: .whitespaces) + "…" : title,
                            at: CGPoint(x: Double(at.x), y: Double(at.y)), strong: item.strong,
                            light: Double(light * min(lights[item.index], 1)))
        }
    }
}
