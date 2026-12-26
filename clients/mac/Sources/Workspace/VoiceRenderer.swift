import MetalKit
import simd

/// Draws the voice scene. Grain positions are computed on the GPU from the stage's few numbers.
@MainActor final class VoiceRenderer: NSObject, SceneRenderer {
    private struct Beam { var from, to, start, end: SIMD4<Float> }
    private enum Count {
        static let core = 30_000, agent = VoiceMark.samples, beam = 420, dust = 520, crown = 180, beams = 12
    }

    /// The scene should be where it was left.
    static let shared = VoiceRenderer(painter: .shared)

    private let painter: ScenePainter
    private var targets: ScenePainter.Targets?
    private(set) var stage = VoiceStage()
    var day = Daylight()
    private var last: CFTimeInterval?
    var mood: () -> VoiceMood = { VoiceMood() }
    /// Called after each frame with the viewpoint, so labels can follow their agents.
    var moved: (VoiceStage, VoiceCamera) -> Void = { _, _ in }

    init?(painter: ScenePainter?) {
        guard let painter else { return nil }
        self.painter = painter
    }

    func drag(_ amount: SIMD2<Float>) { stage.drag(amount) }
    func release() { stage.release() }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        let now = CACurrentMediaTime()
        let elapsed = Float(now - (last ?? now))
        last = now
        let size = view.drawableSize
        guard size.width > 1, size.height > 1, let drawable = view.currentDrawable, let buffer = painter.commands.makeCommandBuffer()
        else { return }
        let camera = advance(by: elapsed, width: Int(size.width), height: Int(size.height))
        encode(into: drawable.texture, camera: camera, buffer: buffer)
        buffer.present(drawable)
        buffer.commit()
        moved(stage, camera)
    }

    func advance(by elapsed: Float, width: Int, height: Int) -> VoiceCamera {
        let mood = mood()
        stage.advance(by: elapsed, mood: mood)
        day.advance(by: elapsed, still: mood.still)
        return VoiceCamera(turn: stage.turn, time: stage.time, aspect: Float(width) / Float(height))
    }

    /// Renders one still, for tests.
    func still(width: Int, height: Int) -> CGImage? {
        let camera = advance(by: 0, width: width, height: height)
        return painter.still(width: width, height: height) { encode(into: $0, camera: camera, buffer: $1) }
    }

    private func encode(into target: any MTLTexture, camera: VoiceCamera, buffer: any MTLCommandBuffer) {
        var scene = SceneNumbers(camera: camera, time: stage.time, height: target.height, phase: stage.phase,
                                 sound: [stage.you, stage.voice, stage.connecting, 0], day: day.now)
        var bodies = stage.bodies.map { body in
            SceneBody(body.agent, at: body.position, size: 0.49 * (1 + 0.1 * body.working), presence: body.presence,
                      working: body.working, flash: body.flash, spin: body.spin)
        }
        var beams = stage.beams.prefix(Count.beams).map {
            Beam(from: SIMD4($0.from, $0.strength), to: SIMD4($0.to, 0), start: SIMD4($0.start, 0), end: SIMD4($0.end, 0))
        }
        var history = stage.history
        let sceneSize = MemoryLayout<SceneNumbers>.stride, bodySize = MemoryLayout<SceneBody>.stride * bodies.count
        let historySize = MemoryLayout<SIMD2<Float>>.stride * history.count

        targets = painter.paint(into: target, reusing: targets, day: day.now, buffer: buffer) { encoder in
            painter.use("backdrop", encoder)
            encoder.setFragmentBytes(&scene, length: sceneSize, index: 0)
            encoder.setFragmentBytes(&bodies, length: bodySize, index: 1)
            encoder.setFragmentBytes(&history, length: historySize, index: 2)
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)

            encoder.setVertexBytes(&scene, length: sceneSize, index: 0)
            painter.use("mark", encoder)
            encoder.setVertexBytes(&bodies, length: bodySize, index: 1)
            encoder.setFragmentTexture(painter.icons, index: 0)
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: bodies.count)
            painter.use("logo", encoder)
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
            painter.use("dust", encoder)
            encoder.drawPrimitives(type: .point, vertexStart: 0, vertexCount: Count.dust)
            painter.use("crown", encoder)
            encoder.setVertexBytes(&history, length: historySize, index: 1)
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: Count.crown)
            painter.use("core", encoder)
            var count = UInt32(Count.core)
            encoder.setVertexBytes(&count, length: 4, index: 1)
            encoder.drawPrimitives(type: .point, vertexStart: 0, vertexCount: Count.core)
            painter.use("agent", encoder)
            count = UInt32(Count.agent)
            encoder.setVertexBytes(&count, length: 4, index: 1)
            encoder.setVertexBytes(&bodies, length: bodySize, index: 2)
            for index in bodies.indices {
                encoder.setVertexBuffer(painter.points, offset: index * Count.agent * MemoryLayout<SIMD2<Float>>.stride, index: 3)
                encoder.drawPrimitives(type: .point, vertexStart: 0, vertexCount: Count.agent, instanceCount: 1, baseInstance: index)
            }
            if !beams.isEmpty {
                painter.use("beam", encoder)
                encoder.setVertexBytes(&beams, length: MemoryLayout<Beam>.stride * beams.count, index: 1)
                encoder.drawPrimitives(type: .point, vertexStart: 0, vertexCount: Count.beam, instanceCount: beams.count)
            }
        }
    }
}
