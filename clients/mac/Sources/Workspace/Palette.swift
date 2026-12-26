import SwiftUI

/// The colors of the voice room and the map. Each has a side for the light theme and one for the dark.
extension Color {
    /// What is behind everything.
    static let dusk = adaptive(light: (0.925, 0.937, 0.957), dark: (0.05, 0.09, 0.18))
    /// Words, symbols and outlines.
    static let ink = adaptive(light: (0.06, 0.10, 0.19), dark: (1, 1, 1))
    /// Your own words, and what an agent is busy with.
    static let frost = adaptive(light: (0.07, 0.29, 0.60), dark: (0.74, 0.88, 1.0))
    /// The core's color, for shapes and fills.
    static let ember = Color(red: 0.96, green: 0.42, blue: 0.17)
    /// A button that is on, dark enough for white words.
    static let filled = Color(red: 0.78, green: 0.251, blue: 0.059)
    /// The core's color for words, which need more contrast on a light page.
    static let emberInk = adaptive(light: (0.70, 0.24, 0.04), dark: (0.98, 0.52, 0.29))
    /// Something needs attention.
    static let warning = adaptive(light: (0.66, 0.24, 0.05), dark: (1, 0.72, 0.55))
    /// Buttons and fields that let the scene through.
    static let glass = Color(nsColor: NSColor(name: nil) { $0.isDark ? .white.withAlphaComponent(0.11) : .white.withAlphaComponent(0.62) })
    static let glassPressed = Color(nsColor: NSColor(name: nil) { $0.isDark ? .white.withAlphaComponent(0.24) : .white.withAlphaComponent(0.95) })

    static func adaptive(light: (Double, Double, Double), dark: (Double, Double, Double)) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let (red, green, blue) = appearance.isDark ? dark : light
            return NSColor(srgbRed: red, green: green, blue: blue, alpha: 1)
        })
    }
}

extension NSAppearance {
    var isDark: Bool { bestMatch(from: [.aqua, .darkAqua]) == .darkAqua }
}
