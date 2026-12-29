#if canImport(UIKit)
import SwiftUI
import UIKit

extension NSAttributedString.Key {
    /// What the layout fragment of a paragraph draws in front of or behind its text.
    static let noteDecoration = NSAttributedString.Key("NotesUI.decoration")
}

/// Immutable, because the text layout can read it off the main actor.
final class NoteDecoration: NSObject, Sendable {
    enum Kind: Hashable, Sendable {
        case bullet(level: Int), number(Int), check(isOn: Bool), toggle, quote, code
    }
    let kind: Kind
    let indent: CGFloat
    let isRightToLeft: Bool
    let font: UIFont
    let color: UIColor
    let accent: UIColor

    init(kind: Kind, indent: CGFloat, isRightToLeft: Bool, font: UIFont, color: UIColor, accent: UIColor) {
        self.kind = kind
        self.indent = indent
        self.isRightToLeft = isRightToLeft
        self.font = font
        self.color = color
        self.accent = accent
    }
}

/// Draws list markers, so that they are no part of the text and all offsets are those of the note.
final class NoteLayoutFragment: NSTextLayoutFragment {
    private var decoration: NoteDecoration? {
        guard let paragraph = textElement as? NSTextParagraph, paragraph.attributedString.length > 0 else { return nil }
        return paragraph.attributedString.attribute(.noteDecoration, at: 0, effectiveRange: nil) as? NoteDecoration
    }

    /// The frame of a fragment begins at the indent of its text. A marker stands before that, so everything here is
    /// measured from the edge of the text container.
    private var containerWidth: CGFloat { textLayoutManager?.textContainer?.size.width ?? layoutFragmentFrame.maxX }

    override var renderingSurfaceBounds: CGRect {
        let bounds = super.renderingSurfaceBounds
        guard decoration != nil else { return bounds }
        return bounds.union(CGRect(x: -layoutFragmentFrame.minX, y: 0, width: containerWidth, height: layoutFragmentFrame.height))
    }

    /// Where a marker of this width begins, from the edge of the text container.
    static func markerX(width: CGFloat, indent: CGFloat, isRightToLeft: Bool, containerWidth: CGFloat) -> CGFloat {
        isRightToLeft ? containerWidth - indent + 7 : indent - 7 - width
    }

    override func draw(at point: CGPoint, in context: CGContext) {
        if let decoration { draw(decoration, at: point, in: context) }
        super.draw(at: point, in: context)
    }

    private func draw(_ decoration: NoteDecoration, at point: CGPoint, in context: CGContext) {
        UIGraphicsPushContext(context)
        defer { UIGraphicsPopContext() }
        let point = CGPoint(x: point.x - layoutFragmentFrame.minX, y: point.y)
        let width = containerWidth, height = layoutFragmentFrame.height
        switch decoration.kind {
        case .quote:
            let x = decoration.isRightToLeft ? point.x + width - decoration.indent + 6 : point.x + decoration.indent - 12
            context.setFillColor(decoration.accent.withAlphaComponent(0.5).cgColor)
            context.fill(CGRect(x: x, y: point.y, width: 3, height: height))
        case .code:
            context.setFillColor(decoration.color.withAlphaComponent(0.08).cgColor)
            context.fill(CGRect(x: point.x, y: point.y, width: width, height: height))
        case .check(let isOn): image(isOn ? "checkmark.circle.fill" : "circle", isOn ? decoration.accent : decoration.color, decoration, point, width)
        case .toggle: image("chevron.down", decoration.color, decoration, point, width)
        case .bullet(let level): text(level % 2 == 0 ? "•" : "◦", decoration, point, width)
        case .number(let number): text("\(number).", decoration, point, width)
        }
    }

    private func originX(_ size: CGFloat, _ decoration: NoteDecoration, _ point: CGPoint, _ width: CGFloat) -> CGFloat {
        point.x + Self.markerX(width: size, indent: decoration.indent, isRightToLeft: decoration.isRightToLeft, containerWidth: width)
    }

    private func text(_ text: String, _ decoration: NoteDecoration, _ point: CGPoint, _ width: CGFloat) {
        guard let line = textLineFragments.first else { return }
        let marker = NSAttributedString(string: text, attributes: [.font: decoration.font, .foregroundColor: decoration.color])
        let baseline = line.typographicBounds.minY + line.glyphOrigin.y
        marker.draw(at: CGPoint(x: originX(marker.size().width, decoration, point, width), y: point.y + baseline - decoration.font.ascender))
    }

    private func image(_ name: String, _ color: UIColor, _ decoration: NoteDecoration, _ point: CGPoint, _ width: CGFloat) {
        guard let line = textLineFragments.first,
              let image = UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(font: decoration.font))?
                .withTintColor(color, renderingMode: .alwaysOriginal) else { return }
        let y = point.y + line.typographicBounds.midY - image.size.height / 2
        image.draw(at: CGPoint(x: originX(image.size.width, decoration, point, width), y: y))
    }
}

final class NoteLayoutDelegate: NSObject, NSTextLayoutManagerDelegate {
    nonisolated func textLayoutManager(_ textLayoutManager: NSTextLayoutManager, textLayoutFragmentFor location: any NSTextLocation,
                                       in textElement: NSTextElement) -> NSTextLayoutFragment {
        NoteLayoutFragment(textElement: textElement, range: textElement.elementRange)
    }
}

/// A block or an inline item without editable text, drawn as one character.
final class NoteObjectAttachment: NSTextAttachment {
    enum Content {
        case card(symbol: String, title: String, detail: String)
        case divider
        case table([[String]])
        case chip(String)
    }
    private let content: Content
    private let font: UIFont

    init(content: Content, font: UIFont) {
        self.content = content
        self.font = font
        super.init(data: nil, ofType: nil)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    private var rowHeight: CGFloat { ceil(font.lineHeight) + 16 }

    override func attachmentBounds(for attributes: [NSAttributedString.Key: Any], location: any NSTextLocation, textContainer: NSTextContainer?,
                                   proposedLineFragment: CGRect, position: CGPoint) -> CGRect {
        let width = max(80, proposedLineFragment.width - position.x)
        switch content {
        case .card(_, _, let detail): return CGRect(x: 0, y: 0, width: width, height: ceil(font.lineHeight) * (detail.isEmpty ? 1 : 2) + 24)
        case .divider: return CGRect(x: 0, y: 0, width: width, height: 17)
        case .table(let rows): return CGRect(x: 0, y: 0, width: width, height: rowHeight * CGFloat(max(1, rows.count)))
        case .chip(let text):
            let size = (text as NSString).size(withAttributes: [.font: font])
            return CGRect(x: 0, y: font.descender, width: min(width, ceil(size.width) + 10), height: ceil(font.lineHeight))
        }
    }

    override func image(for bounds: CGRect, attributes: [NSAttributedString.Key: Any], location: any NSTextLocation, textContainer: NSTextContainer?) -> UIImage? {
        guard bounds.width > 0, bounds.height > 0 else { return nil }
        return UIGraphicsImageRenderer(size: bounds.size).image { renderer in
            draw(in: CGRect(origin: .zero, size: bounds.size), renderer.cgContext)
        }
    }

    private func draw(in rect: CGRect, _ context: CGContext) {
        func fill(_ color: UIColor, _ rect: CGRect, _ radius: CGFloat) {
            let radius = min(radius, rect.width / 2, rect.height / 2)
            context.setFillColor(color.cgColor)
            context.addPath(CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil))
            context.fillPath()
        }
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = .byTruncatingTail
        func write(_ text: String, _ color: UIColor, in rect: CGRect) {
            (text as NSString).draw(in: rect, withAttributes: [.font: font, .foregroundColor: color, .paragraphStyle: style])
        }
        switch content {
        case .divider:
            fill(.separator, CGRect(x: 0, y: rect.midY, width: rect.width, height: 1), 0)
        case .chip(let text):
            fill(.secondarySystemFill, rect, 5)
            write(text, .secondaryLabel, in: rect.insetBy(dx: 5, dy: 0))
        case .card(let symbol, let title, let detail):
            fill(.secondarySystemBackground, rect, 12)
            let image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(font: font))?.withTintColor(.secondaryLabel, renderingMode: .alwaysOriginal)
            image?.draw(at: CGPoint(x: 14, y: rect.midY - (image?.size.height ?? 0) / 2))
            let line = ceil(font.lineHeight)
            write(title, .label, in: CGRect(x: 48, y: 12, width: rect.width - 60, height: line))
            if !detail.isEmpty { write(detail, .secondaryLabel, in: CGRect(x: 48, y: 12 + line, width: rect.width - 60, height: line)) }
        case .table(let rows):
            let columns = max(1, rows.map(\.count).max() ?? 1)
            let width = rect.width / CGFloat(columns)
            for (row, cells) in rows.enumerated() {
                for (column, text) in cells.enumerated() {
                    let cell = CGRect(x: CGFloat(column) * width, y: CGFloat(row) * rowHeight, width: width, height: rowHeight)
                    context.setStrokeColor(UIColor.separator.cgColor)
                    context.stroke(cell.insetBy(dx: 0.5, dy: 0.5), width: 1)
                    write(text, .label, in: cell.insetBy(dx: 8, dy: 8))
                }
            }
        }
    }
}

/// Blocks as attributed paragraphs. The text always has the UTF-16 length of the projection.
@MainActor struct NoteTextRenderer {
    var theme: NotesTheme
    var strings: NotesStrings
    var isEditable: Bool
    var traits: UITraitCollection

    static let bodyIndent: CGFloat = 28

    private func font(for block: NoteBlock) -> UIFont {
        func system(_ size: CGFloat, _ weight: UIFont.Weight, _ style: UIFont.TextStyle) -> UIFont {
            UIFontMetrics(forTextStyle: style).scaledFont(for: .systemFont(ofSize: size, weight: weight), compatibleWith: traits)
        }
        switch block.type {
        case "heading":
            switch block.props["level"]?.intValue ?? 1 {
            case 1: return system(24, .bold, .title1)
            case 2: return system(20, .bold, .title2)
            case 3: return system(18, .semibold, .title3)
            default: return system(17, .semibold, .headline)
            }
        case "codeBlock": return UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedSystemFont(ofSize: 15, weight: .regular), compatibleWith: traits)
        default: return UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits)
        }
    }

    private static func isRightToLeft(_ text: String, _ fallback: Bool) -> Bool {
        for scalar in text.unicodeScalars.prefix(200) {
            switch scalar.value {
            case 0x0590...0x08ff, 0xfb1d...0xfdff, 0xfe70...0xfeff: return true
            default: if scalar.properties.isAlphabetic { return false }
            }
        }
        return fallback
    }

    /// For the whole paragraph, its line end included.
    func paragraphAttributes(_ line: NoteEditorLine) -> [NSAttributedString.Key: Any] {
        let block = line.block, font = font(for: block)
        let isRightToLeft = Self.isRightToLeft(line.text, traits.layoutDirection == .rightToLeft)
        var indent = CGFloat(line.depth) * Self.bodyIndent
        var kind: NoteDecoration.Kind?
        switch block.type {
        case "bulletListItem": kind = .bullet(level: line.depth)
        case "numberedListItem": kind = .number(line.ordinal ?? 1)
        case "checkListItem": kind = .check(isOn: block.props["checked"]?.boolValue == true)
        case "toggleListItem": kind = .toggle
        case "quote": kind = .quote
        case "codeBlock" where block.access == .text: kind = .code
        default: break
        }
        if kind == .code { indent += 12 } else if kind != nil { indent += Self.bodyIndent }

        let style = NSMutableParagraphStyle()
        style.firstLineHeadIndent = indent
        style.headIndent = indent
        style.lineSpacing = 3
        style.paragraphSpacing = kind == .code ? 0 : 7
        style.paragraphSpacingBefore = block.type == "heading" ? 10 : 0
        style.baseWritingDirection = isRightToLeft ? .rightToLeft : .leftToRight
        switch block.props["textAlignment"]?.stringValue {
        case "center": style.alignment = .center
        case "right": style.alignment = isRightToLeft ? .left : .right
        case "justify": style.alignment = .justified
        default: style.alignment = .natural
        }

        let accent = UIColor(theme.accent)
        var color = Self.color(named: block.props["textColor"]?.stringValue) ?? UIColor(theme.primaryText)
        if case .check(true)? = kind { color = UIColor(theme.secondaryText) }
        var result: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color, .paragraphStyle: style]
        if let highlight = Self.color(named: block.props["backgroundColor"]?.stringValue) { result[.backgroundColor] = highlight.withAlphaComponent(0.18) }
        if let kind {
            result[.noteDecoration] = NoteDecoration(kind: kind, indent: indent, isRightToLeft: isRightToLeft, font: font, color: UIColor(theme.secondaryText), accent: accent)
        }
        return result
    }

    static func color(named name: String?) -> UIColor? {
        switch name {
        case "gray": .systemGray
        case "brown": .systemBrown
        case "red": .systemRed
        case "orange": .systemOrange
        case "yellow": .systemYellow
        case "green": .systemGreen
        case "blue": .systemBlue
        case "purple": .systemPurple
        case "pink": .systemPink
        default: nil
        }
    }

    /// The attributes that typed text gets.
    func attributes(_ styles: NoteStyles, href: String? = nil, in base: [NSAttributedString.Key: Any]) -> [NSAttributedString.Key: Any] {
        var result = base
        var font = base[.font] as? UIFont ?? .preferredFont(forTextStyle: .body)
        if styles[.code] {
            font = .monospacedSystemFont(ofSize: font.pointSize * 0.92, weight: .regular)
            result[.backgroundColor] = UIColor.secondarySystemFill
        }
        var traits = font.fontDescriptor.symbolicTraits
        if styles[.bold] { traits.insert(.traitBold) }
        if styles[.italic] { traits.insert(.traitItalic) }
        if traits != font.fontDescriptor.symbolicTraits, let descriptor = font.fontDescriptor.withSymbolicTraits(traits) { font = UIFont(descriptor: descriptor, size: font.pointSize) }
        result[.font] = font
        if styles[.underline] { result[.underlineStyle] = NSUnderlineStyle.single.rawValue }
        if styles[.strike] { result[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
        if let color = Self.color(named: styles.textColor) { result[.foregroundColor] = color }
        if let color = Self.color(named: styles.backgroundColor) { result[.backgroundColor] = color.withAlphaComponent(0.25) }
        if let href {
            result[.foregroundColor] = UIColor(theme.accent)
            result[.underlineStyle] = NSUnderlineStyle.single.rawValue
            // A real link opens on a tap, which is only useful when the text cannot be edited.
            if !isEditable, let url = NoteEditing.normalizedLink(href).flatMap(URL.init(string:)) { result[.link] = url }
        }
        return result
    }

    func attributed(_ line: NoteEditorLine) -> NSMutableAttributedString {
        let base = paragraphAttributes(line)
        guard line.block.access == .text else {
            let result = NSMutableAttributedString(attachment: attachment(for: line.block, font: base[.font] as? UIFont ?? .preferredFont(forTextStyle: .body)))
            result.addAttributes(base, range: NSRange(location: 0, length: result.length))
            return result
        }
        let result = NSMutableAttributedString(string: line.text, attributes: base)
        let length = result.length
        func style(_ items: [NoteInline], _ start: Int, _ href: String?) -> Int {
            var at = start
            for item in items {
                switch item.kind {
                case .text(let text, let styles):
                    let size = text.utf16.count
                    if size > 0, at + size <= length, href != nil || !styles.json.isEmpty {
                        result.setAttributes(attributes(styles, href: href, in: base), range: NSRange(location: at, length: size))
                    }
                    at += size
                case .link(let href, let content): at = style(content, at, href)
                case .unknown(let type):
                    if at < length {
                        let label = item.json.objectValue?["props"]?.objectValue?["label"]?.stringValue ?? type
                        result.addAttribute(.attachment, value: object(.chip(label), font: base[.font] as? UIFont ?? .preferredFont(forTextStyle: .body), label: label),
                                            range: NSRange(location: at, length: 1))
                    }
                    at += 1
                }
            }
            return at
        }
        _ = style(line.block.inlineItems ?? [], 0, nil)
        return result
    }

    private func object(_ content: NoteObjectAttachment.Content, font: UIFont, label: String) -> NoteObjectAttachment {
        let result = NoteObjectAttachment(content: content, font: font)
        result.accessibilityLabel = label
        return result
    }

    private func attachment(for block: NoteBlock, font: UIFont) -> NoteObjectAttachment {
        func card(_ symbol: String, _ kind: String) -> NoteObjectAttachment {
            let name = block.props["name"]?.stringValue ?? "", caption = block.props["caption"]?.stringValue ?? ""
            let title = name.isEmpty ? kind : name
            return object(.card(symbol: symbol, title: title, detail: caption), font: font, label: caption.isEmpty ? "\(kind), \(title)" : "\(kind), \(title), \(caption)")
        }
        switch block.type {
        case "image" where block.access == .media: return card("photo", strings.image)
        case "video" where block.access == .media: return card("film", strings.video)
        case "audio" where block.access == .media: return card("waveform", strings.audio)
        case "file" where block.access == .media: return card("doc", strings.file)
        case "divider" where block.access == .media: return object(.divider, font: font, label: strings.divider)
        case "table" where block.access == .table:
            guard case .table(let table) = block.content else { break }
            let rows = (0..<table.rowCount).map { row in
                (0..<table.columnCount(row: row)).map { NoteInlineText.plain(table[NoteCellIndex(row: row, column: $0)] ?? []) }
            }
            return object(.table(rows), font: font, label: ([strings.table] + rows.flatMap { $0 }).joined(separator: ", "))
        default: break
        }
        return object(.card(symbol: "puzzlepiece", title: strings.unknownBlock, detail: ""), font: font, label: strings.unknownBlock)
    }
}
#endif
