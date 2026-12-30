#if canImport(UIKit)
import QuartzCore
import UIKit

/// Opacity-only sweep masked strictly to visible heading line glyphs rendered via TextKit 2.
/// Never takes a view snapshot, never modifies `textStorage` or layout, and keeps live text visible.
@MainActor final class NoteHeadingGlyphOverlay: UIView {
    private let accent: UIColor
    private let isRightToLeft: Bool
    private var gradients: [CAGradientLayer] = []
    private var displayLink: CADisplayLink?
    private var startTimestamp: CFTimeInterval?
    private var isStopped = false

    let animatedBlockIDs: [String]
    private(set) var maskImages: [CGImage] = []
    var onFinished: (@MainActor () -> Void)?
    var lineLayerCount: Int { gradients.count }

    private init(frame: CGRect, accent: UIColor, isRightToLeft: Bool, blockIDs: [String]) {
        self.accent = accent
        self.isRightToLeft = isRightToLeft
        self.animatedBlockIDs = blockIDs
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        accessibilityElementsHidden = true
        accessibilityIdentifier = "notes.editor.headingTransition"
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    /// Builds and starts an overlay for the subset of `blockIDs` currently visible in `textView`'s TextKit 2 viewport.
    /// Returns `nil` if no visible heading glyphs are laid out (for example, all promoted blocks are offscreen).
    static func start(in textView: UITextView, projection: NoteEditorProjection, blockIDs: [String], accent: UIColor,
                      onFinished: (@MainActor () -> Void)? = nil) -> NoteHeadingGlyphOverlay? {
        guard !blockIDs.isEmpty,
              let layout = textView.textLayoutManager,
              let content = layout.textContentManager,
              textView.bounds.width > 0, textView.bounds.height > 0 else { return nil }

        let wanted = Set(blockIDs.map { Array($0.utf8) })
        let viewport = layout.textViewportLayoutController.viewportRange
        let inset = textView.textContainerInset
        let visibleContainer = CGRect(
            x: textView.bounds.minX - inset.left,
            y: textView.bounds.minY - inset.top,
            width: textView.bounds.width,
            height: textView.bounds.height
        )
        let format = UIGraphicsImageRendererFormat(for: textView.traitCollection)
        format.opaque = false
        format.scale = max(1, textView.traitCollection.displayScale)
        let resolvedAccent = accent.resolvedColor(with: textView.traitCollection)
        let isRTL = textView.effectiveUserInterfaceLayoutDirection == .rightToLeft

        var builtLayers: [CAGradientLayer] = []
        var builtMasks: [CGImage] = []
        var animatedIDs: [String] = []
        var seen = Set<[UInt8]>()

        for (index, line) in projection.lines.enumerated() {
            guard line.block.type == "heading", line.length > 0, !line.blockID.isEmpty else { continue }
            let key = Array(line.blockID.utf8)
            guard wanted.contains(key), seen.insert(key).inserted else { continue }

            let startOffset = projection.start(of: index)
            guard let startLocation = content.location(content.documentRange.location, offsetBy: startOffset),
                  let endLocation = content.location(startLocation, offsetBy: line.length),
                  let lineRange = NSTextRange(location: startLocation, end: endLocation) else { continue }
            if let viewport, !lineRange.intersects(viewport) { continue }

            var lineAdded = false
            _ = layout.enumerateTextLayoutFragments(from: startLocation, options: [.ensuresLayout]) { fragment in
                if fragment.rangeInElement.location.compare(endLocation) != .orderedAscending { return false }
                let fragmentFrame = fragment.layoutFragmentFrame
                guard fragmentFrame.intersects(visibleContainer) else { return true }
                for textLine in fragment.textLineFragments {
                    let bounds = textLine.typographicBounds
                    let size = CGSize(width: ceil(bounds.width), height: ceil(bounds.height))
                    guard size.width > 0, size.height > 0 else { continue }
                    let rectInContainer = CGRect(
                        x: fragmentFrame.minX + bounds.minX,
                        y: fragmentFrame.minY + bounds.minY,
                        width: size.width,
                        height: size.height
                    )
                    guard rectInContainer.intersects(visibleContainer) else { continue }
                    let maskImage = UIGraphicsImageRenderer(size: size, format: format).image { context in
                        textLine.draw(at: .zero, in: context.cgContext)
                    }
                    guard let cgMask = maskImage.cgImage else { continue }
                    let maskLayer = CALayer()
                    maskLayer.frame = CGRect(origin: .zero, size: size)
                    maskLayer.contentsScale = maskImage.scale
                    maskLayer.contents = cgMask

                    let gradient = CAGradientLayer()
                    gradient.frame = CGRect(
                        x: inset.left + rectInContainer.minX,
                        y: inset.top + rectInContainer.minY,
                        width: size.width,
                        height: size.height
                    )
                    gradient.startPoint = CGPoint(x: isRTL ? 1 : 0, y: 0.5)
                    gradient.endPoint = CGPoint(x: isRTL ? 0 : 1, y: 0.5)
                    gradient.colors = [
                        UIColor.clear.cgColor,
                        resolvedAccent.withAlphaComponent(0.75).cgColor,
                        UIColor.clear.cgColor,
                    ]
                    gradient.locations = [0, 0, 0]
                    gradient.opacity = 0
                    gradient.mask = maskLayer
                    builtLayers.append(gradient)
                    builtMasks.append(cgMask)
                    lineAdded = true
                }
                return true
            }
            if lineAdded { animatedIDs.append(line.blockID) }
        }

        guard !builtLayers.isEmpty else { return nil }
        let overlay = NoteHeadingGlyphOverlay(frame: .zero, accent: resolvedAccent, isRightToLeft: isRTL, blockIDs: animatedIDs)
        overlay.onFinished = onFinished
        overlay.gradients = builtLayers
        overlay.maskImages = builtMasks
        for gradient in builtLayers { overlay.layer.addSublayer(gradient) }
        overlay.apply(progress: 0)
        // Zero-sized, unclipped subview of the scroll view's content moves with scrolling without altering layout.
        overlay.clipsToBounds = false
        textView.addSubview(overlay)
        overlay.beginDisplayLink()
        return overlay
    }

    func apply(progress: Double) {
        let frame = NoteHeadingTransition.frame(at: progress)
        let stops = NoteHeadingTransition.stops(for: frame).map { NSNumber(value: Double($0)) }
        let opacity = Float(frame.opacity)
        let clear = UIColor.clear.cgColor
        let peak = accent.withAlphaComponent(0.75).cgColor
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for gradient in gradients {
            gradient.colors = [clear, peak, clear]
            gradient.startPoint = CGPoint(x: isRightToLeft ? 1 : 0, y: 0.5)
            gradient.endPoint = CGPoint(x: isRightToLeft ? 0 : 1, y: 0.5)
            gradient.locations = stops
            gradient.opacity = opacity
        }
        CATransaction.commit()
    }

    func stop() {
        guard !isStopped else { return }
        isStopped = true
        displayLink?.invalidate()
        displayLink = nil
        startTimestamp = nil
        for gradient in gradients { gradient.removeFromSuperlayer() }
        gradients.removeAll()
        maskImages.removeAll()
        let callback = onFinished
        onFinished = nil
        if superview != nil { removeFromSuperview() }
        callback?()
    }

    override func willMove(toSuperview newSuperview: UIView?) {
        super.willMove(toSuperview: newSuperview)
        if newSuperview == nil, !isStopped {
            isStopped = true
            displayLink?.invalidate()
            displayLink = nil
            startTimestamp = nil
            maskImages.removeAll()
            let callback = onFinished
            onFinished = nil
            callback?()
        }
    }

    private func beginDisplayLink() {
        let proxy = DisplayLinkProxy(owner: self)
        let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.step(_:)))
        link.add(to: .main, forMode: .common)
        displayLink = link
    }

    fileprivate func tick(_ timestamp: CFTimeInterval) {
        guard !isStopped else { return }
        let origin = startTimestamp ?? timestamp
        startTimestamp = origin
        let duration = max(0.001, NoteHeadingTransition.duration)
        let progress = (timestamp - origin) / duration
        apply(progress: progress)
        if progress >= 1 { stop() }
    }
}

@MainActor private final class DisplayLinkProxy: NSObject {
    weak var owner: NoteHeadingGlyphOverlay?

    init(owner: NoteHeadingGlyphOverlay) {
        self.owner = owner
    }

    @objc func step(_ link: CADisplayLink) {
        guard let owner else {
            link.invalidate()
            return
        }
        owner.tick(link.timestamp)
    }
}
#endif
