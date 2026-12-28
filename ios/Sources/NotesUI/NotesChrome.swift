#if canImport(UIKit)
import SwiftUI
import UIKit

public struct NotesNavigationChrome {
    public let title: String
    public let documentKey: String
    public let isRoot: Bool
    public let openSidebar: (@MainActor () -> Void)?
    /// Nil on a page where the adapter measures by itself.
    public let titleMetrics: NotesTitleMetrics?
    public let share: (@MainActor () -> Void)?
    public let moreActions: [NotesContextAction]
    public let onMore: @MainActor (String) -> Void

    public init(title: String, documentKey: String, isRoot: Bool, openSidebar: (@MainActor () -> Void)?, titleMetrics: NotesTitleMetrics?,
                share: (@MainActor () -> Void)?, moreActions: [NotesContextAction], onMore: @escaping @MainActor (String) -> Void) {
        self.title = title
        self.documentKey = documentKey
        self.isRoot = isRoot
        self.openSidebar = openSidebar
        self.titleMetrics = titleMetrics
        self.share = share
        self.moreActions = moreActions
        self.onMore = onMore
    }
}

public struct NotesBottomBarChrome {
    public let groups: [NotesCommandGroup]
    /// Nil when no software keyboard is up.
    public let dismissKeyboard: NotesCommand?
    /// The open Aa panel.
    public let panel: AnyView?
    public let onCommand: @MainActor (String) -> Void

    public init(groups: [NotesCommandGroup], dismissKeyboard: NotesCommand?, panel: AnyView?, onCommand: @escaping @MainActor (String) -> Void) {
        self.groups = groups
        self.dismissKeyboard = dismissKeyboard
        self.panel = panel
        self.onCommand = onCommand
    }
}

public struct NotesContextChrome {
    public let targetID: String
    public let actions: [NotesContextAction]
    public let showsMoreButton: Bool
    public let onAction: @MainActor (_ targetID: String, _ actionID: String) -> Void
    /// Nil = the adapter's own name for the button.
    public var moreButtonIdentifier: String?

    public init(targetID: String, actions: [NotesContextAction], showsMoreButton: Bool, onAction: @escaping @MainActor (_ targetID: String, _ actionID: String) -> Void,
                moreButtonIdentifier: String? = nil) {
        self.moreButtonIdentifier = moreButtonIdentifier
        self.targetID = targetID
        self.actions = actions
        self.showsMoreButton = showsMoreButton
        self.onAction = onAction
    }
}

/// Draws navigation, bottom bar and context actions around the content of NotesUI. Keep one type for the life of a NotesFlow.
@MainActor public protocol NotesChromeAdapter {
    func navigation(_ chrome: NotesNavigationChrome, content: AnyView) -> AnyView
    func bottomBar(_ chrome: NotesBottomBarChrome, content: AnyView) -> AnyView
    func contextActions(_ chrome: NotesContextChrome, content: AnyView) -> AnyView
}

/// System controls only.
public struct NativeNotesChrome: NotesChromeAdapter {
    public init() {}
    public func navigation(_ chrome: NotesNavigationChrome, content: AnyView) -> AnyView { AnyView(NativeNavigation(chrome: chrome, content: content)) }
    public func bottomBar(_ chrome: NotesBottomBarChrome, content: AnyView) -> AnyView { AnyView(NativeBottomBar(chrome: chrome, content: content)) }
    public func contextActions(_ chrome: NotesContextChrome, content: AnyView) -> AnyView { AnyView(NativeContextActions(chrome: chrome, content: content)) }
}

private struct NativeNavigation: View {
    let chrome: NotesNavigationChrome
    let content: AnyView
    @Environment(\.notesStrings) private var strings

    var body: some View {
        content
            .navigationTitle(chrome.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if chrome.isRoot, let open = chrome.openSidebar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(action: open) { Label(strings.openSidebar, systemImage: "sidebar.leading") }
                            .accessibilityIdentifier("notes.nav.sidebar")
                    }
                }
                if let metrics = chrome.titleMetrics {
                    // The large title in the note stays the one header for VoiceOver.
                    ToolbarItem(placement: .principal) {
                        Text(chrome.title)
                            .font(.headline)
                            .lineLimit(1)
                            .opacity(metrics.isTitleHidden && metrics.documentKey == chrome.documentKey ? 1 : 0)
                            .accessibilityHidden(true)
                            .accessibilityIdentifier("notes.nav.compact-title")
                    }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if let share = chrome.share {
                        Button(action: share) { Label(strings.share, systemImage: "square.and.arrow.up") }
                            .accessibilityIdentifier("notes.nav.share")
                    }
                    if !chrome.moreActions.isEmpty {
                        NotesActionMenu(actions: chrome.moreActions, identifier: "notes.nav.more", onAction: chrome.onMore)
                    }
                }
            }
    }
}

/// A More button. A destructive action asks before it runs.
struct NotesActionMenu: View {
    let actions: [NotesContextAction]
    let identifier: String
    let onAction: @MainActor (String) -> Void
    @State private var confirming: NotesContextAction?

    var body: some View {
        NotesMoreButton(actions: actions, identifier: identifier, confirming: $confirming, onAction: onAction)
            .modifier(NotesConfirmationModifier(action: $confirming, onAction: onAction))
    }
}

private struct NotesMoreButton: View {
    let actions: [NotesContextAction]
    let identifier: String
    @Binding var confirming: NotesContextAction?
    let onAction: @MainActor (String) -> Void
    @Environment(\.notesStrings) private var strings

    var body: some View {
        Menu {
            NotesActionButtons(actions: actions, confirming: $confirming, onAction: onAction)
        } label: {
            Label(strings.more, systemImage: "ellipsis")
                .labelStyle(.iconOnly)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)   // A symbol in a fixed place.
        .accessibilityIdentifier(identifier)
    }
}

private struct NotesActionButtons: View {
    let actions: [NotesContextAction]
    @Binding var confirming: NotesContextAction?
    let onAction: @MainActor (String) -> Void

    var body: some View {
        ForEach(actions) { action in
            Button(role: action.isDestructive ? .destructive : nil) {
                if action.confirmation != nil { confirming = action } else { onAction(action.id) }
            } label: {
                Label(action.label, systemImage: action.systemImage)
            }
            .disabled(!action.isEnabled)
            .accessibilityIdentifier("notes.action.\(action.id)")
        }
    }
}

private struct NotesConfirmationModifier: ViewModifier {
    @Binding var action: NotesContextAction?
    let onAction: @MainActor (String) -> Void

    func body(content: Content) -> some View {
        content.alert(action?.confirmation?.title ?? "", isPresented: Binding(get: { action != nil }, set: { if !$0 { action = nil } }), presenting: action) { action in
            Button(action.confirmation?.confirmLabel ?? action.label, role: action.isDestructive ? .destructive : nil) { onAction(action.id) }
                .accessibilityIdentifier("notes.confirm")
            Button(action.confirmation?.cancelLabel ?? "", role: .cancel) {}
        } message: { action in
            if let message = action.confirmation?.message { Text(message) }
        }
    }
}

private struct NativeContextActions: View {
    let chrome: NotesContextChrome
    let content: AnyView
    @State private var confirming: NotesContextAction?

    private func run(_ id: String) { chrome.onAction(chrome.targetID, id) }

    var body: some View {
        if chrome.actions.isEmpty {
            content
        } else {
            content
                .contextMenu { NotesActionButtons(actions: chrome.actions, confirming: $confirming, onAction: run) }
                .accessibilityActions { NotesActionButtons(actions: chrome.actions.filter(\.isEnabled), confirming: $confirming, onAction: run) }
                .overlay(alignment: .topTrailing) {
                    if chrome.showsMoreButton {
                        NotesMoreButton(actions: chrome.actions, identifier: chrome.moreButtonIdentifier ?? "notes.context.more.\(chrome.targetID)",
                                        confirming: $confirming, onAction: run)
                    }
                }
                .modifier(NotesConfirmationModifier(action: $confirming, onAction: run))   // One question for every way in.
        }
    }
}

private struct NativeBottomBar: View {
    let chrome: NotesBottomBarChrome
    let content: AnyView
    @Environment(\.notesTheme) private var theme

    var body: some View {
        content.safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                Divider()
                if let panel = chrome.panel { panel }
                HStack(spacing: 0) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 4) {
                            ForEach(chrome.groups) { group in
                                HStack(spacing: 4) {
                                    ForEach(group.commands) { NotesCommandButton(command: $0, onCommand: chrome.onCommand) }
                                }
                                .accessibilityElement(children: .contain)
                                .accessibilityLabel(group.label)
                                if group.id != chrome.groups.last?.id { Divider().frame(height: 24) }
                            }
                        }
                        .padding(.horizontal, 8)
                    }
                    if let dismiss = chrome.dismissKeyboard {
                        Divider().frame(height: 24)
                        NotesCommandButton(command: dismiss, onCommand: chrome.onCommand).padding(.horizontal, 4)
                    }
                }
                .frame(minHeight: 52)
            }
            .background(.bar)
        }
    }
}

/// Not focusable, so a tap keeps the selection of the text.
struct NotesCommandButton: View {
    let command: NotesCommand
    let onCommand: @MainActor (String) -> Void
    @Environment(\.notesTheme) private var theme
    @Environment(\.notesStrings) private var strings

    private var value: String {
        switch command.selection {
        case .off: ""
        case .on: strings.on
        case .mixed: strings.mixed
        }
    }

    var body: some View {
        Button { onCommand(command.id) } label: {
            Image(systemName: command.systemImage)
                .font(.body)
                .frame(minWidth: 44, minHeight: 44)
                .foregroundStyle(command.selection == .off ? theme.primaryText : theme.accent)
                .background {
                    RoundedRectangle(cornerRadius: 10).fill(theme.accent.opacity(command.selection == .on ? 0.16 : command.selection == .mixed ? 0.07 : 0))
                }
                .overlay(alignment: .bottom) {
                    if command.selection == .mixed { Capsule().fill(theme.accent).frame(width: 14, height: 2).padding(.bottom, 5) }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .accessibilityShowsLargeContentViewer { Label(command.label, systemImage: command.systemImage) }
        .disabled(!command.isEnabled)
        .opacity(command.isEnabled ? 1 : 0.35)
        .accessibilityLabel(command.label)
        .accessibilityValue(value)
        .accessibilityAddTraits(command.selection == .on ? .isSelected : [])
        .accessibilityIdentifier("notes.command.\(command.id)")
    }
}
#endif
