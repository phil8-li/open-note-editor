#if canImport(UIKit)
import Observation
import SwiftUI
import UIKit

extension NotesRoute {
    /// A folder and a note with the same id are different pages.
    var pageKey: String {
        switch self {
        case .allNotes: "all"
        case .archive: "archive"
        case .folder(let id): "folder:\(id)"
        case .note(let id, _): "note:\(id)"
        }
    }
    var noteID: String? { if case .note(let id, _) = self { id } else { nil } }
}

/// The open notes and collections of one account in one window.
@MainActor @Observable final class NotesFlowModel {
    let scope: NoteScope
    let library: NotesLibraryModel
    /// Only without a feedback handler of the app.
    private(set) var banner: NotesFeedback?

    @ObservationIgnored var handler: (@MainActor (NotesFeedback) -> Void)?
    @ObservationIgnored var strings = NotesStrings() {
        didSet {
            library.strings = strings
            for detail in details.values { detail.strings = strings }
        }
    }
    @ObservationIgnored private let host: any NotesHost
    @ObservationIgnored private let drafts: any NoteDraftStoring
    /// The key compares ids by their bytes, a String would not.
    @ObservationIgnored private var details: [NoteDocumentKey: NoteDetailModel] = [:]
    @ObservationIgnored private var closing: [NoteDocumentKey: Task<Void, Never>] = [:]
    @ObservationIgnored private var bannerTimer: Task<Void, Never>?
    @ObservationIgnored private(set) var isClosed = false

    init(host: any NotesHost, drafts: any NoteDraftStoring, scope: NoteScope) {
        self.host = host
        self.drafts = drafts
        self.scope = scope
        library = NotesLibraryModel(scope: scope, host: host)
        library.onFeedback = { [weak self] in self?.send($0) }
        library.settle = { [weak self] in await self?.settle($0) }
        library.versionChanged = { [weak self] id, old, new in self?.openDetail(id)?.versionChanged(from: old, to: new) }
    }

    private func key(_ id: String) -> NoteDocumentKey { NoteDocumentKey(scope: scope, documentID: id) }
    private func openDetail(_ id: String) -> NoteDetailModel? { details[key(id)] }

    func send(_ feedback: NotesFeedback) {
        guard !isClosed else { return }
        bannerTimer?.cancel()
        if let handler { banner = nil; handler(feedback); return }
        banner = feedback
        UIAccessibility.post(notification: .announcement, argument: feedback.message)
        guard !UIAccessibility.isVoiceOverRunning else { return }   // Stays until it is closed.
        #if DEBUG && targetEnvironment(simulator)
        // Standalone UI tests capture the banner before tapping Undo. A slow
        // screenshot must not dismiss it before the real button can be tapped.
        if feedback.undoOperation != nil,
           ProcessInfo.processInfo.environment["NOTES_STANDALONE_UITEST_HOLD_UNDO"] == "1" { return }
        #endif
        let isLarge = UITraitCollection.current.preferredContentSizeCategory.isAccessibilityCategory
        let seconds = feedback.undoOperation != nil || isLarge ? 8 : feedback.kind == .error ? 6 : 4
        bannerTimer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { self?.closeBanner(feedback.id) }
        }
    }
    func closeBanner(_ id: UUID) {
        guard banner?.id == id else { return }
        bannerTimer?.cancel()
        banner = nil
    }

    /// Called while a page is drawn, so nothing here is observed.
    func detail(_ id: String) -> NoteDetailModel {
        let key = key(id)
        if let detail = details[key] { return detail }
        let detail = NoteDetailModel(key: key, host: host, drafts: drafts, strings: strings) { [weak self] in self?.send($0) }
        detail.onSaved = { [weak self] in self?.library.noteSaved($0, version: $1, file: $2) }
        details[key] = detail
        return detail
    }

    /// The last visit of the same note may still write. If it cannot, its model has the only copy of the text, and it comes back.
    func claim(_ id: String) async -> NoteDetailModel? {
        await closing[key(id)]?.value
        guard !isClosed, !Task.isCancelled else { return nil }
        return detail(id)
    }

    func open(_ id: String) async {
        guard !isClosed else { return }
        await openDetail(id)?.open()
    }

    /// Notes that are not on the stack any more. A canceled swipe back does not change the path, so its note stays open.
    func pathChanged(_ path: [NotesRoute]) {
        let open = Set(path.compactMap(\.noteID).map(key))
        for (key, detail) in details where !open.contains(key) {
            details[key] = nil
            // Ends a composition, so that its text is in the note before the last save.
            if detail.session.composition.isComposing { _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
            if let undo = banner?.undoOperation, undo.lifetime == .document, undo.context.key == key { closeBanner(banner!.id) }
            closing[key] = Task { [weak self] in
                let isKept = await detail.finish()
                guard let self else { return }
                self.closing[key] = nil
                guard !isKept, !self.isClosed else { return }
                // This model has the only copy of the text. Opening the note shows it again.
                if self.details[key] == nil { self.details[key] = detail }
                self.send(NotesFeedback(id: UUID(), kind: .error, message: self.strings.draftFailed, undoOperation: nil))
            }
        }
    }

    private func settle(_ ids: Set<String>) async {
        for id in ids {
            if let detail = openDetail(id) { await detail.save() }
            await closing[key(id)]?.value
        }
    }

    func enteredBackground() {
        for detail in details.values {
            Task {
                await detail.session.flushDraft()
                await detail.save()
            }
        }
    }

    /// The account changed or the window closed. Late answers do nothing after this.
    func close() {
        guard !isClosed else { return }
        isClosed = true
        library.close()
        bannerTimer?.cancel()
        banner = nil
        for detail in details.values { Task { await detail.closeNow() } }
        details = [:]
    }
}

/// Collections and open notes. Owns the only NavigationStack of the content area. Use `.id(scope)`, so that another account starts new.
public struct NotesFlow: View {
    private let host: any NotesHost
    private let drafts: any NoteDraftStoring
    private let scope: NoteScope
    @Binding private var navigation: NotesNavigationState
    private let chrome: any NotesChromeAdapter
    private let openSidebar: (@MainActor () -> Void)?
    private let onNotesFeedback: (@MainActor (NotesFeedback) -> Void)?

    @State private var model: NotesFlowModel
    @Environment(\.notesStrings) private var strings
    @Environment(\.notesTheme) private var theme
    @Environment(\.scenePhase) private var scenePhase

    /// Without `onNotesFeedback`, a banner shows each message. With it, nothing is shown or announced here.
    public init(host: any NotesHost, drafts: any NoteDraftStoring, scope: NoteScope, navigation: Binding<NotesNavigationState>,
                chrome: any NotesChromeAdapter = NativeNotesChrome(), openSidebar: (@MainActor () -> Void)? = nil,
                onNotesFeedback: (@MainActor (NotesFeedback) -> Void)? = nil) {
        self.host = host
        self.drafts = drafts
        self.scope = scope
        _navigation = navigation
        self.chrome = chrome
        self.openSidebar = openSidebar
        self.onNotesFeedback = onNotesFeedback
        _model = State(initialValue: NotesFlowModel(host: host, drafts: drafts, scope: scope))
    }

    public var body: some View {
        let _ = connect()
        NavigationStack(path: $navigation.path) {
            page(navigation.root, isRoot: true)
                .id(navigation.root)
                .navigationDestination(for: NotesRoute.self) { page($0, isRoot: false) }
        }
        .tint(theme.accent)
        .task(id: ObjectIdentifier(model)) { await model.library.load() }
        .onAppear {
            // A tab view can take the flow away and bring it back.
            if model.isClosed { model = NotesFlowModel(host: host, drafts: drafts, scope: scope) }
        }
        .onDisappear { model.close() }
        .onChange(of: navigation.path) { _, path in model.pathChanged(path) }
        .onChange(of: scenePhase) { _, phase in if phase == .background { model.enteredBackground() } }
    }

    private func connect() {
        model.handler = onNotesFeedback
        model.strings = strings
    }

    private func open(_ route: NotesRoute) { if navigation.path.last != route { navigation.path.append(route) } }

    @ViewBuilder private func page(_ route: NotesRoute, isRoot: Bool) -> some View {
        if let id = route.noteID {
            NoteDetailPage(id: id, flow: model, chrome: chrome) {
                if navigation.path.last == route { navigation.path.removeLast() }
            }
        } else {
            NotesCollectionView(route: route, isRoot: isRoot, model: model.library, chrome: chrome, openSidebar: openSidebar, open: open,
                                banner: AnyView(NotesBannerHost(model: model)))
        }
    }
}

/// Takes its note once. A page that is on its way out can be drawn again, and must not open the note a second time.
private struct NoteDetailPage: View {
    let id: String
    let flow: NotesFlowModel
    let chrome: any NotesChromeAdapter
    let leave: @MainActor () -> Void
    @State private var detail: NoteDetailModel?

    var body: some View {
        Group {
            if let detail { NoteDetailView(detail: detail, flow: flow, chrome: chrome, leave: leave).id(ObjectIdentifier(detail)) } else { Color.clear }
        }
        .task { if detail == nil || detail?.session.isClosed == true { detail = await flow.claim(id) } }
    }
}
#endif
