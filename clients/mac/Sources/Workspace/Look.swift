import AppKit

/// Light, dark, or whatever the Mac uses. Kept on this Mac, because every screen has its own.
enum Look: String, CaseIterable, Codable, Identifiable, Sendable {
    case system, light, dark
    var id: String { rawValue }
    var title: String {
        switch self {
        case .system: "Like my Mac"
        case .light: "Light"
        case .dark: "Dark"
        }
    }

    private static let key = "look"
    static func saved(_ store: UserDefaults = .standard) -> Look { store.string(forKey: key).flatMap(Look.init) ?? .system }
    func save(_ store: UserDefaults = .standard) { store.set(rawValue, forKey: Self.key) }

    /// Changes every window at once, sheets and menus included. Windows fade over, and the scenes turn to day or night.
    @MainActor func wear() {
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            for window in NSApplication.shared.windows where window.isVisible {
                let fade = CATransition()
                fade.type = .fade
                fade.duration = 0.45
                window.contentView?.superview?.layer?.add(fade, forKey: "look")
            }
        }
        NSApplication.shared.appearance = switch self {
        case .system: nil
        case .light: NSAppearance(named: .aqua)
        case .dark: NSAppearance(named: .darkAqua)
        }
    }
}
