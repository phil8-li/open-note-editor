#if canImport(UIKit)
import Observation
import SwiftUI
import UIKit

/// The body of a note: one scrolling TextKit 2 text view, with the header inside its scroll content.
public struct NoteTextEditor: UIViewRepresentable {
    @Environment(\.noteFormatTransitionStyle) private var transitionStyle
    let session: NoteDocumentSession
    let isEditable: Bool
    let contentInsets: UIEdgeInsets
    let header: AnyView?
    let onTitleMetrics: @MainActor (NotesTitleMetrics) -> Void
    private var commands: NoteEditorCommands?
    private var inputAccessoryView: UIView?
    private var onResponderChange: (@MainActor (UITextView?) -> Void)?
    var onFailure: @MainActor (NoteFailure) -> Void = { _ in }

    /// `header` has the icon and the title, and ends with the last line of the title.
    public init(session: NoteDocumentSession, isEditable: Bool, contentInsets: UIEdgeInsets = .zero, header: AnyView? = nil,
                onTitleMetrics: @escaping @MainActor (NotesTitleMetrics) -> Void = { _ in }) {
        self.session = session
        self.isEditable = isEditable
        self.contentInsets = contentInsets
        self.header = header
        self.onTitleMetrics = onTitleMetrics
    }

    /// Keep one command object per editor. The accessory is installed before first focus.
    /// The callback receives the body on window attachment and nil on detachment.
    public init(session: NoteDocumentSession, isEditable: Bool, contentInsets: UIEdgeInsets = .zero, header: AnyView? = nil,
                commands: NoteEditorCommands, inputAccessoryView: UIView? = nil,
                onResponderChange: (@MainActor (UITextView?) -> Void)? = nil,
                onTitleMetrics: @escaping @MainActor (NotesTitleMetrics) -> Void = { _ in }) {
        self.init(session: session, isEditable: isEditable, contentInsets: contentInsets, header: header, onTitleMetrics: onTitleMetrics)
        self.commands = commands
        self.inputAccessoryView = inputAccessoryView
        self.onResponderChange = onResponderChange
    }

    public func makeCoordinator() -> NoteEditorController { NoteEditorController(session: session) }

    public func makeUIView(context: Context) -> UITextView {
        let controller = context.coordinator
        controller.renderer = NoteTextRenderer(theme: context.environment.notesTheme, strings: context.environment.notesStrings,
                                               isEditable: isEditable, traits: UITraitCollection.current)
        let view = controller.makeView()
        controller.motion?.style = transitionStyle
        controller.motion?.inkColor = UIColor(context.environment.notesTheme.primaryText)
        update(controller)
        controller.sync()
        controller.observe()
        return view
    }

    public func updateUIView(_ view: UITextView, context: Context) {
        let controller = context.coordinator
        controller.motion?.style = transitionStyle
        controller.updateLook(theme: context.environment.notesTheme, strings: context.environment.notesStrings, isEditable: isEditable)
        if controller.session !== session { controller.rebind(session) }
        update(controller)
        if controller.needsSync { controller.syncWhenSettled() }
    }

    private func update(_ controller: NoteEditorController) {
        controller.onTitleMetrics = onTitleMetrics
        controller.onFailure = onFailure
        controller.setHeader(header, insets: contentInsets)
        controller.bind(commands)
        controller.onResponderChange = onResponderChange
        controller.setAccessory(isEditable ? inputAccessoryView : nil)
    }

    public static func dismantleUIView(_ view: UITextView, coordinator: NoteEditorController) { coordinator.end() }
}

/// A short-lived bookmark for a panel. Valid only in the same editor and document revision.
public struct NoteEditorSelection {
    public let selection: NoteSelection?
    public let wasFirstResponder: Bool
    fileprivate let binding: UUID
    fileprivate let revision: UInt64
}

/// Connects external controls to the body without replacing its delegate.
@MainActor @Observable public final class NoteEditorCommands {
    @ObservationIgnored weak var controller: NoteEditorController?
    /// Marks that the next typed letter gets.
    public internal(set) var pendingStyles: NoteStyles?
    public init() {}

    public func perform(_ commandID: String) { controller?.perform(commandID) }
    public func setLink(_ href: String?) { controller?.apply { NoteEditing.linkOperations(href, in: $0, selection: $1) } }
    public func insert(_ blocks: [NoteBlock]) { controller?.insert(blocks) }
    /// For responder configuration only. Leave the delegate, text and storage under editor control.
    public var responder: UITextView? { controller?.textView }
    public func focus() { responder?.becomeFirstResponder() }
    public func resignFocus() { responder?.resignFirstResponder() }

    /// Supply a keyboard replacement, or nil to return to system input.
    public func setInputView(_ panel: UIView?) {
        guard let controller, let view = controller.textView, view.inputView !== panel,
              panel == nil || (view.isEditable && controller.acceptsEdits && !controller.session.composition.isComposing) else { return }
        view.inputView = panel
        if view.isFirstResponder { view.reloadInputViews() }
    }

    public func captureSelection() -> NoteEditorSelection? { controller?.captureSelection() }

    /// Returns false if the bookmark expired, composition is active or focus could not be restored.
    @discardableResult public func restoreSelection(_ saved: NoteEditorSelection) -> Bool {
        controller?.restoreSelection(saved, target: saved.selection, revision: saved.revision) ?? false
    }

    /// After a confirmed edit, use its new target and the revision produced by that edit.
    @discardableResult public func restoreSelection(_ saved: NoteEditorSelection, afterEdit target: NoteSelection, revision: UInt64) -> Bool {
        controller?.restoreSelection(saved, target: target, revision: revision) ?? false
    }

    /// Forward the format control's touch origin in the text view's coordinate space.
    public func beginFormatPress(at point: CGPoint, radius: Double? = nil, force: Double? = nil) {
        controller?.motion?.beginPress(at: point, radius: radius, force: force)
    }

    public func cancelFormatPress() { controller?.motion?.endPress(cancelled: true) }

    func endFormatPress() { controller?.motion?.endPress(cancelled: false) }

    /// Call before committing the format. A failed or abandoned transaction must call `cancelFormatTransition()`.
    public func prepareFormatTransition() {
        guard let controller else { return }
        controller.motion?.prepare(projection: controller.projection)
    }

    public func cancelFormatTransition() { controller?.motion?.cancel() }

    /// Play after acceptance, with an immediate fallback if this editor has been replaced or edited.
    public func playFormatTransition(revision: UInt64, promotedIDs: [String] = [], completion: @escaping @MainActor () -> Void = {}) {
        guard let controller, let motion = controller.motion, controller.session.revision == revision,
              !controller.session.composition.isComposing else { cancelFormatTransition(); completion(); return }
        controller.sync()
        motion.fallback = { [weak controller] done in
            guard let controller else { done(); return }
            controller.playHeadingHighlight(for: promotedIDs, completion: done)
        }
        motion.play(projection: controller.projection, completion: completion)
    }

    func highlightPromotedHeadings(_ blockIDs: [String], revision: UInt64) {
        controller?.scheduleHeadingHighlight(for: blockIDs, revision: revision)
    }
}

final class NoteTextView: UITextView {
    weak var controller: NoteEditorController?
    var headerHost: UIHostingController<AnyView>?
    private var previousViewport: CGRect = .zero
    var insets: UIEdgeInsets = .zero { didSet { if insets != oldValue { setNeedsLayout() } } }

    /// The note has its own undo steps, which also know the operations. Two of them would fight.
    override var undoManager: UndoManager? { nil }
    override var editingInteractionConfiguration: UIEditingInteractionConfiguration { .none }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        controller?.motion?.cancel()
        controller?.onResponderChange?(window == nil ? nil : self)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let width = max(0, bounds.width - insets.left - insets.right)
        var top = insets.top
        if let header = headerHost?.view, width > 0 {
            let height = ceil(headerHost?.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height ?? 0)
            let frame = CGRect(x: insets.left, y: insets.top, width: width, height: height)
            if header.frame != frame { header.frame = frame }
            top += height + 12
        }
        let next = UIEdgeInsets(top: top, left: insets.left, bottom: max(insets.bottom, 24), right: insets.right)
        if textContainerInset != next { textContainerInset = next }
        controller?.layoutChanged()
        keepSelectionInView()
    }

    // The keyboard and command panel can reduce the viewport without changing
    // the selection. Only follow a selection that was on screen before the resize.
    private func keepSelectionInView() {
        let visible = bounds.inset(by: adjustedContentInset)
        let prior = previousViewport
        previousViewport = visible
        guard visible.height > 0, visible.height < prior.height, visible.width == prior.width,
              isFirstResponder, !isTracking, !isDecelerating, markedTextRange == nil,
              let range = selectedTextRange else { return }
        let line = range.isEmpty ? caretRect(for: range.start) : firstRect(for: range)
        guard !line.isNull, line.height > 0, line.intersects(prior), line.maxY > visible.maxY else { return }
        let margin = min(12, max(0, (visible.height - line.height) / 2))
        scrollRectToVisible(line.insetBy(dx: 0, dy: -margin), animated: false)
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        controller?.reportTitle()
    }

    /// Touches on the title belong to the title.
    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        if !(gesture is UIPanGestureRecognizer), let header = headerHost?.view, header.frame.contains(gesture.location(in: self)) { return false }
        return super.gestureRecognizerShouldBegin(gesture)
    }

    override func cut(_ sender: Any?) {
        // Refuse before the native cut writes to the clipboard. Copy remains available.
        guard markedTextRange == nil, controller?.allowsEdit(selectedRange) == true else { return }
        super.cut(sender)
    }

    override func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        guard controller?.willCompose() != false else { return }
        super.setMarkedText(markedText, selectedRange: selectedRange)
        controller?.compositionChanged()
    }

    override func unmarkText() {
        super.unmarkText()
        controller?.compositionChanged()
    }

    override var keyCommands: [UIKeyCommand]? {
        let undo = UIKeyCommand(action: #selector(undoNote), input: "z", modifierFlags: .command)
        let redo = UIKeyCommand(action: #selector(redoNote), input: "z", modifierFlags: [.command, .shift])
        for command in [undo, redo] { command.wantsPriorityOverSystemBehavior = true }
        return (super.keyCommands ?? []) + [undo, redo]
    }
    /// The checkbox and the table of the current paragraph, for VoiceOver and Switch Control.
    override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
        get { controller?.accessibilityActions() }
        set {}
    }
    @objc private func undoNote() { controller?.perform(NotesCommandID.undo) }
    @objc private func redoNote() { controller?.perform(NotesCommandID.redo) }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        switch action {
        case #selector(toggleBoldface(_:)), #selector(toggleItalics(_:)), #selector(toggleUnderline(_:)): return isEditable
        default: return super.canPerformAction(action, withSender: sender)
        }
    }
    override func toggleBoldface(_ sender: Any?) { controller?.perform(NotesCommandID.bold) }
    override func toggleItalics(_ sender: Any?) { controller?.perform(NotesCommandID.italic) }
    override func toggleUnderline(_ sender: Any?) { controller?.perform(NotesCommandID.underline) }
}

/// Keeps text view and session the same. The text view makes simple changes itself, and this reads them back as operations.
@MainActor public final class NoteEditorController: NSObject, UITextViewDelegate, NSTextStorageDelegate, UIGestureRecognizerDelegate {
    private(set) var session: NoteDocumentSession
    private(set) var textView: NoteTextView?
    var renderer = NoteTextRenderer(theme: NotesTheme(), strings: NotesStrings(), isEditable: true, traits: .current)
    var commands: NoteEditorCommands?
    var onTitleMetrics: @MainActor (NotesTitleMetrics) -> Void = { _ in }
    var onFailure: @MainActor (NoteFailure) -> Void = { _ in }
    var announce: @MainActor (String) -> Void = { UIAccessibility.post(notification: .announcement, argument: $0) }
    var isReduceMotionEnabled: @MainActor () -> Bool = { UIAccessibility.isReduceMotionEnabled }
    private(set) var projection: NoteEditorProjection
    private(set) var lastRevision: UInt64 = .max
    private(set) var activeHeadingOverlay: NoteHeadingGlyphOverlay?
    private(set) var motion: NoteTextFormatTransitionController?
    private var pendingHeadingHighlight: (ids: [String], revision: UInt64)?
    private var lastSyncedPromotions: (revision: UInt64, ids: [String])?
    private var lastContainerInset: UIEdgeInsets = .zero

    var onResponderChange: (@MainActor (UITextView?) -> Void)?
    private var binding = UUID()
    private let layoutDelegate = NoteLayoutDelegate()
    private let placeholder = UILabel()
    private var isApplying = false
    private var isEnded = false
    private var isSyncQueued = false
    /// The old text that native edits touched since the last reading: its start, and how much text after it is the same.
    private var dirty: (start: Int, tail: Int)?
    /// The range that the text view asked for before its change.
    private var typed: Range<Int>?
    private var lastMetrics: NotesTitleMetrics?
    private var lastTyping: ContinuousClock.Instant?
    private var observation = 0
    /// The first visible paragraph, for a change of the width.
    private var topAnchor: (offset: Int, distance: CGFloat)?
    private var restoringTop = false
    private var lastWidth: CGFloat = 0
    private var traitRegistration: (any UITraitChangeRegistration)?

    init(session: NoteDocumentSession) {
        self.session = session
        projection = NoteEditorProjection(file: NoteFile(envelope: .blockArray, blocks: []))
    }

    // MARK: view

    func makeView() -> NoteTextView {
        let view = NoteTextView(usingTextLayoutManager: true)
        textView = view
        motion = NoteTextFormatTransitionController(textView: view)
        view.controller = self
        view.delegate = self
        view.textStorage.delegate = self
        view.textLayoutManager?.delegate = layoutDelegate
        view.backgroundColor = .clear
        view.alwaysBounceVertical = true
        view.keyboardDismissMode = .interactive
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = false   // The renderer sets each size.
        view.allowsEditingTextAttributes = false
        view.textDragInteraction?.isEnabled = false
        view.accessibilityIdentifier = "notes.editor.body"
        view.isEditable = renderer.isEditable
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.delegate = self
        view.addGestureRecognizer(tap)

        placeholder.textColor = .placeholderText
        placeholder.isAccessibilityElement = false
        view.addSubview(placeholder)
        traitRegistration = view.registerForTraitChanges([UITraitPreferredContentSizeCategory.self, UITraitUserInterfaceStyle.self, UITraitLayoutDirection.self]) {
            [weak self] (view: NoteTextView, _: UITraitCollection) in
            self?.cancelHeadingHighlight()
            self?.renderer.traits = view.traitCollection
            self?.session.composition.whenSettled { self?.restyle() }
        }
        return view
    }

    func bind(_ next: NoteEditorCommands?) {
        guard commands !== next else { return }
        if commands?.controller === self {
            commands?.controller = nil
            commands?.pendingStyles = nil
        }
        next?.controller?.bind(nil)
        commands = next
        next?.controller = self
        binding = UUID()
        clearPanel()
    }

    func setAccessory(_ accessory: UIView?) {
        guard let textView, textView.inputAccessoryView !== accessory else { return }
        textView.inputAccessoryView = accessory
        if textView.isFirstResponder { textView.reloadInputViews() }
    }

    private func clearPanel() {
        guard let textView, textView.inputView != nil else { return }
        textView.inputView = nil
        if textView.isFirstResponder { textView.reloadInputViews() }
    }

    // Hosts can lock this editor while the underlying session remains writable.
    fileprivate var acceptsEdits: Bool { !isEnded && renderer.isEditable && session.isEditable }

    private var canBookmark: Bool {
        guard let textView else { return false }
        return acceptsEdits && !isApplying && dirty == nil && textView.isEditable
            && !session.composition.isComposing && textView.markedTextRange == nil
            && textView.textStorage.length == projection.length
    }

    fileprivate func captureSelection() -> NoteEditorSelection? {
        guard canBookmark, lastRevision == session.revision, let textView else { return nil }
        let range = textView.selectedRange
        guard range.location != NSNotFound, range.location <= projection.length,
              range.length <= projection.length - range.location else { return nil }
        let selected = selection
        guard selected != nil || session.file.blocks.isEmpty else { return nil }
        return NoteEditorSelection(selection: selected, wasFirstResponder: textView.isFirstResponder,
                                   binding: binding, revision: lastRevision)
    }

    fileprivate func restoreSelection(_ saved: NoteEditorSelection, target: NoteSelection?, revision: UInt64) -> Bool {
        guard canBookmark, let textView, saved.binding == binding, revision == session.revision else { return false }
        if lastRevision != revision { sync() }
        let range: NSRange
        if let target {
            guard let offsets = projection.exactRange(of: target) else { return false }
            range = NSRange(offsets)
        } else {
            guard session.file.blocks.isEmpty else { return false }
            range = NSRange(location: 0, length: 0)
        }
        if saved.wasFirstResponder && !textView.isFirstResponder {
            guard textView.becomeFirstResponder(), canBookmark, revision == session.revision, saved.binding == binding else { return false }
        }
        if textView.selectedRange != range {
            commands?.pendingStyles = nil
            session.endTypingStep()
        }
        select(range.location, NSMaxRange(range))
        publishSelection()
        textView.scrollRangeToVisible(range)
        return true
    }

    /// Another note in the same view. The text of the last one goes to its own session first.
    func rebind(_ next: NoteDocumentSession) {
        cancelHeadingHighlight(clearPending: true)
        if textView?.markedTextRange != nil { textView?.unmarkText() }
        readBack()
        session.composition.setComposing(false)
        binding = UUID()
        clearPanel()
        session = next
        projection = NoteEditorProjection(file: NoteFile(envelope: .blockArray, blocks: []))
        commands?.pendingStyles = nil
        dirty = nil
        typed = nil
        lastMetrics = nil
        lastTyping = nil
        topAnchor = nil
        isSyncQueued = false
        lastRevision = .max
        edit { $0.replaceCharacters(in: NSRange(location: 0, length: $0.length), with: NSAttributedString(string: "")) }
        select(0, 0)
        sync()
        observe()
    }

    func end() {
        cancelHeadingHighlight(clearPending: true)
        readBack()
        isEnded = true
        textView?.delegate = nil
        textView?.textStorage.delegate = nil
        if textView?.window != nil { onResponderChange?(nil) }
        onResponderChange = nil
        textView?.controller = nil
        bind(nil)
        setAccessory(nil)
    }

    func setHeader(_ header: AnyView?, insets: UIEdgeInsets) {
        guard let textView else { return }
        textView.insets = insets
        if let header {
            if let host = textView.headerHost {
                host.rootView = header
            } else {
                let host = UIHostingController(rootView: header)
                host.safeAreaRegions = []
                host.view.backgroundColor = .clear
                textView.headerHost = host
                textView.addSubview(host.view)
            }
        } else if let host = textView.headerHost {
            host.view.removeFromSuperview()
            textView.headerHost = nil
        }
        textView.setNeedsLayout()
    }

    func updateLook(theme: NotesTheme, strings: NotesStrings, isEditable: Bool) {
        renderer.theme = theme
        renderer.strings = strings
        motion?.inkColor = UIColor(theme.primaryText)
        guard let textView else { return }
        if renderer.isEditable != isEditable {
            renderer.isEditable = isEditable
            if !isEditable {
                cancelHeadingHighlight(clearPending: true)
                // Drain composition against the locked renderer before a quick
                // unlock or a rebind can accept provisional text as an edit.
                if textView.markedTextRange != nil { textView.unmarkText() }
                readBack()
            }
            if !isEditable && textView.isFirstResponder {
                // Setting isEditable resigns the keyboard. Its layout callbacks can
                // reenter SwiftUI during updateUIView. Reject edits immediately,
                // then let UIKit dismiss the keyboard after this transaction.
                DispatchQueue.main.async { [weak self, weak textView] in
                    guard let self, let textView, !self.isEnded,
                          self.textView === textView, !self.renderer.isEditable else { return }
                    let binding = self.binding
                    self.clearPanel() // reloadInputViews can synchronously rebind the controller.
                    guard !self.isEnded, self.binding == binding, self.textView === textView,
                          !self.renderer.isEditable else { return }
                    textView.isEditable = false
                }
            } else {
                if !isEditable { clearPanel() }
                textView.isEditable = isEditable
            }
            session.composition.whenSettled { [weak self] in self?.restyle() }
        }
    }

    func layoutChanged() {
        guard let textView else { return }
        let inset = textView.textContainerInset, width = textView.bounds.width - inset.left - inset.right
        if width != lastWidth || inset != lastContainerInset || textView.markedTextRange != nil {
            cancelHeadingHighlight()
        }
        lastContainerInset = inset
        placeholder.font = .preferredFont(forTextStyle: .body, compatibleWith: textView.traitCollection)
        placeholder.text = renderer.strings.bodyPlaceholder
        placeholder.isHidden = !(projection.length == 0 && projection.lines.count == 1 && projection.lines[0].block.type == "paragraph" && renderer.isEditable)
            || textView.markedTextRange != nil
        placeholder.frame = CGRect(x: inset.left, y: inset.top, width: max(0, width), height: placeholder.intrinsicContentSize.height)
        if width != lastWidth {
            let isFirst = lastWidth == 0
            lastWidth = width
            if !isFirst { restoreTop() }
        }
        reportTitle()
    }

    public func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if motion?.isRunning == true, motion?.isSuppressingScrollCancel != true { motion?.cancel() }
        rememberTop()
        reportTitle()
    }

    /// Only while the width is the one of the last layout. A rotation scrolls before it has measured the new lines.
    private func rememberTop() {
        guard let textView, let layout = textView.textLayoutManager, let content = layout.textContentManager else { return }
        let inset = textView.textContainerInset
        guard !restoringTop, textView.bounds.width - inset.left - inset.right == lastWidth else { return }
        let y = textView.bounds.minY + textView.adjustedContentInset.top - inset.top
        guard y > 0, let fragment = layout.textLayoutFragment(for: CGPoint(x: 0, y: y)) else { topAnchor = nil; return }
        topAnchor = (content.offset(from: content.documentRange.location, to: fragment.rangeInElement.location), y - fragment.layoutFragmentFrame.minY)
    }

    private func restoreTop() {
        guard let textView, let topAnchor, let layout = textView.textLayoutManager, let content = layout.textContentManager,
              let place = content.location(content.documentRange.location, offsetBy: topAnchor.offset) else { return }
        guard !restoringTop else { return }
        restoringTop = true
        defer { restoringTop = false }
        // TextKit can report an estimated origin for an empty range on iOS 18.
        // Measure through the anchor, without laying out an entire long note.
        let start = max(0, topAnchor.offset - 8192)
        let end = min(textView.textStorage.length, topAnchor.offset + 1)
        _ = layout.textViewportLayoutController.relocateViewport(to: place)
        if let first = content.location(content.documentRange.location, offsetBy: start),
           let last = content.location(content.documentRange.location, offsetBy: end),
           let range = NSTextRange(location: first, end: last) {
            layout.ensureLayout(for: range)
        }
        // Moving the viewport can replace estimated fragment origins. Read the
        // measured position again before UIKit draws the first frame.
        for _ in 0..<2 {
            layout.textViewportLayoutController.layoutViewport()
            guard let fragment = layout.textLayoutFragment(for: place) else { return }
            let distance = min(topAnchor.distance, max(0, fragment.layoutFragmentFrame.height - 1))
            let y = max(0, fragment.layoutFragmentFrame.minY + distance + textView.textContainerInset.top)
                - textView.adjustedContentInset.top
            if abs(textView.contentOffset.y - y) < 0.5 { break }
            textView.setContentOffset(CGPoint(x: textView.contentOffset.x, y: y), animated: false)
        }
    }

    /// Only when the answer to "is the title above the bar" can change, so scrolling does not redraw the page.
    func reportTitle() {
        guard let textView, textView.window != nil, let header = textView.headerHost?.view else { return }
        let metrics = NotesTitleMetrics(
            documentKey: NotesKey.document(session.key),
            titleLastLineMaxY: header.convert(CGPoint(x: 0, y: header.bounds.maxY), to: nil).y,
            viewportTop: textView.convert(CGPoint(x: 0, y: textView.bounds.minY + textView.adjustedContentInset.top), to: nil).y)
        if let last = lastMetrics, last.documentKey == metrics.documentKey, last.isTitleHidden == metrics.isTitleHidden,
           abs(last.viewportTop - metrics.viewportTop) < 0.5 { return }
        lastMetrics = metrics
        // A layout pass can be a part of a SwiftUI update, which may not change state.
        Task { @MainActor [weak self] in
            guard let self, !self.isEnded, self.lastMetrics == metrics else { return }
            self.onTitleMetrics(metrics)
        }
    }

    // MARK: session to view

    private var currentProjection: NoteEditorProjection {
        NoteEditorProjection(file: session.file, protection: session.blockProtection)
    }

    var needsSync: Bool { lastRevision != session.revision || projection.protection != session.blockProtection }

    func observe() {
        observation += 1
        let mine = observation
        withObservationTracking { _ = session.revision; _ = session.blockProtection } onChange: { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, !self.isEnded, self.observation == mine else { return }
                self.syncWhenSettled()
                self.observe()
            }
        }
    }

    /// A remote change, an undo or a load waits for the input method.
    func syncWhenSettled() {
        guard !isSyncQueued else { return }
        isSyncQueued = true
        let current = session
        current.composition.whenSettled { [weak self] in
            guard let self, self.session === current else { return }
            self.isSyncQueued = false
            self.sync()
        }
    }

    /// Replaces only the paragraphs that differ, and keeps the selection at its place in the note.
    func sync(selection wanted: NoteSelection? = nil) {
        guard let textView, !isEnded, needsSync || wanted != nil else { return }
        readBack()
        cancelHeadingHighlight()
        let old = projection, next = currentProjection
        let before = textView.selectedRange
        let preservedOffset = motion?.hasPreparedCapture == true ? textView.contentOffset : nil
        let kept = wanted ?? old.selection(from: before.location, to: before.location + before.length)
        let promoted = lastRevision == .max ? [] : NoteHeadingTransition.promotedBlockIDs(from: old, to: next)
        projection = next
        lastRevision = session.revision
        lastSyncedPromotions = promoted.isEmpty ? nil : (revision: lastRevision, ids: promoted)
        if textView.textStorage.length != old.length { reset() } else if let change = next.textChange(from: old) { replace(change) }
        if let preservedOffset, let motion {
            motion.withSelectionRestoreGuard {
                textView.layoutIfNeeded()
                if let kept, let a = next.offset(of: kept.anchor), let b = next.offset(of: kept.head) {
                    select(min(a, b), max(a, b))
                } else {
                    select(min(before.location, next.length), min(before.location, next.length))
                }
                if textView.contentOffset != preservedOffset { textView.setContentOffset(preservedOffset, animated: false) }
                textView.layoutIfNeeded()
                if textView.contentOffset != preservedOffset { textView.setContentOffset(preservedOffset, animated: false) }
            }
        } else if let kept, let a = next.offset(of: kept.anchor), let b = next.offset(of: kept.head) {
            select(min(a, b), max(a, b))
        } else {
            select(min(before.location, next.length), min(before.location, next.length))
        }
        layoutChanged()
        if let pending = pendingHeadingHighlight {
            if pending.revision == lastRevision {
                pendingHeadingHighlight = nil
                let confirmed = NoteHeadingTransition.filter(pending.ids, confirmedIn: promoted)
                lastSyncedPromotions = nil
                playHeadingHighlight(for: confirmed)
            } else if pending.revision < lastRevision {
                pendingHeadingHighlight = nil
            }
        }
    }

    func scheduleHeadingHighlight(for blockIDs: [String], revision: UInt64) {
        let synced = lastSyncedPromotions
        cancelHeadingHighlight(clearPending: true)
        guard !blockIDs.isEmpty, !isEnded, renderer.isEditable, !isReduceMotionEnabled() else { return }
        if lastRevision == revision {
            guard let synced, synced.revision == revision else { return }
            let confirmed = NoteHeadingTransition.filter(blockIDs, confirmedIn: synced.ids)
            playHeadingHighlight(for: confirmed)
        } else if lastRevision == .max || lastRevision < revision {
            pendingHeadingHighlight = (ids: blockIDs, revision: revision)
        }
    }

    func cancelHeadingHighlight(clearPending: Bool = false) {
        if clearPending || motion?.isRunning == true { motion?.cancel() }
        if clearPending {
            pendingHeadingHighlight = nil
            lastSyncedPromotions = nil
        }
        guard let overlay = activeHeadingOverlay else { return }
        activeHeadingOverlay = nil
        overlay.stop()
    }

    fileprivate func playHeadingHighlight(for blockIDs: [String], completion: @escaping @MainActor () -> Void = {}) {
        guard !blockIDs.isEmpty, !isEnded, !isReduceMotionEnabled(),
              let textView, textView.markedTextRange == nil,
              !session.composition.isComposing else { completion(); return }
        textView.layoutIfNeeded()
        // `NotesFlow.send` already posts the accessibility announcement and keeps the Undo banner
        // open under VoiceOver, so this purely visual glyph sweep emits no duplicate announcement.
        let overlay = NoteHeadingGlyphOverlay.start(
            in: textView,
            projection: projection,
            blockIDs: blockIDs,
            accent: UIColor(renderer.theme.accent)
        ) { [weak self] in
            self?.activeHeadingOverlay = nil
            completion()
        }
        activeHeadingOverlay = overlay
        if overlay == nil { completion() }
    }

    private func replace(_ change: NoteEditorProjection.TextChange) {
        guard let textView else { return }
        let text = NSMutableAttributedString(string: "")
        if change.startsWithBreak { text.append(lineBreak(after: max(0, change.lines.lowerBound - 1))) }
        for index in change.lines {
            text.append(renderer.attributed(projection.lines[index]))
            if index < projection.lines.count - 1 { text.append(lineBreak(after: index)) }
        }
        edit { $0.replaceCharacters(in: NSRange(location: change.from, length: change.to - change.from), with: text) }
        if textView.textStorage.length != projection.length { reset() }
    }

    private func lineBreak(after index: Int) -> NSAttributedString {
        NSAttributedString(string: "\n", attributes: renderer.paragraphAttributes(projection.lines[index]))
    }

    /// Only when the text view and the note disagree, which would send later edits to a wrong place.
    private func reset() {
        let text = NSMutableAttributedString(string: "")
        for (index, line) in projection.lines.enumerated() {
            text.append(renderer.attributed(line))
            if index < projection.lines.count - 1 { text.append(lineBreak(after: index)) }
        }
        edit { $0.replaceCharacters(in: NSRange(location: 0, length: $0.length), with: text) }
    }

    private func edit(_ change: (NSTextStorage) -> Void) {
        guard let textView else { return }
        let wasApplying = isApplying
        isApplying = true
        let storage = textView.textStorage
        storage.beginEditing()
        change(storage)
        storage.endEditing()
        isApplying = wasApplying
        dirty = nil
        typed = nil
    }

    private func rerender(line index: Int) {
        let line = projection.lines[index]
        let range = NSRange(location: projection.start(of: index), length: line.length)
        guard let textView, range.location + range.length <= textView.textStorage.length else { return }
        let selected = textView.selectedRange
        edit { $0.replaceCharacters(in: range, with: renderer.attributed(line)) }
        select(selected.location, selected.location + selected.length)
    }

    /// Fonts and colors after a change of text size or appearance. The characters stay.
    private func restyle() {
        cancelHeadingHighlight()
        guard let textView, textView.textStorage.length == projection.length else { return }
        let selected = textView.selectedRange
        edit { storage in
            for (index, line) in projection.lines.enumerated() {
                let start = projection.start(of: index), text = renderer.attributed(line)
                text.enumerateAttributes(in: NSRange(location: 0, length: text.length)) { attributes, range, _ in
                    storage.setAttributes(attributes, range: NSRange(location: start + range.location, length: range.length))
                }
                if index < projection.lines.count - 1 { storage.setAttributes(renderer.paragraphAttributes(line), range: NSRange(location: start + line.length, length: 1)) }
            }
        }
        select(selected.location, selected.location + selected.length)
        layoutChanged()
    }

    private func select(_ from: Int, _ to: Int) {
        guard let textView else { return }
        let length = textView.textStorage.length
        let range = NSRange(location: min(from, length), length: max(0, min(to, length) - min(from, length)))
        let wasApplying = isApplying
        isApplying = true
        if textView.selectedRange != range { textView.selectedRange = range }
        isApplying = wasApplying
        updateTypingAttributes()
    }

    private func publishSelection() {
        guard let textView else { return }
        let range = textView.selectedRange
        let next = projection.selection(from: range.location, to: range.location + range.length)
        if session.selection != next { session.selection = next }
        updateTypingAttributes()
    }

    private func updateTypingAttributes() {
        guard let textView, textView.markedTextRange == nil else { return }
        let index = projection.lineIndex(at: textView.selectedRange.location), line = projection.lines[index]
        let base = renderer.paragraphAttributes(line)
        guard line.isEditable, let position = projection.position(at: textView.selectedRange.location) else { textView.typingAttributes = base; return }
        textView.typingAttributes = renderer.attributes(commands?.pendingStyles ?? NoteEditing.styles(at: position, in: session.file), in: base)
    }

    // MARK: view to session

    public nonisolated func textStorage(_ textStorage: NSTextStorage, didProcessEditing editedMask: NSTextStorage.EditActions, range editedRange: NSRange, changeInLength delta: Int) {
        guard editedMask.contains(.editedCharacters) else { return }
        let length = textStorage.length
        // The storage of a text view changes on the main thread only.
        MainActor.assumeIsolated {
            guard !isApplying else { return }
            cancelHeadingHighlight(clearPending: true)
            let start = editedRange.location, tail = length - editedRange.location - editedRange.length
            dirty = dirty.map { (min($0.start, start), min($0.tail, tail)) } ?? (start, tail)
        }
    }

    public func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        guard !isApplying else { return true }
        motion?.cancel()
        guard acceptsEdits else { return false }
        if view.markedTextRange != nil { return true }   // Read when the composition ends.
        guard allowsEdit(range) else { return false }
        if projection.isSimple(from: range.location, to: range.location + range.length, text: text) {
            typed = range.location..<(range.location + range.length)
            return true
        }
        let caret = view.selectedRange.length == 0 ? view.selectedRange.location : nil
        change(range.location, range.location + range.length, text, caret: caret)
        return false
    }

    fileprivate func allowsEdit(_ range: NSRange) -> Bool {
        guard acceptsEdits else { return false }
        if needsSync { sync() }
        readBack()
        if projection.protectedLine(from: range.location, to: NSMaxRange(range)) != nil {
            announceProtection()
            return false
        }
        return true
    }

    /// Changes that touch more than one block are made in the note first.
    @discardableResult private func change(_ from: Int, _ to: Int, _ text: String, caret: Int?) -> Bool {
        let edit = projection.edit(from: from, to: to, text: text, caret: caret, styles: commands?.pendingStyles, in: session.file)
        guard !edit.operations.isEmpty else { select(edit.caret, edit.caret); return false }
        do {
            try session.apply(edit.operations)
            sync()
            commands?.pendingStyles = nil
            select(edit.caret, edit.caret)
            publishSelection()
            textView?.scrollRangeToVisible(NSRange(location: min(edit.caret, projection.length), length: 0))
            return true
        } catch { failed(error); return false }
    }

    private func announceProtection() {
        announce(renderer.strings.protectedBlock)
    }

    private func failed(_ error: any Error) {
        if (error as? NoteOperationError)?.code == .protectedBlock { announceProtection(); return }
        onFailure(error as? NoteFailure ?? .service(message: ""))
    }

    public func textViewDidChange(_ view: UITextView) {
        guard !isApplying else { return }
        compositionChanged()
    }

    /// The old selection covers more than one block: take it out first, so that the composition stays in one paragraph.
    func willCompose() -> Bool {
        guard let textView, acceptsEdits else { return false }
        if textView.markedTextRange != nil { return true }
        let range = textView.selectedRange
        guard allowsEdit(range) else { return false }
        guard range.length > 0 || !projection.lines[projection.lineIndex(at: range.location)].isEditable,
              !projection.isSimple(from: range.location, to: range.location + range.length, text: "x") else { return true }
        return change(range.location, range.location + range.length, range.length == 0 ? "\n" : "", caret: nil)
    }

    func compositionChanged() {
        guard let textView, !isApplying else { return }
        if textView.markedTextRange != nil {
            cancelHeadingHighlight()
            session.composition.setComposing(true)
            placeholder.isHidden = true
            return
        }
        readBack()
        publishSelection()
        if session.composition.isComposing { session.composition.setComposing(false) }
        layoutChanged()
    }

    /// Reads the paragraphs that the text view changed. The storage is right, and only the note is behind.
    private func readBack() {
        guard let textView, let dirty, textView.markedTextRange == nil else { return }
        // A keyboard may commit marked text without consulting the delegate.
        // Restore the projection even if both strings have the same length.
        guard acceptsEdits else { reset(); return }
        let typed = typed
        self.dirty = nil
        self.typed = nil
        let length = textView.textStorage.length, oldLength = projection.length
        let storage = textView.textStorage.mutableString
        guard let edit = projection.textEdit(touched: dirty.start..<max(dirty.start, oldLength - dirty.tail), typed: typed, newLength: length, newText: {
            storage.substring(with: NSRange(location: $0.lowerBound, length: $0.count))
        }) else { return }
        let first = projection.lineIndex(at: edit.from), last = projection.lineIndex(at: edit.to)
        let line = projection.lines[first], start = projection.start(of: first)
        let paragraph = first == last ? storage.substring(with: NSRange(location: start, length: max(0, line.length + length - oldLength))) : ""

        do {
            // Some input services mutate storage without asking the delegate first.
            if let protected = projection.protectedLine(from: edit.from, to: edit.to) {
                throw NoteOperationError(code: .protectedBlock, index: 0, blockID: protected.blockID)
            }
            if first == last, line.isEditable, !paragraph.contains("\n"), !paragraph.contains("\r") {
                let pending = commands?.pendingStyles
                let operations = projection.change(line: first, to: paragraph, edited: (edit.from - start)..<(edit.to - start), styles: pending, in: session.file)
                if operations.isEmpty { return }
                // A pause starts a new undo step.
                let now = ContinuousClock.now
                if let lastTyping, lastTyping.duration(to: now) > .seconds(1.5) { session.endTypingStep() }
                lastTyping = now
                try session.apply(operations, coalesce: true)
                lastRevision = session.revision
                if line.blockID.isEmpty { projection = currentProjection }
                else if let block = session.file.block(id: line.blockID) { projection.update(line: first, block: block) }
                commands?.pendingStyles = nil
                let isSame = projection.lines[first].text.utf16.elementsEqual(paragraph.utf16)
                if !isSame {
                    // For example a protected character that was pasted.
                    lastRevision = .max
                    resync(oldRange: first..<(first + 1), storageEnd: start + paragraph.utf16.count)
                } else if pending != nil {
                    rerender(line: first)
                }
                return
            }
            let change = projection.edit(from: edit.from, to: edit.to, text: edit.text, in: session.file)
            if !change.operations.isEmpty { try session.apply(change.operations) }
            projection = currentProjection
            lastRevision = session.revision
            reset()
            select(change.caret, change.caret)
        } catch {
            // The note did not take it, for example after the rights ended. Show the note again.
            projection = currentProjection
            lastRevision = session.revision
            let kept = session.selection.flatMap { projection.exactRange(of: $0) }
            let caret = min(textView.selectedRange.location, projection.length)
            reset()
            select(kept?.lowerBound ?? caret, kept?.upperBound ?? caret)
            failed(error)
        }
    }

    private func resync(oldRange: Range<Int>, storageEnd: Int) {
        guard let textView else { return }
        let index = oldRange.lowerBound, start = projection.start(of: index), caret = textView.selectedRange.location
        edit { $0.replaceCharacters(in: NSRange(location: start, length: storageEnd - start), with: renderer.attributed(projection.lines[index])) }
        lastRevision = session.revision
        select(min(caret, projection.length), min(caret, projection.length))
    }

    /// The caret is at the start before the first tap. A tap there changes no selection, but the commands need one.
    public func textViewDidBeginEditing(_ view: UITextView) {
        guard !isApplying, dirty == nil, view.markedTextRange == nil else { return }
        publishSelection()
    }

    public func textViewDidChangeSelection(_ view: UITextView) {
        guard !isApplying, dirty == nil, view.markedTextRange == nil else { return }
        if session.composition.isComposing { compositionChanged(); return }
        let before = session.selection
        publishSelection()
        if session.selection != before {
            if commands?.pendingStyles != nil { commands?.pendingStyles = nil; updateTypingAttributes() }
            session.endTypingStep()
        }
    }

    // MARK: commands

    /// The selection as positions in the note. A command changes these, and the text view keeps the focus.
    private var selection: NoteSelection? {
        guard let textView else { return nil }
        return projection.selection(from: textView.selectedRange.location, to: textView.selectedRange.location + textView.selectedRange.length)
    }

    func apply(_ operations: @escaping @MainActor (NoteFile, NoteSelection) -> [NoteOperation]) {
        session.composition.whenSettled { [weak self] in
            guard let self, self.acceptsEdits else { return }
            self.readBack()
            guard let selection = self.selection else { return }
            let list = operations(self.session.file, selection)
            guard !list.isEmpty else { return }
            do {
                try self.session.apply(list)
                self.sync(selection: selection)
                self.publishSelection()
            } catch { self.failed(error) }
        }
    }

    func perform(_ commandID: String) {
        switch commandID {
        case NotesCommandID.undo: travel { $0.undo() }
        case NotesCommandID.redo: travel { $0.redo() }
        case NotesCommandID.dismissKeyboard: _ = textView?.window?.endEditing(true)
        default:
            if let textView, !session.composition.isComposing, !allowsEdit(textView.selectedRange) { return }
            if let flag = NoteEditing.flag(for: commandID), let textView, textView.selectedRange.length == 0 {
                session.composition.whenSettled { [weak self] in self?.togglePending(flag) }
            } else {
                apply { NoteEditing.operations(for: commandID, in: $0, selection: $1) }
            }
        }
    }

    private func togglePending(_ flag: NoteStyles.Flag) {
        guard acceptsEdits, let commands, let position = selection?.head else { return }
        var styles = commands.pendingStyles ?? NoteEditing.styles(at: position, in: session.file)
        let isOn = !styles[flag]
        if flag == .code, isOn { styles = NoteStyles() }
        styles[flag] = isOn
        if flag != .code, isOn { styles[.code] = false }
        commands.pendingStyles = styles
        updateTypingAttributes()
    }

    private func travel(_ step: @escaping @MainActor (NoteDocumentSession) -> Void) {
        session.composition.whenSettled { [weak self] in
            guard let self, self.acceptsEdits else { return }
            self.readBack()
            step(self.session)
            self.sync(selection: self.session.selection)
            self.publishSelection()
        }
    }

    func insert(_ blocks: [NoteBlock]) {
        session.composition.whenSettled { [weak self] in
            guard let self, self.acceptsEdits else { return }
            self.readBack()
            do {
                try self.session.apply(NoteEditing.insertion(of: blocks, in: self.session.file, selection: self.session.selection))
                self.sync()
                self.publishSelection()
            } catch { self.failed(error) }
        }
    }

    /// The same commands in the menu of a text selection.
    public func textView(_ view: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
        guard range.length > 0, acceptsEdits else { return UIMenu(children: suggestedActions) }
        let states = NoteEditing.states(in: session.file, selection: selection)
        let strings = renderer.strings
        let items: [(String, String, String)] = [
            (NotesCommandID.bold, strings.bold, "bold"), (NotesCommandID.italic, strings.italic, "italic"),
            (NotesCommandID.underline, strings.underline, "underline"), (NotesCommandID.strike, strings.strike, "strikethrough"),
            (NotesCommandID.code, strings.code, "chevron.left.forwardslash.chevron.right")
        ]
        let actions = items.map { id, label, image in
            let state: UIMenuElement.State = states[id] == .on ? .on : states[id] == .mixed ? .mixed : .off
            return UIAction(title: label, image: UIImage(systemName: image), state: state) { [weak self] _ in self?.perform(id) }
        }
        return UIMenu(children: suggestedActions + [UIMenu(title: strings.format, image: UIImage(systemName: "textformat"), children: actions)])
    }

    // MARK: taps on markers and tables

    private func lineIndex(at point: CGPoint) -> Int? {
        guard let textView, let layout = textView.textLayoutManager else { return nil }
        let inset = textView.textContainerInset
        let place = CGPoint(x: max(0, point.x - inset.left), y: point.y - inset.top)
        // A marker is outside of the frame of its paragraph, so the middle of the line is asked too.
        let middle = CGPoint(x: textView.textContainer.size.width / 2, y: place.y)
        guard place.y >= 0, let fragment = layout.textLayoutFragment(for: place) ?? layout.textLayoutFragment(for: middle), fragment.layoutFragmentFrame.maxY >= place.y,
              let content = layout.textContentManager else { return nil }
        return projection.lineIndex(at: content.offset(from: content.documentRange.location, to: fragment.rangeInElement.location))
    }

    private func isMarker(_ point: CGPoint, _ index: Int) -> Bool {
        guard let textView else { return false }
        let line = projection.lines[index]
        guard line.block.type == "checkListItem", let decoration = renderer.paragraphAttributes(line)[.noteDecoration] as? NoteDecoration else { return false }
        let x = decoration.isRightToLeft ? textView.bounds.width - textView.textContainerInset.right - point.x : point.x - textView.textContainerInset.left
        return x < decoration.indent && x > decoration.indent - 44
    }

    public func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard let textView else { return false }
        let point = touch.location(in: textView)
        guard acceptsEdits, session.composition.isComposing == false, let index = lineIndex(at: point) else { return false }
        let line = projection.lines[index]
        return !line.isProtected && (isMarker(point, index) || line.block.access == .table)
    }
    public func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { false }
    public func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool { other is UITapGestureRecognizer }

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        guard let textView, let index = lineIndex(at: gesture.location(in: textView)) else { return }
        let line = projection.lines[index]
        if isMarker(gesture.location(in: textView), index) { toggleCheck(line) } else if line.block.access == .table { openTable(line.blockID) }
    }

    private func toggleCheck(_ line: NoteEditorLine) {
        let isOn = line.block.props["checked"]?.boolValue == true
        apply { _, _ in [.update(id: line.blockID, blockType: nil, props: NoteJSONObject([("checked", .bool(!isOn))]))] }
    }

    func accessibilityActions() -> [UIAccessibilityCustomAction] {
        guard let textView, acceptsEdits else { return [] }
        let line = projection.lines[projection.lineIndex(at: textView.selectedRange.location)]
        if line.isProtected { return [] }
        if line.block.type == "checkListItem" {
            return [UIAccessibilityCustomAction(name: renderer.strings.toggleCheck) { [weak self] _ in self?.toggleCheck(line); return true }]
        }
        if line.block.access == .table {
            return [UIAccessibilityCustomAction(name: renderer.strings.editTable) { [weak self] _ in self?.openTable(line.blockID); return true }]
        }
        return []
    }

    func openTable(_ blockID: String) {
        guard !session.composition.isComposing else { return }
        if needsSync { sync() }
        if projection.lines.first(where: { $0.blockID.utf8.elementsEqual(blockID.utf8) })?.isProtected == true {
            announceProtection()
            return
        }
        guard let textView, case .table(let table)? = session.file.block(id: blockID)?.content else { return }
        var responder: UIResponder? = textView
        while let next = responder, !(next is UIViewController) { responder = next.next }
        guard let owner = responder as? UIViewController, owner.presentedViewController == nil else { return }
        let sheet = NoteTableEditor(table: table) { [weak self] cells in
            guard let self else { return }
            self.apply { file, _ in
                guard case .table(let current)? = file.block(id: blockID)?.content else { return [] }
                return cells.compactMap { cell, text in
                    guard let items = current[cell], let change = NoteInlineText.difference(from: NoteInlineText.plain(items), to: text) else { return nil }
                    return .replaceText(id: blockID, cell: cell, from: change.from, to: change.to, expect: change.expect, text: change.text)
                }
            }
        }
        .environment(\.notesStrings, renderer.strings)
        .environment(\.notesTheme, renderer.theme)
        owner.present(UIHostingController(rootView: sheet), animated: true)
    }
}

/// The cells of a table as text fields. All changes are one undo step.
struct NoteTableEditor: View {
    let table: NoteTableContent
    let onDone: @MainActor ([NoteCellIndex: String]) -> Void
    @State private var texts: [NoteCellIndex: String] = [:]
    @Environment(\.dismiss) private var dismiss
    @Environment(\.notesStrings) private var strings

    var body: some View {
        NavigationStack {
            Form {
                ForEach(0..<table.rowCount, id: \.self) { row in
                    Section {
                        ForEach(0..<table.columnCount(row: row), id: \.self) { column in
                            let cell = NoteCellIndex(row: row, column: column)
                            TextField(strings.cell(cell), text: Binding(
                                get: { texts[cell] ?? NoteInlineText.plain(table[cell] ?? []) }, set: { texts[cell] = $0 }), axis: .vertical)
                                .accessibilityLabel(strings.cell(cell))
                        }
                    }
                }
            }
            .navigationTitle(strings.editTable)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(strings.cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button(strings.done) { onDone(texts); dismiss() } }
            }
        }
    }
}

/// The large title. It tells the session when an input method composes, so that no half word is saved.
struct NoteTitleField: UIViewRepresentable {
    let session: NoteDocumentSession
    let text: String
    let isEditable: Bool
    let onReturn: @MainActor () -> Void
    @Environment(\.notesStrings) private var strings
    @Environment(\.notesTheme) private var theme

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UITextView {
        let view = NoteTitleTextView(usingTextLayoutManager: true)
        let coordinator = context.coordinator
        view.onUnmark = { [weak coordinator, weak view] in if let view { coordinator?.textViewDidChange(view) } }
        view.delegate = coordinator
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = true
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.accessibilityIdentifier = "notes.editor.title"
        let label = context.coordinator.placeholder
        label.textColor = .placeholderText
        label.adjustsFontForContentSizeCategory = true
        label.isAccessibilityElement = false
        view.addSubview(label)
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        let coordinator = context.coordinator
        if coordinator.session !== session {
            // The words of the last note go to that note.
            if view.markedTextRange != nil { view.unmarkText() }
            coordinator.session = session
            coordinator.shown = nil
        }
        coordinator.onReturn = onReturn
        // While a word is composed, not even the font may change.
        guard view.markedTextRange == nil else { return }
        let font = UIFontMetrics(forTextStyle: .title1).scaledFont(for: .systemFont(ofSize: 28, weight: .bold))
        if view.font != font { view.font = font }
        view.textColor = UIColor(theme.primaryText)
        view.isEditable = isEditable
        view.accessibilityLabel = strings.titlePlaceholder
        view.accessibilityHint = isEditable ? nil : strings.titleReadOnly
        view.accessibilityTraits.insert(.header)
        if !view.text.utf16.elementsEqual(text.utf16) {
            let selected = view.selectedRange
            view.text = text
            view.selectedRange = NSRange(location: min(selected.location, view.text.utf16.count), length: 0)
        }
        coordinator.shown = text
        coordinator.placeholder.font = font
        coordinator.placeholder.text = strings.titlePlaceholder
        coordinator.placeholder.sizeToFit()
        coordinator.placeholder.isHidden = !view.text.isEmpty
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > 0 else { return nil }
        return CGSize(width: width, height: ceil(uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height))
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        weak var session: NoteDocumentSession?
        /// The title on the screen. It can come from the list, and leaving the field does not write that one into the note.
        var shown: String?
        var onReturn: @MainActor () -> Void = {}
        let placeholder = UILabel()

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            if text == "\n" { onReturn(); return false }
            if text.contains(where: \.isNewline) {
                view.replaceSelection(with: text.components(separatedBy: .newlines).joined(separator: " "))
                return false
            }
            return true
        }

        func textViewDidChange(_ view: UITextView) {
            placeholder.isHidden = !view.text.isEmpty
            guard let session else { return }
            if view.markedTextRange != nil {
                session.composition.setComposing(true)
                (view as? NoteTitleTextView)?.fitComposition()
                return
            }
            if let shown, !shown.utf16.elementsEqual(view.text.utf16) {
                self.shown = view.text
                try? session.setTitle(view.text)
            }
            if session.composition.isComposing { session.composition.setComposing(false) }
        }

        func textViewDidEndEditing(_ view: UITextView) { textViewDidChange(view) }
    }
}

final class NoteTitleTextView: UITextView {
    var onUnmark: (@MainActor () -> Void)?

    /// A candidate is not in the note yet, so no document update measures the header again.
    func fitComposition() {
        let height = ceil(sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude)).height)
        guard bounds.width > 0, height != bounds.height else { return }
        invalidateIntrinsicContentSize()
        var parent = superview
        while let view = parent, !(view is NoteTextView) { parent = view.superview }
        parent?.setNeedsLayout()
    }

    override func unmarkText() {
        super.unmarkText()
        onUnmark?()
    }
}

private extension UITextView {
    func replaceSelection(with text: String) {
        if let range = selectedTextRange { replace(range, withText: text) }
    }
}
#endif
