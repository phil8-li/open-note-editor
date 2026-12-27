#if canImport(UIKit)
import SwiftUI
import UIKit

/// All notes, a folder or the archive. No command here changes the text of a note.
struct NotesCollectionView: View {
    let route: NotesRoute
    let isRoot: Bool
    let model: NotesLibraryModel
    let chrome: any NotesChromeAdapter
    let openSidebar: (@MainActor () -> Void)?
    let open: @MainActor (NotesRoute) -> Void
    let banner: AnyView

    @State private var isSearching = false
    @State private var movingIDs: MovingNotes?
    @State private var shared: SharedLink?
    /// Both in window coordinates. The title is only followed near the bar, so that scrolling does not redraw the page.
    @State private var titleBottom: CGFloat = .greatestFiniteMagnitude
    @State private var viewportTop: CGFloat = 0
    @ScaledMetric(relativeTo: .largeTitle) private var pageTitleSize: CGFloat = 28
    @FocusState private var isSearchFocused: Bool
    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 22
    @ScaledMetric(relativeTo: .subheadline) private var excerptSize: CGFloat = 15
    @ScaledMetric(relativeTo: .footnote) private var dateSize: CGFloat = 14
    @Environment(\.notesStrings) private var strings
    @Environment(\.notesTheme) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.horizontalSizeClass) private var sizeClass

    private struct MovingNotes: Identifiable { let id = UUID(); let ids: Set<String> }
    private struct SharedLink: Identifiable { let id = UUID(); let link: NoteShareLink; let canCopy: Bool }

    private var columns: [GridItem] {
        if typeSize.isAccessibilitySize { return [GridItem(.flexible(), spacing: 12, alignment: .top)] }
        if sizeClass == .regular { return [GridItem(.adaptive(minimum: 240), spacing: 12, alignment: .top)] }
        return Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .top), count: 2)
    }

    private var title: String { model.title(of: route) }

    private var bar: AnyView {
        chrome.bottomBar(NotesBottomBarChrome(groups: NotesCommands.collection(route, model: model, strings: strings),
                                              dismissKeyboard: nil, panel: nil, onCommand: command), content: AnyView(page))
    }

    private var navigation: NotesNavigationChrome {
        let shareAction: @MainActor () -> Void = { share(.collection(route)) }
        let canShare = model.capabilities(of: route).contains(.share) && !model.isSelecting
        let page = "collection:\(route.pageKey)"
        return NotesNavigationChrome(title: title, documentKey: page, isRoot: isRoot, openSidebar: openSidebar,
                                     titleMetrics: NotesTitleMetrics(documentKey: page, titleLastLineMaxY: titleBottom, viewportTop: viewportTop),
                                     share: canShare ? shareAction : nil, moreActions: model.isSelecting ? [] : moreActions, onMore: more)
    }

    var body: some View {
        chrome.navigation(navigation, content: bar)
            .sheet(item: $movingIDs) { moving in
                NoteFolderPicker(folders: model.library?.folders ?? []) { folder in
                    movingIDs = nil
                    Task { await model.perform(.move(toFolderID: folder), on: moving.ids) }
                }
            }
            .sheet(item: $shared) { NoteShareSheet(link: $0.link, canCopy: $0.canCopy) }
    }

    private var page: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                pageTitle
                if isSearching { search }
                if route == .allNotes, model.query.isEmpty, let folders = model.library?.folders, !folders.isEmpty { folderRow(folders) }
                cards
            }
            .padding(16)
        }
        .background(theme.canvas)
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await model.load() }
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { viewportTop = $0 }
        .overlay(alignment: .bottom) { banner }
        .safeAreaInset(edge: .top, spacing: 0) { if model.isSelecting { selectionBar } }
    }

    /// The one header of the page.
    private var pageTitle: some View {
        let top = viewportTop
        return Text(verbatim: title)
            .font(.system(size: pageTitleSize, weight: .bold))
            .foregroundStyle(theme.primaryText)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("notes.collection.title")
            .onGeometryChange(for: CGFloat.self) { min(max($0.frame(in: .global).maxY, top - 1), top + 1) } action: { titleBottom = $0 }
    }

    private var search: some View {
        HStack {
            Image(systemName: "magnifyingglass").foregroundStyle(theme.secondaryText).accessibilityHidden(true)
            TextField(strings.searchPrompt, text: Binding(get: { model.query }, set: { model.query = $0 }))
                .focused($isSearchFocused)
                .submitLabel(.search)
                .accessibilityIdentifier("notes.search.field")
            Button(strings.cancel) { model.query = ""; isSearching = false }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 44)
        .background(theme.card, in: RoundedRectangle(cornerRadius: 12))
    }

    /// Stays for as long as the selection lasts.
    private var selectionBar: some View {
        HStack {
            Button(strings.cancel) { model.endSelection() }.accessibilityIdentifier("notes.selection.cancel")
            Spacer()
            Text(strings.count(strings.selectedCount, model.batch.selection.count)).font(.headline).accessibilityIdentifier("notes.selection.count")
            Spacer()
            if model.batch.failedContexts.isEmpty { Text(strings.cancel).hidden().accessibilityHidden(true) }
            else { Button(strings.retry) { Task { await model.retryFailed() } }.disabled(model.isWorking).accessibilityIdentifier("notes.selection.retry") }
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 44)
        .background(.bar)
    }

    private func folderRow(_ folders: [NoteFolder]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(strings.folders).font(.headline).foregroundStyle(theme.primaryText).accessibilityAddTraits(.isHeader)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 12) { ForEach(folders) { folder($0) } }
            }
            .scrollClipDisabled()
        }
    }

    private func folder(_ folder: NoteFolder) -> some View {
        Button { open(.folder(id: folder.id)) } label: {
            VStack(alignment: .leading, spacing: 6) {
                NoteIconView(icon: folder.icon, size: 20)
                Spacer(minLength: 0)
                Text(verbatim: folder.name).font(.subheadline.weight(.semibold)).foregroundStyle(theme.primaryText).lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                Text(folder.noteCount == 1 ? strings.oneNote : strings.count(strings.noteCount, folder.noteCount)).font(.caption).foregroundStyle(theme.secondaryText)
            }
            .padding(12)
            .frame(width: 160, alignment: .leading)
            .frame(minHeight: 90)
            .background(theme.card, in: RoundedRectangle(cornerRadius: theme.cardRadius))
        }
        .buttonStyle(.plain)
        .disabled(model.isSelecting)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("notes.folder.\(folder.id)")
        .dropDestination(for: String.self) { items, _ in
            let ids = Set(items.compactMap { NotesKey.dropped($0, in: model.scope) })
            guard model.canPerform(.move(toFolderID: folder.id), on: ids) else { return false }
            Task { await model.perform(.move(toFolderID: folder.id), on: ids) }
            return true
        }
    }

    @ViewBuilder private var cards: some View {
        let items = model.items(in: route)
        if items.isEmpty {
            switch model.phase {
            case .loading, .idle: ProgressView(strings.loading).frame(maxWidth: .infinity, minHeight: 200)
            case .failed(let failure):
                ContentUnavailableView { Label(strings.text(for: failure), systemImage: "exclamationmark.triangle") } actions: {
                    Button(strings.retry) { Task { await model.load() } }.accessibilityIdentifier("notes.library.retry")
                }
            case .loaded:
                ContentUnavailableView(model.query.isEmpty && !model.favoritesOnly ? (route == .archive ? strings.emptyArchive : strings.emptyCollection) : strings.noResults,
                                       systemImage: route == .archive ? "archivebox" : "note.text")
            }
        } else {
            LazyVGrid(columns: columns, spacing: 12) { ForEach(items) { card($0) } }
        }
    }

    private func card(_ item: NoteItem) -> some View {
        let isSelected = model.batch.selection.contains(item.id)
        let content = Button {
            if model.isSelecting { model.toggle(item.id) } else {
                var folder: String?
                if case .folder(let id) = route { folder = id }
                open(.note(id: item.id, parentFolderID: folder))
            }
        } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    NoteIconView(icon: item.icon, size: 20)
                    if item.isFavorite { Image(systemName: "star.fill").font(.caption).foregroundStyle(theme.accent).accessibilityLabel(strings.favorite) }
                    Spacer(minLength: 44)   // The More button stands there.
                }
                Text(verbatim: item.title.isEmpty ? strings.untitled : item.title)
                    .font(.system(size: titleSize, weight: .semibold))
                    .foregroundStyle(theme.primaryText)
                    .lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
                Text(verbatim: item.excerpt).font(.system(size: excerptSize)).foregroundStyle(theme.secondaryText).lineLimit(4)
                Spacer(minLength: 0)
                Text(item.modifiedAt, style: .date).font(.system(size: dateSize)).foregroundStyle(theme.secondaryText)
                if model.batch.failed[item.id] != nil {
                    Label(strings.failedItem, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(theme.destructive)
                }
            }
            .multilineTextAlignment(.leading)
            .padding(14)
            .frame(maxWidth: .infinity, minHeight: 208, alignment: .topLeading)
            .background(theme.card, in: RoundedRectangle(cornerRadius: theme.cardRadius))
            .overlay { if isSelected { RoundedRectangle(cornerRadius: theme.cardRadius).strokeBorder(theme.accent, lineWidth: 2) } }
            .overlay(alignment: .topTrailing) {
                if model.isSelecting {
                    Image(systemName: isSelected ? "checkmark.circle.fill" : "circle").font(.title3).foregroundStyle(isSelected ? theme.accent : theme.secondaryText).padding(12)
                }
            }
            .contentShape(RoundedRectangle(cornerRadius: theme.cardRadius))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier("notes.card.\(item.id)")
        .draggable(NotesKey.dragged(item.id, in: model.scope))
        return chrome.contextActions(NotesContextChrome(targetID: item.id, actions: model.isSelecting ? [] : NotesItemActions.actions(for: item, strings: strings, canSelect: true),
                                                        showsMoreButton: !model.isSelecting) { itemAction($1, $0) }, content: AnyView(content))
    }

    // MARK: commands

    private func command(_ id: String) {
        switch id {
        case NotesCommandID.newNote:
            var folder: String?
            if case .folder(let id) = route { folder = id }
            Task { if let item = await model.createNote(in: folder) { open(.note(id: item.id, parentFolderID: folder)) } }
        case NotesCommandID.search: isSearching = true; isSearchFocused = true
        case NotesCommandID.select: model.beginSelection()
        case NotesCommandID.move: movingIDs = MovingNotes(ids: model.batch.selection)
        case NotesCommandID.archive: Task { await model.perform(.archive, on: model.batch.selection) }
        case NotesCommandID.restore: Task { await model.perform(.restore, on: model.batch.selection) }
        default: break
        }
    }

    private func itemAction(_ action: String, _ id: String) {
        switch action {
        case NotesItemActions.select: model.beginSelection(with: id)
        case NotesItemActions.share: share(.note(id: id))
        case NotesCommandID.move: movingIDs = MovingNotes(ids: [id])
        default: if let mutation = NotesItemActions.mutation(action) { Task { await model.perform(mutation, on: [id]) } }
        }
    }

    private func share(_ target: NotesTarget) {
        let rights: NotesCapabilities = switch target {
        case .library: model.library?.capabilities ?? []
        case .collection(let route): model.capabilities(of: route)
        case .note(let id): model.item(id)?.capabilities ?? []
        }
        Task { if let link = await model.shareLink(for: target) { shared = SharedLink(link: link, canCopy: rights.contains(.copyLink)) } }
    }

    private var moreActions: [NotesContextAction] {
        func sort(_ order: NotesSortOrder, _ label: String) -> NotesContextAction {
            NotesContextAction(id: "sort.\(order.rawValue)", label: "\(strings.sort): \(label)", systemImage: model.sortOrder == order ? "checkmark" : "arrow.up.arrow.down")
        }
        return [
            NotesContextAction(id: NotesCommandID.select, label: strings.select, systemImage: "checkmark.circle"),
            NotesContextAction(id: "filter.favorites", label: strings.favoritesOnly, systemImage: model.favoritesOnly ? "checkmark" : "line.3.horizontal.decrease.circle"),
            sort(.host, strings.sortHost), sort(.modified, strings.sortModified), sort(.title, strings.sortTitle)
        ]
    }

    private func more(_ id: String) {
        switch id {
        case NotesCommandID.select: model.beginSelection()
        case "filter.favorites": model.favoritesOnly.toggle()
        default: if id.hasPrefix("sort."), let order = NotesSortOrder(rawValue: String(id.dropFirst(5))) { model.sort(by: order) }
        }
    }
}

/// The actions of one note, the same on its card and in the open note.
enum NotesItemActions {
    static let select = "select", share = "share", favorite = "favorite", unfavorite = "unfavorite"

    static func actions(for item: NoteItem, strings: NotesStrings, canSelect: Bool) -> [NotesContextAction] {
        let rights = item.capabilities
        var result: [NotesContextAction] = []
        if canSelect { result.append(NotesContextAction(id: select, label: strings.select, systemImage: "checkmark.circle")) }
        if rights.contains(.favorite) {
            result.append(item.isFavorite ? NotesContextAction(id: unfavorite, label: strings.unfavorite, systemImage: "star.slash")
                                          : NotesContextAction(id: favorite, label: strings.favorite, systemImage: "star"))
        }
        if rights.contains(.move), !item.isArchived { result.append(NotesContextAction(id: NotesCommandID.move, label: strings.move, systemImage: "folder")) }
        if canSelect, rights.contains(.share) { result.append(NotesContextAction(id: share, label: strings.share, systemImage: "square.and.arrow.up")) }
        if item.isArchived {
            if rights.contains(.restore) { result.append(NotesContextAction(id: NotesCommandID.restore, label: strings.restore, systemImage: "tray.and.arrow.up")) }
        } else if rights.contains(.archive) {
            result.append(NotesContextAction(id: NotesCommandID.archive, label: strings.archiveAction, systemImage: "archivebox"))
        }
        return result
    }

    static func mutation(_ id: String) -> NoteItemMutation? {
        switch id {
        case favorite: .favorite(true)
        case unfavorite: .favorite(false)
        case NotesCommandID.archive: .archive
        case NotesCommandID.restore: .restore
        default: nil
        }
    }
}

struct NoteFolderPicker: View {
    let folders: [NoteFolder]
    let onPick: @MainActor (String?) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.notesStrings) private var strings

    var body: some View {
        NavigationStack {
            List {
                Button { onPick(nil) } label: { Label(strings.noFolder, systemImage: "tray") }.accessibilityIdentifier("notes.move.none")
                ForEach(folders) { folder in
                    Button { onPick(folder.id) } label: { Label { Text(verbatim: folder.name) } icon: { NoteIconView(icon: folder.icon, size: 17) } }
                        .accessibilityIdentifier("notes.move.\(folder.id)")
                }
            }
            .navigationTitle(strings.moveToFolder)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(strings.cancel) { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Who can open the link stands above the button that shares it.
struct NoteShareSheet: View {
    let link: NoteShareLink
    let canCopy: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.notesStrings) private var strings

    var body: some View {
        NavigationStack {
            Form {
                Section(strings.shareAudience) { Text(verbatim: link.audience).accessibilityIdentifier("notes.share.audience") }
                Section {
                    ShareLink(item: link.url) { Label(strings.share, systemImage: "square.and.arrow.up") }.accessibilityIdentifier("notes.share.link")
                    if canCopy {
                        Button { UIPasteboard.general.url = link.url; dismiss() } label: { Label(strings.copyLink, systemImage: "link") }
                            .accessibilityIdentifier("notes.share.copy")
                    }
                }
            }
            .navigationTitle(strings.share)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(strings.close) { dismiss() } } }
        }
        .presentationDetents([.medium])
    }
}
#endif
