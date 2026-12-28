#if canImport(UIKit)
import SwiftUI
import UIKit

/// The one message of an app that does not take the feedback itself.
struct NotesFeedbackBanner: View {
    let feedback: NotesFeedback
    let onClose: @MainActor () -> Void
    @Environment(\.notesTheme) private var theme
    @Environment(\.notesStrings) private var strings
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
        layout {
            Label {
                Text(feedback.message).font(.subheadline).foregroundStyle(theme.primaryText).fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: feedback.kind == .error ? "exclamationmark.triangle" : feedback.kind == .success ? "checkmark.circle" : "info.circle")
                    .foregroundStyle(feedback.kind == .error ? theme.destructive : theme.accent)
            }
            Spacer(minLength: 0)
            HStack(spacing: 4) {
                if let undo = feedback.undoOperation {
                    Button(undo.label) {
                        onClose()   // First, so that the answer of the undo is not closed with this one.
                        Task { await undo.perform() }
                    }
                    .font(.subheadline.weight(.semibold))
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityIdentifier("notes.feedback.action")
                }
                Button(action: onClose) { Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle()) }
                    .accessibilityLabel(strings.close)
                    .accessibilityIdentifier("notes.feedback.close")
            }
        }
        .padding(.leading, 16)
        .padding(.trailing, 4)
        .padding(.vertical, 4)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: theme.cardRadius))
        .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
        .padding(.horizontal, 16)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("notes.feedback")
        .accessibilityAction(.escape, onClose)
    }
}

/// Stands in the content of a page, so it is above the bar, an open panel and the keyboard, whatever their height is.
struct NotesBannerHost: View {
    let model: NotesFlowModel

    var body: some View {
        if let banner = model.banner {
            NotesFeedbackBanner(feedback: banner) { model.closeBanner(banner.id) }
                .id(banner.id)
                .padding(.bottom, 12)
                .transition(.opacity)
        }
    }
}
#endif
