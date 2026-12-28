import Foundation

public enum NoteTextBoundary {
    /// Moves an offset out of a surrogate pair or grapheme cluster.
    public static func snap(_ utf16Offset: Int, in text: String, forward: Bool) -> Int {
        let count = text.utf16.count
        let offset = max(0, min(utf16Offset, count))
        if isBoundary(offset, in: text) { return offset }
        // The view of UTF-16 rounds to a scalar, and the character view from there to the end of the cluster.
        var scalar = String.Index(utf16Offset: offset, in: text)
        while scalar.samePosition(in: text.unicodeScalars) == nil, scalar > text.startIndex { scalar = text.utf16.index(before: scalar) }
        let end = text.index(after: scalar)
        let start = text.index(before: end)
        return (forward ? end : start).utf16Offset(in: text)
    }

    public static func isBoundary(_ utf16Offset: Int, in text: String) -> Bool {
        let count = text.utf16.count
        if utf16Offset == 0 || utf16Offset == count { return true }
        guard utf16Offset > 0, utf16Offset < count else { return false }
        let index = String.Index(utf16Offset: utf16Offset, in: text)
        let units = text.utf16
        let next = units[index], previous = units[units.index(before: index)]
        if (0x20...0x7e).contains(previous), (0x20...0x7e).contains(next) { return true }
        guard index.samePosition(in: text.unicodeScalars) != nil else { return false }
        return String.Index(index, within: text) != nil
    }
}

/// Changes of inline items by UTF-16 offsets. An item that is not touched keeps its JSON.
public enum NoteInlineText {
    static let object = "\u{FFFC}"

    public static func plain(_ items: [NoteInline]) -> String {
        if items.count == 1, let text = items[0].json.stringValue { return text }
        var result = ""
        for item in items { append(item, to: &result) }
        return result
    }

    private static func append(_ item: NoteInline, to result: inout String) {
        switch item.kind {
        case .text(let text, _): result += text
        case .link(_, let content): for child in content { append(child, to: &result) }
        case .unknown: result += object
        }
    }

    static func length(_ item: NoteInline) -> Int {
        switch item.kind {
        case .text(let text, _): return text.utf16.count
        case .link(_, let content): return content.reduce(0) { $0 + length($1) }
        case .unknown: return 1
        }
    }
    static func length(_ items: [NoteInline]) -> Int { items.reduce(0) { $0 + length($1) } }

    /// The text when one plain string can hold the items.
    static func bare(_ items: [NoteInline]) -> String? {
        for item in items {
            guard case .text(_, let styles) = item.kind, styles.json.isEmpty else { return nil }
        }
        return plain(items)
    }

    /// The content that a code block accepts.
    static func isPlain(_ items: [NoteInline]) -> Bool { bare(items) != nil }

    private static func withText(_ item: NoteInline, _ text: String) -> NoteInline {
        guard case .object(var object) = item.json else { return NoteInline(json: .string(text)) }
        object["text"] = .string(text)
        return NoteInline(json: .object(object))
    }

    private static func withContent(_ item: NoteInline, _ content: [NoteInline]) -> NoteInline {
        guard case .object(var object) = item.json else { return item }
        if object["content"]?.stringValue != nil, let text = bare(content) { object["content"] = .string(text) }
        else { object["content"] = .array(content.map(\.json)) }
        return NoteInline(json: .object(object))
    }

    private static func slice(_ item: NoteInline, _ from: Int, _ to: Int) -> NoteInline? {
        switch item.kind {
        case .text(let text, _):
            let part = text.utf16Slice(from, to)
            return part.isEmpty ? nil : withText(item, part)
        case .link(_, let content):
            let part = slice(content, from, to)
            return part.isEmpty ? nil : withContent(item, part)
        case .unknown: return from < to ? item : nil
        }
    }

    /// The items in `[from, to)`. Marks, links and protected items stay as they are.
    public static func slice(_ items: [NoteInline], _ from: Int, _ to: Int) -> [NoteInline] {
        var result: [NoteInline] = []
        var start = 0
        for item in items {
            let size = length(item)
            let lower = max(from - start, 0), upper = min(to - start, size)
            if lower == 0, upper == size, size > 0 { result.append(item) }
            else if lower < upper, let part = slice(item, lower, upper) { result.append(part) }
            start += size
            if start >= to { break }
        }
        return result
    }

    /// New text takes the marks of the first replaced character, or of the character before the caret.
    public static func replacing(_ items: [NoteInline], _ from: Int, _ to: Int, with text: String) -> [NoteInline] {
        var ranges: [(start: Int, end: Int)] = []
        var start = 0
        for item in items {
            let size = length(item)
            ranges.append((start, start + size))
            start += size
        }
        func isText(_ index: Int?) -> Bool {
            guard let index else { return false }
            if case .unknown = items[index].kind { return false }
            return true
        }
        let before = ranges.firstIndex { $0.start < from && from <= $0.end }
        let after = ranges.firstIndex { $0.start <= from && from < $0.end }
        let order = from < to ? [after, before] : [before, after]
        let host: Int?
        if text.isEmpty {
            // A deletion inside one item keeps that item in one piece.
            host = ranges.firstIndex { $0.start <= from && to <= $0.end && from < to }.flatMap { isText($0) ? $0 : nil }
        } else {
            host = order.first(where: isText) ?? nil
        }

        var result: [NoteInline] = []
        var inserted = text.isEmpty
        for (index, item) in items.enumerated() {
            let range = ranges[index], size = range.end - range.start
            if index == host {
                let lower = max(0, from - range.start), upper = max(lower, min(size, to - range.start))
                switch item.kind {
                case .text(let old, _):
                    let next = old.utf16Slice(0, lower) + text + old.utf16Slice(upper, size)
                    if !next.isEmpty { result.append(withText(item, next)) }
                case .link(_, let content):
                    let next = replacing(content, lower, upper, with: text)
                    if length(next) > 0 { result.append(withContent(item, next)) }
                case .unknown: break
                }
                inserted = true
                continue
            }
            if range.end <= from, !(size == 0 && range.start == from) { result.append(item); continue }
            if !inserted, host == nil, range.start >= from {
                result.append(.text(text))
                inserted = true
            }
            if range.start >= to {
                result.append(item)
            } else {
                if let left = slice(item, 0, from - range.start) { result.append(left) }
                if !inserted, host == nil { result.append(.text(text)); inserted = true }
                if let right = slice(item, max(0, to - range.start), size) { result.append(right) }
            }
        }
        if !inserted { result.append(.text(text)) }
        return result
    }

    // MARK: marks

    /// Applies `change` to the styles of the text in the range. Protected items stay as they are.
    static func restyling(_ items: [NoteInline], _ from: Int, _ to: Int, insideLink: Bool = false,
                          _ change: (inout NoteStyles, _ insideLink: Bool) -> Void) -> [NoteInline] {
        var result: [NoteInline] = []
        var start = 0
        for item in items {
            let size = length(item)
            let lower = max(from - start, 0), upper = min(to - start, size)
            start += size
            guard lower < upper else { result.append(item); continue }
            switch item.kind {
            case .unknown: result.append(item)
            case .link(_, let content):
                result.append(withContent(item, restyling(content, lower, upper, insideLink: true, change)))
            case .text(_, let styles):
                var next = styles
                change(&next, insideLink)
                if next == styles { result.append(item); continue }
                if let left = slice(item, 0, lower) { result.append(left) }
                if let middle = slice(item, lower, upper) { result.append(withStyles(middle, next)) }
                if let right = slice(item, upper, size) { result.append(right) }
            }
        }
        return merged(result)
    }

    private static func withStyles(_ item: NoteInline, _ styles: NoteStyles) -> NoteInline {
        switch item.json {
        case .object(var object):
            object["styles"] = .object(styles.json)
            return NoteInline(json: .object(object))
        case .string(let text): return styles.json.isEmpty ? item : .text(text, styles: styles)
        default: return item
        }
    }

    /// Joins neighbours with the same styles, as the web editor does.
    static func merged(_ items: [NoteInline]) -> [NoteInline] {
        var result: [NoteInline] = []
        for item in items {
            if let last = result.last, case .text(let a, let x) = last.kind, case .text(let b, let y) = item.kind, x == y,
               (last.json.stringValue == nil) == (item.json.stringValue == nil) {
                result[result.count - 1] = withText(last, a + b)
            } else if let last = result.last, case .link(let a, let x) = last.kind, case .link(let b, let y) = item.kind, sameBytes(a, b) {
                result[result.count - 1] = withContent(last, merged(x + y))
            } else {
                result.append(item)
            }
        }
        return result
    }

    public static func setting(_ flag: NoteStyles.Flag, _ on: Bool, in items: [NoteInline], _ from: Int, _ to: Int) -> [NoteInline] {
        restyling(items, from, to) { styles, insideLink in
            if flag == .code {
                // Inline code has no other mark, and a link cannot hold it.
                if on { if !insideLink { styles.becomeCode() } } else { styles[.code] = false }
            } else if !styles[.code] {
                styles[flag] = on
            }
        }
    }

    /// Whether the text of the range has a mark: everywhere, nowhere, or in a part.
    static func has(_ flag: NoteStyles.Flag, in items: [NoteInline], _ from: Int, _ to: Int) -> (some: Bool, all: Bool) {
        var found = false, all = true
        visitText(items) { start, text, styles, _ in
            guard start < to, start + text.utf16.count > from else { return }
            if styles[flag] { found = true } else { all = false }
        }
        return (found, found && all)
    }

    static func visitText(_ items: [NoteInline], _ body: (_ start: Int, _ text: String, _ styles: NoteStyles, _ href: String?) -> Void) {
        var start = 0
        for item in items {
            switch item.kind {
            case .text(let text, let styles):
                body(start, text, styles, nil)
                start += text.utf16.count
            case .link(let href, let content):
                for child in content {
                    if case .text(let text, let styles) = child.kind {
                        body(start, text, styles, href)
                        start += text.utf16.count
                    }
                }
            case .unknown: start += 1
            }
        }
    }

    /// The link at an offset, with its range.
    public static func link(in items: [NoteInline], at offset: Int) -> (href: String, from: Int, to: Int)? {
        var start = 0
        for item in items {
            let size = length(item)
            if case .link(let href, _) = item.kind, start <= offset, offset <= start + size, size > 0 { return (href, start, start + size) }
            start += size
        }
        return nil
    }

    /// Nil removes the link and keeps the text with its marks.
    public static func settingLink(_ href: String?, in items: [NoteInline], _ from: Int, _ to: Int) -> [NoteInline] {
        guard from < to else { return items }
        let left = slice(items, 0, from), middle = slice(items, from, to), right = slice(items, to, length(items))
        var result = left
        var run: [NoteInline] = []
        func close() {
            if let href, !run.isEmpty { result.append(.link(href: href, content: merged(run))) } else { result += run }
            run = []
        }
        for item in middle {
            switch item.kind {
            case .link(_, let content): run += content
            case .text(let text, let styles) where !text.isEmpty && !styles[.code]: run.append(item)
            default: close(); result.append(item)
            }
        }
        close()
        return merged(result + right)
    }

    // MARK: differences

    /// True when only the text in `range` of the old text can differ.
    static func isSame(_ old: String, _ new: String, outside range: Range<Int>) -> Bool {
        let a = Array(old.utf16), b = Array(new.utf16)
        let end = b.count - (a.count - range.upperBound)
        return range.lowerBound >= 0 && range.upperBound <= a.count && end >= range.lowerBound
            && a[..<range.lowerBound].elementsEqual(b[..<range.lowerBound]) && a[range.upperBound...].elementsEqual(b[end...])
    }

    /// The change inside a known range. Repeated words make a comparison of the whole text pick another place.
    static func difference(from old: String, to new: String, within range: Range<Int>) -> (from: Int, to: Int, text: String)? {
        let a = Array(old.utf16), b = Array(new.utf16)
        let end = b.count - (a.count - range.upperBound)
        guard range.lowerBound >= 0, range.upperBound <= a.count, end >= range.lowerBound,
              a[..<range.lowerBound].elementsEqual(b[..<range.lowerBound]), a[range.upperBound...].elementsEqual(b[end...]) else {
            return difference(from: old, to: new).map { ($0.from, $0.to, $0.text) }
        }
        if a[range].elementsEqual(b[range.lowerBound..<end]) { return nil }
        // Letters that an input method wrote again are no change.
        var from = range.lowerBound, to = range.upperBound, last = end
        if from < last {
            while from < to, from < last, a[from] == b[from] { from += 1 }
            while to > from, last > from, a[to - 1] == b[last - 1] { to -= 1; last -= 1 }
            // Two characters can share a half of their units. Everything outside of the range is the same in both texts.
            from = NoteTextBoundary.snap(from, in: old, forward: false)
            to = NoteTextBoundary.snap(to, in: old, forward: true)
            last = b.count - (a.count - to)
        }
        return (from, to, String(decoding: b[from..<last], as: UTF16.self))
    }

    /// The smallest change between two texts, widened to whole characters of the old text.
    public static func difference(from old: String, to new: String) -> (from: Int, to: Int, expect: String, text: String)? {
        if sameBytes(old, new) { return nil }
        let a = Array(old.utf16), b = Array(new.utf16)
        var head = 0
        while head < a.count, head < b.count, a[head] == b[head] { head += 1 }
        var tail = 0
        while tail < a.count - head, tail < b.count - head, a[a.count - 1 - tail] == b[b.count - 1 - tail] { tail += 1 }
        let from = NoteTextBoundary.snap(head, in: old, forward: false)
        let to = NoteTextBoundary.snap(a.count - tail, in: old, forward: true)
        let end = b.count - (a.count - to)
        return (from, to, old.utf16Slice(from, to), String(decoding: b[from..<max(from, end)], as: UTF16.self))
    }
}
