import AppKit

let output = URL(fileURLWithPath: CommandLine.arguments[1])
for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = points * scale
        let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
            samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let context = NSGraphicsContext(bitmapImageRep: image)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        context.cgContext.scaleBy(x: CGFloat(pixels)/1024, y: CGFloat(pixels)/1024)
        let tile = NSBezierPath(roundedRect: NSRect(x: 84, y: 84, width: 856, height: 856), xRadius: 194, yRadius: 194)
        NSGradient(starting: NSColor(srgbRed: 1, green: 0.63, blue: 0.25, alpha: 1),
            ending: NSColor(srgbRed: 0.91, green: 0.23, blue: 0.04, alpha: 1))!.draw(in: tile, angle: -80)
        let page = NSBezierPath()
        page.move(to: NSPoint(x: 314, y: 250))
        for (x,y) in [(314,774),(569,774),(716,627),(716,250),(314,250)] {
            page.line(to: NSPoint(x: x, y: y))
        }
        page.close()
        page.move(to: NSPoint(x: 569, y: 774))
        page.line(to: NSPoint(x: 569, y: 627))
        page.line(to: NSPoint(x: 716, y: 627))
        page.lineJoinStyle = .round
        page.lineWidth = 57
        let ink = NSColor(srgbRed: 0.16, green: 0.09, blue: 0.045, alpha: 1)
        ink.setStroke()
        ink.setFill()
        page.stroke()
        NSBezierPath(ovalIn: NSRect(x: 441, y: 358, width: 145, height: 145)).fill()
        NSGraphicsContext.restoreGraphicsState()
        let filename = "icon_\(points)x\(points)" + (scale == 2 ? "@2x.png" : ".png")
        try image.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(filename))
    }
}
