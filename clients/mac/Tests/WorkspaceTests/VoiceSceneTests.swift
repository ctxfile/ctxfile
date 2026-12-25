import AppKit
import Foundation
import Testing
import simd
@testable import Workspace

/// The icons that ship in the app. Tests run outside its bundle.
private let artwork = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../Resources").standardizedFileURL
private let marks = VoiceMark.all(in: artwork)
/// Measuring the icons takes a while, so every picture is drawn with the same ones.
@MainActor let painter = ScenePainter(marks: marks)

private func settle(_ stage: inout VoiceStage, _ mood: VoiceMood, seconds: Float = 4) {
    for _ in 0..<Int(seconds * 60) { stage.advance(by: 1 / 60, mood: mood) }
}
private func mood(_ phase: VoicePhase, working: [Agent: Agent] = [:]) -> VoiceMood {
    var mood = VoiceMood()
    mood.phase = phase
    mood.figures = Agent.web.map { .init(agent: $0, working: working[$0] != nil, lead: working[$0]) }
    return mood
}

@MainActor private func picture(_ mood: VoiceMood, seconds: Float = 4, day: Float = 0, name: String) throws -> NSBitmapImageRep? {
    // Machines without a GPU, such as some CI runners, skip the drawing checks.
    guard let renderer = VoiceRenderer(painter: painter) else { return nil }
    renderer.day = Daylight(day)
    for frame in 0..<Int(seconds * 60) {
        var now = mood
        let speech = abs(sin(Float(frame) * 0.21) * sin(Float(frame) * 0.043 + 1))
        now.you *= speech
        now.voice *= speech
        renderer.mood = { now }
        _ = renderer.advance(by: 1 / 60, width: 960, height: 670)
    }
    let large = ProcessInfo.processInfo.environment["VOICE_STILLS"]
    let size = large == nil ? (480, 335) : (1680, 1172)
    let bitmap = NSBitmapImageRep(cgImage: try #require(renderer.still(width: size.0, height: size.1)))
    if let large { try bitmap.representation(using: .png, properties: [:])?.write(to: URL(filePath: large).appending(path: name + ".png")) }
    return bitmap
}
private func light(_ bitmap: NSBitmapImageRep, _ x: Double, _ y: Double) -> SIMD3<Double> {
    let color = bitmap.colorAt(x: Int(Double(bitmap.pixelsWide) * x), y: Int(Double(bitmap.pixelsHigh) * y))
    return [Double(color?.redComponent ?? 0), Double(color?.greenComponent ?? 0), Double(color?.blueComponent ?? 0)]
}

@Test @MainActor func voiceSceneDrawsEveryPhaseDifferently() throws {
    var stills: [String: Data] = [:]
    for phase in [VoicePhase.idle, .connecting, .listening, .hearing, .thinking, .speaking] {
        var scene = mood(phase)
        scene.you = phase == .hearing ? 1 : 0
        scene.voice = phase == .speaking ? 1 : 0
        guard let still = try picture(scene, name: phase.rawValue) else { return }
        stills[phase.rawValue] = still.tiffRepresentation
        let corner = light(still, 0.02, 0.02)
        #expect(corner.max() > 0.02, "The background is never solid black")
        #expect(corner.max() < 0.4)
    }
    #expect(Set(stills.values).count == 6)
}

@Test @MainActor func theLightThemeIsBrightAndStillShowsEveryPhase() throws {
    var stills: [String: Data] = [:]
    for phase in [VoicePhase.idle, .connecting, .listening, .hearing, .thinking, .speaking] {
        var scene = mood(phase, working: phase == .thinking ? [.claude: .claude, .chatgpt: .claude] : [:])
        scene.you = phase == .hearing ? 1 : 0
        scene.voice = phase == .speaking ? 1 : 0
        guard let still = try picture(scene, day: 1, name: "day-" + phase.rawValue) else { return }
        stills[phase.rawValue] = still.tiffRepresentation
        for corner in [light(still, 0.02, 0.02), light(still, 0.98, 0.02), light(still, 0.02, 0.98)] { #expect(corner.min() > 0.6, "Dark text has to be readable") }
        // The core is the darkest and most colorful thing in the middle.
        if phase == .listening { #expect(light(still, 0.5, 0.44).z < 0.6) }
    }
    #expect(Set(stills.values).count == 6)
}

@Test func theSceneTurnsFromNightToDayWithoutJumping() {
    var day = Daylight()
    day.goal = 1
    day.advance(by: 1 / 60)
    #expect(day.now > 0 && day.now < 0.3)
    for _ in 0..<120 { day.advance(by: 1 / 60) }
    #expect(day.now == 1)
    day.goal = 0
    // Coming back to a scene, or with less motion, it is simply there.
    day.advance(by: 3)
    #expect(day.now == 0)
    day.goal = 1
    day.advance(by: 1 / 60, still: true)
    #expect(day.now == 1)
}

@Test @MainActor func voiceSceneShowsATeamAtWork() throws {
    let team = mood(.listening, working: [.grok: .grok, .chatgpt: .grok, .claude: .claude])
    guard let working = try picture(team, name: "team"), let resting = try picture(mood(.listening), name: "rest") else { return }
    #expect(working.tiffRepresentation != resting.tiffRepresentation)
}

@Test func aDiscussionShowsWhoIsTalkingToWhom() throws {
    func figures(_ agents: String) throws -> [VoiceMood.Figure] {
        let state = """
            {"phase":"listening","muted":false,"station":"S","provider":{"id":"p","label":"P","model":"m","voice":"v","ready":true,"typed":true},
            "lines":[],"edits":false,"screens":[],"agents":[\(agents)],"jobs":[{"id":"1","kind":"team","lead":"claude","agents":["claude","chatgpt","grok"],
            "task":"T","access":"answer","state":"working","startedAt":0,"discussion":{"status":"","open":true,"stands":[],"turns":[]}}]}
            """
        return VoiceMood(try JSONDecoder().decode(VoiceState.self, from: Data(state.utf8)), levels: .init(), still: false).figures
    }
    func agent(_ id: String, _ more: String = "") -> String { #"{"id":"\#(id)","availability":"ready","job":"1","with":[]\#(more)}"# }
    // One answers the other, one has just had its turn, and one works on its own view.
    let seen = try figures([agent("claude", #","step":"Answering","to":"chatgpt""#), agent("chatgpt"), agent("grok", #","step":"Forming a view""#)].joined(separator: ","))
    #expect(seen.map(\.working) == [true, false, true])
    #expect(seen[0].lead == .chatgpt && seen[2].lead == .grok)
    var mood = VoiceMood()
    mood.figures = seen
    var stage = VoiceStage()
    settle(&stage, mood)
    #expect(stage.beams.count == 2)
}

@Test @MainActor func theCoreCarriesTheLogoInEveryPhase() throws {
    // Places on the mark, measured from its middle: its left and lower edges, its dot, and the empty page above the dot.
    let edge: [SIMD3<Float>] = [[-0.618, 0, 0], [0, -0.882, 0], [-0.029, -0.235, 0]], page: SIMD3<Float> = [-0.2, 0.45, 0]
    for phase in [VoicePhase.listening, .hearing, .thinking, .speaking] {
        guard let renderer = VoiceRenderer(painter: painter) else { return }
        renderer.mood = { mood(phase) }
        for _ in 0..<240 { _ = renderer.advance(by: 1 / 60, width: 960, height: 670) }
        let picture = NSBitmapImageRep(cgImage: try #require(renderer.still(width: 960, height: 670)))
        let camera = VoiceCamera(turn: .zero, time: 4, aspect: 960 / 670)
        func bright(_ spot: SIMD3<Float>) throws -> Double {
            let at = try #require(camera.place(spot * 0.5)).at
            return light(picture, Double(at.x), Double(at.y)).max()
        }
        let empty = try bright(page)
        for spot in edge { #expect(try bright(spot) > empty + 0.1, "\(phase)") }
    }
}

@Test func officialIconsKeepTheirShapeAndColor() throws {
    let all = Dictionary(uniqueKeysWithValues: zip(Agent.web, marks))
    func color(_ mark: VoiceMark) -> SIMD3<Float> {
        let inside = mark.field.filter { $0.w < -0.02 }
        let sum = inside.reduce(SIMD4<Float>.zero, +) / Float(inside.count)
        return [sum.x, sum.y, sum.z]
    }
    for (agent, mark) in all {
        #expect(mark.field.count == VoiceMark.size * VoiceMark.size && mark.points.count == VoiceMark.samples)
        let share = Double(mark.field.count { $0.w < 0 }) / Double(mark.field.count)
        #expect((0.08...0.4).contains(share), "\(agent) covers \(share)")
        #expect(mark.points.allSatisfy { abs($0.x) < 1.05 && abs($0.y) < 1.05 })
        // Fitted: the longest side reaches the edge of the space it is given.
        #expect((mark.points.map { max(abs($0.x), abs($0.y)) }.max() ?? 0) > 0.9)
        #expect(mark.field[0].w > 0.2, "Corners are outside")
    }
    // Claude's terracotta, #D97757, in linear light.
    let claude = try color(#require(all[.claude]))
    #expect(distance(claude, [0.694, 0.184, 0.095]) < 0.04)
    #expect(try color(#require(all[.chatgpt])) == .one && color(#require(all[.grok])) == .one)
    let muse = try color(#require(all[.muse]))
    #expect(muse.z > muse.x * 3)
    // The knot has an opening in the middle. The burst does not.
    let middle = VoiceMark.size / 2 * VoiceMark.size + VoiceMark.size / 2
    #expect(try #require(all[.chatgpt]).field[middle].w > 0 && #require(all[.claude]).field[middle].w < 0)
    // Without the artwork there is still something to draw.
    #expect(VoiceMark(.claude, resources: nil).field[middle].w < 0)
}

@Test func distancesAreExact() {
    var shape = [Bool](repeating: false, count: 100)
    shape[33] = true
    let distance = VoiceMark.distance(to: shape, side: 10)
    #expect(distance[33] == 0 && distance[37] == 4 && distance[0] == Float(18).squareRoot())
}

@Test func teamsLeanTogetherAndBeamsFollowTheWork() throws {
    var stage = VoiceStage()
    settle(&stage, mood(.listening))
    let resting = Dictionary(uniqueKeysWithValues: stage.bodies.map { ($0.agent, $0) })
    #expect(stage.beams.isEmpty)
    #expect(stage.bodies.allSatisfy { $0.presence > 0.95 && $0.working < 0.01 })

    settle(&stage, mood(.thinking, working: [.grok: .grok, .chatgpt: .grok]))
    let busy = Dictionary(uniqueKeysWithValues: stage.bodies.map { ($0.agent, $0) })
    #expect(stage.phase.z > 0.95)
    let grok = try #require(busy[.grok]), chat = try #require(busy[.chatgpt])
    #expect(grok.working > 0.95 && chat.working > 0.95 && (busy[.muse]?.working ?? 1) < 0.01)
    #expect(distance(grok.position, chat.position) < distance(resting[.grok]?.position ?? .zero, resting[.chatgpt]?.position ?? .zero))
    #expect(stage.beams.count == 2)
    #expect(stage.beams.contains { $0.from == .zero && $0.to == grok.position })
    #expect(stage.beams.contains { $0.from == grok.position && $0.to == chat.position })

    stage.advance(by: 1 / 60, mood: mood(.speaking))
    #expect((stage.bodies.first { $0.agent == .grok }?.flash ?? 0) > 0.9)
    settle(&stage, mood(.speaking))
    #expect(stage.beams.isEmpty && stage.bodies.allSatisfy { $0.flash == 0 })
}

@Test func soundMovesTheSceneOnlyWhenThereIsSome() {
    var stage = VoiceStage()
    var talking = mood(.hearing)
    talking.you = 0.9
    settle(&stage, talking, seconds: 1)
    #expect(stage.you > 0.85 && stage.history[0].x > 0.8 && stage.history[90].x < 0.1)
    settle(&stage, mood(.idle))
    #expect(stage.you < 0.01 && stage.history.allSatisfy { $0.max() < 0.01 } && stage.phase.x > 0.99)
    // A phone carries the sound, so its level is imagined from the phase.
    var remote = mood(.speaking)
    remote.measured = false
    settle(&stage, remote, seconds: 1)
    #expect(stage.history.contains { $0.y > 0.3 })
    // Long pauses, such as a hidden window, don't fling anything.
    stage.advance(by: 500, mood: mood(.listening))
    #expect(stage.bodies.allSatisfy { length($0.position) < 5 })
}

@Test func reducedMotionStillShowsWhoIsWorking() {
    var calm = mood(.listening, working: [.claude: .claude])
    calm.still = true
    var stage = VoiceStage()
    settle(&stage, calm)
    #expect(stage.time < 0.6)
    #expect((stage.bodies.first { $0.agent == .claude }?.working ?? 0) > 0.95 && stage.beams.count == 1)
}

@Test func moodReflectsAvailabilityAndMute() throws {
    var state = try #require(Optional(VoiceMood(nil, levels: .init(), still: false)))
    #expect(state.figures.count == 5 && state.figures.allSatisfy { $0.presence < 0.5 } && state.phase == .idle)
    let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../Fixtures/voice-frames.jsonl")
    let line = try String(contentsOf: file, encoding: .utf8).split(separator: "\n")[1]
    guard case .state(let value) = try JSONDecoder().decode(StationFrame.self, from: Data(line.utf8)) else { return }
    state = VoiceMood(value, levels: VoiceLevels(you: 0.5, voice: 0.2), still: true)
    let presence = Dictionary(uniqueKeysWithValues: state.figures.map { ($0.agent, $0.presence) })
    #expect(presence[.chatgpt] == 1 && presence[.grok] == 1 && presence[.claude] == 0.4 && presence[.gemini] == 0.16)
    // Grok is answering ChatGPT, which has had its turn.
    let grok = try #require(state.figures.first { $0.agent == .grok }), chatgpt = try #require(state.figures.first { $0.agent == .chatgpt })
    #expect(grok.working && grok.lead == .chatgpt && !chatgpt.working)
    #expect(state.you == 0.5 && state.voice == 0.2 && state.measured && state.still)
}

@Test func namesStayOnScreenAndUnderTheirAgents() throws {
    let shapes: [Float] = [1.43, 1.51, 1.78, 1.1]
    for aspect in shapes {
        var stage = VoiceStage()
        settle(&stage, mood(.listening))
        for turn in [SIMD2<Float>(0, 0), SIMD2<Float>(0.4, 0.1)] {
            let camera = VoiceCamera(turn: turn, time: 3, aspect: aspect)
            for body in stage.bodies {
                let icon = try #require(camera.place(body.position)), name = try #require(camera.place(body.position - SIMD3<Float>(0, 0.7, 0)))
                #expect(name.at.y > icon.at.y)
                if turn == .zero { #expect((0.04...0.96).contains(icon.at.x) && (0.04...0.75).contains(name.at.y), "\(body.agent) at \(aspect)") }
            }
        }
        #expect(VoiceCamera(turn: .zero, time: 0, aspect: aspect).place([0, 0, 50]) == nil)
    }
}

@Test func draggingTurnsTheSceneAndLettingGoReturnsIt() {
    var stage = VoiceStage()
    stage.drag([5, 5])
    settle(&stage, mood(.listening), seconds: 2)
    #expect(abs(stage.turn.x - 0.9) < 0.01 && abs(stage.turn.y - 0.45) < 0.01)
    stage.release()
    settle(&stage, mood(.listening), seconds: 2)
    #expect(length(stage.turn) < 0.01)
}

// MARK: Phone

/// The phone app draws the same solid icons. It can't measure artwork itself, so each icon ships as one picture:
/// color on the left, distance to the outline on the right as two bytes (red high, green low).
private enum PhoneIcon {
    static let size = VoiceMark.size
    static let folder = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "mobile/assets/marks")

    static func bytes(_ mark: VoiceMark) -> [UInt8] {
        func encoded(_ value: Float) -> UInt8 {
            let light = value <= 0.0031308 ? value * 12.92 : 1.055 * pow(value, 1 / 2.4) - 0.055
            return UInt8((min(max(light, 0), 1) * 255).rounded())
        }
        var bytes = [UInt8](repeating: 255, count: size * 2 * size * 4)
        for y in 0..<size { for x in 0..<size {
            let texel = mark.field[y * size + x]
            let color = (y * size * 2 + x) * 4, distance = color + size * 4
            for channel in 0..<3 { bytes[color + channel] = encoded(texel[channel]) }
            let steps = UInt16((min(max((texel.w + 2) / 4, 0), 1) * 65535).rounded())
            bytes[distance] = UInt8(steps >> 8)
            bytes[distance + 1] = UInt8(steps & 255)
            bytes[distance + 2] = 0
        } }
        return bytes
    }

    static func context(_ bytes: inout [UInt8]) throws -> CGContext {
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        return try #require(CGContext(data: &bytes, width: size * 2, height: size, bitsPerComponent: 8, bytesPerRow: size * 8,
                                      space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    }
}

@Test func phoneIconsMatchTheMac() throws {
    for (agent, mark) in zip(Agent.web, marks) {
        let file = PhoneIcon.folder.appending(path: agent.rawValue + ".png")
        var wanted = PhoneIcon.bytes(mark)
        if ProcessInfo.processInfo.environment["CTXFILE_WRITE_PHONE_ICONS"] != nil {
            let image = try #require(try PhoneIcon.context(&wanted).makeImage())
            let output = try #require(CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil))
            CGImageDestinationAddImage(output, image, nil)
            #expect(CGImageDestinationFinalize(output))
        }
        let source = try #require(CGImageSourceCreateWithURL(file as CFURL, nil), "Missing \(file.lastPathComponent)")
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        var shipped = [UInt8](repeating: 0, count: wanted.count)
        try PhoneIcon.context(&shipped).draw(image, in: CGRect(x: 0, y: 0, width: PhoneIcon.size * 2, height: PhoneIcon.size))
        // Compared as distances, since the low byte alone can wrap around for a tiny change.
        var worst = 0
        for pixel in 0..<(shipped.count / 4) {
            let at = pixel * 4
            if pixel % (PhoneIcon.size * 2) < PhoneIcon.size {
                for channel in 0..<3 { worst = max(worst, abs(Int(shipped[at + channel]) - Int(wanted[at + channel])) * 64) }
            } else {
                let (a, b) = (Int(shipped[at]) << 8 | Int(shipped[at + 1]), Int(wanted[at]) << 8 | Int(wanted[at + 1]))
                worst = max(worst, abs(a - b))
            }
        }
        #expect(worst <= 256, "\(agent.name) differs. Run with CTXFILE_WRITE_PHONE_ICONS=1 to export it again.")
    }
}
