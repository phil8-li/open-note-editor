import Foundation

/// The part of one block or table cell that a selection covers.
public struct NoteTextSpan: Hashable, Sendable {
    public let blockID: String
    public let cell: NoteCellIndex?
    public let from: Int
    public let to: Int
    /// The whole text, also when it is empty.
    public let isWhole: Bool
}

/// Text commands as operations. Nothing here changes a note.
public enum NoteEditing {
    // MARK: selection

    /// The text blocks of a selection in document order.
    public static func spans(of selection: NoteSelection, in file: NoteFile) -> [NoteTextSpan] {
        if let cell = selection.anchor.cell {
            guard selection.head.cell == cell, sameBytes(selection.head.blockID, selection.anchor.blockID),
                  case .table(let table)? = file.block(id: selection.anchor.blockID)?.content, let items = table[cell] else { return [] }
            let size = NoteInlineText.length(items)
            let from = min(size, min(selection.anchor.utf16Offset, selection.head.utf16Offset))
            let to = min(size, max(selection.anchor.utf16Offset, selection.head.utf16Offset))
            return [NoteTextSpan(blockID: selection.anchor.blockID, cell: cell, from: from, to: to, isWhole: from == 0 && to == size)]
        }
        var blocks: [(id: String, size: Int?)] = []
        NoteTree.visit(file.blocks) { block, _ in
            if let id = block.id { blocks.append((id, block.inlineItems.map(NoteInlineText.length))) }
        }
        guard let a = blocks.firstIndex(where: { sameBytes($0.id, selection.anchor.blockID) }),
              let b = blocks.firstIndex(where: { sameBytes($0.id, selection.head.blockID) }) else { return [] }
        var start = (a, selection.anchor.utf16Offset), end = (b, selection.head.utf16Offset)
        if start > end { swap(&start, &end) }
        return (start.0...end.0).compactMap { index in
            guard let size = blocks[index].size else { return nil }
            let from = index == start.0 ? min(start.1, size) : 0
            let to = index == end.0 ? min(end.1, size) : size
            let isInside = index > start.0 && index < end.0
            return NoteTextSpan(blockID: blocks[index].id, cell: nil, from: from, to: max(from, to), isWhole: isInside || (from == 0 && to == size))
        }
    }

    static func items(of span: NoteTextSpan, in file: NoteFile) -> [NoteInline]? {
        guard let block = file.block(id: span.blockID) else { return nil }
        guard let cell = span.cell else { return block.inlineItems }
        guard case .table(let table) = block.content else { return nil }
        return table[cell]
    }

    // MARK: state of the commands

    /// The styles that typed text gets at a caret: those of the character before it.
    public static func styles(at position: NoteTextPosition, in file: NoteFile) -> NoteStyles {
        let span = NoteTextSpan(blockID: position.blockID, cell: position.cell, from: position.utf16Offset, to: position.utf16Offset, isWhole: false)
        guard let items = items(of: span, in: file) else { return NoteStyles() }
        var result = NoteStyles()
        var isFound = false
        NoteInlineText.visitText(items) { start, text, styles, _ in
            let end = start + text.utf16.count
            if start < position.utf16Offset, position.utf16Offset <= end { result = styles; isFound = true }
            else if !isFound, start == position.utf16Offset, start < end { result = styles; isFound = true }
        }
        return result
    }

    private static let flags: [(String, NoteStyles.Flag)] = [
        (NotesCommandID.bold, .bold), (NotesCommandID.italic, .italic), (NotesCommandID.underline, .underline),
        (NotesCommandID.strike, .strike), (NotesCommandID.code, .code)
    ]
    public static func flag(for commandID: String) -> NoteStyles.Flag? { flags.first { $0.0 == commandID }?.1 }

    private static func kind(for commandID: String) -> (type: String, level: Int?)? {
        switch commandID {
        case NotesCommandID.body: return ("paragraph", nil)
        case NotesCommandID.heading1: return ("heading", 1)
        case NotesCommandID.heading2: return ("heading", 2)
        case NotesCommandID.heading3: return ("heading", 3)
        case NotesCommandID.checklist: return ("checkListItem", nil)
        case NotesCommandID.bulleted: return ("bulletListItem", nil)
        case NotesCommandID.numbered: return ("numberedListItem", nil)
        case NotesCommandID.quote: return ("quote", nil)
        default: return nil
        }
    }

    private static func alignment(for commandID: String) -> String? {
        switch commandID {
        case NotesCommandID.alignLeft: return "left"
        case NotesCommandID.alignCenter: return "center"
        case NotesCommandID.alignRight: return "right"
        default: return nil
        }
    }

    private static func isKind(_ block: NoteBlock, _ kind: (type: String, level: Int?)) -> Bool {
        block.type == kind.type && (kind.level == nil || (block.props["level"]?.intValue ?? 1) == kind.level)
    }

    /// `pending` are the marks that the next typed letter gets when nothing is selected.
    public static func states(in file: NoteFile, selection: NoteSelection?, pending: NoteStyles? = nil) -> [String: NotesCommandSelection] {
        var result: [String: NotesCommandSelection] = [:]
        guard let selection else { return result }
        let spans = spans(of: selection, in: file)
        func state(_ count: Int, _ total: Int) -> NotesCommandSelection { count == 0 ? .off : count == total ? .on : .mixed }

        if selection.isCollapsed {
            let styles = pending ?? styles(at: selection.head, in: file)
            for (id, flag) in flags { result[id] = styles[flag] ? .on : .off }
        } else {
            let texts = spans.compactMap { span in items(of: span, in: file).map { ($0, span) } }.filter { $0.1.from < $0.1.to }
            for (id, flag) in flags {
                var some = false, all = !texts.isEmpty
                for (items, span) in texts {
                    let part = NoteInlineText.has(flag, in: items, span.from, span.to)
                    some = some || part.some
                    all = all && part.all
                }
                result[id] = all ? .on : some ? .mixed : .off
            }
        }

        let blocks = spans.filter { $0.cell == nil }.compactMap { file.block(id: $0.blockID) }
        for id in [NotesCommandID.body, NotesCommandID.heading1, NotesCommandID.heading2, NotesCommandID.heading3,
                   NotesCommandID.checklist, NotesCommandID.bulleted, NotesCommandID.numbered, NotesCommandID.quote] {
            result[id] = state(blocks.filter { isKind($0, kind(for: id)!) }.count, blocks.count)
        }
        for id in [NotesCommandID.alignLeft, NotesCommandID.alignCenter, NotesCommandID.alignRight] {
            result[id] = state(blocks.filter { ($0.props["textAlignment"]?.stringValue ?? "left") == alignment(for: id) }.count, blocks.count)
        }

        var linked = 0, plain = 0
        for span in spans {
            guard let items = items(of: span, in: file) else { continue }
            if selection.isCollapsed { linked = NoteInlineText.link(in: items, at: span.from) == nil ? 0 : 1; continue }
            NoteInlineText.visitText(items) { start, text, _, href in
                guard start < span.to, start + text.utf16.count > span.from else { return }
                if href == nil { plain += 1 } else { linked += 1 }
            }
        }
        result[NotesCommandID.link] = state(linked, linked + plain)
        return result
    }

    // MARK: commands

    /// The operations of a command of the Aa panel, without the link command, which needs an address. Empty when nothing changes.
    public static func operations(for commandID: String, in file: NoteFile, selection: NoteSelection) -> [NoteOperation] {
        let spans = spans(of: selection, in: file)
        if let flag = flag(for: commandID) {
            let isOn = states(in: file, selection: selection)[commandID] == .on
            return restyle(spans, in: file) { NoteInlineText.setting(flag, !isOn, in: $0, $1, $2) }
        }
        let blocks = spans.filter { $0.cell == nil }.compactMap { file.block(id: $0.blockID) }
        if let kind = kind(for: commandID) {
            let isOn = !blocks.isEmpty && blocks.allSatisfy { isKind($0, kind) }
            return blocks.compactMap { block in
                guard let id = block.id else { return nil }
                if isOn { return kind.type == "paragraph" ? nil : .update(id: id, blockType: "paragraph", props: nil) }
                if isKind(block, kind) { return nil }
                let props = kind.level.map { NoteJSONObject([("level", .number(NoteJSONNumber($0)))]) }
                return .update(id: id, blockType: kind.type, props: props)
            }
        }
        if let alignment = alignment(for: commandID) {
            return blocks.compactMap { block in
                guard let id = block.id, NoteBlockType.props(of: block.type)?["textAlignment"] != nil,
                      (block.props["textAlignment"]?.stringValue ?? "left") != alignment else { return nil }
                var props = NoteJSONObject([("textAlignment", .string(alignment))])
                if block.props["textAlignOverride"]?.boolValue == true { props["textAlignOverride"] = .bool(false) }
                return .update(id: id, blockType: nil, props: props)
            }
        }
        switch commandID {
        case NotesCommandID.indent: return indent(spans, in: file)
        case NotesCommandID.outdent: return outdent(spans, in: file)
        default: return []
        }
    }

    /// Nil removes the link. Without a selection, the link at the caret is changed.
    public static func linkOperations(_ href: String?, in file: NoteFile, selection: NoteSelection) -> [NoteOperation] {
        var spans = spans(of: selection, in: file)
        if selection.isCollapsed, let span = spans.first, let items = items(of: span, in: file) {
            guard let link = NoteInlineText.link(in: items, at: span.from) else { return [] }
            spans = [NoteTextSpan(blockID: span.blockID, cell: span.cell, from: link.from, to: link.to, isWhole: false)]
        }
        return restyle(spans, in: file) { NoteInlineText.settingLink(href, in: $0, $1, $2) }
    }

    /// Only addresses that a person can open. A bare "example.com" gets https.
    public static func normalizedLink(_ text: String) -> String? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !text.contains(where: \.isWhitespace) else { return nil }
        let lower = text.lowercased()
        if ["http://", "https://"].contains(where: { lower.hasPrefix($0) }) { return URL(string: text)?.host == nil ? nil : text }
        if ["mailto:", "tel:"].contains(where: { lower.hasPrefix($0) }) { return text }
        guard !text.contains(":"), text.contains("."), URL(string: "https://" + text)?.host != nil else { return nil }
        return "https://" + text
    }

    /// `replace` with the children, or the nested items would be lost.
    private static func restyle(_ spans: [NoteTextSpan], in file: NoteFile, _ change: ([NoteInline], Int, Int) -> [NoteInline]) -> [NoteOperation] {
        spans.compactMap { span in
            guard span.from < span.to, var block = file.block(id: span.blockID), block.type != "codeBlock",
                  let items = items(of: span, in: file) else { return nil }
            let next = change(items, span.from, span.to)
            if next == items { return nil }
            if let cell = span.cell {
                guard case .table(var table) = block.content else { return nil }
                table[cell] = next
                block.content = .table(table)
            } else {
                block.setInlineItems(next)
            }
            block.keepTemporaryID()
            return .replace(id: span.blockID, blocks: [block])
        }
    }

    /// Text typed with other marks than its neighbours have.
    static func typing(_ text: String, styles: NoteStyles, blockID: String, from: Int, to: Int, in file: NoteFile) -> [NoteOperation] {
        guard var block = file.block(id: blockID), block.type != "codeBlock", let items = block.inlineItems, !text.isEmpty else { return [] }
        let end = from + text.utf16.count
        var next = NoteInlineText.replacing(items, from, to, with: text)
        next = NoteInlineText.restyling(next, from, end) { current, insideLink in
            var wanted = styles
            if insideLink { wanted[.code] = false }
            current = wanted
        }
        block.setInlineItems(next)
        block.keepTemporaryID()
        return [.replace(id: blockID, blocks: [block])]
    }

    // MARK: nesting

    private static func topmost(_ spans: [NoteTextSpan], in file: NoteFile) -> [[Int]] {
        var result: [[Int]] = []
        for span in spans where span.cell == nil {
            guard let path = NoteTree.path(of: span.blockID, in: file.blocks) else { continue }
            if let last = result.last, path.starts(with: last) { continue }
            result.append(path)
        }
        return result
    }

    private static func indent(_ spans: [NoteTextSpan], in file: NoteFile) -> [NoteOperation] {
        let paths = topmost(spans, in: file)
        guard let first = paths.first, first.last! > 0 else { return [] }
        let above = Array(first.dropLast()) + [first.last! - 1]
        let target = NoteTree.block(at: above, in: file.blocks)
        guard target.access == .text, let targetID = target.id else { return [] }
        let siblings = paths.filter { $0.count == first.count && $0.dropLast() == first.dropLast() }
        return [.move(ids: siblings.compactMap { NoteTree.block(at: $0, in: file.blocks).id }, place: .inside(targetID))]
    }

    /// The items below a block in the same list become its children, so the order on the page stays the same.
    private static func outdent(_ spans: [NoteTextSpan], in file: NoteFile) -> [NoteOperation] {
        guard let first = topmost(spans, in: file).first(where: { $0.count > 1 }) else { return [] }
        let group = topmost(spans, in: file).filter { $0.dropLast() == first.dropLast() }
        let parent = NoteTree.block(at: Array(first.dropLast()), in: file.blocks)
        let children = parent.children
        guard let parentID = parent.id, let last = group.last, let lastID = children[last.last!].id else { return [] }
        let below = children[(last.last! + 1)...].compactMap(\.id)
        return (below.isEmpty ? [] : [.move(ids: below, place: .inside(lastID))])
            + [.move(ids: group.compactMap { children[$0.last!].id }, place: .after(parentID))]
    }

    // MARK: new blocks

    /// Behind the block of the caret, or in the place of an empty paragraph.
    public static func insertion(of blocks: [NoteBlock], in file: NoteFile, selection: NoteSelection?) -> [NoteOperation] {
        guard let id = selection?.head.blockID, let block = file.block(id: id) else { return [.insert(place: .end, blocks: blocks)] }
        if block.type == "paragraph", block.plainText?.isEmpty == true, !block.hasChildren { return [.replace(id: id, blocks: blocks)] }
        return [.insert(place: .after(id), blocks: blocks)]
    }

    public static func table(rows: Int, columns: Int) -> NoteBlock {
        let cell = NoteJSON.array([])
        let row = NoteJSON.object(NoteJSONObject([("cells", .array(Array(repeating: cell, count: columns)))]))
        let json = NoteJSONObject([
            ("type", .string("tableContent")), ("columnWidths", .array(Array(repeating: .null, count: columns))),
            ("headerRows", .number(NoteJSONNumber(1))), ("rows", .array(Array(repeating: row, count: rows)))
        ])
        return NoteBlock(newID: nil, type: "table", content: .table(NoteTableContent(json: json)))
    }

    public static func divider() -> NoteBlock { NoteBlock(newID: nil, type: "divider", content: .absent) }

    public static func attachment(_ attachment: NoteAttachment) -> NoteBlock {
        let type = NoteBlockType.kind(of: attachment.blockType) == NoteBlockType.Kind.none && attachment.blockType != "divider" ? attachment.blockType : "file"
        return NoteBlock(newID: nil, type: type, props: NoteJSONObject([("name", .string(attachment.name)), ("url", .string(attachment.url))]), content: .absent)
    }

    // MARK: anchor of a new comment

    /// Nil when nothing or more than one block is selected.
    public static func commentAnchor(for selection: NoteSelection?, in file: NoteFile) -> NoteCommentAnchor? {
        guard let selection, !selection.isCollapsed else { return nil }
        let spans = spans(of: selection, in: file).filter { $0.from < $0.to }
        guard spans.count == 1, let span = spans.first, let items = items(of: span, in: file) else { return nil }
        let text = NoteInlineText.plain(items)
        let from = NoteTextBoundary.snap(span.from, in: text, forward: false), to = NoteTextBoundary.snap(span.to, in: text, forward: true)
        return NoteCommentAnchor(blockID: span.blockID, cell: span.cell, from: from, to: to, quote: text.utf16Slice(from, to))
    }
}
