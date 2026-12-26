import MetalKit
import simd

/// Draws the map of memory with the voice scene's light, core and icons.
@MainActor final class MapRenderer: NSObject, SceneRenderer {
    private struct Item { var place, tint, life: SIMD4<Float> }
    private struct Link { var from, to, start, end: SIMD4<Float> }
    private enum Count { static let core = 24_000, project = 2_600, thread = 900, balls = 160_000, dust = 520, line = 48, flow = 34 }
    /// How many bodies light up the haze and the water, as in the voice scene.
    private static let lamps = 5

    static let shared = MapRenderer(painter: .shared)

    var stage = MapStage()
    var still = false
    var day = Daylight()
    /// Called after each frame, so names can follow their points.
    var moved: (inout MapStage, VoiceCamera, Float) -> Void = { _, _, _ in }
    private let painter: ScenePainter
    private var targets: ScenePainter.Targets?
    private var last: CFTimeInterval?

    init?(painter: ScenePainter?) {
        guard let painter else { return nil }
        self.painter = painter
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        let now = CACurrentMediaTime()
        let elapsed = Float(now - (last ?? now))
        last = now
        let size = view.drawableSize
        guard size.width > 1, size.height > 1, let drawable = view.currentDrawable, let buffer = painter.commands.makeCommandBuffer()
        else { return }
        stage.advance(by: elapsed, aspect: Float(size.width / size.height), still: still)
        day.advance(by: elapsed, still: still)
        let camera = stage.camera
        encode(into: drawable.texture, camera: camera, buffer: buffer)
        buffer.present(drawable)
        buffer.commit()
        moved(&stage, camera, elapsed)
    }

    /// Renders one still, for tests.
    func still(width: Int, height: Int) -> CGImage? {
        painter.still(width: width, height: height) { encode(into: $0, camera: stage.camera, buffer: $1) }
    }

    static func tint(_ point: MemoryMap.Point) -> SIMD3<Float> {
        switch point.kind {
        case .core: VoiceStage.ember
        case .project: [1.0, 0.44, 0.12]
        case .thread: [1.0, 0.72, 0.46]
        case .decision: [0.28, 0.62, 1.0]
        case .fact: [1.0, 0.86, 0.58]
        case .task: [0.86, 0.90, 1.0]
        case .agent: point.agent?.glow ?? [0.44, 0.56, 0.72]
        }
    }

    private func encode(into target: any MTLTexture, camera: VoiceCamera, buffer: any MTLCommandBuffer) {
        let points = stage.map.points, places = stage.places, lights = stage.lights
        let core = lights.first ?? 1
        // The core rests here. It is the quiet middle of the map instead of a voice.
        var scene = SceneNumbers(camera: camera, time: stage.time, height: target.height,
                                 phase: [1 - 0.5 * min(core, 1), 0, 0, 0], sound: [0, 0, 1 - stage.gathered, camera.distance], day: day.now)
        func item(_ index: Int, size: Float? = nil, kind: Float? = nil, tint: SIMD3<Float>? = nil, light: Float? = nil) -> Item {
            let point = points[index]
            let number = Float(MemoryMap.Kind.allCases.firstIndex(of: point.kind) ?? 0)
            return Item(place: SIMD4(places[index], size ?? point.size), tint: SIMD4(tint ?? Self.tint(point), light ?? lights[index]),
                        life: [kind ?? number, Float(index), kind == nil && point.waiting == true ? 1 : 0, stage.chosen == index ? 1 : 0])
        }
        let projects = points.indices.filter { points[$0].kind == .project }
        let threads = points.indices.filter { points[$0].kind == .thread || points[$0].kind == .agent && points[$0].agent == nil }
        var signs = points.indices.filter { [.decision, .fact, .task].contains(points[$0].kind) }.map { item($0) }
        if let chosen = stage.chosen {
            // Settles around the choice from a little further out.
            let size = points[chosen].size * (points[chosen].kind == .project ? 2.1 : 1.6) * (1.9 - 0.9 * stage.ring) + 0.02
            signs.append(item(chosen, size: size, kind: 8, tint: [1, 0.9, 0.78], light: stage.ring * 0.75))
        }
        var marks = points.indices.compactMap { index in
            points[index].agent.map {
                SceneBody($0, at: places[index], size: points[index].size * stage.presence(index), presence: 0.62 + 0.38 * min(lights[index], 1),
                          working: 0, flash: 0, spin: stage.time * 0.4 + Float(index))
            }
        }
        // The brightest things nearby also light the haze and the water.
        let near = projects.sorted { lights[$0] > lights[$1] }.prefix(Self.lamps).map { index in
            var body = SceneBody(.custom, at: places[index], size: points[index].size * 1.6, presence: min(lights[index], 1) * 0.9, spin: 0)
            body.tint = SIMD4(Self.tint(points[index]), body.tint.w)
            return body
        }
        var lamps = near + [SceneBody](repeating: SceneBody(.custom, at: [0, -50, 0], size: 0.1, presence: 0, spin: 0), count: Self.lamps - near.count)
        func half(_ index: Int, of length: Float) -> Float { min(points[index].size * 1.12 / max(length, 0.01), 0.45) }
        let links = stage.links.filter { $0.light > 0.004 }.map { link in
            let length = simd_distance(places[link.from], places[link.to])
            return Link(from: SIMD4(places[link.from], link.light), to: SIMD4(places[link.to], link.flow),
                        start: SIMD4(Self.tint(points[link.from]), half(link.from, of: length)),
                        end: SIMD4(Self.tint(points[link.to]), half(link.to, of: length)))
        }
        let flowing = links.filter { $0.to.w > 0.02 }
        var silence = [SIMD2<Float>](repeating: .zero, count: VoiceStage.samples)
        let sceneSize = MemoryLayout<SceneNumbers>.stride

        targets = painter.paint(into: target, reusing: targets, day: day.now, buffer: buffer) { encoder in
            func send<Value: BitwiseCopyable>(_ values: [Value], index: Int) -> Bool {
                let data = values.withUnsafeBytes { bytes in
                    bytes.baseAddress.flatMap { bytes.isEmpty ? nil : painter.device.makeBuffer(bytes: $0, length: bytes.count) }
                }
                guard let data else { return false }
                encoder.setVertexBuffer(data, offset: 0, index: index)
                return true
            }
            painter.use("backdrop", encoder)
            encoder.setFragmentBytes(&scene, length: sceneSize, index: 0)
            encoder.setFragmentBytes(&lamps, length: MemoryLayout<SceneBody>.stride * lamps.count, index: 1)
            encoder.setFragmentBytes(&silence, length: MemoryLayout<SIMD2<Float>>.stride * silence.count, index: 2)
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)

            encoder.setVertexBytes(&scene, length: sceneSize, index: 0)
            painter.use("dust", encoder)
            encoder.drawPrimitives(type: .point, vertexStart: 0, vertexCount: Count.dust)
            if send(links, index: 1) {
                painter.use("link", encoder)
                encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: Count.line, instanceCount: links.count)
            }
            if send(flowing, index: 1) {
                painter.use("flow", encoder)
                encoder.drawPrimitives(type: .point, vertexStart: 0, vertexCount: Count.flow, instanceCount: flowing.count)
            }
            painter.use("logo", encoder)
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
            var count = UInt32(Count.core)
            painter.use("core", encoder)
            encoder.setVertexBytes(&count, length: 4, index: 1)
            encoder.drawPrimitives(type: .point, vertexStart: 0, vertexCount: Count.core)
            painter.use("ball", encoder)
            for (group, grains) in [(projects, Count.project), (threads, Count.thread)] where send(group.map { item($0) }, index: 2) {
                // A large memory has many bodies, which are smaller on screen and need less detail.
                let grains = min(grains, Count.balls / group.count)
                count = UInt32(grains)
                encoder.setVertexBytes(&count, length: 4, index: 1)
                encoder.drawPrimitives(type: .point, vertexStart: 0, vertexCount: grains, instanceCount: group.count)
            }
            if send(signs, index: 2) {
                painter.use("sign", encoder)
                encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: signs.count)
            }
            if !marks.isEmpty {
                // Icons are solid, so they go on last.
                painter.use("mark", encoder)
                let size = MemoryLayout<SceneBody>.stride * marks.count
                encoder.setVertexBytes(&marks, length: size, index: 1)
                encoder.setFragmentBytes(&marks, length: size, index: 1)
                encoder.setFragmentTexture(painter.icons, index: 0)
                encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: marks.count)
            }
        }
    }
}
