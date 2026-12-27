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
    @State private var host: LabSyntheticHost
    @State private var drafts: NoteOfflineDraftStore

    @State private var destinations: [MobileDestination] = []
    @State private var routeByDestination: [MobileDestinationID: NotesRoute] = [:]
    @State private var useMobileUIChrome: Bool
    @State private var faults: LabFaultConfig
    @State private var showControlsSheet = false
    @State private var activeNoteID: String?
    @State private var scopeTask: Task<Void, Never>?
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

        let draftDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("NotesLabDrafts-\(UUID().uuidString)", isDirectory: true)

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

    private var currentAccount: LabAccount {
        LabAccount.all.first(where: { $0.scope == scope }) ?? LabAccount.all[0]
    }

    private var hasSystemBack: Bool {
        !navigation.path.isEmpty
    }

    /// Both collection and note detail screens render a bottom command bar via `NotesChromeAdapter`.
    private var toastBottomClearance: CGFloat {
        useMobileUIChrome ? CGFloat(DesignTokens.component.headerHeight) : 0
    }

    private var chromeAdapter: SwitchableNotesChromeAdapter {
        SwitchableNotesChromeAdapter(
            useMobileUI: useMobileUIChrome,
            mobile: MobileNotesChromeAdapter(contextPresenter: contextPresenter),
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
                        Task {
                            _ = await host.injectRemoteEdit(in: scope, documentID: "1")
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
                        Task {
                            harnessMessage = await host.runRapidDoubleMoveCheck(in: scope)
                            await reloadLibraryDestinations()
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
                        Task {
                            await host.resetAll()
                            faults = LabFaultConfig()
                            await host.updateFaults(faults)
                            toastController.setActiveScope(nil)
                            toastController.setActiveScope(LabKey.scopeKey(for: scope))
                            navigation = NotesNavigationState(root: .allNotes, path: [])
                            activeNoteID = nil
                            flowEpoch += 1
                            harnessMessage = "Demo data reset."
                            await reloadLibraryDestinations()
                            await refreshHarnessDiagnostics()
                        }
                    }
                )
                .task {
                    await refreshHarnessDiagnostics()
                }
            }
    }

    @ViewBuilder
    private var configuredRoot: some View {
        let base = shellWithChrome
            .frame(width: config.fixedWidth.map { CGFloat($0) })
            .frame(maxWidth: config.fixedWidth == nil ? .infinity : nil, maxHeight: .infinity)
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
        VStack(spacing: 0) {
            labUtilityStrip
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
                    onNotesFeedback: useMobileUIChrome ? handleNotesFeedback : nil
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
        guard let destination = destinations.first(where: { $0.id == destinationID }),
              destination.isEnabled,
              let route = routeByDestination[destinationID] else {
            return false
        }
        navigation = NotesNavigationState(root: route, path: [])
        return true
    }

    private func handleNotesFeedback(_ feedback: NotesFeedback) {
        toastController.show(toast(for: feedback))
        Task {
            await reloadLibraryDestinations()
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
        scopeTask = Task {
            // Pop any open note so NotesFlow can close its active session before `.id(scope)` swaps.
            if !navigation.path.isEmpty {
                navigation.path.removeAll()
                await Task.yield()
            }
            guard !Task.isCancelled else { return }

            toastController.setActiveScope(LabKey.scopeKey(for: targetScope))
            activeNoteID = nil
            navigation = NotesNavigationState(root: .allNotes, path: [])
            scope = targetScope
            await reloadLibraryDestinations()
            await refreshHarnessDiagnostics()
        }
    }

    private func reloadLibraryDestinations() async {
        let currentScope = scope
        guard let library = try? await host.library(in: currentScope),
              currentScope == scope else {
            return
        }
        let built = makeLabDestinations(library: library, scope: currentScope)
        destinations = built.destinations
        routeByDestination = built.routes
        let issues = MobileDestinationValidator.issues(in: built.destinations)
        destinationIssueCount = issues.count
        assert(issues.isEmpty, "Invalid sidebar destinations detected in NotesLab.")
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

/// Presents the synthetic local-formatter consent alert on top of the active scene's
/// topmost presented view controller, because `FormatReview` is already presented as a sheet
/// when `authorizeFormat` runs.
@MainActor
private final class LabFormatConsent {
    private weak var activeAlert: UIAlertController?
    private var continuation: CheckedContinuation<Bool, Never>?

    func ask(extent: NoteFormatExtent) async -> Bool {
        cancelIfPending()

        let scopeText = (extent == .wholeDocument)
            ? "The entire note will be formatted using deterministic local demo rules."
            : "The selected blocks will be formatted using deterministic local demo rules."
        let message = "\(scopeText) No text leaves this device or is sent to a cloud model service."

        guard let presenter = await waitForTopPresenter() else {
            return false
        }

        return await withCheckedContinuation { cont in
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
            let scene = UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .first { $0.activationState == .foregroundActive }
                ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
            var top = scene?.keyWindow?.rootViewController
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

private struct LabControlsSheet: View {
    @Environment(\.dismiss) private var dismiss

    let currentAccount: LabAccount
    @Binding var useMobileUIChrome: Bool
    @Binding var faults: LabFaultConfig
    let roundTripStatus: LabRoundTripStatus?
    let destinationIssueCount: Int
    let harnessMessage: String
    let recentEvents: [LabHarnessEvent]

    let onFaultsChanged: (LabFaultConfig) -> Void
    let onSelectAccount: (LabAccount) -> Void
    let onInjectRemoteEdit: () -> Void
    let onVerifyRoundTrip: () -> Void
    let onRunDoubleMoveCheck: () -> Void
    let onEmitScopeToast: () -> Void
    let onEmitDocumentToast: () -> Void
    let onReset: () -> Void

    var body: some View {
        NavigationStack {
            List {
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

                Section("Verification Actions") {
                    Button("Inject remote edit on note 1", action: onInjectRemoteEdit)
                        .accessibilityIdentifier("lab.action.remote-edit")
                    Button("Run rapid double-move stale-undo check", action: onRunDoubleMoveCheck)
                        .accessibilityIdentifier("lab.action.double-move")
                    Button("Verify unknown block round-trip", action: onVerifyRoundTrip)
                        .accessibilityIdentifier("lab.action.verify-roundtrip")
                    Button("Show sample scope toast", action: onEmitScopeToast)
                        .accessibilityIdentifier("lab.action.toast-scope")
                    Button("Show sample document toast", action: onEmitDocumentToast)
                        .accessibilityIdentifier("lab.action.toast-document")
                    Button("Reset demo data", role: .destructive, action: onReset)
                        .accessibilityIdentifier("lab.action.reset")
                }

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
