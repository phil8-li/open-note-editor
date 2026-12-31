#if canImport(UIKit) && canImport(Metal)
import Metal
import NotesCore
import SwiftUI
import UIKit

private struct FormatTransitionKey: EnvironmentKey {
    static let defaultValue = NoteFormatTransitionStyle.siriWave
}

extension EnvironmentValues {
    /// The motion used when the reader applies a format, not on ordinary edits or Undo.
    public var noteFormatTransitionStyle: NoteFormatTransitionStyle {
        get { self[FormatTransitionKey.self] }
        set { self[FormatTransitionKey.self] = newValue }
    }
}

extension View {
    /// Selects an Auto Format transition for the editors in this hierarchy.
    public func noteFormatTransitionStyle(_ style: NoteFormatTransitionStyle) -> some View {
        environment(\.noteFormatTransitionStyle, style)
    }
}

/// Plays a content-only format on an existing TextKit 2 view. Does not take over the delegate,
/// move the keyboard, or write presentation attributes into the document's text storage.
@MainActor public final class NoteTextFormatTransitionController: NSObject {
    public var style: NoteFormatTransitionStyle
    public var isRunning: Bool { overlay != nil }
    private weak var textView: UITextView?
    private weak var initialWindow: UIWindow?
    private var prepared: MotionCapture?
    private var overlay: UIView?
    private var mask: CALayer?
    private var still: CALayer?
    private var live: CALayer?
    private var worker: MotionMetalWorker?
    private var displayLink: CADisplayLink?
    private var touch: FormatTouch?
    private var initialBounds = CGRect.zero
    private var start: CFTimeInterval = 0
    private var durationMs = 0.0
    private var started = false
    private var reduced = false
    private var completion: (@MainActor () -> Void)?
    private var unavailable: (@MainActor (@escaping @MainActor () -> Void) -> Void)?
    private var origin: CGPoint?
    private var pressure = 0.5
    private var press = NoteMotionPressSession()
    private var calibration = NoteMotionPressCalibration()
    private var anticipation: CALayer?
    private var generation = 0
    var reduceMotion = { @MainActor in UIAccessibility.isReduceMotionEnabled }
    var deviceProvider: () -> (any MTLDevice)? = { MTLCreateSystemDefaultDevice() }
    var fallback: (@MainActor (@escaping @MainActor () -> Void) -> Void)?

    public init(textView: UITextView, style: NoteFormatTransitionStyle = .siriWave) {
        self.textView = textView
        self.style = style
    }

    /// Pass a point in the text view's coordinate system. A cancelled press is never learned.
    public func beginPress(at point: CGPoint, radius: Double? = nil, force: Double? = nil) {
        cancel()
        origin = point
        press.begin(atMs: CACurrentMediaTime() * 1000, radiusPt: radius, force: force)
        guard let view = textView, !reduceMotion(), let capture = MotionCapture.read(view, projection: nil),
              let image = capture.image() else { return }
        let copy = CALayer()
        copy.frame = CGRect(origin: capture.origin, size: CGSize(width: capture.geometry.width, height: capture.geometry.height))
        copy.contents = image
        let clip = CAShapeLayer()
        let radius = NoteMotionSpec.inkPressRadius
        clip.path = UIBezierPath(ovalIn: CGRect(x: point.x - capture.origin.x - radius, y: point.y - capture.origin.y - radius,
                                                width: 2 * radius, height: 2 * radius)).cgPath
        copy.mask = clip
        if style == .ink {
            // Symmetric dilation never moves the glyphs. The mask keeps it local to the touch.
            copy.shadowOffset = .zero
            copy.shadowColor = (view.textColor ?? .label).resolvedColor(with: view.traitCollection).cgColor
            copy.shadowRadius = NoteMotionSpec.inkStroke
            copy.shadowOpacity = 1
        }
        copy.opacity = 0.28
        let rise = CABasicAnimation(keyPath: "opacity")
        rise.fromValue = 0
        rise.toValue = copy.opacity
        rise.duration = NoteMotionSpec.motionPressRiseMs / 1000
        copy.add(rise, forKey: "gather")
        view.layer.addSublayer(copy)
        anticipation = copy
    }

    public func endPress(cancelled: Bool = false) {
        anticipation?.removeFromSuperlayer()
        anticipation = nil
        if cancelled, press.startedAtMs != nil {
            origin = nil
            pressure = 0.5
            press.cancel()
        } else if press.startedAtMs != nil {
            pressure = press.release(atMs: CACurrentMediaTime() * 1000, calibration: &calibration)
        }
    }

    /// Applies one host-owned transaction synchronously. An unavailable renderer never prevents the edit.
    /// Preserves the original selection when it still fits in the updated document.
    public func perform(in range: NSRange? = nil, origin: CGPoint? = nil, seed: UInt32 = .random(in: .min ... .max),
                        changes: () throws -> Void, completion: @escaping @MainActor () -> Void = {}) rethrows {
        guard let view = textView, view.markedTextRange == nil else { try changes(); completion(); return }
        let offset = view.contentOffset, selection = view.selectedRange
        prepare(projection: nil, range: range)
        if let origin { self.origin = origin }
        do { try changes() } catch { cancel(); throw error }
        if NSMaxRange(selection) <= view.textStorage.length, view.selectedRange != selection { view.selectedRange = selection }
        view.setContentOffset(offset, animated: false)
        play(projection: nil, range: range, seed: seed, completion: completion)
    }

    func prepare(projection: NoteEditorProjection?, range: NSRange? = nil) {
        finish()
        endPress()
        guard let view = textView, view.markedTextRange == nil, view.window != nil else { return }
        prepared = MotionCapture.read(view, projection: projection, range: range)
    }

    func play(projection: NoteEditorProjection?, range: NSRange? = nil, seed: UInt32 = .random(in: .min ... .max),
              completion: @escaping @MainActor () -> Void) {
        let source = prepared, pressed = origin, strength = pressure, onFailure = fallback
        prepared = nil
        fallback = nil
        origin = nil
        pressure = 0.5
        start = CACurrentMediaTime()
        guard let view = textView, let parent = view.superview, let window = view.window,
              view.markedTextRange == nil, view.layer.mask == nil, let source else { completion(); return }
        view.layoutIfNeeded()
        guard let target = MotionCapture.read(view, projection: projection, range: range),
              target.geometry == source.geometry, target.origin == source.origin, let image = source.image() else { completion(); return }
        let point = pressed.map { NoteMotionPoint(x: $0.x - target.origin.x, y: $0.y - target.origin.y) }
        let words = (source.lines + target.lines).flatMap(\.words)
        guard let field = NoteMotionField(words: words, origin: point),
              !NoteMotionMath.shouldSkipFirstFrame(elapsedMs: (CACurrentMediaTime() - start) * 1000) else { completion(); return }
        reduced = reduceMotion()
        let device = reduced ? nil : deviceProvider()
        if !reduced && device == nil {
            if let onFailure { onFailure(completion) } else { completion() }
            return
        }
        let bounds = view.bounds
        initialBounds = bounds
        initialWindow = window
        durationMs = reduced ? style.reducedMotionMs : style.durationMs()
        self.completion = completion
        unavailable = onFailure
        let canvas = UIView(frame: view.convert(bounds, to: parent))
        canvas.isUserInteractionEnabled = false
        canvas.accessibilityElementsHidden = true
        canvas.clipsToBounds = true
        canvas.isOpaque = false
        let g = target.geometry
        let region = CGRect(x: 0, y: -g.margin, width: g.width, height: g.height)
        let first = CALayer()
        first.frame = region
        first.contents = image
        first.contentsScale = g.scale
        canvas.layer.addSublayer(first)
        still = first
        // Mask only the affected paragraphs. The live view stays editable and continues
        // to own the caret, storage, keyboard and hit testing, even during the first frame.
        let mask = CALayer()
        mask.frame = bounds
        let reveal = CALayer()
        reveal.frame = mask.bounds
        reveal.backgroundColor = UIColor.black.cgColor
        reveal.opacity = 0
        let hidden = CAShapeLayer()
        let path = UIBezierPath(rect: mask.bounds)
        let affected = target.lines.reduce(CGRect.null) { $0.union($1.rect) }
        path.append(UIBezierPath(rect: CGRect(x: 0, y: affected.minY - g.margin - 2, width: g.width, height: affected.height + 4)))
        hidden.path = path.cgPath
        hidden.fillRule = .evenOdd
        mask.addSublayer(hidden)
        mask.addSublayer(reveal)
        self.mask = mask
        live = reveal
        view.layer.mask = mask
        parent.insertSubview(canvas, aboveSubview: view)
        overlay = canvas
        if let device {
            let metal = CAMetalLayer()
            metal.device = device
            metal.pixelFormat = .bgra8Unorm
            metal.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
            metal.maximumDrawableCount = 2
            metal.frame = region
            metal.isOpaque = false
            metal.contentsScale = g.scale
            metal.drawableSize = CGSize(width: CGFloat(g.pixelWidth), height: CGFloat(g.pixelHeight))
            canvas.layer.addSublayer(metal)
            let dark = view.traitCollection.userInterfaceStyle == .dark
            let color = (view.textColor ?? UIColor.label).resolvedColor(with: view.traitCollection)
            var r: CGFloat = 0, green: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            color.getRed(&r, green: &green, blue: &b, alpha: &a)
            var scene = MotionScene(style: style,
                viewport: SIMD4(Float(g.width), Float(g.height), Float(g.scale), dark ? 1 : 0),
                field: SIMD4(Float(field.origin.x), Float(field.origin.y), Float(field.minimum), Float(field.span)),
                ink: SIMD4(Float(r), Float(green), Float(b), Float(field.crest)),
                gain: Float(NoteMotionSiriWave.crestGain(pressure: strength)), seed: seed)
            scene.speed = NoteMotionSiriWave.frontSpeed(pressure: strength)
            if style == .ink { scene.prepareInk(source, target, field: field, pressure: strength) }
            if style == .blueprint { scene.prepareBlueprint(source, target) }
            worker = MotionMetalWorker(layer: metal, scene: scene, source: source, target: target)
        }
        started = reduced
        generation += 1
        observe(view)
        let link = CADisplayLink(target: self, selector: #selector(displayTick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        displayLink = link
        tick()
    }

    private func observe(_ view: UITextView) {
        let touch = FormatTouch(target: nil, action: nil)
        touch.onTouch = { [weak self] in self?.cancel() }
        touch.cancelsTouchesInView = false
        touch.delaysTouchesBegan = false
        view.addGestureRecognizer(touch)
        self.touch = touch
        let center = NotificationCenter.default
        for name in [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification,
                     UIWindow.didBecomeKeyNotification, UIAccessibility.reduceMotionStatusDidChangeNotification] {
            center.addObserver(self, selector: #selector(interrupted(_:)), name: name, object: nil)
        }
        center.addObserver(self, selector: #selector(interrupted(_:)), name: UITextView.textDidChangeNotification, object: view)
        center.addObserver(self, selector: #selector(interrupted(_:)), name: NSTextStorage.didProcessEditingNotification, object: view.textStorage)
    }

    @objc private func interrupted(_ notification: Notification) { cancel() }
    @objc private func displayTick(_ link: CADisplayLink) { tick() }

    private func tick() {
        guard let view = textView, view.window === initialWindow, view.window != nil, view.markedTextRange == nil,
              view.bounds == initialBounds, overlay?.superview === view.superview else { finish(); return }
        let ms = (CACurrentMediaTime() - start) * 1000
        let t = min(1, ms / durationMs)
        guard t < 1, started || ms < style.firstFrameSkipMs else { finish(); return }
        let transfer: Double
        if reduced {
            transfer = NoteMotionMath.smoothstep(0, 1, t)
        } else if style == .ink {
            let tail = 1 - NoteMotionMath.smoothstep(NoteMotionSpec.inkHandoffStart, NoteMotionSpec.inkHandoffEnd, ms)
            transfer = 1 - (0.99 * pow(tail, NoteMotionSpec.inkHandoffPower) + 0.01 * tail)
        } else if style == .blueprint {
            transfer = NoteMotionMath.smoothstep(NoteMotionSpec.blueprintSettled, 0.90, t)
        } else {
            transfer = NoteMotionMath.smoothstep(NoteMotionSpec.siriWaveHandoffStart, max(NoteMotionSpec.siriWaveCoolEnd, 0.92), t)
        }
        if transfer > 0 {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            overlay?.layer.opacity = Float(1 - transfer)
            live?.opacity = Float(transfer)
            CATransaction.commit()
        }
        guard transfer < 1 else { return }
        let token = generation
        worker?.submit(progress: t) { [weak self] success in
            guard let self, self.generation == token else { return }
            guard success else {
                if !self.started, let fallback = self.unavailable, let done = self.completion {
                    self.completion = nil
                    self.finish()
                    fallback(done)
                } else { self.finish() }
                return
            }
            if !self.started {
                guard (CACurrentMediaTime() - self.start) * 1000 < self.style.firstFrameSkipMs else {
                    self.finish()
                    return
                }
                self.started = true
                self.still?.removeFromSuperlayer()
                self.still = nil
            }
        }
    }

    /// Stops without undoing or interfering with the edit that caused the interruption.
    @objc public func cancel() {
        endPress(cancelled: true)
        origin = nil
        pressure = 0.5
        prepared = nil
        fallback = nil
        finish()
    }

    private func finish() {
        generation += 1
        displayLink?.invalidate()
        displayLink = nil
        NotificationCenter.default.removeObserver(self)
        if let touch { textView?.removeGestureRecognizer(touch) }
        touch = nil
        if let mask, textView?.layer.mask === mask { textView?.layer.mask = nil }
        overlay?.removeFromSuperview()
        overlay = nil
        worker = nil
        mask = nil
        still = nil
        live = nil
        let callback = completion
        completion = nil
        unavailable = nil
        callback?()
    }
}

@MainActor private final class FormatTouch: UIGestureRecognizer {
    var onTouch: (() -> Void)?
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        state = .failed
        onTouch?()
    }
}
#endif
