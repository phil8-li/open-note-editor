#if canImport(UIKit)
import MobileUI
import NotesUI
import SwiftUI
import UIKit

/// One root view per window scene. Owns the single `NotesNavigationState`, single
/// `MobileToastController`, single `MobileContextActionPresenter`, and single `LabSyntheticHost`.
struct NotesLabRootView: View {
    private let config: NotesLabConfig

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOverEnabled

    @State private var scope: NoteScope
    @State private var navigation: NotesNavigationState
    @State private var toastController: MobileToastController
    @State private var layerCoordinator: MobileLayerCoordinator
    @State private var contextPresenter: MobileContextActionPresenter
    @State private var chromeMetrics = LabChromeMetrics()
    @State private var host: LabSyntheticHost
    @State private var drafts: NoteOfflineDraftStore

    @State private var destinations: [MobileDestination] = []
    @State private var routeByDestination: [MobileDestinationID: NotesRoute] = [:]
    @State private var useMobileUIChrome: Bool
    @State private var faults: LabFaultConfig
    @State private var showControlsSheet = false
    @State private var activeNoteID: String?
    @State private var scopeTask: Task<Void, Never>?
    @State private var scopeGeneration: UInt64 = 0
    @State private var roundTripStatus: LabRoundTripStatus?
    @State private var harnessMessage: String = ""
    @State private var destinationIssueCount: Int = 0
    @State private var recentEvents: [LabHarnessEvent] = []
    @State private var didApplyLaunchPreset = false
    @State private var formatConsent = LabFormatConsent()
    @State private var flowEpoch: Int = 0

    init(config: NotesLabConfig) {
        self.config = config
        let account = LabAccount.all.indices.contains(config.initialAccountSlot)
            ? LabAccount.all[config.initialAccountSlot]
            : LabAccount.all[0]
        let initialScope = account.scope

        var initialNav = NotesNavigationState(root: .allNotes, path: [])
        if let openID = config.openInitialNoteID {
            initialNav.path = [.note(id: openID, parentFolderID: "1")]
        }

        let layers = MobileLayerCoordinator()
        let presenter = MobileContextActionPresenter(layers: layers)
        let controller = MobileToastController()
        controller.setActiveScope(LabKey.scopeKey(for: initialScope))

        let draftDir = Self.makeDraftDirectory()

        _scope = State(initialValue: initialScope)
        _navigation = State(initialValue: initialNav)
        _toastController = State(initialValue: controller)
        _layerCoordinator = State(initialValue: layers)
        _contextPresenter = State(initialValue: presenter)
        _host = State(initialValue: LabSyntheticHost(faults: config.initialFaults))
        _drafts = State(initialValue: NoteOfflineDraftStore(directory: draftDir))
        _useMobileUIChrome = State(initialValue: config.useMobileUIChrome)
        _faults = State(initialValue: config.initialFaults)
        _activeNoteID = State(initialValue: config.openInitialNoteID)
    }

    private static func makeDraftDirectory() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("NotesLabDrafts-\(UUID().uuidString)", isDirectory: true)
    }

    private var currentAccount: LabAccount {
        LabAccount.all.first(where: { $0.scope == scope }) ?? LabAccount.all[0]
    }

    private var hasSystemBack: Bool {
        !navigation.path.isEmpty
    }

    private var isViewingNote: Bool {
        if case .note = navigation.current { return true }
        return false
    }

    /// Measured dynamically from the active `MobileNotesChromeAdapter` bottom bar + expanded panel.
    private var toastBottomClearance: CGFloat {
        useMobileUIChrome ? chromeMetrics.bottomClearance : 0
    }

    private var chromeAdapter: SwitchableNotesChromeAdapter {
        SwitchableNotesChromeAdapter(
            useMobileUI: useMobileUIChrome,
            mobile: MobileNotesChromeAdapter(
                contextPresenter: contextPresenter,
                chromeMetrics: chromeMetrics
            ),
            native: NativeNotesChrome()
        )
    }

    private var activeTheme: NotesTheme {
        useMobileUIChrome ? NotesLabTheme.makeTheme() : NotesTheme()
    }

    var body: some View {
        configuredRoot
            .task {
                await configureHostConsentHandler()
                syncToastEnvironment()
                await reloadLibraryDestinations()
                applyLaunchToastPresetIfNeeded()
            }
            .onChange(of: navigation.current) { _, newRoute in
                handleRouteChange(to: newRoute)
            }
            .onChange(of: scenePhase) { _, _ in
                syncToastEnvironment()
            }
            .onChange(of: dynamicTypeSize) { _, _ in
                syncToastEnvironment()
            }
            .onChange(of: voiceOverEnabled) { _, _ in
                syncToastEnvironment()
            }
            .sheet(isPresented: $showControlsSheet) {
                LabControlsSheet(
                    currentAccount: currentAccount,
                    useMobileUIChrome: $useMobileUIChrome,
                    faults: $faults,
                    roundTripStatus: roundTripStatus,
                    destinationIssueCount: destinationIssueCount,
                    harnessMessage: harnessMessage,
                    recentEvents: recentEvents,
                    onFaultsChanged: { updated in
                        Task { await host.updateFaults(updated) }
                    },
                    onSelectAccount: { account in
                        showControlsSheet = false
                        switchAccount(to: account)
                    },
                    onInjectRemoteEdit: {
                        let expectedScope = scope
                        let activeHost = host
                        Task {
                            _ = await activeHost.injectRemoteEdit(in: expectedScope, documentID: "1")
                            guard scope == expectedScope else { return }
                            harnessMessage = "Injected remote edit on note 1."
                            await refreshHarnessDiagnostics()
                        }
                    },
                    onVerifyRoundTrip: {
                        Task {
                            await refreshHarnessDiagnostics()
                        }
                    },
                    onRunDoubleMoveCheck: {
                        let expectedScope = scope
                        Task {
                            harnessMessage = await runIsolatedDoubleMoveUndoCheck(in: expectedScope)
                            await refreshHarnessDiagnostics()
                        }
                    },
                    onEmitScopeToast: {
                        let undoID = UUID()
                        toastController.show(
                            MobileToast(
                                id: undoID,
                                kind: .info,
                                message: "Note archived",
                                action: MobileToastAction(label: "Undo") {
                                    harnessMessage = "Sample scope undo triggered."
                                },
                                scopeKey: LabKey.scopeKey(for: scope)
                            )
                        )
                    },
                    onEmitDocumentToast: {
                        let docID = activeNoteID ?? "1"
                        toastController.show(
                            MobileToast(
                                id: UUID(),
                                kind: .success,
                                message: "Demo format applied",
                                action: MobileToastAction(label: "Undo") {
                                    harnessMessage = "Sample document undo triggered."
                                },
                                scopeKey: LabKey.documentKey(for: scope, documentID: docID)
                            )
                        )
                    },
                    onReset: {
                        resetDemoState()
                    }
                )
                .task {
                    await refreshHarnessDiagnostics()
                }
            }
    }

    @ViewBuilder
    private var configuredRoot: some View {
        let base = GeometryReader { proxy in
            // Fixed-width launch arguments are preview frames, not device emulation.
            // Scale down to fit when narrower screens render e.g. `wide` (900 pt).
            let targetWidth = config.fixedWidth.map { CGFloat($0) } ?? proxy.size.width
            let scale = min(1, max(1, proxy.size.width) / max(1, targetWidth))
            let previewLimit: CGFloat = config.isWide ? 1024 : 900
            let targetHeight = config.fixedWidth == nil
                ? proxy.size.height
                : min(previewLimit, proxy.size.height / scale)

            shellWithChrome
                .frame(width: targetWidth, height: targetHeight)
                .scaleEffect(scale)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(DesignTokens.color.backgroundSecondary.semantic.color)
        .background(LabWindowAnchor(consent: formatConsent))
        .environment(\.layoutDirection, config.isRTL ? .rightToLeft : .leftToRight)
        .environment(\.mobileReduceMotionOverride, config.reduceMotion ? true : nil)
        .environment(\.mobileReduceTransparencyOverride, config.reduceTransparency ? true : nil)

        if config.isDark && config.isAX5 {
            base.preferredColorScheme(.dark).environment(\.dynamicTypeSize, .accessibility5)
        } else if config.isDark {
            base.preferredColorScheme(.dark)
        } else if config.isAX5 {
            base.environment(\.dynamicTypeSize, .accessibility5)
        } else {
            base
        }
    }

    private var shellWithChrome: some View {
        let expectedScope = scope
        let expectedEpoch = flowEpoch
        return VStack(spacing: 0) {
            if !isViewingNote {
                labUtilityStrip
            }
            AdaptiveNavigationShell(
                destinations: destinations,
                selection: navigation.activeCollection.destinationID(in: scope),
                hasSystemBack: hasSystemBack,
                onSelect: handleDestinationSelect
            ) { openSidebar in
                NotesFlow(
                    host: host,
                    drafts: drafts,
                    scope: scope,
                    navigation: $navigation,
                    chrome: chromeAdapter,
                    openSidebar: openSidebar,
                    onNotesFeedback: useMobileUIChrome
                        ? { feedback in
                            handleNotesFeedback(
                                feedback,
                                expectedScope: expectedScope,
                                expectedEpoch: expectedEpoch
                            )
                        }
                        : nil
                )
                .id(LabFlowIdentity(scope: scope, epoch: flowEpoch))
                .environment(\.notesTheme, activeTheme)
            }
            .environment(\.mobileLayerCoordinator, layerCoordinator)
        }
        .mobileToast(toastController, bottomClearance: toastBottomClearance)
    }

    private var labUtilityStrip: some View {
        HStack(spacing: 8) {
            Menu {
                ForEach(LabAccount.all) { account in
                    Button {
                        switchAccount(to: account)
                    } label: {
                        if account.scope == scope {
                            Label(account.displayName, systemImage: "checkmark")
                        } else {
                            Text(account.displayName)
                        }
                    }
                    .accessibilityIdentifier("lab.account.slot.\(account.slot)")
                }
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "person.crop.circle")
                    Text(currentAccount.displayName)
                        .lineLimit(1)
                }
                .font(DesignTokens.typography.scale.captionSemibold.role.font())
                .foregroundStyle(DesignTokens.color.textIconPrimary.semantic.color)
                .padding(.horizontal, 10)
                .frame(minHeight: 32)
                .background(
                    DesignTokens.color.backgroundElevated.semantic.color,
                    in: Capsule()
                )
            }
            .accessibilityLabel("Switch workspace")
            .accessibilityIdentifier("lab.account.menu")

            if !useMobileUIChrome {
                statusPill("Native Chrome", color: DesignTokens.color.textIconWarning.semantic.color)
                    .accessibilityIdentifier("lab.badge.native")
            }
            if faults.hasActiveFault {
                statusPill("Faults", color: DesignTokens.color.textIconAlert.semantic.color)
                    .accessibilityIdentifier("lab.badge.faults")
            }

            Spacer(minLength: 4)

            Button {
                showControlsSheet = true
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "slider.horizontal.3")
                    Text("Lab")
                        .lineLimit(1)
                }
                .font(DesignTokens.typography.scale.captionSemibold.role.font())
                .foregroundStyle(DesignTokens.color.textIconPrimary.semantic.color)
                .padding(.horizontal, 10)
                .frame(minHeight: 32)
                .background(
                    DesignTokens.color.backgroundElevated.semantic.color,
                    in: Capsule()
                )
            }
            .accessibilityLabel("Open NotesLab controls")
            .accessibilityIdentifier("lab.controls.open")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(DesignTokens.color.backgroundSecondary.semantic.color)
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(DesignTokens.color.borderHairline.semantic.color)
                .frame(height: 0.5)
        }
    }

    private func statusPill(_ title: String, color: Color) -> some View {
        Text(title)
            .font(DesignTokens.typography.scale.badge.role.font())
            .foregroundStyle(color)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(DesignTokens.color.backgroundElevated.semantic.color, in: Capsule())
    }

    // MARK: - Actions & lifecycle

    private func configureHostConsentHandler() async {
        guard config.interactiveFormatConsent else {
            await host.setFormatAuthorizationHandler(nil)
            return
        }
        let consent = formatConsent
        await host.setFormatAuthorizationHandler { request in
            await consent.ask(extent: request.extent)
        }
    }

    private func syncToastEnvironment() {
        let env = MobileToastEnvironment(
            isVoiceOverRunning: voiceOverEnabled || UIAccessibility.isVoiceOverRunning,
            isAccessibilitySize: dynamicTypeSize.isAccessibilitySize || config.isAX5,
            isSceneActive: scenePhase == .active
        )
        toastController.updateEnvironment(env)
    }

    private func handleDestinationSelect(_ destinationID: MobileDestinationID) -> Bool {
        guard destinationID.scope.utf8.elementsEqual(LabKey.scopeKey(for: scope).utf8),
              let destination = destinations.first(where: { $0.id == destinationID }),
              destination.isEnabled,
              let route = routeByDestination[destinationID] else {
            return false
        }
        navigation = NotesNavigationState(root: route, path: [])
        return true
    }

    private func handleNotesFeedback(
        _ feedback: NotesFeedback,
        expectedScope: NoteScope,
        expectedEpoch: Int
    ) {
        guard scope == expectedScope, flowEpoch == expectedEpoch else { return }
        if let undo = feedback.undoOperation, undo.context.scope != scope { return }
        toastController.show(toast(for: feedback))
        let generation = scopeGeneration
        Task {
            await reloadLibraryDestinations(expectedGeneration: generation)
        }
    }

    private func handleRouteChange(to newRoute: NotesRoute) {
        let previousNoteID = activeNoteID
        let nextNoteID: String?
        if case .note(let id, _) = newRoute {
            nextNoteID = id
        } else {
            nextNoteID = nil
        }

        if let closedID = previousNoteID, closedID != nextNoteID {
            dismissDocumentToastIfNeeded(
                controller: toastController,
                scope: scope,
                closedDocumentID: closedID
            )
            contextPresenter.dismiss()
        }
        activeNoteID = nextNoteID

        Task {
            await reloadLibraryDestinations()
        }
    }

    private func switchAccount(to account: LabAccount) {
        guard account.scope != scope else { return }
        scopeTask?.cancel()
        formatConsent.cancelIfPending()
        contextPresenter.dismiss()

        let targetScope = account.scope
        // Clear prior account destinations synchronously so a stale tap can never select them.
        destinations = []
        routeByDestination = [:]
        destinationIssueCount = 0
        scopeGeneration += 1
        let generation = scopeGeneration

        toastController.setActiveScope(LabKey.scopeKey(for: targetScope))
        activeNoteID = nil
        navigation = NotesNavigationState(root: .allNotes, path: [])
        scope = targetScope
        // Bumping epoch destroys the old NotesFlow (triggering model.close()) and rejects
        // any delayed feedback callbacks bound to the previous scope/epoch.
        flowEpoch += 1

        scopeTask = Task {
            await reloadLibraryDestinations(expectedGeneration: generation)
            await refreshHarnessDiagnostics()
        }
    }

    private func resetDemoState() {
        scopeTask?.cancel()
        formatConsent.cancelIfPending()
        contextPresenter.dismiss()

        // Replace host and draft directory completely so any in-flight save from the detached
        // NotesFlow only hits discarded instances and cannot resurrect old edits.
        let freshFaults = LabFaultConfig()
        faults = freshFaults
        host = LabSyntheticHost(faults: freshFaults)
        drafts = NoteOfflineDraftStore(directory: Self.makeDraftDirectory())
        destinations = []
        routeByDestination = [:]
        destinationIssueCount = 0
        scopeGeneration += 1
        let generation = scopeGeneration

        toastController.setActiveScope(nil)
        toastController.setActiveScope(LabKey.scopeKey(for: scope))
        navigation = NotesNavigationState(root: .allNotes, path: [])
        activeNoteID = nil
        flowEpoch += 1
        harnessMessage = "Demo data reset."

        scopeTask = Task {
            await configureHostConsentHandler()
            await reloadLibraryDestinations(expectedGeneration: generation)
            await refreshHarnessDiagnostics()
        }
    }

    private func reloadLibraryDestinations(expectedGeneration: UInt64? = nil) async {
        let currentScope = scope
        let generation = expectedGeneration ?? scopeGeneration
        let activeHost = host
        guard let library = try? await activeHost.library(in: currentScope),
              currentScope == scope,
              generation == scopeGeneration else {
            return
        }
        let built = makeLabDestinations(library: library, scope: currentScope)
        destinations = built.destinations
        routeByDestination = built.routes
        let issues = MobileDestinationValidator.issues(in: built.destinations)
        destinationIssueCount = issues.count
        assert(issues.isEmpty, "Invalid sidebar destinations detected in NotesLab.")
    }

    /// Runs rapid consecutive moves on an isolated host (leaving the live `NotesFlow` untouched),
    /// routes the stale `NotesFeedback` + `NotesUndoOperation` through `toast(for:)` and a local
    /// `MobileToastController`, and verifies the stale undo emits an `.error` without reverting move 2.
    private func runIsolatedDoubleMoveUndoCheck(in targetScope: NoteScope) async -> String {
        let isolatedHost = LabSyntheticHost()
        guard let lib = try? await isolatedHost.library(in: targetScope),
              let item = lib.items.first(where: { $0.id == "2" }) else {
            return "FAIL: missing note 2."
        }
        let originalFolder = item.folderID
        let firstFolder: String? = (originalFolder == "1") ? "2" : "1"
        let secondFolder: String? = nil

        let c1 = NoteOperationContext(scope: targetScope, documentID: "2", baseVersion: item.version, operationID: .make())
        guard let r1 = try? await isolatedHost.mutate(.move(toFolderID: firstFolder), items: [c1]).first,
              case .success(let v1) = r1.result else {
            return "FAIL: first move."
        }

        let c2 = NoteOperationContext(scope: targetScope, documentID: "2", baseVersion: v1, operationID: .make())
        guard let r2 = try? await isolatedHost.mutate(.move(toFolderID: secondFolder), items: [c2]).first,
              case .success = r2.result else {
            return "FAIL: second move."
        }

        let localToast = MobileToastController()
        localToast.setActiveScope(LabKey.scopeKey(for: targetScope))
        let tracker = LabUndoTracker()
        let staleCtx = NoteOperationContext(scope: targetScope, documentID: "2", baseVersion: v1, operationID: .make())
        let staleFeedback = NotesFeedback(
            id: UUID(),
            kind: .info,
            message: "Moved note",
            undoOperation: NotesUndoOperation(context: staleCtx, lifetime: .scope, label: "Undo") {
                let res = try? await isolatedHost.mutate(.move(toFolderID: originalFolder), items: [staleCtx]).first
                let outcomeKind: NotesFeedback.Kind
                if case .success = res?.result {
                    outcomeKind = .success
                } else {
                    outcomeKind = .error
                    tracker.errorCount += 1
                }
                localToast.show(
                    toast(for: NotesFeedback(id: UUID(), kind: outcomeKind, message: "Undo expired.", undoOperation: nil))
                )
                tracker.completed = true
            }
        )

        let mapped = toast(for: staleFeedback)
        localToast.show(mapped)
        let firstTap = localToast.performAction(id: mapped.id)
        let secondTap = localToast.performAction(id: mapped.id)

        for _ in 0..<40 where !tracker.completed {
            try? await Task.sleep(for: .milliseconds(25))
        }

        let finalFolder = await isolatedHost.folderID(for: "2", in: targetScope)
        if firstTap && !secondTap && tracker.errorCount == 1 && localToast.current?.kind == .error && finalFolder == secondFolder {
            return "PASS: moves=2 error=1 dedup=ok"
        }
        return "FAIL: first=\(firstTap) second=\(secondTap) error=\(tracker.errorCount)"
    }

    private func refreshHarnessDiagnostics() async {
        roundTripStatus = await host.verifyUnknownBlockRoundTrip(in: scope)
        recentEvents = await host.recentEvents()
    }

    private func applyLaunchToastPresetIfNeeded() {
        guard !didApplyLaunchPreset, let preset = config.toastPreset else { return }
        didApplyLaunchPreset = true
        let scopeKey = LabKey.scopeKey(for: scope)

        switch preset {
        case .standard:
            toastController.show(
                MobileToast(
                    id: UUID(),
                    kind: .success,
                    message: "Note archived",
                    action: MobileToastAction(label: "Undo") {},
                    scopeKey: scopeKey
                )
            )
        case .error:
            toastController.show(
                MobileToast(
                    id: UUID(),
                    kind: .error,
                    message: "Could not save changes. Your draft is kept on this device.",
                    action: MobileToastAction(label: "Retry") {},
                    scopeKey: scopeKey
                )
            )
        case .large:
            toastController.show(
                MobileToast(
                    id: UUID(),
                    kind: .info,
                    message: "Moved two notes to Field Notes. One remaining note could not be moved and stays selected for retry.",
                    action: MobileToastAction(label: "Undo Move") {},
                    scopeKey: scopeKey
                )
            )
        }
    }
}

private struct LabFlowIdentity: Hashable {
    let scope: NoteScope
    let epoch: Int
}

@MainActor
private final class LabUndoTracker {
    var errorCount = 0
    var completed = false
}

/// Captures the originating `UIWindow` for this scene without affecting layout or hit-testing.
private struct LabWindowAnchor: UIViewRepresentable {
    let consent: LabFormatConsent

    func makeUIView(context: Context) -> AnchorView {
        let view = AnchorView()
        view.isUserInteractionEnabled = false
        view.backgroundColor = .clear
        view.onWindow = { [weak consent] window in
            consent?.window = window
        }
        return view
    }

    func updateUIView(_ uiView: AnchorView, context: Context) {
        uiView.onWindow = { [weak consent] window in
            consent?.window = window
        }
        consent.window = uiView.window
    }

    final class AnchorView: UIView {
        var onWindow: ((UIWindow?) -> Void)?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            onWindow?(window)
        }
    }
}

/// Presents the synthetic local-formatter consent alert on top of the originating window's
/// topmost presented view controller, because `FormatReview` is already presented as a sheet
/// when `authorizeFormat` runs.
@MainActor
private final class LabFormatConsent {
    weak var window: UIWindow?
    private weak var activeAlert: UIAlertController?
    private var continuation: CheckedContinuation<Bool, Never>?

    func ask(extent: NoteFormatExtent) async -> Bool {
        cancelIfPending()

        let scopeText = (extent == .wholeDocument)
            ? "The entire note will be formatted using deterministic local demo rules."
            : "The selected blocks will be formatted using deterministic local demo rules."
        let message = "\(scopeText) No text leaves this device or is sent to a cloud model service."

        guard let presenter = await waitForTopPresenter(), !Task.isCancelled else {
            return false
        }

        return await withCheckedContinuation { cont in
            // Re-cancel in case another call arrived while waiting for the presenter.
            cancelIfPending()
            self.continuation = cont
            let alert = UIAlertController(
                title: "Synthetic Local Formatter",
                message: message,
                preferredStyle: .alert
            )
            alert.addAction(UIAlertAction(title: "Decline", style: .cancel) { [weak self] _ in
                self?.finish(false)
            })
            alert.addAction(UIAlertAction(title: "Allow", style: .default) { [weak self] _ in
                self?.finish(true)
            })
            self.activeAlert = alert
            presenter.present(alert, animated: true)
        }
    }

    func cancelIfPending() {
        if let alert = activeAlert {
            activeAlert = nil
            alert.dismiss(animated: false)
        }
        finish(false)
    }

    private func finish(_ allowed: Bool) {
        guard let cont = continuation else { return }
        continuation = nil
        activeAlert = nil
        cont.resume(returning: allowed)
    }

    private func waitForTopPresenter() async -> UIViewController? {
        for _ in 0..<20 {
            let root: UIViewController?
            if let window {
                root = window.rootViewController
            } else {
                let scene = UIApplication.shared.connectedScenes
                    .compactMap { $0 as? UIWindowScene }
                    .first { $0.activationState == .foregroundActive }
                    ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
                root = scene?.keyWindow?.rootViewController
            }
            var top = root
            while let next = top?.presentedViewController {
                top = next
            }
            if let top, !top.isBeingPresented, !top.isBeingDismissed {
                return top
            }
            try? await Task.sleep(for: .milliseconds(50))
            if Task.isCancelled { return nil }
        }
        return nil
    }
}

@MainActor
private struct LabControlsSheet: View {
    @Environment(\.dismiss) private var dismiss

    let currentAccount: LabAccount
    @Binding var useMobileUIChrome: Bool
    @Binding var faults: LabFaultConfig
    let roundTripStatus: LabRoundTripStatus?
    let destinationIssueCount: Int
    let harnessMessage: String
    let recentEvents: [LabHarnessEvent]

    let onFaultsChanged: @MainActor (LabFaultConfig) -> Void
    let onSelectAccount: @MainActor (LabAccount) -> Void
    let onInjectRemoteEdit: @MainActor () -> Void
    let onVerifyRoundTrip: @MainActor () -> Void
    let onRunDoubleMoveCheck: @MainActor () -> Void
    let onEmitScopeToast: @MainActor () -> Void
    let onEmitDocumentToast: @MainActor () -> Void
    let onReset: @MainActor () -> Void

    var body: some View {
        NavigationStack {
            List {
                Section("Diagnostics") {
                    LabeledContent("Destination validation issues", value: "\(destinationIssueCount)")
                        .accessibilityIdentifier("lab.diag.dest-issues")
                    if let status = roundTripStatus {
                        LabeledContent(
                            "Unknown block baseline",
                            value: status.matchesBaseline
                                ? "PASS (\(status.currentByteCount) B)"
                                : "FAIL (\(status.currentByteCount)/\(status.baselineByteCount) B)"
                        )
                        .accessibilityIdentifier("lab.diag.roundtrip")
                    }
                    if !harnessMessage.isEmpty {
                        Text(harnessMessage)
                            .font(.footnote)
                            .accessibilityIdentifier("lab.diag.message")
                    }
                }

                Section("Verification Actions") {
                    Button("Run rapid double-move stale-undo check", action: onRunDoubleMoveCheck)
                        .accessibilityIdentifier("lab.action.double-move")
                    Button("Verify unknown block round-trip", action: onVerifyRoundTrip)
                        .accessibilityIdentifier("lab.action.verify-roundtrip")
                    Button("Show sample scope toast", action: onEmitScopeToast)
                        .accessibilityIdentifier("lab.action.toast-scope")
                    Button("Show sample document toast", action: onEmitDocumentToast)
                        .accessibilityIdentifier("lab.action.toast-document")
                    Button("Inject remote edit on note 1", action: onInjectRemoteEdit)
                        .accessibilityIdentifier("lab.action.remote-edit")
                    Button("Reset demo data", role: .destructive, action: onReset)
                        .accessibilityIdentifier("lab.action.reset")
                }

                Section("Workspace") {
                    ForEach(LabAccount.all) { account in
                        Button {
                            onSelectAccount(account)
                        } label: {
                            HStack {
                                Text(account.displayName)
                                Spacer()
                                if account.scope == currentAccount.scope {
                                    Image(systemName: "checkmark")
                                }
                            }
                        }
                        .accessibilityIdentifier("lab.sheet.account.\(account.slot)")
                    }
                }

                Section("Chrome Adapter") {
                    Toggle("Use MobileUI Chrome Adapter", isOn: $useMobileUIChrome)
                        .accessibilityIdentifier("lab.toggle.mobileui-chrome")
                    Text("Disable to fall back to standalone NativeNotesChrome and built-in feedback banner.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }

                Section("Fault Injection") {
                    faultToggle("Offline mode", keyPath: \.isOffline, id: "lab.fault.offline")
                    faultToggle("Save times out after applying", keyPath: \.saveTimesOutAfterApplying, id: "lab.fault.timeout")
                    faultToggle("Conflict on next save", keyPath: \.simulateConflictOnNextSave, id: "lab.fault.conflict")
                    faultToggle("Partial batch move failure", keyPath: \.partialBatchMoveFailure, id: "lab.fault.partial-move")
                    faultToggle("Revoke edit permission", keyPath: \.revokeEditPermission, id: "lab.fault.revoke-edit")
                    faultToggle("Revoke format permission", keyPath: \.revokeFormatPermission, id: "lab.fault.revoke-format")
                    faultToggle("Revoke comment permission", keyPath: \.revokeCommentPermission, id: "lab.fault.revoke-comment")
                    faultToggle("Revoke archive permission", keyPath: \.revokeArchivePermission, id: "lab.fault.revoke-archive")
                    Toggle(
                        "Late callback delay (800 ms)",
                        isOn: Binding(
                            get: { faults.lateCallbackDelayMs > 0 },
                            set: { enabled in
                                faults.lateCallbackDelayMs = enabled ? 800 : 0
                                onFaultsChanged(faults)
                            }
                        )
                    )
                    .accessibilityIdentifier("lab.fault.late-callback")
                    Toggle(
                        "Stale auto-format delay (1500 ms)",
                        isOn: Binding(
                            get: { faults.formatDelayMs > 0 },
                            set: { enabled in
                                faults.formatDelayMs = enabled ? 1500 : 0
                                onFaultsChanged(faults)
                            }
                        )
                    )
                    .accessibilityIdentifier("lab.fault.stale-format")
                    faultToggle("Auto-approve local demo formatter", keyPath: \.authorizeFormatDecision, id: "lab.fault.authorize-format")
                }

                if !recentEvents.isEmpty {
                    Section("Recent Host Events") {
                        ForEach(recentEvents.prefix(8)) { event in
                            HStack {
                                Text(event.category)
                                Spacer()
                                Text(event.outcome)
                                    .foregroundStyle(.secondary)
                            }
                            .font(.footnote.monospaced())
                        }
                    }
                }
            }
            .navigationTitle("NotesLab Controls")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                        .accessibilityIdentifier("lab.controls.done")
                }
            }
        }
    }

    private func faultToggle(_ title: String, keyPath: WritableKeyPath<LabFaultConfig, Bool>, id: String) -> some View {
        Toggle(
            title,
            isOn: Binding(
                get: { faults[keyPath: keyPath] },
                set: { value in
                    faults[keyPath: keyPath] = value
                    onFaultsChanged(faults)
                }
            )
        )
        .accessibilityIdentifier(id)
    }
}
#endif
