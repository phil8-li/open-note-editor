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
    @ObservationIgnored private var details: [String: NoteDetailModel] = [:]
    @ObservationIgnored private var closing: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private(set) var isClosed = false

    init(host: any NotesHost, drafts: any NoteDraftStoring, scope: NoteScope) {
        self.host = host
        self.drafts = drafts
        self.scope = scope
        library = NotesLibraryModel(scope: scope, host: host)
        library.onFeedback = { [weak self] in self?.send($0) }
        library.settle = { [weak self] in await self?.settle($0) }
        library.versionChanged = { [weak self] id, old, new in self?.details[id]?.versionChanged(from: old, to: new) }
    }

    func send(_ feedback: NotesFeedback) {
        guard !isClosed else { return }
        if let handler { banner = nil; handler(feedback) } else { banner = feedback }
    }
    func closeBanner(_ id: UUID) { if banner?.id == id { banner = nil } }

    /// Called while a page is drawn, so nothing here is observed.
    func detail(_ id: String) -> NoteDetailModel {
        if let detail = details[id] { return detail }
        let detail = NoteDetailModel(key: NoteDocumentKey(scope: scope, documentID: id), host: host, drafts: drafts, strings: strings) { [weak self] in self?.send($0) }
        detail.onSaved = { [weak self] in self?.library.noteSaved($0, version: $1, file: $2) }
        details[id] = detail
        return detail
    }

    /// The last visit of the same note may still write.
    func open(_ id: String) async {
        await closing[id]?.value
        guard !isClosed else { return }
        await details[id]?.open()
    }

    /// Notes that are not on the stack any more. A canceled swipe back does not change the path, so its note stays open.
    func pathChanged(_ path: [NotesRoute]) {
        let open = Set(path.compactMap(\.noteID))
        for (id, detail) in details where !open.contains(id) {
            details[id] = nil
            // Ends a composition, so that its text is in the note before the last save.
            if detail.session.composition.isComposing { _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
            if let undo = banner?.undoOperation, undo.lifetime == .document, undo.context.documentID == id { banner = nil }
            closing[id] = Task { [weak self] in
                await detail.finish()
                self?.closing[id] = nil
            }
        }
    }

    private func settle(_ ids: Set<String>) async {
        for id in ids {
            if let detail = details[id] { await detail.save() }
            await closing[id]?.value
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
        .overlay(alignment: .bottom) {
            if onNotesFeedback == nil, let banner = model.banner {
                NotesFeedbackBanner(feedback: banner) { model.closeBanner(banner.id) }
                    .id(banner.id)
                    .padding(.bottom, 64)   // The bottom bar.
                    .transition(.opacity)
            }
        }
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
            NotesCollectionView(route: route, isRoot: isRoot, model: model.library, chrome: chrome, openSidebar: openSidebar, open: open)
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
        .onAppear { if detail == nil || detail?.session.isClosed == true { detail = flow.detail(id) } }
    }
}
#endif
