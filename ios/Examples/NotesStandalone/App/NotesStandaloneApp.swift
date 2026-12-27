import NotesUI
import SwiftUI

/// Only NotesUI: its own navigation, its own bars, and its own banner for feedback.
@main struct NotesStandaloneApp: App {
    var body: some Scene {
        WindowGroup { DemoRootView() }
    }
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
    @State private var dictationError: String?
    @State private var isInserting = false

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
            .sheet(isPresented: $isShowingControls) { controls }
            .sheet(item: $dictation) { _ in
                if let draft = Binding($dictation) {
                    VStack(spacing: 0) {
                        if let dictationError { Text(dictationError).foregroundStyle(.red).padding().accessibilityIdentifier("demo.dictation.error") }
                        DictationReview(draft: draft, onInsert: insertDictation, onDiscard: { dictation = nil })
                    }
                    .interactiveDismissDisabled()
                }
            }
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
                        isShowingControls = false
                        let key = NoteDocumentKey(scope: scope, documentID: "2")
                        dictationError = nil
                        Task {
                            try? await Task.sleep(for: .milliseconds(500))
                            dictation = NoteDictationDraft(id: UUID(), key: key, rawTranscript: "um the fence is uh done", editedText: "\nThe fence is done.")
                        }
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
        scope = next
        isShowingControls = false
    }

    /// The flow has no open note now, so this session is the only one for the note.
    private func insertDictation() {
        guard let draft = dictation, !isInserting else { return }
        isInserting = true
        dictationError = nil
        let host = host, drafts = drafts
        Task {
            defer { isInserting = false }
            let session = NoteDocumentSession(key: draft.key, host: host, drafts: drafts)
            await session.load()
            // The account or the text can have changed while the note was loading.
            guard dictation == draft, scope == draft.key.scope else { await session.close(); return }
            do {
                try session.insert(draft)
                await session.save()
                let isSaved = session.state == .clean
                // The transcript stays here, so the same words must not wait in the draft of the note too.
                if !isSaved { session.undo() }
                await session.close()
                guard dictation?.id == draft.id else { return }
                if isSaved { dictation = nil; visit += 1 } else { dictationError = "Not saved. Your transcript is still here." }
            } catch {
                await session.close()
                if dictation?.id == draft.id { dictationError = "Not inserted. Your transcript is still here." }
            }
        }
    }
}
