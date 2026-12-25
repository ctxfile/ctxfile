import AppKit
import simd

/// A provider's official icon, measured so it can be drawn as a solid object. The outline and colors
/// come straight from the artwork that ships with the app. Nothing about the shape is redrawn.
struct VoiceMark {
    static let size = 256
    /// The field reaches this far from the center. The mark's longest side spans -1 to 1.
    static let reach: Float = 1.3
    static let samples = 2_600
    static func all(in resources: URL?) -> [VoiceMark] { Agent.web.map { VoiceMark($0, resources: resources) } }

    /// Linear color, then the distance to the outline. Negative is inside.
    private(set) var field: [SIMD4<Float>]
    /// Places on the mark, most of them near its outline.
    private(set) var points: [SIMD2<Float>]

    init(_ agent: Agent, resources: URL?) {
        let fine = Self.size * 2
        let art = ProviderLinks.artwork(agent, resources: resources).flatMap { Self.pixels($0, side: fine) }
        self.init(agent: agent, art: art ?? Self.disc(fine), side: fine)
    }

    private init(agent: Agent, art: [SIMD4<Float>], side: Int) {
        // ChatGPT and Grok ship their symbol on a tile. The symbol alone, in white, is how both show it on dark.
        let cover = art.map { pixel -> Float in
            let light = (pixel.x + pixel.y + pixel.z) / 3
            return switch agent {
            case .chatgpt: pixel.w - light
            case .grok: light
            default: pixel.w
            }
        }
        var low = SIMD2<Int>(side, side), high = SIMD2<Int>(0, 0)
        for y in 0..<side { for x in 0..<side where cover[y * side + x] > 0.5 {
            low = [min(low.x, x), min(low.y, y)]
            high = [max(high.x, x), max(high.y, y)]
        } }
        let center = SIMD2<Float>(Float(low.x + high.x), Float(low.y + high.y)) / 2
        let half = Float(max(high.x - low.x, high.y - low.y, 2)) / 2
        let step = 2 * Self.reach / Float(side)

        var inside = [Bool](repeating: false, count: side * side)
        var colors = [SIMD3<Float>](repeating: .one, count: side * side)
        for y in 0..<side { for x in 0..<side {
            // Up is positive here, while image rows run down.
            let spot = SIMD2(Float(x) + 0.5, Float(side - y) - 0.5) * step - Self.reach
            let from = SIMD2(center.x + spot.x * half, center.y - spot.y * half)
            let column = Int(from.x), row = Int(from.y)
            guard from.x >= 0, from.y >= 0, column < side - 1, row < side - 1 else { continue }
            let part = from - SIMD2(Float(column), Float(row)), at = row * side + column
            func blend(_ a: Float, _ b: Float, _ c: Float, _ d: Float) -> Float {
                simd_mix(simd_mix(a, b, part.x), simd_mix(c, d, part.x), part.y)
            }
            inside[y * side + x] = blend(cover[at], cover[at + 1], cover[at + side], cover[at + side + 1]) > 0.5
            let pixel = art[at]
            if agent != .chatgpt, agent != .grok, pixel.w > 0.5 {
                let color = SIMD3(pixel.x, pixel.y, pixel.z) / pixel.w
                colors[y * side + x] = color * color * (color * 0.305 + 0.683) + color * 0.012
            }
        } }
        let outward = Self.distance(to: inside, side: side), inward = Self.distance(to: inside.map { !$0 }, side: side)

        field = []
        field.reserveCapacity(Self.size * Self.size)
        for y in 0..<Self.size { for x in 0..<Self.size {
            var sum = SIMD4<Float>.zero, weight: Float = 0
            // Averaging a small patch hides the pixel steps of the source along the outline.
            for row in max(0, y * 2 - 1)...min(side - 1, y * 2 + 2) { for column in max(0, x * 2 - 1)...min(side - 1, x * 2 + 2) {
                let at = row * side + column
                let distance = (inside[at] ? 0.5 - inward[at] : outward[at] - 0.5) * step
                let share: Float = inside[at] ? 1 : 0.0001
                sum += SIMD4(colors[at] * share, distance)
                weight += share
            } }
            let count = Float((min(side - 1, y * 2 + 2) - max(0, y * 2 - 1) + 1) * (min(side - 1, x * 2 + 2) - max(0, x * 2 - 1) + 1))
            field.append(SIMD4(SIMD3(sum.x, sum.y, sum.z) / weight, sum.w / count))
        } }

        var random = SystemRandomNumberGenerator()
        points = []
        var edge: [SIMD2<Float>] = [], body: [SIMD2<Float>] = []
        for y in 0..<Self.size { for x in 0..<Self.size {
            let distance = field[y * Self.size + x].w
            guard distance < 0 else { continue }
            let spot = (SIMD2(Float(x), Float(Self.size - 1 - y)) + 0.5) * (2 * Self.reach / Float(Self.size)) - Self.reach
            body.append(spot)
            if distance > -0.045 { edge.append(spot) }
        } }
        for index in 0..<Self.samples {
            points.append((index % 4 == 0 ? body : edge).randomElement(using: &random) ?? .zero)
        }
    }

    private static func pixels(_ image: NSImage, side: Int) -> [SIMD4<Float>]? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
            let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4, space: space,
                                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        context.interpolationQuality = .high
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        // A margin, so an icon that fills its file still has an outline on every side.
        let margin = side / 16
        image.draw(in: NSRect(x: margin, y: margin, width: side - margin * 2, height: side - margin * 2))
        NSGraphicsContext.restoreGraphicsState()
        guard let data = context.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        return (0..<side * side).map {
            SIMD4(Float(data[$0 * 4]), Float(data[$0 * 4 + 1]), Float(data[$0 * 4 + 2]), Float(data[$0 * 4 + 3])) / 255
        }
    }

    /// Stands in when an icon is missing from the app.
    private static func disc(_ side: Int) -> [SIMD4<Float>] {
        (0..<side * side).map { at in
            let spot = SIMD2(Float(at % side), Float(at / side)) / Float(side) - 0.5
            return length(spot) < 0.4 ? [0.8, 0.8, 0.8, 1] : .zero
        }
    }

    /// Exact distance in pixels to the nearest `true`, one axis at a time (Felzenszwalb and Huttenlocher).
    static func distance(to shape: [Bool], side: Int) -> [Float] {
        let far: Float = 1e12
        var grid = shape.map { $0 ? Float(0) : far }
        var line = [Float](repeating: 0, count: side), hull = [Int](repeating: 0, count: side)
        var bounds = [Float](repeating: 0, count: side + 1)
        func pass(start: Int, stride: Int) {
            for index in 0..<side { line[index] = grid[start + index * stride] }
            var top = 0
            hull[0] = 0
            bounds[0] = -.infinity
            bounds[1] = .infinity
            for index in 1..<side {
                var cross: Float
                repeat {
                    let other = hull[top]
                    cross = ((line[index] + Float(index * index)) - (line[other] + Float(other * other))) / Float(2 * (index - other))
                    if cross <= bounds[top] { top -= 1 } else { break }
                } while top >= 0
                top += 1
                hull[top] = index
                bounds[top] = cross
                bounds[top + 1] = .infinity
            }
            top = 0
            for index in 0..<side {
                while bounds[top + 1] < Float(index) { top += 1 }
                let gap = Float(index - hull[top])
                grid[start + index * stride] = gap * gap + line[hull[top]]
            }
        }
        for column in 0..<side { pass(start: column, stride: side) }
        for row in 0..<side { pass(start: row * side, stride: 1) }
        return grid.map { $0.squareRoot() }
    }
}
