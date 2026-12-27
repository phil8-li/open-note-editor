#if canImport(UIKit)
import SwiftUI
import UIKit

struct NoteCommentsView: View {
    let model: NoteCommentsModel
    let anchor: NoteCommentAnchor?
    let chrome: any NotesChromeAdapter
    let copyLink: @MainActor () -> Void
    let onClose: @MainActor () -> Void

    private enum Target: Equatable {
        case new, reply(String), edit(thread: String, comment: String)
    }
    @State private var target: Target = .new
    @State private var text = ""
    @State private var usesSelection = true
    @FocusState private var isFocused: Bool
    @Environment(\.notesStrings) private var strings
    @Environment(\.notesTheme) private var theme

    var body: some View {
        NavigationStack {
            Group {
                if model.isRevoked {
                    ContentUnavailableView { Label(strings.commentsRevoked, systemImage: "lock") }.accessibilityIdentifier("notes.comments.revoked")
                } else {
                    list
                }
            }
            .background(theme.canvas)
            .navigationTitle(strings.comments)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button(strings.done, action: onClose).accessibilityIdentifier("notes.comments.done") }
            }
        }
        .task { await model.load() }
        .onChange(of: model.isRevoked) { _, isRevoked in if isRevoked { reset() } }
    }

    private var list: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                if model.threads.isEmpty {
                    if model.isLoading { ProgressView().frame(maxWidth: .infinity).padding() }
                    else { Text(model.failure.map { strings.text(for: $0) } ?? strings.commentsEmpty).foregroundStyle(theme.secondaryText).frame(maxWidth: .infinity).padding() }
                }
                ForEach(model.threads) { thread($0) }
            }
            .padding()
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { if model.capabilities.contains(.comment) { composer } }
    }

    private func thread(_ thread: NoteCommentThread) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                if let anchor = thread.anchor {
                    Text(verbatim: "“\(anchor.quote)”").font(.subheadline).italic().lineLimit(3)
                        .strikethrough(anchor.invalidation != nil)
                } else {
                    Text(strings.wholeNote).font(.subheadline)
                }
                Spacer()
                if thread.isResolved { Label(strings.resolved, systemImage: "checkmark.circle").font(.caption) }
            }
            .foregroundStyle(theme.secondaryText)
            if thread.anchor?.invalidation != nil {
                Label(strings.anchorRemoved, systemImage: "exclamationmark.triangle")
                    .font(.footnote)
                    .foregroundStyle(theme.destructive)
                    .accessibilityIdentifier("notes.comment.invalid.\(thread.id)")
            }
            ForEach(thread.comments) { row($0, thread) }
        }
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.card, in: RoundedRectangle(cornerRadius: theme.cardRadius))
    }

    private func row(_ comment: NoteComment, _ thread: NoteCommentThread) -> some View {
        // One list for long press, More, VoiceOver and the menu key.
        let actions = NoteCommentAction.available(for: comment, in: thread, capabilities: model.capabilities).map(contextAction)
        let run: @MainActor (String) -> Void = { perform($0, comment, thread) }
        let content = HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(verbatim: comment.authorName).font(.subheadline.weight(.semibold))
                    Text(comment.createdAt, style: .date).font(.caption).foregroundStyle(theme.secondaryText)
                }
                Text(verbatim: comment.text).font(.body)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("notes.comment.\(thread.id).\(comment.id)")
            NotesActionMenu(actions: actions, identifier: "notes.comment.more.\(comment.id)", onAction: run)
        }
        .contentShape(Rectangle())
        return chrome.contextActions(NotesContextChrome(targetID: comment.id, actions: actions, showsMoreButton: false) { _, id in run(id) }, content: AnyView(content))
    }

    private func contextAction(_ action: NoteCommentAction) -> NotesContextAction {
        func make(_ label: String, _ image: String) -> NotesContextAction { NotesContextAction(id: action.rawValue, label: label, systemImage: image, isEnabled: !model.isSubmitting) }
        switch action {
        case .reply: return make(strings.reply, "arrowshape.turn.up.left")
        case .copy: return make(strings.copy, "doc.on.doc")
        case .copyLink: return make(strings.copyLink, "link")
        case .edit: return make(strings.edit, "pencil")
        case .resolve: return make(strings.resolve, "checkmark.circle")
        case .reopen: return make(strings.reopen, "arrow.uturn.backward.circle")
        case .delete:
            return NotesContextAction(id: action.rawValue, label: strings.delete, systemImage: "trash", isDestructive: true, isEnabled: !model.isSubmitting,
                                      confirmation: NotesConfirmation(title: strings.deleteCommentTitle, message: strings.deleteCommentMessage, confirmLabel: strings.delete, cancelLabel: strings.cancel))
        }
    }

    private func perform(_ id: String, _ comment: NoteComment, _ thread: NoteCommentThread) {
        switch NoteCommentAction(rawValue: id) {
        case .reply?: target = .reply(thread.id); isFocused = true
        case .copy?: UIPasteboard.general.string = comment.text
        case .copyLink?: copyLink()
        case .edit?: target = .edit(thread: thread.id, comment: comment.id); text = comment.text; isFocused = true
        case .resolve?: Task { await model.submit(.setResolved(threadID: thread.id, true)) }
        case .reopen?: Task { await model.submit(.setResolved(threadID: thread.id, false)) }
        case .delete?: Task { await model.submit(.delete(threadID: thread.id, commentID: comment.id)) }
        case nil: break
        }
    }

    private var place: String {
        switch target {
        case .new: anchor != nil && usesSelection ? strings.commentOnSelection : strings.wholeNote
        case .reply: strings.reply
        case .edit: strings.edit
        }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let failure = model.failure, model.draft != nil {
                Text("\(strings.commentFailed) \(strings.text(for: failure))").font(.footnote).foregroundStyle(theme.destructive).accessibilityIdentifier("notes.comment.error")
            }
            HStack {
                if target == .new, anchor != nil {
                    Toggle(strings.commentOnSelection, isOn: $usesSelection).font(.footnote).accessibilityIdentifier("notes.comment.selection")
                } else {
                    Text(place).font(.footnote).foregroundStyle(theme.secondaryText)
                    Spacer()
                    if target != .new { Button(strings.cancel, action: reset).font(.footnote) }
                }
            }
            HStack(alignment: .bottom) {
                TextField(strings.addComment, text: $text, axis: .vertical)
                    .lineLimit(1...5)
                    .focused($isFocused)
                    .padding(10)
                    .background(theme.card, in: RoundedRectangle(cornerRadius: 12))
                    .accessibilityIdentifier("notes.comment.input")
                Button(action: submit) { Image(systemName: "arrow.up.circle.fill").font(.title2).frame(width: 44, height: 44) }
                    .disabled(model.isSubmitting || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityLabel(strings.send)
                    .accessibilityIdentifier("notes.comment.send")
            }
        }
        .padding()
        .background(.bar)
    }

    private func submit() {
        let change: NoteCommentChange
        switch target {
        case .new: change = .create(anchor: usesSelection ? anchor : nil, text: text)
        case .reply(let id): change = .reply(threadID: id, text: text)
        case .edit(let thread, let comment): change = .edit(threadID: thread, commentID: comment, text: text)
        }
        // The text stays until the host took it.
        Task { if await model.submit(change) { reset() } }
    }

    private func reset() {
        text = ""
        target = .new
        isFocused = false
        model.discardDraft()
    }
}
#endif
