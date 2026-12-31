#if canImport(UIKit)
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// One open note: title and body in one scroll view, one bottom bar, and the Aa panel inside that bar.
struct NoteDetailView: View {
    let detail: NoteDetailModel
    let flow: NotesFlowModel
    let chrome: any NotesChromeAdapter
    let leave: @MainActor () -> Void

    private enum Panel { case format, insert }
    private enum Sheet: Identifiable {
        case comments(NoteCommentAnchor?), format, move, share(NoteShareLink)
        var id: String {
            switch self {
            case .comments: "comments"
            case .format: "format"
            case .move: "move"
            case .share: "share"
            }
        }
    }
    @State private var commands = NoteEditorCommands()
    @State private var metrics: NotesTitleMetrics?
    @State private var panel: Panel?
    @State private var sheet: Sheet?
    @State private var acceptedFormat: (revision: UInt64, headings: [String], feedback: NotesFeedback?)?
    @State private var isKeyboardUp = false
    @State private var isLinking = false
    @State private var linkText = ""
    @State private var isPickingPhoto = false
    @State private var photo: PhotosPickerItem?
    @State private var isPickingFile = false
    @Environment(\.notesStrings) private var strings
    @Environment(\.notesTheme) private var theme

    private var session: NoteDocumentSession { detail.session }
    private var id: String { session.key.documentID }
    private var item: NoteItem? { flow.library.item(id) }
    private var title: String { session.version != nil && !session.isReadable ? "" : session.file.title ?? item?.title ?? "" }
    private var pageKey: String { NotesKey.document(session.key) }

    var body: some View {
        chrome.navigation(NotesNavigationChrome(title: title.isEmpty ? strings.untitled : title, documentKey: pageKey, isRoot: false, openSidebar: nil,
                                                titleMetrics: metrics ?? NotesTitleMetrics(documentKey: pageKey, titleLastLineMaxY: .greatestFiniteMagnitude, viewportTop: 0),
                                                share: item?.capabilities.contains(.share) == true ? share : nil,
                                                moreActions: item.map { NotesItemActions.actions(for: $0, strings: strings, canSelect: false) } ?? [], onMore: more),
                          content: bar)
            .task { await flow.open(id) }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { keyboardChanged($0) }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in isKeyboardUp = false }
            .sheet(item: $sheet, onDismiss: sheetDismissed, content: sheetContent)
            .alert(strings.link, isPresented: $isLinking) {
                TextField(strings.linkAddress, text: $linkText).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .accessibilityIdentifier("notes.link.address")
                Button(strings.done, action: setLink)
                Button(strings.removeLink, role: .destructive) { commands.setLink(nil); commands.focus() }
                Button(strings.cancel, role: .cancel) { commands.focus() }
            }
            .photosPicker(isPresented: $isPickingPhoto, selection: $photo, matching: .images)
            .onChange(of: photo) { _, photo in if let photo { addPhoto(photo) } }
            .fileImporter(isPresented: $isPickingFile, allowedContentTypes: [.item]) { if case .success(let url) = $0 { addFile(url) } }
            .onChange(of: session.isEditable) { _, isEditable in if !isEditable { panel = nil } }
    }

    // MARK: page

    private var bar: AnyView {
        let dismiss = NotesCommand(id: NotesCommandID.dismissKeyboard, label: strings.dismissKeyboard, systemImage: "keyboard.chevron.compact.down")
        return chrome.bottomBar(NotesBottomBarChrome(
            groups: NotesCommands.detail(session: session, isFormatOpen: panel == .format, isFormatting: detail.format.isBusy, strings: strings),
            dismissKeyboard: isKeyboardUp ? dismiss : nil, panel: panelView, onCommand: command), content: AnyView(page))
    }

    private var page: some View {
        VStack(spacing: 0) {
            if session.version == nil || session.isReadable { status }
            if session.version != nil, !session.isReadable {
                // Unsaved text can still be here. It is not shown before the right to read is back.
                ContentUnavailableView { Label(strings.permissionDenied, systemImage: "lock") } actions: {
                    Button(strings.retry) { Task { await detail.reload() } }.accessibilityIdentifier("notes.detail.retry")
                }
            } else if session.version == nil, case .failed(_, let failure) = session.state {
                ContentUnavailableView { Label(strings.loadFailed, systemImage: "exclamationmark.triangle") } description: { Text(strings.text(for: failure)) } actions: {
                    Button(strings.retry) { Task { await detail.reload() } }.accessibilityIdentifier("notes.detail.retry")
                }
            } else if session.version == nil {
                ProgressView(strings.loading).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                editor
            }
        }
        .background(theme.card)
        .overlay(alignment: .bottom) { NotesBannerHost(model: flow) }
    }

    private var editor: some View {
        var view = NoteTextEditor(session: session, isEditable: session.isEditable, contentInsets: UIEdgeInsets(top: 12, left: 20, bottom: 24, right: 20),
                                  header: AnyView(header), commands: commands, onTitleMetrics: { metrics = $0 })
        view.onFailure = { flow.send(NotesFeedback(id: UUID(), kind: .error, message: strings.text(for: $0), undoOperation: nil)) }
        return view
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            NoteIconView(icon: item?.icon ?? NoteIcon(), size: 44)
            NoteTitleField(session: session, text: title, isEditable: session.isEditable && session.file.canStoreTitle) { commands.focus() }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // The header has its own host inside the text view.
        .environment(\.notesTheme, theme)
        .environment(\.notesStrings, strings)
    }

    // MARK: state

    @ViewBuilder private var status: some View {
        if !detail.attachments.uploads.isEmpty {
            notice(strings.uploading, "paperclip") { Button(strings.cancel) { detail.attachments.cancelAll() } }
        }
        if session.draftFailure != nil, session.hasUnsavedChanges { notice(strings.draftFailed, "externaldrive.badge.exclamationmark") { EmptyView() } }
        switch session.state {
        case .conflict: conflict
        case .pendingConfirmation: notice(strings.pendingConfirmation, "clock.arrow.circlepath") { Button(strings.retry) { Task { await detail.save() } } }
        case .failed(_, let failure) where session.version != nil:
            notice("\(strings.saveFailed) \(strings.text(for: failure))", "exclamationmark.triangle") { Button(strings.retry) { Task { await detail.save() } } }
        case .readOnly(let reason):
            notice(reason == .archived ? strings.readOnlyArchived : reason == .newerFormat ? strings.readOnlyNewer : strings.readOnlyPermission, "lock") { EmptyView() }
        default: EmptyView()
        }
    }

    private func notice(_ text: String, _ image: String, @ViewBuilder action: () -> some View) -> some View {
        HStack(spacing: 12) {
            Label(text, systemImage: image).font(.footnote).foregroundStyle(theme.secondaryText).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            action().font(.footnote.weight(.semibold))
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 8)
        .background(theme.canvas)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("notes.detail.status")
    }

    private var conflict: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(strings.conflictTitle, systemImage: "arrow.triangle.branch").font(.subheadline.weight(.semibold))
            if session.copyFailure != nil { Text(strings.copyFailed).font(.footnote).foregroundStyle(theme.destructive) }
            ViewThatFits(in: .horizontal) {
                HStack { conflictButtons }
                VStack(alignment: .leading) { conflictButtons }
            }
            .buttonStyle(.bordered)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .background(theme.canvas)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("notes.detail.conflict")
    }

    @ViewBuilder private var conflictButtons: some View {
        Button(strings.keepLocal) { resolve(.keepLocal) }.accessibilityIdentifier("notes.conflict.local")
        Button(strings.keepServer) { resolve(.keepServer) }.accessibilityIdentifier("notes.conflict.server")
        Button(strings.saveCopy) { resolve(.saveLocalAsCopy) }.accessibilityIdentifier("notes.conflict.copy")
    }

    private func resolve(_ choice: NoteConflictChoice) {
        Task {
            await session.resolveConflict(choice)
            await flow.library.load()
        }
    }

    // MARK: bar

    private var panelView: AnyView? {
        guard let panel, session.isEditable else { return nil }
        let groups = panel == .format ? NotesCommands.formatPanel(session: session, pending: commands.pendingStyles, strings: strings) : [insertGroup]
        return AnyView(NotesCommandPanel(groups: groups, onCommand: panel == .format ? formatCommand : insertCommand))
    }

    private var insertGroup: NotesCommandGroup {
        let canAttach = session.capabilities.contains(.attach)
        return NotesCommandGroup(id: "insert", label: strings.insert, commands: [
            NotesCommand(id: NotesCommandID.checklist, label: strings.checklist, systemImage: "checklist"),
            NotesCommand(id: "photo", label: strings.photo, systemImage: "photo", isEnabled: canAttach),
            NotesCommand(id: "file", label: strings.file, systemImage: "paperclip", isEnabled: canAttach),
            NotesCommand(id: "table", label: strings.table, systemImage: "tablecells"),
            NotesCommand(id: "divider", label: strings.divider, systemImage: "minus"),
            NotesCommand(id: "code-block", label: strings.code, systemImage: "curlybraces")
        ])
    }

    private func command(_ id: String) {
        switch id {
        case NotesCommandID.insert: panel = panel == .insert ? nil : .insert
        case NotesCommandID.format: panel = panel == .format ? nil : .format
        case NotesCommandID.autoFormat:
            detail.format.request()
            sheet = .format
        case NotesCommandID.comments: sheet = .comments(NoteEditing.commentAnchor(for: session.selection, in: session.file))
        case NotesCommandID.dismissKeyboard:
            // The title can have the focus too.
            _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        default: commands.perform(id)
        }
    }

    private func formatCommand(_ id: String) {
        guard id == NotesCommandID.link else { commands.perform(id); return }
        linkText = ""
        if let caret = session.selection?.head, let items = session.file.block(id: caret.blockID)?.inlineItems,
           let link = NoteInlineText.link(in: items, at: caret.utf16Offset) { linkText = link.href }
        isLinking = true
    }

    private func setLink() {
        if let href = NoteEditing.normalizedLink(linkText) { commands.setLink(href) }
        else { flow.send(NotesFeedback(id: UUID(), kind: .error, message: strings.invalidLink, undoOperation: nil)) }
        commands.focus()
    }

    private func insertCommand(_ id: String) {
        panel = nil
        switch id {
        case NotesCommandID.checklist: commands.insert([NoteBlock(newID: nil, type: "checkListItem")])
        case "table": commands.insert([NoteEditing.table(rows: 3, columns: 2)])
        case "divider": commands.insert([NoteEditing.divider()])
        case "code-block": commands.insert([NoteBlock(newID: nil, type: "codeBlock")])
        case "photo": isPickingPhoto = true
        case "file": isPickingFile = true
        default: break
        }
    }

    // MARK: attachments

    private func addPhoto(_ item: PhotosPickerItem) {
        photo = nil
        let type = item.supportedContentTypes.first ?? .image
        Task {
            do {
                guard let data = try await item.loadTransferable(type: Data.self) else { return }
                let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension(type.preferredFilenameExtension ?? "img")
                try data.write(to: url)
                detail.attachments.add(fileURL: url, contentType: type.preferredMIMEType ?? "image/jpeg") { try? FileManager.default.removeItem(at: url) }
            } catch { flow.send(NotesFeedback(id: UUID(), kind: .error, message: strings.uploadCancelled, undoOperation: nil)) }
        }
    }

    private func addFile(_ url: URL) {
        let isScoped = url.startAccessingSecurityScopedResource()
        let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        detail.attachments.add(fileURL: url, contentType: type) { if isScoped { url.stopAccessingSecurityScopedResource() } }
    }

    // MARK: navigation actions

    private func share() { Task { if let link = await flow.library.shareLink(for: .note(id: id)) { sheet = .share(link) } } }

    private func more(_ action: String) {
        if action == NotesCommandID.move { sheet = .move; return }
        guard let mutation = NotesItemActions.mutation(action) else { return }
        Task {
            await flow.library.perform(mutation, on: [id])
            if mutation == .archive, item?.isArchived == true { leave() }
            if mutation == .restore, item?.isArchived == false { await detail.reload() }
        }
    }

    private func sheetDismissed() {
        if detail.format.phase != .idle { detail.format.cancel() }
        guard let accepted = acceptedFormat else { return }
        acceptedFormat = nil
        commands.playFormatTransition(revision: accepted.revision, promotedIDs: accepted.headings) {
            guard let feedback = accepted.feedback, !session.isClosed, session.revision == accepted.revision else { return }
            detail.onFeedback(feedback)
        }
    }

    @ViewBuilder private func sheetContent(_ sheet: Sheet) -> some View {
        switch sheet {
        case .comments(let anchor):
            NoteCommentsView(model: detail.comments, anchor: anchor, chrome: chrome, copyLink: copyLink) { self.sheet = nil }
                .presentationDetents([.medium, .large])
        case .format:
            NavigationStack {
                FormatReview(model: detail.format, onConfirm: {
                    let promoted: [String]
                    if case .reviewing(let proposal) = detail.format.phase {
                        promoted = NoteHeadingTransition.promotedBlockIDs(in: proposal)
                    } else {
                        promoted = []
                    }
                    commands.prepareFormatTransition()
                    Task {
                        var message: NotesFeedback?
                        if await detail.confirmFormat(onApplied: { message = $0 }) {
                            acceptedFormat = (session.revision, promoted, message)
                            self.sheet = nil
                        } else {
                            commands.cancelFormatTransition()
                        }
                    }
                }, onClose: { commands.cancelFormatTransition(); self.sheet = nil }, onPress: { event in
                    switch event {
                    case .began(let windowPoint, let sourceWindow):
                        guard let view = commands.responder, let editorWindow = view.window else { return }
                        let pointInEditorWindow: CGPoint
                        if let sourceWindow, sourceWindow !== editorWindow,
                           let sourceScreen = sourceWindow.windowScene?.screen,
                           let editorScreen = editorWindow.windowScene?.screen {
                            let screenPoint = sourceWindow.convert(windowPoint, to: sourceScreen.coordinateSpace)
                            pointInEditorWindow = editorWindow.convert(screenPoint, from: editorScreen.coordinateSpace)
                        } else {
                            pointInEditorWindow = windowPoint
                        }
                        commands.beginFormatPress(at: view.convert(pointInEditorWindow, from: editorWindow))
                    case .released:
                        commands.endFormatPress()
                    case .cancelled:
                        commands.cancelFormatPress()
                    }
                })
                    .navigationTitle(strings.formatReview)
                    .navigationBarTitleDisplayMode(.inline)
            }
            .interactiveDismissDisabled()
        case .move:
            NoteFolderPicker(folders: flow.library.library?.folders ?? []) { folder in
                self.sheet = nil
                Task { await flow.library.perform(.move(toFolderID: folder), on: [id]) }
            }
        case .share(let link): NoteShareSheet(link: link, canCopy: item?.capabilities.contains(.copyLink) == true)
        }
    }

    private func copyLink() {
        Task { if let link = await flow.library.shareLink(for: .note(id: id), right: .copyLink) { UIPasteboard.general.url = link.url } }
    }

    private func keyboardChanged(_ notification: Notification) {
        guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        guard let window = commands.responder?.window, let screen = window.windowScene?.screen else { return }
        if let source = notification.object as? UIScreen, source !== screen { return }
        isKeyboardUp = Self.hasKeyboard(window.convert(frame, from: screen.coordinateSpace), in: window.bounds)
    }

    static func hasKeyboard(_ frame: CGRect, in bounds: CGRect) -> Bool {
        // Exclude the shortcut row shown with a hardware keyboard.
        frame.height > 120 && bounds.intersects(frame)
    }
}

/// Grows the bottom bar. There is no second row above the text.
struct NotesCommandPanel: View {
    let groups: [NotesCommandGroup]
    let onCommand: @MainActor (String) -> Void

    var body: some View {
        VStack(spacing: 2) {
            ForEach(groups) { group in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 4) { ForEach(group.commands) { NotesCommandButton(command: $0, onCommand: onCommand) } }
                        .padding(.horizontal, 8)
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel(group.label)
            }
        }
        .padding(.vertical, 6)
        .accessibilityIdentifier("notes.command.panel")
    }
}
#endif
