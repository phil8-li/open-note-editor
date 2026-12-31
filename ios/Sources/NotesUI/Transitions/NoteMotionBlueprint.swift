#if canImport(UIKit) && canImport(Metal)
import CoreGraphics
import Foundation
import NotesCore

extension MotionScene {
    /// The wire follows the measured span of the words, never the full column.
    mutating func prepareBlueprint(_ source: MotionCapture, _ target: MotionCapture) {
        let top = target.lines.map(\.rect.minY).min() ?? 0
        let bottom = target.lines.map(\.rect.maxY).max() ?? 1
        let pairs = MotionLinePair.match(source, target)
        for pair in pairs where pair.after != nil {
            if lines.count >= 192 { break }
            let a = pair.old, b = pair.new
            let y = NoteMotionMath.clamp01((b.midY-top)/max(1,bottom-top))
            lines.append(MotionStrip(band: SIMD4(Float(a.minX), Float(a.minY), Float(a.width), Float(a.height)),
                                     bounds: SIMD4(Float(b.minX), Float(b.minY), Float(b.width), Float(b.height)),
                                     timing: SIMD4(Float(y), pair.promoted ? 1 : 0, 0, 0)))
        }
    }

    /// A bounded list of clock values only, evaluated on the render queue. All geometry, the
    /// glyph masks and the actual morph remain on the GPU. 192 rows × 16 bytes fits setVertexBytes.
    func blueprintClocks(progress t: Double) -> [SIMD4<Float>] {
        let ease = NoteMotionSpec.blueprintEaseMorph
        return lines.map { line in
            let normY = Double(line.timing.x)
            let state = NoteMotionBlueprint.lineState(at: t, normY: normY, isPromotedHeading: line.timing.y != 0)
            let start = 0.20 + normY * 0.12
            let glide = NoteMotionBlueprint.cubicBezier(t: NoteMotionMath.span(t, start, start + 0.36),
                                                       x1: ease.x1, y1: ease.y1, x2: ease.x2, y2: ease.y2)
            return SIMD4(Float(glide), Float(state.wireOpacity), Float(state.outlineOpacity), 0)
        }
    }
}
#endif
