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

/// Holds UIKit/CoreAnimation handles released during `finish()` or `deinit`.
/// Only accessed on the main actor while alive, and uniquely owned in `deinit`.
private final class MotionCleanupHandles: @unchecked Sendable {
    weak var textView: UITextView?
    var overlay: UIView?
    var mask: CALayer?
    var displayLink: CADisplayLink?
    var touch: UIGestureRecognizer?
    var anticipation: CALayer?
    var boundsObservation: NSKeyValueObservation?
}

/// Plays a content-only format on an existing TextKit 2 view. Does not take over the delegate,
/// move the keyboard, or write presentation attributes into the document's text storage.
@MainActor public final class NoteTextFormatTransitionController: NSObject {
    public var style: NoteFormatTransitionStyle
    public var isRunning: Bool { handles.overlay != nil }
    var hasPreparedCapture: Bool { prepared != nil }
    var isSuppressingScrollCancel: Bool { isRestoringSelection }
    var inkColor: UIColor?

    private let handles = MotionCleanupHandles()
    private weak var initialWindow: UIWindow?
    private var prepared: MotionCapture?
    private var still: CALayer?
    private var live: CALayer?
    private var worker: MotionMetalWorker?
    private var initialBounds = CGRect.zero
    private var start: CFTimeInterval = 0
    private var durationMs = 0.0
    private var started = false
    private var reduced = false
    private var isRestoringSelection = false
    private var completion: (@MainActor () -> Void)?
    private var unavailable: (@MainActor (@escaping @MainActor () -> Void) -> Void)?
    private var origin: CGPoint?
    private var pressure = 0.5
    private var press = NoteMotionPressSession()
    private var calibration = NoteMotionPressCalibration()
    private var generation = 0
    var reduceMotion = { @MainActor in UIAccessibility.isReduceMotionEnabled }
    var deviceProvider: () -> (any MTLDevice)? = { MTLCreateSystemDefaultDevice() }
    var fallback: (@MainActor (@escaping @MainActor () -> Void) -> Void)?

    public init(textView: UITextView, style: NoteFormatTransitionStyle = .siriWave) {
        self.style = style
        super.init()
        handles.textView = textView
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        let handles = self.handles
        handles.boundsObservation?.invalidate()
        handles.boundsObservation = nil
        if handles.displayLink != nil || handles.anticipation != nil || handles.overlay != nil
            || handles.mask != nil || handles.touch != nil {
            if Thread.isMainThread {
                MainActor.assumeIsolated {
                    handles.displayLink?.invalidate()
                    handles.anticipation?.removeFromSuperlayer()
                    if let touch = handles.touch { handles.textView?.removeGestureRecognizer(touch) }
                    if let mask = handles.mask, handles.textView?.layer.mask === mask { handles.textView?.layer.mask = nil }
                    handles.overlay?.removeFromSuperview()
                }
            } else {
                Task { @MainActor in
                    handles.displayLink?.invalidate()
                    handles.anticipation?.removeFromSuperlayer()
                    if let touch = handles.touch { handles.textView?.removeGestureRecognizer(touch) }
                    if let mask = handles.mask, handles.textView?.layer.mask === mask { handles.textView?.layer.mask = nil }
                    handles.overlay?.removeFromSuperview()
                }
            }
        }
    }

    func withSelectionRestoreGuard(_ body: () -> Void) {
        let wasRestoring = isRestoringSelection
        isRestoringSelection = true
        defer { isRestoringSelection = wasRestoring }
        body()
    }

    private func resolvedInkColor(for view: UITextView) -> UIColor {
        if let inkColor { return inkColor.resolvedColor(with: view.traitCollection) }
        let storage = view.textStorage
        if storage.length > 0 {
            var found: UIColor?
            storage.enumerateAttributes(in: NSRange(location: 0, length: storage.length)) { attrs, _, stop in
                if attrs[.link] == nil, let color = attrs[.foregroundColor] as? UIColor {
                    found = color
                    stop.pointee = true
                }
            }
            if let found { return found.resolvedColor(with: view.traitCollection) }
        }
        if let typing = view.typingAttributes[.foregroundColor] as? UIColor {
            return typing.resolvedColor(with: view.traitCollection)
        }
        return (view.textColor ?? .label).resolvedColor(with: view.traitCollection)
    }

    private func srgbComponents(of color: UIColor, traits: UITraitCollection) -> SIMD3<Float> {
        let resolved = color.resolvedColor(with: traits)
        if let srgb = CGColorSpace(name: CGColorSpace.sRGB),
           let converted = resolved.cgColor.converted(to: srgb, intent: .defaultIntent, options: nil),
           let comps = converted.components, comps.count >= 3 {
            return SIMD3(
                Float(NoteMotionMath.clamp01(Double(comps[0]))),
                Float(NoteMotionMath.clamp01(Double(comps[1]))),
                Float(NoteMotionMath.clamp01(Double(comps[2])))
            )
        }
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        if resolved.getRed(&r, green: &g, blue: &b, alpha: &a) {
            return SIMD3(
                Float(NoteMotionMath.clamp01(Double(r))),
                Float(NoteMotionMath.clamp01(Double(g))),
                Float(NoteMotionMath.clamp01(Double(b)))
            )
        }
        let fallback: Float = traits.userInterfaceStyle == .dark ? 1 : 0
        return SIMD3(fallback, fallback, fallback)
    }

    /// Pass a point in the text view's coordinate system. A cancelled press is never learned.
    public func beginPress(at point: CGPoint, radius: Double? = nil, force: Double? = nil) {
        cancel()
        origin = point
        press.begin(atMs: CACurrentMediaTime() * 1000, radiusPt: radius, force: force)
        guard let view = handles.textView, !reduceMotion(), let capture = MotionCapture.read(view, projection: nil),
              let image = capture.image() else { return }
        let copy = CALayer()
        copy.frame = CGRect(origin: capture.origin, size: CGSize(width: capture.geometry.width, height: capture.geometry.height))
        copy.contents = image
        let clip = CAShapeLayer()
        let clipRadius = NoteMotionSpec.inkPressRadius
        clip.path = UIBezierPath(ovalIn: CGRect(x: point.x - capture.origin.x - clipRadius, y: point.y - capture.origin.y - clipRadius,
                                                width: 2 * clipRadius, height: 2 * clipRadius)).cgPath
        copy.mask = clip
        if style == .ink {
            // Symmetric dilation never moves the glyphs. The mask keeps it local to the touch.
            let rgb = srgbComponents(of: resolvedInkColor(for: view), traits: view.traitCollection)
            copy.shadowOffset = .zero
            copy.shadowColor = UIColor(red: CGFloat(rgb.x), green: CGFloat(rgb.y), blue: CGFloat(rgb.z), alpha: 1).cgColor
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
        handles.anticipation = copy
    }

    public func endPress(cancelled: Bool = false) {
        handles.anticipation?.removeFromSuperlayer()
        handles.anticipation = nil
        if cancelled {
            origin = nil
            pressure = 0.5
            if press.startedAtMs != nil { press.cancel() }
        } else if press.startedAtMs != nil {
            pressure = press.release(atMs: CACurrentMediaTime() * 1000, calibration: &calibration)
        }
    }

    /// Applies one host-owned transaction synchronously. An unavailable renderer never prevents the edit.
    /// Preserves the original selection and scroll position when they still fit in the updated document.
    public func perform(in range: NSRange? = nil, origin: CGPoint? = nil, seed: UInt32 = .random(in: .min ... .max),
                        changes: () throws -> Void, completion: @escaping @MainActor () -> Void = {}) rethrows {
        guard let view = handles.textView, view.markedTextRange == nil else { try changes(); completion(); return }
        let offset = view.contentOffset, selection = view.selectedRange
        prepare(projection: nil, range: range)
        if let origin { self.origin = origin }
        do { try changes() } catch { cancel(); throw error }
        withSelectionRestoreGuard {
            view.layoutIfNeeded()
            if NSMaxRange(selection) <= view.textStorage.length, view.selectedRange != selection {
                view.selectedRange = selection
            }
            if view.contentOffset != offset { view.setContentOffset(offset, animated: false) }
            view.layoutIfNeeded()
            if view.contentOffset != offset { view.setContentOffset(offset, animated: false) }
        }
        play(projection: nil, range: range, seed: seed, completion: completion)
    }

    func prepare(projection: NoteEditorProjection?, range: NSRange? = nil) {
        finish()
        endPress()
        guard let view = handles.textView, view.markedTextRange == nil, view.window != nil else { return }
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
        guard let view = handles.textView, let parent = view.superview, let window = view.window,
              view.markedTextRange == nil, view.layer.mask == nil, let source else { completion(); return }
        reduced = reduceMotion()
        let device = reduced ? nil : deviceProvider()
        if !reduced && device == nil {
            if let onFailure { onFailure(completion) } else { completion() }
            return
        }
        view.layoutIfNeeded()
        guard let target = MotionCapture.read(view, projection: projection, range: range),
              target.geometry == source.geometry, target.origin == source.origin, let image = source.image() else { completion(); return }
        let point = pressed.map { NoteMotionPoint(x: $0.x - target.origin.x, y: $0.y - target.origin.y) }
        let words = (source.lines + target.lines).flatMap(\.words)
        guard let field = NoteMotionField(words: words, origin: point),
              !NoteMotionMath.shouldSkipFirstFrame(elapsedMs: (CACurrentMediaTime() - start) * 1000) else { completion(); return }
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
        handles.mask = mask
        live = reveal
        view.layer.mask = mask
        parent.insertSubview(canvas, aboveSubview: view)
        handles.overlay = canvas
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
            let rgb = srgbComponents(of: resolvedInkColor(for: view), traits: view.traitCollection)
            var scene = MotionScene(style: style,
                viewport: SIMD4(Float(g.width), Float(g.height), Float(g.scale), dark ? 1 : 0),
                field: SIMD4(Float(field.origin.x), Float(field.origin.y), Float(field.minimum), Float(field.span)),
                ink: SIMD4(rgb.x, rgb.y, rgb.z, Float(field.crest)),
                gain: Float(NoteMotionSiriWave.crestGain(pressure: strength)), seed: seed)
            scene.speed = NoteMotionSiriWave.frontSpeed(pressure: strength)
            if style == .ink {
                let deviceMaxTex = (device.supportsFamily(.apple3) || device.supportsFamily(.mac2)) ? 16384
                    : (device.supportsFamily(.apple2) ? 8192 : 4096)
                scene.prepareInk(source, target, field: field, pressure: strength, maxTextureHeight: min(deviceMaxTex, 8192))
            }
            if style == .blueprint { scene.prepareBlueprint(source, target) }
            worker = MotionMetalWorker(layer: metal, scene: scene, source: source, target: target)
        }
        started = reduced
        generation += 1
        observe(view)
        let proxy = MotionDisplayLinkProxy(owner: self)
        let link = CADisplayLink(target: proxy, selector: #selector(MotionDisplayLinkProxy.step(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        handles.displayLink = link
        tick()
    }

    private func observe(_ view: UITextView) {
        let touch = FormatTouch(target: nil, action: nil)
        touch.onTouch = { [weak self] in self?.cancel() }
        touch.cancelsTouchesInView = false
        touch.delaysTouchesBegan = false
        view.addGestureRecognizer(touch)
        handles.touch = touch
        handles.boundsObservation = view.observe(\.bounds, options: [.new]) { [weak self] _, _ in
            MainActor.assumeIsolated {
                guard let self, self.isRunning, !self.isRestoringSelection,
                      let current = self.handles.textView?.bounds, current != self.initialBounds else { return }
                self.cancel()
            }
        }
        let center = NotificationCenter.default
        for name in [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification,
                     UIScene.willDeactivateNotification, UIScene.didEnterBackgroundNotification,
                     UIScene.willConnectNotification, UIWindow.didBecomeKeyNotification,
                     UIAccessibility.reduceMotionStatusDidChangeNotification] {
            center.addObserver(self, selector: #selector(interrupted(_:)), name: name, object: nil)
        }
        center.addObserver(self, selector: #selector(interrupted(_:)), name: UITextView.textDidChangeNotification, object: view)
        center.addObserver(self, selector: #selector(interrupted(_:)), name: NSTextStorage.didProcessEditingNotification, object: view.textStorage)
    }

    @objc private func interrupted(_ notification: Notification) { cancel() }

    fileprivate func tick() {
        guard let view = handles.textView, view.window === initialWindow, view.window != nil, view.markedTextRange == nil,
              view.bounds == initialBounds, handles.overlay?.superview === view.superview else { finish(); return }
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
            handles.overlay?.layer.opacity = Float(1 - transfer)
            live?.opacity = Float(transfer)
            CATransaction.commit()
        }
        guard transfer < 1 else { return }
        let token = generation
        worker?.submit(progress: t) { [weak self] outcome in
            guard let self, self.generation == token else { return }
            switch outcome {
            case .dropped:
                return
            case .failed:
                if !self.started, let fallback = self.unavailable, let done = self.completion {
                    self.completion = nil
                    self.finish()
                    fallback(done)
                } else {
                    self.finish()
                }
            case .rendered:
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
        handles.boundsObservation?.invalidate()
        handles.boundsObservation = nil
        handles.displayLink?.invalidate()
        handles.displayLink = nil
        NotificationCenter.default.removeObserver(self)
        if let touch = handles.touch { handles.textView?.removeGestureRecognizer(touch) }
        handles.touch = nil
        if let mask = handles.mask, handles.textView?.layer.mask === mask { handles.textView?.layer.mask = nil }
        handles.overlay?.removeFromSuperview()
        handles.overlay = nil
        worker = nil
        handles.mask = nil
        still = nil
        live = nil
        let callback = completion
        completion = nil
        unavailable = nil
        callback?()
    }
}

@MainActor private final class MotionDisplayLinkProxy: NSObject {
    weak var owner: NoteTextFormatTransitionController?

    init(owner: NoteTextFormatTransitionController) {
        self.owner = owner
    }

    @objc func step(_ link: CADisplayLink) {
        guard let owner else {
            link.invalidate()
            return
        }
        owner.tick()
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
