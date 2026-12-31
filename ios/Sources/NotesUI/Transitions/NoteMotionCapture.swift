#if canImport(UIKit) && canImport(Metal)
import Metal
import NotesCore
import UIKit

/// The capture contains no editor, storage or layout objects. A background upload only reads its bytes.
struct MotionCapture: Sendable {
    struct Line: Sendable {
        let rect: CGRect
        let words: [NoteMotionRect]
        let block: String
        let wrap: Int
        let heading: Bool
        let rtl: Bool
        let bullet: CGPoint?
        let text: String
    }
    let geometry: NoteMotionGeometry
    let bytes: Data
    let stride: Int
    let lines: [Line]
    let origin: CGPoint
    let scale: CGFloat

    @MainActor static func read(_ view: UITextView, projection: NoteEditorProjection?, range: NSRange? = nil) -> Self? {
        let bounds = view.bounds
        guard let layout = view.textLayoutManager, let content = layout.textContentManager,
              let geometry = NoteMotionGeometry(width: bounds.width, height: bounds.height,
                                               screenScale: view.traitCollection.displayScale),
              let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let inset = view.textContainerInset
        let origin = CGPoint(x: bounds.minX, y: bounds.minY - geometry.margin)
        let container = CGRect(x: origin.x - inset.left, y: origin.y - inset.top,
                               width: geometry.width, height: geometry.height)
        let first = layout.textLayoutFragment(for: CGPoint(x: 0, y: max(0, container.minY)))?.rangeInElement.location
            ?? layout.textViewportLayoutController.viewportRange?.location ?? content.documentRange.location
        // A blit row has to be aligned on every Metal device, including the simulator.
        let stride = (geometry.pixelWidth * 4 + 255) & ~255
        var bytes = Data(count: stride * geometry.pixelHeight)
        var lines: [Line] = []
        var overflow = false
        let ok = bytes.withUnsafeMutableBytes { (buffer: UnsafeMutableRawBufferPointer) -> Bool in
            guard let ctx = CGContext(data: buffer.baseAddress, width: geometry.pixelWidth, height: geometry.pixelHeight,
                                      bitsPerComponent: 8, bytesPerRow: stride, space: colorSpace,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
            else { return false }
            ctx.translateBy(x: 0, y: CGFloat(geometry.pixelHeight))
            ctx.scaleBy(x: geometry.scale, y: -geometry.scale)
            ctx.textMatrix = .identity
            UIGraphicsPushContext(ctx)
            defer { UIGraphicsPopContext() }
            _ = layout.enumerateTextLayoutFragments(from: first, options: [.ensuresLayout]) { fragment in
                let box = fragment.layoutFragmentFrame
                guard box.minY < container.maxY else { return false }
                guard box.intersects(container), let paragraph = fragment.textElement as? NSTextParagraph else { return true }
                let offset = content.offset(from: content.documentRange.location, to: fragment.rangeInElement.location)
                let attr = paragraph.attributedString
                if let range, NSIntersectionRange(range, NSRange(location: offset, length: attr.length)).length == 0 { return true }
                let block = projection.flatMap { value -> NoteEditorLine? in
                    guard !value.lines.isEmpty, offset >= 0, offset <= value.length else { return nil }
                    return value.lines[value.lineIndex(at: offset)]
                }
                let decoration = attr.length == 0 ? nil : attr.attribute(.noteDecoration, at: 0, effectiveRange: nil) as? NoteDecoration
                let point = CGPoint(x: box.minX - container.minX, y: box.minY - container.minY)
                for (index, line) in fragment.textLineFragments.enumerated() {
                    let ink = line.typographicBounds.offsetBy(dx: point.x, dy: point.y)
                    guard ink.maxY > 0, ink.minY < geometry.height, ink.width > 0, ink.height > 0 else { continue }
                    guard lines.count < 192 else { overflow = true; return false }
                    let range = NSIntersectionRange(line.characterRange, NSRange(location: 0, length: attr.length))
                    guard range.length > 0 else { continue }
                    let string = attr.string as NSString
                    var words: [NoteMotionRect] = []
                    // Word boundaries come from Foundation, positions from the already-shaped TextKit line.
                    string.enumerateSubstrings(in: range, options: [.byWords, .substringNotRequired]) { _, word, _, _ in
                        let a = line.locationForCharacter(at: word.location).x
                        let b = line.locationForCharacter(at: NSMaxRange(word)).x
                        guard abs(a - b) > 0 else { return }
                        words.append(.init(x: ink.minX + min(a, b), y: ink.minY, width: abs(a-b), height: ink.height))
                    }
                    let text = string.substring(with: range)
                    if words.isEmpty && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        words.append(.init(x: ink.minX, y: ink.minY, width: ink.width, height: ink.height))
                    }
                    let rtl = decoration?.isRightToLeft ?? (line.locationForCharacter(at: range.location).x > line.locationForCharacter(at: NSMaxRange(range)).x)
                    var bullet: CGPoint?
                    if index == 0, let decoration, case .bullet = decoration.kind {
                        bullet = CGPoint(x: rtl ? ink.maxX + 11 : ink.minX - 11, y: ink.midY)
                    }
                    lines.append(Line(rect: ink, words: words, block: block?.blockID ?? "\(offset)", wrap: index,
                                      heading: block?.block.type == "heading", rtl: rtl, bullet: bullet, text: text))
                }
                // One draw per visible fragment, including checkboxes, links, attachments and decorations.
                fragment.draw(at: point, in: ctx)
                return true
            }
            return true
        }
        guard ok, !overflow, !lines.isEmpty else { return nil }
        return Self(geometry: geometry, bytes: bytes, stride: stride, lines: lines, origin: origin, scale: geometry.scale)
    }

    func image() -> CGImage? {
        guard let provider = CGDataProvider(data: bytes as CFData), let rgb = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        return CGImage(width: geometry.pixelWidth, height: geometry.pixelHeight, bitsPerComponent: 8, bitsPerPixel: 32,
                       bytesPerRow: stride, space: rgb, bitmapInfo: [.byteOrder32Big, CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)],
                       provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }
}
#endif
