import NotesUI
import Observation
import SwiftUI
import UIKit

/// Only NotesUI: its own navigation, its own bars, and its own banner for feedback.
@main struct NotesStandaloneApp: App {
    var body: some Scene {
        WindowGroup { DemoRootView() }
    }
}

/// What the review of a dictation shares with the app behind it.
@MainActor @Observable final class DemoDictation {
    var isInserting = false
    var error: String?
}

struct DemoRootView: View {
    @State private var faults: Set<DemoFault>
    @State private var host: DemoHost
    private let drafts = NoteOfflineDraftStore(directory: URL.applicationSupportDirectory.appending(path: "Drafts"))
    @State private var scope = DemoHost.alpha
    @State private var navigation = NotesNavigationState()
    @State private var isShowingControls = false
    /// A new value loads the lists again.
    @State private var visit = 0
    @State private var dictation: NoteDictationDraft?
    /// Shown when the controls are gone. Two sheets at the same time do not work.
    @State private var nextDictation: NoteDictationDraft?
    @State private var dictationState = DemoDictation()
    @State private var probe = DemoPopProbe()

    init() {
        let faults = Set(DemoFault.allCases.filter { ProcessInfo.processInfo.arguments.contains($0.rawValue) })
        _faults = State(initialValue: faults)
        _host = State(initialValue: DemoHost(faults: faults))
        // The host starts new each time. An old draft would name versions that it does not know.
        try? FileManager.default.removeItem(at: URL.applicationSupportDirectory.appending(path: "Drafts"))
    }

    private struct Visit: Hashable { let scope: NoteScope; let count: Int }

    var body: some View {
        NotesFlow(host: host, drafts: drafts, scope: scope, navigation: $navigation, openSidebar: { isShowingControls = true })
            .id(Visit(scope: scope, count: visit))
            .sheet(isPresented: $isShowingControls, onDismiss: showDictation) { controls }
            .sheet(item: $dictation) { draft in
                DemoDictationSheet(draft: draft, state: dictationState, onInsert: insert, onDiscard: { dictation = nil })
            }
            .overlay(alignment: .top) { if probe.isActive { DemoPopLabel(probe: probe) } }
            .task { await probe.start() }
    }

    private var controls: some View {
        NavigationStack {
            Form {
                Section("Collections") {
                    Button("All notes") { go(.allNotes) }.accessibilityIdentifier("demo.all")
                    Button("Archive") { go(.archive) }.accessibilityIdentifier("demo.archive")
                }
                Section("Account") {
                    Picker("Account", selection: Binding(get: { scope }, set: { change(to: $0) })) {
                        Text("Alpha").tag(DemoHost.alpha)
                        Text("Beta").tag(DemoHost.beta)
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("demo.account")
                }
                Section("Dictation") {
                    Button("Review a sample transcript") {
                        let key = NoteDocumentKey(scope: scope, documentID: "2")
                        nextDictation = NoteDictationDraft(id: UUID(), key: key, rawTranscript: "um the fence is uh done", editedText: "\nThe fence is done.")
                        isShowingControls = false
                    }
                    .accessibilityIdentifier("demo.dictation")
                }
                Section("Faults") {
                    ForEach(DemoFault.allCases) { fault in
                        Toggle(fault.label, isOn: Binding(get: { faults.contains(fault) }, set: { set(fault, $0) })).accessibilityIdentifier("demo.fault.\(fault.rawValue)")
                    }
                }
            }
            .navigationTitle("Demo")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { isShowingControls = false }.accessibilityIdentifier("demo.done") } }
        }
    }

    private func set(_ fault: DemoFault, _ isOn: Bool) {
        if isOn { faults.insert(fault) } else { faults.remove(fault) }
        Task { await host.set(fault, isOn) }
    }

    private func go(_ root: NotesRoute) {
        navigation = NotesNavigationState(root: root)
        isShowingControls = false
    }

    private func change(to next: NoteScope) {
        navigation = NotesNavigationState()
        dictation = nil   // It belongs to the last account.
        nextDictation = nil
        scope = next
        isShowingControls = false
    }

    private func showDictation() {
        guard let next = nextDictation else { return }
        nextDictation = nil
        dictationState.error = nil
        dictation = next
    }

    /// The flow has no open note now, so this session is the only one for the note.
    private func insert(_ draft: NoteDictationDraft) {
        let state = dictationState
        guard !state.isInserting else { return }
        state.isInserting = true
        state.error = nil
        let host = host, drafts = drafts
        Task {
            defer { state.isInserting = false }
            let session = NoteDocumentSession(key: draft.key, host: host, drafts: drafts)
            await session.load()
            // The account can have changed, or the review can be closed, while the note was loading.
            @MainActor func isCurrent() -> Bool { dictation?.id == draft.id && scope == draft.key.scope }
            guard isCurrent() else { await session.close(); return }
            do {
                try session.insert(draft)
                await session.save()
                let isSaved = session.state == .clean
                // The transcript stays here, so the same words must not wait in the draft of the note too.
                if !isSaved { session.undo() }
                await session.close()
                guard isCurrent() else { return }
                if isSaved { dictation = nil; visit += 1 } else { state.error = "Not saved. Your transcript is still here." }
            } catch {
                await session.close()
                if isCurrent() { state.error = "Not inserted. Your transcript is still here." }
            }
        }
    }
}

/// Has the edited text itself, so that nothing outside can take it away before it is saved.
private struct DemoDictationSheet: View {
    @State var draft: NoteDictationDraft
    let state: DemoDictation
    let onInsert: @MainActor (NoteDictationDraft) -> Void
    let onDiscard: @MainActor () -> Void

    var body: some View {
        VStack(spacing: 0) {
            if let error = state.error { Text(error).foregroundStyle(.red).padding().accessibilityIdentifier("demo.dictation.error") }
            DictationReview(draft: $draft, onInsert: { onInsert(draft) }, onDiscard: onDiscard)
                .disabled(state.isInserting)   // An edit made now would not be in the saved note.
        }
        .interactiveDismissDisabled()
    }
}

/// Counts swipes back that were canceled or finished. Only with the launch argument "pop-probe", for the UI test.
@MainActor @Observable final class DemoPopProbe: NSObject {
    let isActive = ProcessInfo.processInfo.arguments.contains("pop-probe")
    private(set) var canceled = 0
    private(set) var finished = 0
    @ObservationIgnored private weak var stack: UINavigationController?

    func start() async {
        while isActive, stack == nil, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(200))
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            guard let found = scenes.compactMap({ Self.stack(in: $0.keyWindow?.rootViewController) }).first else { continue }
            stack = found
            found.interactivePopGestureRecognizer?.addTarget(self, action: #selector(swiped(_:)))
        }
    }

    private static func stack(in controller: UIViewController?) -> UINavigationController? {
        guard let controller else { return nil }
        if let stack = controller as? UINavigationController { return stack }
        for child in controller.children { if let stack = stack(in: child) { return stack } }
        return nil
    }

    @objc private func swiped(_ gesture: UIGestureRecognizer) {
        guard gesture.state == .began else { return }
        // The transition begins with the same event.
        Task { @MainActor [weak self] in
            self?.stack?.transitionCoordinator?.notifyWhenInteractionChanges { [weak self] context in
                if context.isCancelled { self?.canceled += 1 } else { self?.finished += 1 }
            }
        }
    }
}

private struct DemoPopLabel: View {
    let probe: DemoPopProbe
    var body: some View {
        Text(verbatim: "canceled \(probe.canceled), finished \(probe.finished)")
            .font(.caption2)
            .allowsHitTesting(false)
            .accessibilityIdentifier("demo.pop")
    }
}
