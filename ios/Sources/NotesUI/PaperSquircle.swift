#if canImport(UIKit)
import SwiftUI

/// Paper with fourth-power Lamé corners, including when inset for a stroke or shadow.
public struct PaperSquircle: InsettableShape {
    public var radius: CGFloat
    private var inset: CGFloat = 0

    public init(radius: CGFloat) { self.radius = radius }

    public func inset(by amount: CGFloat) -> PaperSquircle {
        var shape = self
        shape.inset += amount
        return shape
    }

    public func path(in rect: CGRect) -> Path {
        paperPath(rect.insetBy(dx: inset, dy: inset), radius: max(0, radius - inset))
    }
}

func paperPath(_ box: CGRect, radius: CGFloat) -> Path {
    var path = Path()
    path.addLines(NoteFolderGeometry.paperPoints(box, radius: radius))
    path.closeSubpath()
    return path
}

/// Resolve custom theme colors first. Only the unchanged system defaults use the paper palette.
struct PaperMaterial {
    let fill: Color
    let foreground: Color
    let edge: Color
    let rim: Color
    let ink: Color
    let dark: Bool
    let castsShadows: Bool

    init(theme: NotesTheme, scheme: ColorScheme, contrast: ColorSchemeContrast) {
        let defaults = NotesTheme()
        dark = scheme == .dark
        castsShadows = contrast != .increased
        if theme.canvas != defaults.canvas { fill = theme.canvas }
        else if theme.card != defaults.card { fill = theme.card }
        else { fill = dark ? Color(white: 20 / 255) : .white }
        if theme.primaryText != defaults.primaryText { foreground = theme.primaryText }
        else { foreground = dark ? Color(white: 0.980256) : Color(red: 12 / 255, green: 16 / 255, blue: 20 / 255) }
        if !castsShadows { edge = foreground }
        else if theme.separator != defaults.separator { edge = theme.separator }
        else { edge = dark ? .white.opacity(0.1) : Color(red: 233 / 255, green: 237 / 255, blue: 240 / 255) }
        if theme.accent != defaults.accent { rim = theme.accent }
        else {
            rim = dark ? Color(red: 0.399270, green: 0.463523, blue: 0.965136)
                       : Color(red: 56 / 255, green: 73 / 255, blue: 218 / 255)
        }
        ink = dark ? .black : Color(red: 0.083001, green: 0.105188, blue: 0.141189)
    }
}

/// Paint the two casters independently, behind the opaque paper. Blur sigma is half the CSS blur.
struct PaperElevation<Paper: InsettableShape>: View {
    let shape: Paper
    let material: PaperMaterial
    var scale: CGFloat = 1

    var body: some View {
        if material.castsShadows {
            let dark = material.dark
            ZStack {
                shape.inset(by: (dark ? 4 : 3) * scale)
                    .fill(material.ink.opacity(dark ? 0.55 : 0.10))
                    .blur(radius: (dark ? 10 : 8) * scale)
                    .offset(y: (dark ? 8 : 6) * scale)
                shape.fill(material.ink.opacity(dark ? 0.35 : 0.06))
                    .blur(radius: (dark ? 1 : 0.5) * scale)
                    .offset(y: scale)
            }
        }
    }
}
#endif
