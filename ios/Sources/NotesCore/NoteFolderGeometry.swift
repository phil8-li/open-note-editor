import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

/// Folder artwork in display points, with the origin at the top left.
/// Scale the phone drawing as a unit for compact rows, including its perspective.
public struct NoteFolderGeometry: Equatable, Sendable {
    public static let desktop = NoteFolderGeometry(width: 144, height: 112, pocketHeight: 80, pocketRadius: 30,
                                                   sheetWidth: 96, sheetHeight: 76, sheetRadius: 18, perspective: 400)
    public static let phone = NoteFolderGeometry(width: 120, height: 94, pocketHeight: 67, pocketRadius: 26,
                                                 sheetWidth: 80, sheetHeight: 64, sheetRadius: 16, perspective: 334)

    public let width, height: CGFloat
    public let pocketHeight, pocketRadius: CGFloat
    public let sheetWidth, sheetHeight, sheetRadius: CGFloat
    public let perspective: CGFloat

    public var openLipY: CGFloat { lipY(progress: 1) }
    public var finalIncomingCardTopY: CGFloat { (openLipY + height) / 2 }

    /// Rotate around the bottom hinge, then apply perspective around the art center.
    public func project(_ point: CGPoint, progress: CGFloat) -> CGPoint {
        let angle = -33.75 * progress * .pi / 180
        let distance = height - point.y
        let z = -distance * sin(angle)
        let divisor = 1 - z / perspective
        return CGPoint(x: width / 2 + (point.x - width / 2) / divisor,
                       y: height / 2 + (height / 2 - distance * cos(angle)) / divisor)
    }

    public func lipY(progress: CGFloat) -> CGFloat {
        project(CGPoint(x: width / 2, y: height - pocketHeight), progress: progress).y
    }

    /// Position before rotating clockwise around the sheet center.
    public struct Sheet: Equatable, Sendable {
        public let x, y, degrees: CGFloat
    }

    /// Paint back to front. The spring may take progress slightly beyond 0 or 1.
    public func sheets(count: Int, progress: CGFloat) -> [Sheet] {
        guard count > 0 else { return [] }
        let small = self == .phone
        let x: CGFloat = small ? 20 : 24
        func pose(_ left: CGFloat, _ top: CGFloat, _ angle: CGFloat,
                  to endX: CGFloat, _ endY: CGFloat, _ endAngle: CGFloat) -> Sheet {
            Sheet(x: left + progress * (endX - left), y: top + progress * (endY - top),
                  degrees: angle + progress * (endAngle - angle))
        }
        let middle = pose(x, x, -1, to: x + 1, small ? -13 : -16, -1)
        if count == 1 { return [middle] }
        let layers: CGFloat = count == 2 ? 1 : 2
        let shift = layers * (small ? 4 : 5)
        let rearY: CGFloat = (small ? 21 : 24) - layers * 2
        let rear = pose(x + shift, rearY, 1.5, to: small ? 35 : 42, small ? -3 : -4, 13)
        let front = pose(x - shift, x + layers * 2, -1.5, to: small ? 5 : 6, small ? -5 : -6, -10)
        return count == 2 ? [rear, front] : [rear, middle, front]
    }

    /// Decorative ink in sheet coordinates, measured from inside the one-point edge.
    public var writingLines: [CGRect] {
        let x = 1 + 0.14 * (sheetWidth - 2)
        let y = 1 + 0.15 * (sheetHeight - 2)
        let block = 0.72 * (sheetWidth - 2)
        return [CGRect(x: x, y: y, width: 0.55 * block, height: 2),
                CGRect(x: x, y: y + 7, width: block, height: 2),
                CGRect(x: x, y: y + 14, width: 0.76 * block, height: 2)]
    }

    // Share the expensive part of the Lamé-4 corner across all cards and frames.
    private static let quadrant: [CGPoint] = (0...32).map { step in
        let t = CGFloat(step) * .pi / 64
        return CGPoint(x: sqrt(max(0, sin(t))), y: sqrt(max(0, cos(t))))
    }

    /// The first point starts the top edge. Connect the remaining points in order and close the path.
    public static func paperPoints(_ box: CGRect, radius: CGFloat) -> [CGPoint] {
        guard !box.isEmpty else { return [] }
        let r = min(max(0, radius), min(box.width, box.height) / 2)
        let corners: [(CGFloat, CGFloat, CGFloat, CGFloat)] = [
            (box.maxX - r, box.minY + r, r, -r), (box.maxX - r, box.maxY - r, r, r),
            (box.minX + r, box.maxY - r, -r, r), (box.minX + r, box.minY + r, -r, -r),
        ]
        var points = [CGPoint(x: box.minX + r, y: box.minY)]
        points.reserveCapacity(1 + corners.count * quadrant.count)
        for (index, corner) in corners.enumerated() {
            let swap = !index.isMultiple(of: 2)
            for point in quadrant {
                points.append(CGPoint(x: corner.0 + corner.2 * (swap ? point.y : point.x),
                                      y: corner.1 + corner.3 * (swap ? point.x : point.y)))
            }
        }
        return points
    }
}

extension NoteFolderGeometry {
    /// Map elapsed time to eased progress for cubic Bézier (0.22, 1, 0.36, 1).
    public static func flightProgress(_ elapsed: CGFloat) -> CGFloat {
        if elapsed <= 0 { return 0 }
        if elapsed >= 1 { return 1 }
        // The time axis increases strictly. Bisect it, then evaluate the vertical axis.
        var lower: CGFloat = 0
        var upper: CGFloat = 1
        for _ in 0..<30 {
            let t = (lower + upper) / 2
            let x = t * (0.66 + t * (-0.24 + t * 0.58))
            if x < elapsed { lower = t } else { upper = t }
        }
        let s = 1 - (lower + upper) / 2
        return 1 - s * s * s
    }

    /// A single flight. Keep this value between frames; discard it on arrival or cancellation.
    public struct Flight: Sendable {
        public struct Frame: Equatable, Sendable {
            public let rect: CGRect
            public let degrees: CGFloat
            /// Draw above the sheets but behind the pocket once docked.
            public let docked: Bool
        }

        private let source: CGRect
        private var dock: (progress: CGFloat, lipY: CGFloat)?

        public init(source: CGRect) { self.source = source }

        /// Sample the current art frame in the source coordinate space and the live hinge pose.
        /// Pass eased progress, not elapsed time. At 1 the caller can remove the copy immediately.
        public mutating func frame(progress: CGFloat, target: CGRect, geometry: NoteFolderGeometry, hinge: CGFloat) -> Frame {
            guard !source.isEmpty, !target.isEmpty else { return Frame(rect: source, degrees: 0, docked: false) }
            let scale = target.height / geometry.height
            let fit = scale * min(geometry.sheetWidth / source.width, geometry.sheetHeight / source.height)
            let width = source.width * fit
            let height = source.height * fit
            let left = target.midX - width / 2
            let threshold: CGFloat = 0.6
            if progress < threshold {
                let q = max(0, progress) / threshold
                let arc = sin(.pi * q)
                let top = target.minY + geometry.lipY(progress: hinge) * scale - height
                let rect = CGRect(x: source.minX + (left - source.minX) * q,
                                  y: source.minY + (top - source.minY) * q - min(32, 0.24 * target.height) * arc,
                                  width: source.width + (width - source.width) * q,
                                  height: source.height + (height - source.height) * q)
                return Frame(rect: rect, degrees: -3 * arc, docked: false)
            }

            // A fast release can cross the threshold while the hinge is still opening.
            // Record that frame's lip in art coordinates so scrolling never shifts the seam.
            let sample = dock ?? (progress: progress, lipY: geometry.lipY(progress: hinge))
            dock = sample
            let t = progress >= 1 ? 1 : (progress - sample.progress) / (1 - sample.progress)
            let start = sample.lipY * scale - height
            let end = geometry.finalIncomingCardTopY * scale
            let top = target.minY + start + (end - start) * t * t
            return Frame(rect: CGRect(x: left, y: top, width: width, height: height), degrees: 0, docked: true)
        }
    }
}
