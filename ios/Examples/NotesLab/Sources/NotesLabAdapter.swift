import Foundation
import MobileUI
import NotesUI

// MARK: - Pure NotesLab adapter mapping (no UIKit dependency)

extension NotesRoute {
    func destinationID(in scope: NoteScope) -> MobileDestinationID {
        let owner = LabKey.make(scope.accountID, scope.workspaceID)
        return switch self {
        case .allNotes: .init(scope: owner, namespace: "fixed", value: "all")
        case .archive: .init(scope: owner, namespace: "fixed", value: "archive")
        case .folder(let id): .init(scope: owner, namespace: "folder", value: id)
        case .note(let id, _): .init(scope: owner, namespace: "note", value: id)
        }
    }
}

enum LabKey {
    /// Length prefixes, so ("a/b", "c") and ("a", "b/c") stay different.
    static func make(_ parts: String...) -> String {
        parts.map { "\($0.utf8.count):\($0)" }.joined()
    }

    static func scopeKey(for scope: NoteScope) -> String {
        make(scope.accountID, scope.workspaceID)
    }

    static func documentKey(for scope: NoteScope, documentID: String) -> String {
        make(scope.accountID, scope.workspaceID, documentID)
    }
}

@MainActor
func toast(for feedback: NotesFeedback) -> MobileToast {
    let kind: MobileToast.Kind = switch feedback.kind {
    case .info: .info
    case .success: .success
    case .error: .error
    }
    let scopeKey = feedback.undoOperation.map { undo in
        let c = undo.context
        return switch undo.lifetime {
        case .scope: LabKey.make(c.scope.accountID, c.scope.workspaceID)
        case .document: LabKey.make(c.scope.accountID, c.scope.workspaceID, c.documentID)
        }
    }
    return MobileToast(
        id: feedback.id,
        kind: kind,
        message: feedback.message,
        action: feedback.undoOperation.map { undo in
            MobileToastAction(label: undo.label) {
                Task { await undo.perform() }
            }
        },
        scopeKey: scopeKey
    )
}

enum NotesLabChromeMapping {
    static func titleMetrics(_ metrics: NotesTitleMetrics) -> TitleHandoffMetrics {
        TitleHandoffMetrics(
            documentKey: metrics.documentKey,
            titleLastLineMaxY: metrics.titleLastLineMaxY,
            viewportTop: metrics.viewportTop
        )
    }

    static func commandSelection(_ selection: NotesCommandSelection) -> MobileCommandSelection {
        switch selection {
        case .off: .off
        case .on: .on
        case .mixed: .mixed
        }
    }

    static func command(_ command: NotesCommand) -> MobileCommand {
        MobileCommand(
            id: command.id,
            label: command.label,
            systemImage: command.systemImage,
            isEnabled: command.isEnabled,
            selection: commandSelection(command.selection)
        )
    }

    static func commandGroup(_ group: NotesCommandGroup) -> MobileCommandGroup {
        MobileCommandGroup(
            id: group.id,
            label: group.label,
            commands: group.commands.map(command)
        )
    }

    static func confirmation(_ confirmation: NotesConfirmation) -> MobileConfirmation {
        MobileConfirmation(
            title: confirmation.title,
            message: confirmation.message,
            confirmLabel: confirmation.confirmLabel,
            cancelLabel: confirmation.cancelLabel
        )
    }

    static func contextAction(_ action: NotesContextAction) -> MobileContextAction {
        MobileContextAction(
            id: action.id,
            label: action.label,
            systemImage: action.systemImage,
            role: action.isDestructive ? .destructive : .normal,
            isEnabled: action.isEnabled,
            confirmation: action.confirmation.map(confirmation)
        )
    }
}

/// Dismisses only a document-scoped toast belonging to `closedDocumentID` in `scope`.
/// Scope-scoped toasts (such as archive or move undo) remain active.
@MainActor
func dismissDocumentToastIfNeeded(
    controller: MobileToastController,
    scope: NoteScope,
    closedDocumentID: String
) {
    let closedKey = LabKey.documentKey(for: scope, documentID: closedDocumentID)
    if let current = controller.current,
       let scopeKey = current.scopeKey,
       scopeKey.utf8.elementsEqual(closedKey.utf8) {
        controller.dismiss(id: current.id)
    }
}

/// Builds sidebar destinations and their lookup table for one `NotesLibrary` snapshot.
func makeLabDestinations(
    library: NotesLibrary,
    scope: NoteScope
) -> (destinations: [MobileDestination], routes: [MobileDestinationID: NotesRoute]) {
    let activeCount = library.items.filter { !$0.isArchived }.count
    let archivedCount = library.items.filter { $0.isArchived }.count

    let allID = NotesRoute.allNotes.destinationID(in: scope)
    let archiveID = NotesRoute.archive.destinationID(in: scope)

    var destinations: [MobileDestination] = [
        MobileDestination(
            id: allID,
            label: "All Notes",
            icon: .symbols("tray", "tray.fill"),
            badge: .count(activeCount),
            isEnabled: true
        ),
        MobileDestination(
            id: archiveID,
            label: "Archive",
            icon: .symbols("archivebox", "archivebox.fill"),
            badge: archivedCount > 0 ? .count(archivedCount) : nil,
            isEnabled: true
        )
    ]
    var routes: [MobileDestinationID: NotesRoute] = [
        allID: .allNotes,
        archiveID: .archive
    ]

    for folder in library.folders {
        let route = NotesRoute.folder(id: folder.id)
        let id = route.destinationID(in: scope)
        let outline = folder.icon.systemImage.isEmpty ? "folder" : folder.icon.systemImage
        let filled = outline.hasSuffix(".fill") ? outline : "\(outline).fill"
        let iconPair: DestinationIconPair = (outline == filled)
            ? .symbols("folder", "folder.fill")
            : .symbols(outline, filled)
        destinations.append(
            MobileDestination(
                id: id,
                label: folder.name,
                icon: iconPair,
                badge: folder.noteCount > 0 ? .count(folder.noteCount) : nil,
                isEnabled: folder.capabilities.contains(.read)
            )
        )
        routes[id] = route
    }

    return (destinations, routes)
}

// MARK: - UIKit / SwiftUI Chrome Adapter

#if canImport(UIKit)
import Observation
import SwiftUI

enum NotesLabTheme {
    static func makeTheme() -> NotesTheme {
        var theme = NotesTheme()
        let libraryCanvas = DesignTokens.AdaptiveColor(
            light: DesignTokens.color.backgroundSecondary.lightRGBA,
            dark: DesignTokens.color.backgroundCanvas.darkRGBA,
            cssVar: ""
        )
        theme.canvas = libraryCanvas.color
        theme.card = DesignTokens.color.backgroundElevated.semantic.color
        theme.primaryText = DesignTokens.color.textIconPrimary.semantic.color
        theme.secondaryText = DesignTokens.color.textIconSecondary.semantic.color
        theme.accent = DesignTokens.color.borderFocus.semantic.color
        theme.destructive = DesignTokens.color.statusAlert.semantic.color
        theme.separator = DesignTokens.color.borderHairline.semantic.color
        theme.cardRadius = CGFloat(DesignTokens.radius.roles.cardPt)
        return theme
    }
}

@MainActor
@Observable
final class LabChromeMetrics {
    var bottomClearance: CGFloat = CGFloat(DesignTokens.component.headerHeight)
    private var stripHeight: CGFloat = CGFloat(DesignTokens.component.headerHeight)
    private var panelHeight: CGFloat = 0

    func updateStripHeight(_ height: CGFloat) {
        let clamped = max(0, height)
        guard abs(clamped - stripHeight) > 0.5 else { return }
        stripHeight = clamped
        bottomClearance = stripHeight + panelHeight
    }

    func updatePanelHeight(_ height: CGFloat) {
        let clamped = max(0, height)
        guard abs(clamped - panelHeight) > 0.5 else { return }
        panelHeight = clamped
        bottomClearance = stripHeight + panelHeight
    }
}

@MainActor
private struct LabHeightObserver: View {
    let onChange: @MainActor (CGFloat) -> Void

    var body: some View {
        GeometryReader { proxy in
            Color.clear
                .allowsHitTesting(false)
                .onAppear { onChange(proxy.size.height) }
                .onChange(of: proxy.size.height) { _, newValue in
                    onChange(newValue)
                }
        }
    }
}

@MainActor
struct MobileNotesChromeAdapter: NotesChromeAdapter {
    let contextPresenter: MobileContextActionPresenter
    let chromeMetrics: LabChromeMetrics

    func navigation(_ chrome: NotesNavigationChrome, content: AnyView) -> AnyView {
        let leading: MobileNavigationContainer<AnyView>.Leading = chrome.isRoot
            ? .root(openSidebar: chrome.openSidebar)
            : .detail
        // When a page supplies measured title metrics, forward them directly.
        // If a root collection does not supply metrics yet, show the inline title so the bar is not blank.
        let metrics: TitleHandoffMetrics?
        if let measured = chrome.titleMetrics {
            metrics = NotesLabChromeMapping.titleMetrics(measured)
        } else if chrome.isRoot && !chrome.title.isEmpty {
            metrics = TitleHandoffMetrics(
                documentKey: chrome.documentKey,
                titleLastLineMaxY: -1,
                viewportTop: 0
            )
        } else {
            metrics = nil
        }
        return AnyView(
            MobileNavigationContainer(
                title: chrome.title,
                documentKey: chrome.documentKey,
                leading: leading,
                metrics: metrics,
                share: chrome.share,
                moreActions: chrome.moreActions.map(NotesLabChromeMapping.contextAction),
                onMore: chrome.onMore
            ) {
                content
            }
        )
    }

    func bottomBar(_ chrome: NotesBottomBarChrome, content: AnyView) -> AnyView {
        let groups = chrome.groups.map(NotesLabChromeMapping.commandGroup)
        let dismiss = chrome.dismissKeyboard.map(NotesLabChromeMapping.command)
        let hasStrip = groups.contains(where: { !$0.commands.isEmpty }) || dismiss != nil
        let expectedStrip = hasStrip
            ? CGFloat(DesignTokens.interaction.touchTarget + DesignTokens.spacing.scale.sm)
            : 0
        let hasPanel = chrome.panel != nil
        let metrics = chromeMetrics
        return AnyView(
            content
                .onAppear {
                    metrics.updateStripHeight(expectedStrip)
                    if !hasPanel { metrics.updatePanelHeight(0) }
                }
                .onChange(of: expectedStrip) { _, newValue in
                    metrics.updateStripHeight(newValue)
                }
                .onChange(of: hasPanel) { _, open in
                    if !open { metrics.updatePanelHeight(0) }
                }
                .mobileBottomCommandBar(
                    groups: groups,
                    dismissKeyboard: dismiss,
                    onCommand: chrome.onCommand
                ) {
                    if let panel = chrome.panel {
                        panel.background(
                            LabHeightObserver { height in
                                metrics.updatePanelHeight(height)
                            }
                        )
                    } else {
                        EmptyView()
                    }
                }
        )
    }

    func contextActions(_ chrome: NotesContextChrome, content: AnyView) -> AnyView {
        // Note cards overlay More at top-trailing so two-column cards keep full width;
        // rows that supply an explicit identifier (e.g. comments) keep trailing placement.
        let placement: MobileContextMorePlacement = (chrome.moreButtonIdentifier == nil)
            ? .overlayTopTrailing
            : .trailing
        return AnyView(
            content.mobileContextActions(
                targetID: chrome.targetID,
                actions: chrome.actions.map(NotesLabChromeMapping.contextAction),
                presenter: contextPresenter,
                showsMoreButton: chrome.showsMoreButton,
                morePlacement: placement,
                moreButtonIdentifier: chrome.moreButtonIdentifier,
                onAction: chrome.onAction
            )
        )
    }
}

/// Keeps one concrete adapter type across renders while supporting runtime rollback
/// to `NativeNotesChrome`.
@MainActor
struct SwitchableNotesChromeAdapter: NotesChromeAdapter {
    let useMobileUI: Bool
    let mobile: MobileNotesChromeAdapter
    let native: NativeNotesChrome

    func navigation(_ chrome: NotesNavigationChrome, content: AnyView) -> AnyView {
        useMobileUI
            ? mobile.navigation(chrome, content: content)
            : native.navigation(chrome, content: content)
    }

    func bottomBar(_ chrome: NotesBottomBarChrome, content: AnyView) -> AnyView {
        useMobileUI
            ? mobile.bottomBar(chrome, content: content)
            : native.bottomBar(chrome, content: content)
    }

    func contextActions(_ chrome: NotesContextChrome, content: AnyView) -> AnyView {
        useMobileUI
            ? mobile.contextActions(chrome, content: content)
            : native.contextActions(chrome, content: content)
    }
}
#endif
