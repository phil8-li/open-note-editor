import Foundation

/// One paragraph of the text view: a text block, or one protected character for every other block.
public struct NoteEditorLine: Equatable, Sendable {
    /// Empty for the one paragraph of an empty note.
    public let blockID: String
    public let depth: Int
    public let path: [Int]
    public internal(set) var block: NoteBlock
    /// Line breaks inside a block are U+2028, so that one paragraph is one block. The UTF-16 offsets are those of `plainText`.
    public internal(set) var text: String
    /// True for a protected root and for every line below it, including readable text.
    public let isProtected: Bool
    public let isEditable: Bool
    /// The number of a numbered item.
    public let ordinal: Int?
    public internal(set) var length: Int

    /// True when both look the same.
    public func looksLike(_ other: NoteEditorLine) -> Bool {
        guard sameBytes(blockID, other.blockID), depth == other.depth, ordinal == other.ordinal else { return false }
        if block.type != other.block.type || block.props != other.block.props || block.content != other.block.content { return false }
        return true
    }
}

public struct NoteEditorEdit: Equatable, Sendable {
    public let operations: [NoteOperation]
    /// Where the caret goes in the new text.
    public let caret: Int
}

/// The flat text of a note for the text view, and the way back from a change of that text to operations.
public struct NoteEditorProjection: Sendable {
    public private(set) var lines: [NoteEditorLine] = []
    private var starts: [Int] = []

    public let protection: NoteBlockProtection

    public init(file: NoteFile, protection: NoteBlockProtection = .init()) {
        self.protection = protection
        var ordinals: [Int: Int] = [:]
        func add(_ blocks: [NoteBlock], _ parent: [Int], protected: Bool) {
            ordinals[parent.count] = nil
            for (index, block) in blocks.enumerated() {
                let depth = parent.count
                var ordinal: Int?
                if block.type == "numberedListItem" {
                    ordinal = ordinals[depth].map { $0 == .max ? $0 : $0 + 1 } ?? block.props["start"]?.intValue ?? 1
                }
                ordinals[depth] = ordinal
                let locked = protected || protection.protects(block)
                lines.append(Self.line(block, parent + [index], ordinal, protected: locked))
                if block.hasChildren { add(block.children, parent + [index], protected: locked) }
            }
        }
        add(file.blocks, [], protected: false)
        if lines.isEmpty {
            lines = [NoteEditorLine(blockID: "", depth: 0, path: [], block: NoteBlock(newID: nil, type: "paragraph"), text: "",
                                    isProtected: false, isEditable: true, ordinal: nil, length: 0)]
        }
        updateStarts()
    }

    private static func line(_ block: NoteBlock, _ path: [Int], _ ordinal: Int?, protected: Bool) -> NoteEditorLine {
        let plain = block.plainText
        let text = plain.map(shown) ?? NoteInlineText.object
        return NoteEditorLine(blockID: block.id ?? "", depth: path.count - 1, path: path, block: block, text: text,
                              isProtected: protected, isEditable: plain != nil && !protected, ordinal: ordinal, length: text.utf16.count)
    }

    private static func shown(_ text: String) -> String {
        guard text.unicodeScalars.contains(where: { $0 == "\n" || $0 == "\r" || $0 == "\u{2029}" }) else { return text }
        var result = String.UnicodeScalarView()
        for scalar in text.unicodeScalars { result.append(scalar == "\n" || scalar == "\r" || scalar == "\u{2029}" ? "\u{2028}" : scalar) }
        return String(result)
    }

    private static func typed(_ text: String) -> String {
        text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
            .replacingOccurrences(of: "\u{2029}", with: "\n").replacingOccurrences(of: "\u{FFFC}", with: "")
    }

    private mutating func updateStarts() {
        starts.removeAll(keepingCapacity: true)
        var at = 0
        for line in lines { starts.append(at); at += line.length + 1 }
    }

    public var text: String { lines.map(\.text).joined(separator: "\n") }
    public var length: Int { (starts.last ?? 0) + (lines.last?.length ?? 0) }
    public func start(of line: Int) -> Int { starts[line] }

    /// The line of an offset. Its end belongs to it.
    public func lineIndex(at offset: Int) -> Int {
        var low = 0, high = starts.count - 1
        while low < high {
            let middle = (low + high + 1) / 2
            if starts[middle] <= offset { low = middle } else { high = middle - 1 }
        }
        return low
    }

    public func position(at offset: Int) -> NoteTextPosition? {
        let index = lineIndex(at: max(0, min(offset, length))), line = lines[index]
        guard !line.blockID.isEmpty else { return nil }
        return NoteTextPosition(blockID: line.blockID, utf16Offset: max(0, min(offset - starts[index], line.length)))
    }

    public func offset(of position: NoteTextPosition) -> Int? {
        guard position.cell == nil, let index = lines.firstIndex(where: { sameBytes($0.blockID, position.blockID) }) else { return nil }
        return starts[index] + min(position.utf16Offset, lines[index].length)
    }

    /// A panel must never silently redirect an invalid endpoint to the nearest character or another block.
    public func exactRange(of selection: NoteSelection) -> Range<Int>? {
        func resolve(_ position: NoteTextPosition) -> Int? {
            guard position.cell == nil, !position.blockID.isEmpty else { return nil }
            var found: Int?
            for index in lines.indices where sameBytes(lines[index].blockID, position.blockID) {
                guard found == nil, NoteTextBoundary.isBoundary(position.utf16Offset, in: lines[index].text) else { return nil }
                found = starts[index] + position.utf16Offset
            }
            return found
        }
        guard let a = resolve(selection.anchor), let b = resolve(selection.head) else { return nil }
        return min(a, b)..<max(a, b)
    }

    public func selection(from: Int, to: Int) -> NoteSelection? {
        guard let anchor = position(at: from), let head = position(at: to) else { return nil }
        return NoteSelection(anchor: anchor, head: head)
    }

    /// After a change that the text view made itself in one line.
    public mutating func update(line index: Int, block: NoteBlock) {
        let next = Self.line(block, lines[index].path, lines[index].ordinal, protected: lines[index].isProtected)
        lines[index].block = block
        lines[index].text = next.text
        if lines[index].length != next.length {
            lines[index].length = next.length
            updateStarts()
        }
    }

    /// Which lines differ. The text view replaces only these paragraphs.
    public func changedLines(from old: NoteEditorProjection) -> (old: Range<Int>, new: Range<Int>)? {
        var head = 0
        while head < lines.count, head < old.lines.count, lines[head].looksLike(old.lines[head]) { head += 1 }
        var tail = 0
        while tail < lines.count - head, tail < old.lines.count - head,
              lines[lines.count - 1 - tail].looksLike(old.lines[old.lines.count - 1 - tail]) { tail += 1 }
        let a = head..<(old.lines.count - tail), b = head..<(lines.count - tail)
        return a.isEmpty && b.isEmpty ? nil : (a, b)
    }

    public struct TextChange: Equatable, Sendable {
        /// The range of the old text to replace.
        public let from: Int
        public let to: Int
        /// The lines that go there. Each one ends with a line break, except the last line of the note.
        public let lines: Range<Int>
        /// New lines at the end need the line break that the old last line did not have.
        public let startsWithBreak: Bool
    }

    /// How to turn the old text into this one with the paragraphs that differ.
    public func textChange(from old: NoteEditorProjection) -> TextChange? {
        guard let change = changedLines(from: old) else { return nil }
        if change.old.upperBound < old.lines.count {
            return TextChange(from: old.starts[change.old.lowerBound], to: old.starts[change.old.upperBound], lines: change.new, startsWithBreak: false)
        }
        if change.old.isEmpty { return TextChange(from: old.length, to: old.length, lines: change.new, startsWithBreak: true) }
        let start = old.starts[change.old.lowerBound]
        return TextChange(from: change.new.isEmpty ? start - 1 : start, to: old.length, lines: change.new, startsWithBreak: false)
    }

    // MARK: text changed by the text view

    /// What the text view changed, as small as possible, in offsets of the old text. Nil when the text is the same.
    ///
    /// `touched` is the range that the text view reports. It can be much wider than the typed text, because new attributes count
    /// too, up to the start of the next paragraph. Taken as typed text it would join two blocks.
    /// `typed` is the range that the text view asked for before the change. It tells which one of two equal words was deleted.
    public func textEdit(touched: Range<Int>, typed: Range<Int>?, newLength: Int, newText: (Range<Int>) -> String) -> (from: Int, to: Int, text: String)? {
        let first = lineIndex(at: min(touched.lowerBound, length)), last = lineIndex(at: min(touched.upperBound, length))
        let start = starts[first], end = starts[last] + lines[last].length
        let old = lines[first...last].map(\.text).joined(separator: "\n")
        let new = newText(start..<max(start, end + newLength - length))
        func fits(_ range: Range<Int>) -> Bool {
            range.lowerBound >= start && range.upperBound <= end && NoteInlineText.isSame(old, new, outside: (range.lowerBound - start)..<(range.upperBound - start))
        }
        let range = [typed, touched].compactMap { $0 }.first(where: fits) ?? start..<end
        guard let edit = NoteInlineText.difference(from: old, to: new, within: (range.lowerBound - start)..<(range.upperBound - start)) else { return nil }
        return (start + edit.from, start + edit.to, edit.text)
    }

    /// The operations for one line whose text the text view changed, for example after a composition or an autocorrection.
    /// `edited` is the range of the old line that the text view replaced. It tells which one of two equal words was deleted.
    public func change(line index: Int, to newText: String, edited: Range<Int>? = nil, styles: NoteStyles? = nil, in file: NoteFile) -> [NoteOperation] {
        let line = lines[index]
        guard line.isEditable, let change = NoteInlineText.difference(from: line.text, to: newText, within: edited ?? 0..<line.length) else { return [] }
        return replaceText(line, change.from, change.to, change.text, styles, in: file)
    }

    private func replaceText(_ line: NoteEditorLine, _ from: Int, _ to: Int, _ text: String, _ styles: NoteStyles?, in file: NoteFile) -> [NoteOperation] {
        let text = Self.typed(text.replacingOccurrences(of: "\u{2028}", with: "\n"))
        if line.blockID.isEmpty {
            if text.isEmpty { return [] }
            return [.insert(place: .end, blocks: [NoteBlock(newID: nil, type: "paragraph", content: .inline([.text(text, styles: styles)]))])]
        }
        let model = line.block.plainText ?? ""
        let lower = NoteTextBoundary.snap(from, in: model, forward: false), upper = NoteTextBoundary.snap(to, in: model, forward: true)
        let expect = model.utf16Slice(lower, upper)
        // A key can delete a part of a character. The kept part is written again with it.
        let units = Array(model.utf16)
        let next = String(decoding: units[lower..<from], as: UTF16.self) + text + String(decoding: units[to..<upper], as: UTF16.self)
        if sameBytes(expect, next) { return [] }
        if let styles, !text.isEmpty, styles != NoteEditing.styles(at: NoteTextPosition(blockID: line.blockID, utf16Offset: lower), in: file) {
            let operations = NoteEditing.typing(next, styles: styles, blockID: line.blockID, from: lower, to: upper, in: file)
            if !operations.isEmpty { return operations }
        }
        return [.replaceText(id: line.blockID, cell: nil, from: lower, to: upper, expect: expect, text: next)]
    }

    // MARK: structure

    /// Include both sides of a paragraph break. Deleting just the break would join its two blocks.
    public func protectedLine(from: Int, to: Int) -> NoteEditorLine? {
        let first = lineIndex(at: from), last = lineIndex(at: max(from, to))
        return lines[first...last].first(where: \.isProtected)
    }

    /// True when the text view may make the change itself, and `change(line:)` reads it afterwards.
    public func isSimple(from: Int, to: Int, text: String) -> Bool {
        let line = lines[lineIndex(at: from)], start = starts[lineIndex(at: from)]
        return line.isEditable && to <= start + line.length && !text.contains(where: \.isNewline) && !text.contains("\u{FFFC}")
    }

    /// The operations for a replaced range of the flat text. `caret` tells a backspace from a forward delete.
    public func edit(from: Int, to: Int, text rawText: String, caret: Int? = nil, styles: NoteStyles? = nil, in file: NoteFile) -> NoteEditorEdit {
        let text = Self.typed(rawText)
        let from = max(0, min(from, length)), to = max(from, min(to, length))
        let first = lineIndex(at: from), last = lineIndex(at: to)
        let a = lines[first], b = lines[last]
        let start = from - starts[first], end = to - starts[last]
        let after = from + text.utf16.count
        let none = NoteEditorEdit(operations: [], caret: to)

        if protectedLine(from: from, to: to) != nil { return none }
        if a.blockID.isEmpty {
            let blocks = text.components(separatedBy: "\n").map { NoteBlock(newID: nil, type: "paragraph", content: .inline($0.isEmpty ? [] : [.text($0, styles: styles)])) }
            return text.isEmpty ? none : NoteEditorEdit(operations: [.insert(place: .end, blocks: blocks)], caret: after)
        }

        let isCode = a.block.type == "codeBlock"
        if first == last, a.isEditable {
            if !text.contains("\n") || isCode {
                return NoteEditorEdit(operations: replaceText(a, start, end, text, styles, in: file), caret: after)
            }
            if text == "\n", start == end {
                if a.length == 0, a.block.type != "paragraph" {
                    // Return in an empty list item ends the list.
                    let caret = NoteSelection(caret: NoteTextPosition(blockID: a.blockID, utf16Offset: 0))
                    let outdent = a.depth > 0 ? NoteEditing.operations(for: NotesCommandID.outdent, in: file, selection: caret) : []
                    return NoteEditorEdit(operations: outdent.isEmpty ? [.update(id: a.blockID, blockType: "paragraph", props: nil)] : outdent, caret: from)
                }
                if start == 0, a.length > 0 {
                    // The text keeps its block, its id and its comments.
                    return NoteEditorEdit(operations: [.insert(place: .before(a.blockID), blocks: [Self.next(after: a.block, isEmpty: true)])], caret: after)
                }
            }
            var pieces = Self.pieces(a.block, start, end, text, suffixOf: a.block, end)
            pieces[pieces.count - 1].children = a.block.children
            return NoteEditorEdit(operations: [.replace(id: a.blockID, blocks: pieces)], caret: after)
        }

        if text.isEmpty, last == first + 1, end == 0, start == a.length {
            let isBackspace = caret == to
            if isBackspace, b.isEditable, b.block.type != "paragraph" {
                return NoteEditorEdit(operations: [.update(id: b.blockID, blockType: "paragraph", props: nil)], caret: to)
            }
            if !a.isEditable || !b.isEditable {
                // An unprotected attachment can be removed when it has no children.
                if b.isEditable, b.length == 0, !b.block.hasChildren { return NoteEditorEdit(operations: [.remove(ids: [b.blockID])], caret: from) }
                if a.isEditable, a.length == 0, !a.block.hasChildren { return NoteEditorEdit(operations: [.remove(ids: [a.blockID])], caret: from) }
                let target = isBackspace ? a : b
                guard !target.isEditable, !target.block.hasChildren else { return none }
                return NoteEditorEdit(operations: [.remove(ids: [target.blockID])], caret: isBackspace ? starts[first] : from)
            }
        }
        return rebuild(first, last, start, end, text, from)
    }

    private static func next(after block: NoteBlock, isEmpty: Bool) -> NoteBlock {
        let keepsType = NoteBlockType.listItems.contains(block.type) || (!isEmpty && block.type != "codeBlock")
        var props = block.props
        for key in keepsType ? ["checked", "start"] : ["checked", "start", "level", "isToggleable", "language"] { props[key] = nil }
        return NoteBlock(newID: nil, type: keepsType ? block.type : "paragraph", props: props)
    }

    /// The block up to `start`, the text, and the rest of another block, cut at the line breaks of the text.
    private static func pieces(_ block: NoteBlock, _ start: Int, _ end: Int, _ text: String, suffixOf other: NoteBlock, _ from: Int) -> [NoteBlock] {
        let items = block.inlineItems ?? [], rest = other.inlineItems ?? []
        let suffix = NoteInlineText.slice(rest, from, NoteInlineText.length(rest))
        var head = block
        if block.type == "codeBlock" {
            let old = NoteInlineText.plain(items)
            head.setInlineItems([.text(old.utf16Slice(0, start) + text + NoteInlineText.plain(suffix))])
            return [head]
        }
        let parts = text.components(separatedBy: "\n")
        let prefix = NoteInlineText.replacing(NoteInlineText.slice(items, 0, end), start, end, with: parts[0])
        if parts.count == 1 {
            head.setInlineItems(NoteInlineText.merged(prefix + suffix))
            return [head]
        }
        head.setInlineItems(prefix)
        if head.hasChildren { head.children = [] }
        var result = [head]
        for (index, part) in parts.enumerated().dropFirst() {
            let isLast = index == parts.count - 1
            var piece = next(after: block, isEmpty: !isLast || suffix.isEmpty)
            piece.content = .inline((part.isEmpty ? [] : [.text(part)]) + (isLast ? suffix : []))
            result.append(piece)
        }
        return result
    }

    private struct Entry { var depth: Int; var block: NoteBlock }

    private func rebuild(_ first: Int, _ last: Int, _ start: Int, _ end: Int, _ text: String, _ from: Int) -> NoteEditorEdit {
        let a = lines[first], b = lines[last]
        let top = a.path[0], bottom = b.path[0]
        var caret = from + text.utf16.count
        var entries: [Entry] = []
        var index = first
        while index > 0, lines[index - 1].path[0] == top { index -= 1 }
        for line in lines[index..<first] { entries.append(Entry(depth: line.depth, block: line.block)) }

        if a.isEditable {
            for piece in Self.pieces(a.block, start, a.length, text, suffixOf: b.block, end) { entries.append(Entry(depth: a.depth, block: piece)) }
            if !b.isEditable, end == 0 { entries.append(Entry(depth: b.depth, block: b.block)) }
        } else {
            var parts = text.isEmpty ? [] : text.components(separatedBy: "\n")
            let isBefore = first == last && start == 0 && end == 0
            let isKept = start > 0
            if isKept {
                entries.append(Entry(depth: a.depth, block: a.block))
                if parts.count > 1, parts[0].isEmpty { parts.removeFirst() } else if !parts.isEmpty { caret += 1 }
            }
            if isBefore, parts.count > 1, parts[parts.count - 1].isEmpty { parts.removeLast() }
            var host: NoteBlock?
            if first != last, b.isEditable {
                // The block at the end keeps its id and what is left of its text.
                var block = b.block
                let items = b.block.inlineItems ?? []
                block.setInlineItems(NoteInlineText.replacing(NoteInlineText.slice(items, end, b.length), 0, 0, with: parts.popLast() ?? ""))
                host = block
            }
            for part in parts { entries.append(Entry(depth: a.depth, block: NoteBlock(newID: nil, type: "paragraph", content: .inline(part.isEmpty ? [] : [.text(part)])))) }
            if let host { entries.append(Entry(depth: a.depth, block: host)) }
            if isBefore { entries.append(Entry(depth: a.depth, block: a.block)) }
            if first != last, !b.isEditable, end == 0 { entries.append(Entry(depth: b.depth, block: b.block)) }
        }
        index = last + 1
        while index < lines.count, lines[index].path[0] == bottom {
            entries.append(Entry(depth: lines[index].depth, block: lines[index].block))
            index += 1
        }

        let tops = Self.tree(entries[...], depth: 0)
        let ids = lines.filter { $0.path.count == 1 && $0.path[0] >= top && $0.path[0] <= bottom }.map(\.blockID)
        if tops.isEmpty { return NoteEditorEdit(operations: [.remove(ids: ids)], caret: from) }
        // `replace` would give the id of the old block to a new paragraph in front of it.
        let added = Array(tops.prefix { $0.id == nil }), rest = Array(tops.dropFirst(added.count))
        var operations: [NoteOperation] = ids.count > 1 ? [.remove(ids: Array(ids.dropFirst()))] : []
        if !added.isEmpty { operations.append(.insert(place: .before(ids[0]), blocks: added)) }
        operations.append(rest.isEmpty ? .remove(ids: [ids[0]]) : .replace(id: ids[0], blocks: rest))
        return NoteEditorEdit(operations: operations, caret: caret)
    }

    /// Blocks below a removed parent move up to the nearest block that can hold them.
    private static func tree(_ entries: ArraySlice<Entry>, depth: Int) -> [NoteBlock] {
        var result: [NoteBlock] = []
        var index = entries.startIndex
        while index < entries.endIndex {
            var block = entries[index].block
            var end = index + 1
            while end < entries.endIndex, entries[end].depth > max(depth, entries[index].depth) { end += 1 }
            let children = tree(entries[(index + 1)..<end], depth: depth + 1)
            if children != block.children { block.children = children }
            result.append(block)
            index = end
        }
        return result
    }
}
