#if canImport(UIKit) && canImport(Metal)
import Foundation
import Metal
import NotesCore

/// One row is paired across the two layouts. A visual wrap is a distinct row, even within one block.
struct MotionLinePair: Sendable {
    let before: MotionCapture.Line?
    let after: MotionCapture.Line?
    let old: CGRect
    let new: CGRect
    let promoted: Bool

    private struct Key: Hashable {
        let id: [UInt8]
        let index: Int
        init(_ line: MotionCapture.Line) { id = Array(line.block.utf8); index = line.wrap }
    }

    static func match(_ source: MotionCapture, _ target: MotionCapture) -> [Self] {
        var indexed: [Key: MotionCapture.Line] = [:]
        for line in source.lines { indexed[Key(line)] = line }
        var pairs: [Self] = []
        for line in target.lines {
            let old = indexed.removeValue(forKey: Key(line))
            pairs.append(Self(before: old, after: line, old: old?.rect ?? line.rect, new: line.rect,
                              promoted: line.heading && old?.heading != true))
        }
        for line in source.lines where indexed[Key(line)] != nil {
            pairs.append(Self(before: line, after: nil, old: line.rect, new: line.rect, promoted: false))
        }
        return pairs
    }
}

/// Source and destination use the same atlas offsets and separate private R8 textures.
struct MotionAtlas: Sendable {
    struct Band: Sendable {
        let old: CGRect?
        let new: CGRect?
        let center: Int
    }
    var height = 0
    var bands: [Band] = []

    /// Run on the render queue. Copy alpha only, never rasterize the text again.
    func plane(_ image: MotionCapture, incoming: Bool) -> MotionPlane {
        let width = image.geometry.pixelWidth
        let stride = (width + 255) & ~255
        var mask = Data(count: height * stride)
        image.bytes.withUnsafeBytes { (input: UnsafeRawBufferPointer) in
            mask.withUnsafeMutableBytes { (output: UnsafeMutableRawBufferPointer) in
                for band in bands {
                    guard let box = incoming ? band.new : band.old else { continue }
                    let first = max(0, Int(floor(box.minY * image.scale)))
                    let last = min(image.geometry.pixelHeight, Int(ceil(box.maxY * image.scale)))
                    guard last > first else { continue }
                    let delta = band.center - Int((box.midY * image.scale).rounded(.toNearestOrEven))
                    for y in first..<last {
                        let dest = (y + delta) * stride, src = y * image.stride
                        for x in 0..<width { output[dest + x] = input[src + 4*x + 3] }
                    }
                }
            }
        }
        return MotionPlane(bytes: mask, width: width, height: height, stride: stride, format: .r8Unorm)
    }
}

extension MotionScene {
    mutating func prepareInk(_ source: MotionCapture, _ target: MotionCapture, field: NoteMotionField, pressure: Double) {
        let rows = MotionLinePair.match(source, target)
        let scale = target.scale
        let origin = field.origin
        func radius(_ x: Double, _ y: Double) -> Double {
            hypot(NoteMotionSpec.inkRadialScale * (x - origin.x), y - origin.y)
        }
        var low = Double.infinity, high = 0.0
        for row in rows {
            let r = row.new
            low = min(low, radius(min(r.maxX, max(r.minX, origin.x)), r.midY))
            high = max(high, radius(r.minX, r.midY), radius(r.maxX, r.midY))
        }
        frame[1].w = Float(NoteMotionInk.pressureGain(pressure))
        var atlas = MotionAtlas()
        for row in rows {
            let a = row.old, b = row.new
            let half = Int(ceil((max(a.height, b.height) * 0.5 + 5) * scale))
            let center = atlas.height + half
            atlas.bands.append(.init(old: row.before?.rect, new: row.after?.rect, center: center))
            atlas.height += 2 * half
            let distance = NoteMotionMath.clamp01((radius(b.midX, b.midY) - low) / max(1, high-low))
            let timing = NoteMotionInk.lineTiming(distance: distance, width: b.width, isHeading: row.promoted,
                                                  isRTL: row.after?.rtl ?? row.before?.rtl ?? false)
            let same = row.before?.text == row.after?.text && abs(a.minX-b.minX) < 0.1 && abs(a.width-b.width) < 0.1
                && abs(a.height-b.height) < 0.1 && !row.promoted
            let amount = row.promoted ? 1 : (same ? NoteMotionSpec.inkParagraph : NoteMotionSpec.inkList)
            let start = row.after == nil ? NoteMotionSpec.inkExitMs : max(timing.startMs, row.before == nil ? NoteMotionSpec.inkNewRowMs : 0)
            let span = row.after == nil ? NoteMotionSpec.inkExitSpanMs : timing.spanMs
            let bullet = row.before?.bullet == nil ? row.after?.bullet : nil
            lines.append(MotionStrip(
                band: SIMD4(Float(a.midY), Float(b.midY), Float(Double(center)/scale), Float(Double(half-1)/scale)),
                bounds: SIMD4(Float(b.minX), Float(-b.height/2), Float(b.width), Float(b.height)),
                timing: SIMD4(Float(start), Float(span), Float(amount), Float(timing.leadMs)),
                marker: SIMD4(Float(bullet?.x ?? 0), Float((bullet?.y ?? 0)-b.midY), bullet == nil ? 0 : 1,
                              Float(same ? NoteMotionSpec.inkHoldSameMs : NoteMotionSpec.inkHoldChangedMs))))
        }
        self.atlas = atlas
        frame[4].w = 1
    }
}
#endif
