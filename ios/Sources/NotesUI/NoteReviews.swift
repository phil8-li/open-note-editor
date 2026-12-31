#if canImport(UIKit)
import SwiftUI
import UIKit

enum FormatPressEvent {
    case began(CGPoint, UIWindow?)
    case released
    case cancelled
}

private final class FormatPressAnchorBox: @unchecked Sendable {
    weak var view: UIView?
}

private struct FormatPressAnchorView: UIViewRepresentable {
    let box: FormatPressAnchorBox

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = false
        box.view = view
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        box.view = uiView
    }
}

/// Shows what a format would change. Nothing changes before Apply.
public struct FormatReview: View {
    private let model: NoteFormatModel
    private var onConfirm: (@MainActor () -> Void)?
    private var onClose: (@MainActor () -> Void)?
    private var onPress: (@MainActor (FormatPressEvent) -> Void)?
    @State private var isPressing = false
    @State private var pressAnchor = FormatPressAnchorBox()
    @State private var error: NoteFormatError?
    @Environment(\.notesStrings) private var strings
    @Environment(\.notesTheme) private var theme

    public init(model: NoteFormatModel) {
        self.model = model
    }

    init(model: NoteFormatModel, onConfirm: @escaping @MainActor () -> Void, onClose: @escaping @MainActor () -> Void,
         onPress: (@MainActor (FormatPressEvent) -> Void)? = nil) {
        self.onPress = onPress
        self.model = model
        self.onConfirm = onConfirm
        self.onClose = onClose
    }

    private func cancel() {
        if isPressing {
            isPressing = false
            onPress?(.cancelled)
        }
        model.cancel()
        onClose?()
    }

    private func confirm() {
        if let onConfirm { onConfirm(); return }
        Task {
            do { try await model.confirm() } catch { self.error = error as? NoteFormatError }
        }
    }

    public var body: some View {
        VStack(spacing: 0) {
            content.frame(maxWidth: .infinity, maxHeight: .infinity)
            Divider()
            HStack(spacing: 12) {
                Button(strings.cancel, role: .cancel, action: cancel)
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("notes.format.cancel")
                Spacer()
                if case .reviewing(let proposal) = model.phase {
                    Button(strings.apply, action: confirm)
                        .buttonStyle(.borderedProminent)
                        .disabled(model.isStale || !proposal.hunks.contains { $0.decision == .accepted })
                        .accessibilityIdentifier("notes.format.confirm")
                        .background(FormatPressAnchorView(box: pressAnchor))
                        .simultaneousGesture(DragGesture(minimumDistance: 0, coordinateSpace: .local)
                            .onChanged { value in
                                guard !isPressing else { return }
                                isPressing = true
                                if let view = pressAnchor.view {
                                    onPress?(.began(view.convert(value.startLocation, to: nil), view.window))
                                } else {
                                    onPress?(.began(value.startLocation, nil))
                                }
                            }
                            .onEnded { value in
                                guard isPressing else { return }
                                isPressing = false
                                let dx = value.translation.width, dy = value.translation.height
                                let inside = pressAnchor.view.map { $0.bounds.insetBy(dx: -24, dy: -24).contains(value.location) }
                                    ?? (dx * dx + dy * dy <= 44 * 44)
                                onPress?(inside ? .released : .cancelled)
                            })
                        .onDisappear {
                            if isPressing {
                                isPressing = false
                                onPress?(.cancelled)
                            }
                        }
                } else if case .failed = model.phase {
                    Button(strings.retry) { model.request() }
                        .buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("notes.format.retry")
                }
            }
            .controlSize(.large)
            .padding()
        }
        .background(theme.canvas)
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .idle: Color.clear
        case .waitingForComposition: progress(strings.formatWaiting)
        case .authorizing: progress(strings.formatAsking)
        case .requesting: progress(strings.formatWorking)
        case .declined: message(strings.formatDeclined, "hand.raised")
        case .failed(let error): message(strings.text(for: error, service: model.serviceFailure), "exclamationmark.triangle")
        case .reviewing(let proposal): review(proposal)
        }
    }

    private func progress(_ text: String) -> some View {
        VStack(spacing: 16) { ProgressView(); Text(text).font(.body).multilineTextAlignment(.center) }.padding()
    }
    private func message(_ text: String, _ image: String) -> some View {
        ContentUnavailableView { Label(text, systemImage: image) }.accessibilityIdentifier("notes.format.message")
    }

    private func review(_ proposal: NoteFormatProposal) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Label(proposal.request.extent == .wholeDocument ? strings.formatWholeNote : strings.formatSelection, systemImage: "info.circle")
                    .font(.subheadline)
                    .foregroundStyle(theme.secondaryText)
                    .accessibilityIdentifier("notes.format.extent")
                if model.isStale || error != nil || model.serviceFailure != nil {
                    Label(model.isStale ? strings.formatStale : model.serviceFailure.map { strings.text(for: $0) } ?? strings.text(for: error ?? .stale, service: nil),
                          systemImage: "exclamationmark.triangle")
                        .font(.subheadline)
                        .foregroundStyle(theme.destructive)
                        .accessibilityIdentifier("notes.format.message")
                }
                HStack {
                    Button(strings.acceptAll) { model.decideAll(.accepted) }.accessibilityIdentifier("notes.format.accept-all")
                    Spacer()
                    Button(strings.rejectAll) { model.decideAll(.rejected) }.accessibilityIdentifier("notes.format.reject-all")
                }
                .buttonStyle(.bordered)
                ForEach(proposal.hunks) { hunk in
                    NoteFormatHunkView(hunk: hunk) { model.decide($0, hunkID: hunk.id) }
                }
            }
            .padding()
        }
    }
}

private struct NoteFormatHunkView: View {
    let hunk: NoteFormatHunk
    let onDecide: @MainActor (NoteFormatHunk.Decision) -> Void
    @Environment(\.notesStrings) private var strings
    @Environment(\.notesTheme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(strings.before).font(.caption).foregroundStyle(theme.secondaryText)
            NoteBlockPreview(block: hunk.before)
            Divider()
            Text(strings.after).font(.caption).foregroundStyle(theme.secondaryText)
            ForEach(hunk.after.indices, id: \.self) { NoteBlockPreview(block: hunk.after[$0]) }
            HStack {
                decision(strings.accept, .accepted, "checkmark")
                decision(strings.reject, .rejected, "xmark")
            }
        }
        .padding()
        .background(theme.card, in: RoundedRectangle(cornerRadius: theme.cardRadius))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("notes.format.hunk.\(hunk.id)")
    }

    private func decision(_ label: String, _ value: NoteFormatHunk.Decision, _ image: String) -> some View {
        Button { onDecide(hunk.decision == value ? .pending : value) } label: {
            Label(label, systemImage: hunk.decision == value ? "\(image).circle.fill" : "\(image).circle").frame(minHeight: 36)
        }
        .buttonStyle(.bordered)
        .tint(hunk.decision == value ? theme.accent : theme.secondaryText)
        .accessibilityAddTraits(hunk.decision == value ? .isSelected : [])
        .accessibilityIdentifier("notes.format.\(value == .accepted ? "accept" : "reject").\(hunk.id)")
    }
}

private struct NoteBlockPreview: View {
    let block: NoteBlock
    @Environment(\.notesTheme) private var theme

    private var marker: String? {
        switch block.type {
        case "bulletListItem": "•"
        case "numberedListItem": "1."
        case "checkListItem": "☐"
        default: nil
        }
    }
    private var font: Font {
        guard block.type == "heading" else { return .body }
        return (block.props["level"]?.intValue ?? 1) <= 2 ? .title3.bold() : .headline
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if let marker { Text(verbatim: marker).foregroundStyle(theme.secondaryText) }
            Text(verbatim: block.plainText ?? "").font(font).foregroundStyle(theme.primaryText)
        }
    }
}

/// What was heard stays visible next to the text that the person edits.
public struct DictationReview: View {
    @Binding private var draft: NoteDictationDraft
    private let onInsert: @MainActor () -> Void
    private let onDiscard: @MainActor () -> Void
    @Environment(\.notesStrings) private var strings
    @Environment(\.notesTheme) private var theme

    public init(draft: Binding<NoteDictationDraft>, onInsert: @escaping @MainActor () -> Void, onDiscard: @escaping @MainActor () -> Void) {
        _draft = draft
        self.onInsert = onInsert
        self.onDiscard = onDiscard
    }

    public var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(strings.rawTranscript).font(.headline)
                    Text(verbatim: draft.rawTranscript)
                        .textSelection(.enabled)
                        .foregroundStyle(theme.secondaryText)
                        .accessibilityIdentifier("notes.dictation.raw")
                    Text(strings.editedText).font(.headline).padding(.top, 8)
                    TextField(strings.editedText, text: $draft.editedText, axis: .vertical)
                        .lineLimit(3...)
                        .padding(12)
                        .background(theme.card, in: RoundedRectangle(cornerRadius: 12))
                        .accessibilityIdentifier("notes.dictation.edited")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
            }
            Divider()
            HStack {
                Button(strings.discard, role: .destructive, action: onDiscard)
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("notes.dictation.discard")
                Spacer()
                Button(strings.insertText, action: onInsert)
                    .buttonStyle(.borderedProminent)
                    .disabled(draft.editedText.isEmpty)
                    .accessibilityIdentifier("notes.dictation.insert")
            }
            .controlSize(.large)
            .padding()
        }
        .background(theme.canvas)
    }
}
#endif
