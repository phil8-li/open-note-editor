import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

/// Pure selection, verification, and sweep timing for highlighting paragraphs promoted to headings.
/// Contains no UIKit imports; `NotesUI` renders the opacity-only glyph mask using these values.
public enum NoteHeadingTransition {
    /// Total sweep duration in seconds.
    public static let duration: Double = 0.56
    /// Normalized half-width of the luminous sweep band across a heading line.
    public static let bandHalfWidth: CGFloat = 0.28

    /// One frame of the horizontal sweep in unit coordinates `[0, 1]`.
    public struct Frame: Equatable, Sendable {
        public let center: CGFloat
        public let opacity: CGFloat

        public init(center: CGFloat, opacity: CGFloat) {
            self.center = center
            self.opacity = opacity
        }
    }

    /// Block IDs in `proposal` that are accepted and turn an existing paragraph into a heading.
    public static func promotedBlockIDs(in proposal: NoteFormatProposal) -> [String] {
        var ids: [String] = []
        var seen = Set<ByteKey>()
        for hunk in proposal.hunks where hunk.decision == .accepted {
            guard !hunk.id.isEmpty, hunk.before.type == "paragraph",
                  let after = hunk.after.first(where: { $0.id != nil }),
                  sameBytes(after.id, hunk.before.id),
                  after.type == "heading",
                  seen.insert(ByteKey(hunk.id)).inserted else { continue }
            ids.append(hunk.id)
        }
        return ids
    }

    /// Block IDs whose changed line moved from `paragraph` in `before` to `heading` in `after`.
    /// Inspects only the differing slice reported by `after.changedLines(from: before)`.
    public static func promotedBlockIDs(from before: NoteEditorProjection, to after: NoteEditorProjection) -> [String] {
        guard let changed = after.changedLines(from: before) else { return [] }
        var beforeParagraphs = Set<ByteKey>()
        for index in changed.old {
            let line = before.lines[index]
            if line.block.type == "paragraph", !line.blockID.isEmpty {
                beforeParagraphs.insert(ByteKey(line.blockID))
            }
        }
        guard !beforeParagraphs.isEmpty else { return [] }
        var ids: [String] = []
        var seen = Set<ByteKey>()
        for index in changed.new {
            let line = after.lines[index]
            guard line.block.type == "heading", !line.blockID.isEmpty else { continue }
            let key = ByteKey(line.blockID)
            if beforeParagraphs.contains(key), seen.insert(key).inserted {
                ids.append(line.blockID)
            }
        }
        return ids
    }

    /// Preserves the order of `candidates`, keeping only unique IDs confirmed in `promoted`.
    public static func filter(_ candidates: [String], confirmedIn promoted: [String]) -> [String] {
        guard !candidates.isEmpty, !promoted.isEmpty else { return [] }
        let allowed = Set(promoted.map(ByteKey.init))
        var seen = Set<ByteKey>()
        return candidates.filter { id in
            guard !id.isEmpty else { return false }
            let key = ByteKey(id)
            return allowed.contains(key) && seen.insert(key).inserted
        }
    }

    /// Evaluates the sweep band at normalized elapsed time `progress` in `[0, 1]`.
    /// Opacity is 0 at both endpoints so the overlay enters and exits without a jump.
    public static func frame(at progress: Double) -> Frame {
        let clamped = progress.isFinite ? min(1, max(0, progress)) : 1
        let t = CGFloat(clamped)
        let eased = 0.5 - 0.5 * cos(.pi * t)
        let center = -bandHalfWidth + (1 + 2 * bandHalfWidth) * eased
        let fadeIn = smoothstep(0, 0.18, t)
        let fadeOut = 1 - smoothstep(0.72, 1, t)
        return Frame(center: center, opacity: fadeIn * fadeOut)
    }

    /// Monotonic `[leading, center, trailing]` gradient stops clamped to `[0, 1]`.
    public static func stops(for frame: Frame) -> [CGFloat] {
        let lo = min(1, max(0, frame.center - bandHalfWidth))
        let mid = min(1, max(lo, frame.center))
        let hi = min(1, max(mid, frame.center + bandHalfWidth))
        return [lo, mid, hi]
    }

    private static func smoothstep(_ edge0: CGFloat, _ edge1: CGFloat, _ x: CGFloat) -> CGFloat {
        let u = min(1, max(0, (x - edge0) / (edge1 - edge0)))
        return u * u * (3 - 2 * u)
    }
}
