#if canImport(UIKit) && canImport(Metal)
import CoreGraphics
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
        let half: Int
    }
    var scale: Double = 1
    var height = 0
    var bands: [Band] = []

    /// Run on the render queue. Copy alpha only, never rasterize the text again.
    func plane(_ image: MotionCapture, incoming: Bool) -> MotionPlane {
        let sourceWidth = image.geometry.pixelWidth
        let sourceHeight = image.geometry.pixelHeight
        let sameScale = abs(scale - Double(image.scale)) < 1e-6
        let width = sameScale ? sourceWidth : max(1, Int(ceil(image.geometry.width * scale)))
        let stride = (width + 255) & ~255
        let safeHeight = max(1, height)
        var mask = Data(count: safeHeight * stride)
        image.bytes.withUnsafeBytes { (input: UnsafeRawBufferPointer) in
            mask.withUnsafeMutableBytes { (output: UnsafeMutableRawBufferPointer) in
                guard !input.isEmpty, !output.isEmpty else { return }
                if sameScale {
                    for band in bands {
                        guard let box = incoming ? band.new : band.old else { continue }
                        let first = max(0, Int(floor(box.minY * image.scale)))
                        let last = min(sourceHeight, Int(ceil(box.maxY * image.scale)))
                        guard last > first else { continue }
                        let delta = band.center - Int((box.midY * image.scale).rounded(.toNearestOrEven))
                        for y in first..<last {
                            let outY = y + delta
                            guard outY >= 0, outY < safeHeight else { continue }
                            let dest = outY * stride, src = y * image.stride
                            for x in 0..<width { output[dest + x] = input[src + 4 * x + 3] }
                        }
                    }
                    return
                }
                let ratio = Double(image.scale) / scale
                for band in bands {
                    guard let box = incoming ? band.new : band.old else { continue }
                    let srcFirst = max(0, Int(floor(box.minY * image.scale)))
                    let srcLast = min(sourceHeight, Int(ceil(box.maxY * image.scale)))
                    guard srcLast > srcFirst else { continue }
                    let yStart = max(0, band.center - band.half)
                    let yEnd = min(safeHeight, band.center + band.half)
                    let boxMidPx = Double(box.midY * image.scale)
                    for outY in yStart..<yEnd {
                        let sy = (Double(outY) + 0.5 - Double(band.center)) * ratio + boxMidPx - 0.5
                        if sy < Double(srcFirst) - 0.5 || sy > Double(srcLast - 1) + 0.5 { continue }
                        let y0 = max(srcFirst, min(srcLast - 1, Int(floor(sy))))
                        let y1 = min(srcLast - 1, y0 + 1)
                        let ty = NoteMotionMath.clamp01(sy - Double(y0))
                        let row0 = y0 * image.stride, row1 = y1 * image.stride
                        let dest = outY * stride
                        for outX in 0..<width {
                            let sx = (Double(outX) + 0.5) * ratio - 0.5
                            let x0 = max(0, min(sourceWidth - 1, Int(floor(sx))))
                            let x1 = min(sourceWidth - 1, x0 + 1)
                            let tx = NoteMotionMath.clamp01(sx - Double(x0))
                            let a00 = Double(input[row0 + 4 * x0 + 3])
                            let a10 = Double(input[row0 + 4 * x1 + 3])
                            let a01 = Double(input[row1 + 4 * x0 + 3])
                            let a11 = Double(input[row1 + 4 * x1 + 3])
                            let top = a00 + (a10 - a00) * tx
                            let bottom = a01 + (a11 - a01) * tx
                            output[dest + outX] = UInt8((top + (bottom - top) * ty).rounded())
                        }
                    }
                }
            }
        }
        return MotionPlane(bytes: mask, width: width, height: safeHeight, stride: stride, format: .r8Unorm)
    }
}

extension MotionScene {
    mutating func prepareInk(_ source: MotionCapture, _ target: MotionCapture, field: NoteMotionField, pressure: Double,
                             maxTextureHeight: Int = 8192) {
        let rows = MotionLinePair.match(source, target)
        guard !rows.isEmpty else { return }
        let baseScale = Double(target.scale)
        let clampedLimit = max(64, min(maxTextureHeight, 8192))
        let rawHeight = rows.reduce(0) { $0 + 2 * Int(ceil((Double(max($1.old.height, $1.new.height)) * 0.5 + 5) * baseScale)) }
        let atlasScale: Double
        if rawHeight > clampedLimit {
            let totalPoints = rows.reduce(0.0) { $0 + 2 * (Double(max($1.old.height, $1.new.height)) * 0.5 + 5) }
            let usable = max(1, clampedLimit - rows.count * 2)
            atlasScale = max(0.25, min(baseScale, Double(usable) / max(1, totalPoints)))
        } else {
            atlasScale = baseScale
        }
        let origin = field.origin
        func radius(_ x: Double, _ y: Double) -> Double {
            hypot(NoteMotionSpec.inkRadialScale * (x - origin.x), y - origin.y)
        }
        var low = Double.infinity, high = 0.0
        for row in rows {
            let r = row.new
            low = min(low, radius(min(Double(r.maxX), max(Double(r.minX), origin.x)), Double(r.midY)))
            high = max(high, radius(Double(r.minX), Double(r.midY)), radius(Double(r.maxX), Double(r.midY)))
        }
        frame[1].w = Float(NoteMotionInk.pressureGain(pressure))
        var atlas = MotionAtlas(scale: atlasScale)
        for row in rows {
            let a = row.old, b = row.new
            let half = max(2, Int(ceil((Double(max(a.height, b.height)) * 0.5 + 5) * atlasScale)))
            let center = atlas.height + half
            atlas.bands.append(.init(old: row.before?.rect, new: row.after?.rect, center: center, half: half))
            atlas.height += 2 * half
            let distance = NoteMotionMath.clamp01((radius(Double(b.midX), Double(b.midY)) - low) / max(1, high - low))
            let timing = NoteMotionInk.lineTiming(distance: distance, width: Double(b.width), isHeading: row.promoted,
                                                  isRTL: row.after?.rtl ?? row.before?.rtl ?? false)
            let same = row.before?.text == row.after?.text && abs(a.minX - b.minX) < 0.1 && abs(a.width - b.width) < 0.1
                && abs(a.height - b.height) < 0.1 && !row.promoted
            let amount = row.promoted ? 1 : (same ? NoteMotionSpec.inkParagraph : NoteMotionSpec.inkList)
            let start = row.after == nil ? NoteMotionSpec.inkExitMs : max(timing.startMs, row.before == nil ? NoteMotionSpec.inkNewRowMs : 0)
            let span = row.after == nil ? NoteMotionSpec.inkExitSpanMs : timing.spanMs
            let bullet = row.before?.bullet == nil ? row.after?.bullet : nil
            lines.append(MotionStrip(
                band: SIMD4(Float(a.midY), Float(b.midY), Float(Double(center) / atlasScale), Float(Double(half - 1) / atlasScale)),
                bounds: SIMD4(Float(b.minX), Float(-b.height / 2), Float(b.width), Float(b.height)),
                timing: SIMD4(Float(start), Float(span), Float(amount), Float(timing.leadMs)),
                marker: SIMD4(Float(bullet?.x ?? 0), Float((bullet?.y ?? 0) - b.midY), bullet == nil ? 0 : 1,
                              Float(same ? NoteMotionSpec.inkHoldSameMs : NoteMotionSpec.inkHoldChangedMs))))
        }
        self.atlas = atlas
        frame[4].w = Float(atlasScale)
    }
}
#endif
