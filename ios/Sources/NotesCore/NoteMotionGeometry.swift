import Foundation

/// A bounded capture in points. Coordinates are viewport-relative, not document offsets.
package struct NoteMotionGeometry: Equatable, Sendable {
    package let width: Double
    package let height: Double
    package let scale: Double
    package let margin: Double
    package let pixelWidth: Int
    package let pixelHeight: Int

    /// Leave space for two drawables, uploads, textures and an initial still. Reduce scale, not coverage.
    package init?(width: Double, height: Double, screenScale: Double, margin: Double = NoteMotionSpec.motionCaptureMarginPt) {
        guard width.isFinite, height.isFinite, screenScale.isFinite,
              width > 0, height > 0, screenScale > 0, margin.isFinite, margin >= 0 else { return nil }
        let padded = height + 2 * margin
        let limit = sqrt(1_500_000 / (width * padded))
        let factor = min(screenScale, limit, 4096 / max(width, padded))
        guard factor > 0, factor.isFinite else { return nil }
        self.width = width
        self.height = padded
        self.margin = margin
        scale = factor
        pixelWidth = max(1, Int(ceil(width * factor)))
        pixelHeight = max(1, Int(ceil(padded * factor)))
    }
}

/// A wave crosses occupied word bounds, not the full width of the paragraph or the editor.
package struct NoteMotionField: Equatable, Sendable {
    package let origin: NoteMotionPoint
    package let minimum: Double
    package let span: Double
    package let crest: Double

    package init?(words: [NoteMotionRect], origin: NoteMotionPoint?, aspect: Double = NoteMotionSpec.siriWaveAspect) {
        guard !words.isEmpty, aspect > 0 else { return nil }
        var left = Double.infinity, top = Double.infinity, right = -Double.infinity
        for word in words {
            left = min(left, word.x)
            right = max(right, word.x + word.width)
            top = min(top, word.y)
        }
        let point = origin ?? NoteMotionPoint(x: (left + right) / 2, y: top - 24)
        var near = Double.infinity, far = 0.0
        for box in words {
            let dx = abs(point.x - (box.x + box.width * 0.5))
            let dy = abs(point.y - (box.y + box.height * 0.5))
            near = min(near, hypot(max(0, dx - box.width * 0.5) / aspect, max(0, dy - box.height * 0.5)))
            far = max(far, hypot((dx + box.width * 0.5) / aspect, dy + box.height * 0.5))
        }
        self.origin = point
        minimum = near
        span = max(1, far - near)
        crest = min(NoteMotionSpec.siriWaveCrestMax, max(NoteMotionSpec.siriWaveCrestMin, NoteMotionSpec.siriWaveCrestPx / span))
    }
}
