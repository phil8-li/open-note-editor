import Foundation

struct LabFaultConfig: Equatable, Sendable {
    var isOffline: Bool = false
    var saveTimesOutAfterApplying: Bool = false
    var lateCallbackDelayMs: Int = 0
    var simulateConflictOnNextSave: Bool = false
    var revokeEditPermission: Bool = false
    var revokeFormatPermission: Bool = false
    var revokeCommentPermission: Bool = false
    var revokeArchivePermission: Bool = false
    var partialBatchMoveFailure: Bool = false
    var formatDelayMs: Int = 0
    var authorizeFormatDecision: Bool = true

    var hasActiveFault: Bool {
        isOffline
            || saveTimesOutAfterApplying
            || lateCallbackDelayMs > 0
            || simulateConflictOnNextSave
            || revokeEditPermission
            || revokeFormatPermission
            || revokeCommentPermission
            || revokeArchivePermission
            || partialBatchMoveFailure
            || formatDelayMs > 0
            || !authorizeFormatDecision
    }
}

struct NotesLabConfig: Equatable, Sendable {
    enum ToastPreset: String, Equatable, Sendable {
        case standard
        case error
        case large
    }

    var toastPreset: ToastPreset?
    var isDark: Bool = false
    var isRTL: Bool = false
    var isAX5: Bool = false
    var reduceMotion: Bool = false
    var reduceTransparency: Bool = false
    var fixedWidth: Double?
    var isWide: Bool = false
    var initialAccountSlot: Int = 0
    var useMobileUIChrome: Bool = true
    var openInitialNoteID: String?
    var interactiveFormatConsent: Bool = false
    var showQuickToastButton: Bool = false
    var holdToastClock: Bool = false
    var initialFaults: LabFaultConfig = LabFaultConfig()

    static func parse(arguments: [String] = ProcessInfo.processInfo.arguments) -> NotesLabConfig {
        let flags = Set(arguments)
        var config = NotesLabConfig()

        if flags.contains("toast-large") {
            config.toastPreset = .large
        } else if flags.contains("toast-error") {
            config.toastPreset = .error
        } else if flags.contains("toast") {
            config.toastPreset = .standard
        }

        config.isDark = flags.contains("dark")
        config.isRTL = flags.contains("rtl")
        config.isAX5 = flags.contains("ax5")
        config.reduceMotion = flags.contains("reduce-motion")
        config.reduceTransparency = flags.contains("reduce-transparency")

        if flags.contains("width-320") {
            config.fixedWidth = 320
        } else if flags.contains("width-390") {
            config.fixedWidth = 390
        } else if flags.contains("width-430") {
            config.fixedWidth = 430
        } else if flags.contains("wide") {
            config.isWide = true
            config.fixedWidth = 900
        }

        if flags.contains("account-b") {
            config.initialAccountSlot = 1
        }
        if flags.contains("native-chrome") {
            config.useMobileUIChrome = false
        }
        if flags.contains("open-note-1") {
            config.openInitialNoteID = "1"
        }
        if flags.contains("interactive-format-consent") {
            config.interactiveFormatConsent = true
        }
        if flags.contains("show-quick-toast") {
            config.showQuickToastButton = true
        }
        if flags.contains("toast-hold") {
            config.holdToastClock = true
        }

        var faults = LabFaultConfig()
        faults.isOffline = flags.contains("fault-offline")
        faults.saveTimesOutAfterApplying = flags.contains("fault-timeout")
        faults.lateCallbackDelayMs = flags.contains("fault-late-callback") ? 800 : 0
        faults.simulateConflictOnNextSave = flags.contains("fault-conflict")
        faults.revokeEditPermission = flags.contains("fault-revoke-edit")
        faults.revokeFormatPermission = flags.contains("fault-revoke-format")
        faults.revokeCommentPermission = flags.contains("fault-revoke-comment")
        faults.revokeArchivePermission = flags.contains("fault-revoke-archive")
        faults.partialBatchMoveFailure = flags.contains("fault-partial-move")
        faults.formatDelayMs = flags.contains("fault-stale-format") ? 1500 : 0
        faults.authorizeFormatDecision = !flags.contains("fault-decline-format")
        config.initialFaults = faults

        return config
    }
}

/// Test-only manual clock injected when the `toast-hold` launch argument is passed.
/// Suspends toast timer tasks via an explicit continuation until cancelled (e.g. by
/// `dismiss` or `setActiveScope`) rather than lengthening a numeric sleep duration.
actor LabManualToastClock {
    private var waiters: [UUID: CheckedContinuation<Void, any Error>] = [:]

    func sleep(for _: Duration) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, any Error>) in
                if Task.isCancelled {
                    cont.resume(throwing: CancellationError())
                } else {
                    waiters[id] = cont
                }
            }
        } onCancel: {
            Task { await self.cancel(id) }
        }
    }

    var pendingCount: Int {
        waiters.count
    }

    private func cancel(_ id: UUID) {
        waiters.removeValue(forKey: id)?.resume(throwing: CancellationError())
    }
}
