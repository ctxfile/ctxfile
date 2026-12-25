import MetalKit
import MetalPerformanceShaders
import OSLog

/// What every 3D scene shares: compiled shaders, the agents' icons, and the glow that finishes a picture.
@MainActor final class ScenePainter {
    struct Targets { let scene, bright, soft, wide: any MTLTexture }

    /// One for the app's lifetime, because compiling the shaders takes a moment.
    static let shared = ScenePainter()

    let device: any MTLDevice
    let commands: any MTLCommandQueue
    let icons: any MTLTexture
    /// Places on every icon, one icon after the other.
    let points: any MTLBuffer
    private let pipelines: [String: any MTLRenderPipelineState]
    private let output: MTLPixelFormat

    init?(output: MTLPixelFormat = .bgra8Unorm_srgb, marks: [VoiceMark] = VoiceMark.all(in: Bundle.main.resourceURL)) {
        guard let device = MTLCreateSystemDefaultDevice(), let commands = device.makeCommandQueue() else { return nil }
        let places = marks.flatMap(\.points)
        guard let icons = Self.icons(marks, device: device),
            let points = device.makeBuffer(bytes: places, length: MemoryLayout<SIMD2<Float>>.stride * places.count)
        else { return nil }
        self.icons = icons
        self.points = points
        self.device = device
        self.commands = commands
        self.output = output
        do {
            let library = try device.makeLibrary(source: voiceShaders + mapShaders, options: nil)
            func pipeline(_ vertex: String, _ fragment: String, _ format: MTLPixelFormat, blends: Bool = true) throws -> any MTLRenderPipelineState {
                let description = MTLRenderPipelineDescriptor()
                description.vertexFunction = library.makeFunction(name: vertex)
                description.fragmentFunction = library.makeFunction(name: fragment)
                guard let color = description.colorAttachments[0] else { throw WorkspaceFailure.helper }
                color.pixelFormat = format
                color.isBlendingEnabled = blends
                color.sourceRGBBlendFactor = .one
                // By night grains leave no trace in alpha, so they only add light.
                color.destinationRGBBlendFactor = .oneMinusSourceAlpha
                return try device.makeRenderPipelineState(descriptor: description)
            }
            let light = MTLPixelFormat.rgba16Float
            pipelines = [
                "backdrop": try pipeline("cover", "backdrop", light, blends: false),
                "core": try pipeline("core_grain", "grain", light),
                "mark": try pipeline("mark_face", "mark", light),
                "logo": try pipeline("logo_face", "logo", light),
                "agent": try pipeline("agent_grain", "grain", light),
                "beam": try pipeline("beam_grain", "grain", light),
                "dust": try pipeline("dust_grain", "grain", light),
                "crown": try pipeline("crown_stroke", "crown", light),
                "ball": try pipeline("ball_grain", "grain", light),
                "sign": try pipeline("sign_face", "sign", light),
                "link": try pipeline("link_stroke", "crown", light),
                "flow": try pipeline("link_grain", "grain", light),
                "bright": try pipeline("cover", "bright", light, blends: false),
                "grade": try pipeline("cover", "grade", output, blends: false),
            ]
        } catch {
            Logger(subsystem: "dev.ctxfile", category: "scene").error("3D scenes unavailable: \(error)")
            return nil
        }
    }

    func use(_ name: String, _ encoder: any MTLRenderCommandEncoder) {
        if let pipeline = pipelines[name] { encoder.setRenderPipelineState(pipeline) }
    }

    /// Lets a scene draw its light, then adds the glow and the final color.
    func paint(into target: any MTLTexture, reusing old: Targets?, day: Float, buffer: any MTLCommandBuffer,
               _ scene: (any MTLRenderCommandEncoder) -> Void) -> Targets? {
        guard let targets = old.flatMap({ $0.scene.width == target.width && $0.scene.height == target.height ? $0 : nil })
            ?? prepare(target.width, target.height)
        else { return nil }
        var day = day
        pass(into: targets.scene, buffer: buffer, scene)
        pass(into: targets.bright, buffer: buffer) { encoder in
            use("bright", encoder)
            encoder.setFragmentBytes(&day, length: MemoryLayout<Float>.stride, index: 0)
            encoder.setFragmentTexture(targets.scene, index: 0)
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        }
        // Blur in proportion to the picture, so the glow looks the same at every window size.
        let unit = Float(targets.bright.height) / 200
        for (sigma, blurred) in [(1.8 * unit, targets.soft), (9 * unit, targets.wide)] {
            let blur = MPSImageGaussianBlur(device: device, sigma: max(sigma, 0.5))
            blur.edgeMode = .clamp
            blur.encode(commandBuffer: buffer, sourceTexture: targets.bright, destinationTexture: blurred)
        }
        pass(into: target, buffer: buffer) { encoder in
            use("grade", encoder)
            encoder.setFragmentBytes(&day, length: MemoryLayout<Float>.stride, index: 0)
            for (index, texture) in [targets.scene, targets.soft, targets.wide].enumerated() {
                encoder.setFragmentTexture(texture, index: index)
            }
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        }
        return targets
    }

    /// Renders one still, for tests.
    func still(width: Int, height: Int, _ encode: (any MTLTexture, any MTLCommandBuffer) -> Void) -> CGImage? {
        let description = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: output, width: width, height: height, mipmapped: false)
        description.usage = [.renderTarget, .shaderRead]
        description.storageMode = .shared
        guard let texture = device.makeTexture(descriptor: description), let buffer = commands.makeCommandBuffer() else { return nil }
        encode(texture, buffer)
        buffer.commit()
        buffer.waitUntilCompleted()
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        texture.getBytes(&bytes, bytesPerRow: width * 4, from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
        guard let provider = CGDataProvider(data: Data(bytes) as CFData), let space = CGColorSpace(name: CGColorSpace.sRGB)
        else { return nil }
        let info = CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue).union(.byteOrder32Little)
        return CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: space,
                       bitmapInfo: info, provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }

    private static func icons(_ marks: [VoiceMark], device: any MTLDevice) -> (any MTLTexture)? {
        let description = MTLTextureDescriptor()
        description.textureType = .type2DArray
        // Half floats, because full ones can't be filtered on every GPU.
        description.pixelFormat = .rgba16Float
        description.width = VoiceMark.size
        description.height = VoiceMark.size
        description.arrayLength = marks.count
        description.usage = .shaderRead
        description.storageMode = .shared
        let texture = device.makeTexture(descriptor: description)
        for (slice, mark) in marks.enumerated() {
            let texels = mark.field.map { SIMD4<Float16>($0) }
            texels.withUnsafeBytes { bytes in
                guard let start = bytes.baseAddress else { return }
                texture?.replace(region: MTLRegionMake2D(0, 0, VoiceMark.size, VoiceMark.size), mipmapLevel: 0, slice: slice,
                                 withBytes: start, bytesPerRow: VoiceMark.size * 8, bytesPerImage: 0)
            }
        }
        return texture
    }

    private func texture(_ width: Int, _ height: Int) -> (any MTLTexture)? {
        let description = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba16Float, width: max(width, 1), height: max(height, 1), mipmapped: false)
        description.usage = [.renderTarget, .shaderRead, .shaderWrite]
        description.storageMode = .private
        return device.makeTexture(descriptor: description)
    }

    private func prepare(_ width: Int, _ height: Int) -> Targets? {
        guard let scene = texture(width, height), let bright = texture(width / 4, height / 4),
            let soft = texture(width / 4, height / 4), let wide = texture(width / 4, height / 4)
        else { return nil }
        return Targets(scene: scene, bright: bright, soft: soft, wide: wide)
    }

    private func pass(into texture: any MTLTexture, buffer: any MTLCommandBuffer, _ body: (any MTLRenderCommandEncoder) -> Void) {
        let description = MTLRenderPassDescriptor()
        description.colorAttachments[0].texture = texture
        description.colorAttachments[0].loadAction = .clear
        description.colorAttachments[0].storeAction = .store
        guard let encoder = buffer.makeRenderCommandEncoder(descriptor: description) else { return }
        body(encoder)
        encoder.endEncoding()
    }
}

/// The numbers every shader reads first.
struct SceneNumbers {
    var projection: simd_float4x4
    var eye, right, up, forward, phase, sound, look: SIMD4<Float>

    init(camera: VoiceCamera, time: Float, height: Int, phase: SIMD4<Float>, sound: SIMD4<Float>, day: Float) {
        let half = tan(VoiceCamera.field / 2)
        projection = camera.projection
        eye = SIMD4(camera.eye, time)
        right = SIMD4(camera.right, half * camera.aspect)
        up = SIMD4(camera.up, half)
        forward = SIMD4(camera.forward, Float(height) / (2 * half))
        self.phase = phase
        self.sound = sound
        look = [day, 0, 0, 0]
    }
}

/// How much of the light theme a scene shows. It turns from night to day instead of jumping.
struct Daylight {
    var goal: Float = 0
    private(set) var now: Float = 0

    init(_ amount: Float = 0) { (goal, now) = (amount, amount) }
    mutating func advance(by elapsed: Float, still: Bool = false) {
        // A scene that wasn't on screen has nothing to turn from.
        if still || elapsed > 0.5 || abs(goal - now) < 0.002 { now = goal } else { now += (goal - now) * (1 - exp(-elapsed * 7)) }
    }
}

@MainActor protocol SceneRenderer: MTKViewDelegate {
    var day: Daylight { get set }
}

/// An agent's icon as the shaders see it.
struct SceneBody {
    var place, tint, life: SIMD4<Float>

    init(_ agent: Agent, at position: SIMD3<Float>, size: Float, presence: Float, working: Float = 0, flash: Float = 0, spin: Float) {
        place = SIMD4(position, size)
        tint = SIMD4(agent.glow, presence)
        life = [working, flash, spin, Float(Agent.web.firstIndex(of: agent) ?? 0)]
    }
}

/// Draws only while someone can see it.
class SceneView: MTKView {
    private var watching: (any NSObjectProtocol)?
    private let scene: (any SceneRenderer)?

    init(renderer: (any SceneRenderer)?) {
        scene = renderer
        super.init(frame: .zero, device: ScenePainter.shared?.device)
        colorPixelFormat = .bgra8Unorm_srgb
        autoResizeDrawable = false
        preferredFramesPerSecond = 60
        delegate = renderer
    }
    @available(*, unavailable) required init(coder: NSCoder) { fatalError("Not used from a nib") }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        scene?.day.goal = effectiveAppearance.isDark ? 0 : 1
    }

    override func layout() {
        super.layout()
        // Glow hides pixels well, so very large windows draw below full Retina resolution to stay smooth.
        let scale = window?.backingScaleFactor ?? 2
        let pixels = bounds.width * bounds.height * scale * scale
        let fit = scale * min(1, (4_500_000 / max(pixels, 1)).squareRoot())
        drawableSize = CGSize(width: (bounds.width * fit).rounded(), height: (bounds.height * fit).rounded())
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let watching { NotificationCenter.default.removeObserver(watching) }
        watching = nil
        guard let window else {
            isPaused = true
            return
        }
        isPaused = false
        watching = NotificationCenter.default.addObserver(
            forName: NSWindow.didChangeOcclusionStateNotification, object: window, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.isPaused = self?.window?.occlusionState.contains(.visible) != true }
        }
    }

    override var mouseDownCanMoveWindow: Bool { false }
}
