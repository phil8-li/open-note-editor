#if canImport(UIKit)
import SwiftUI
import UIKit

/// System colors by default. An app can map its own design tokens here.
public struct NotesTheme: Sendable {
    public var canvas: Color
    public var card: Color
    public var primaryText: Color
    public var secondaryText: Color
    public var accent: Color
    public var destructive: Color
    public var separator: Color
    public var cardRadius: CGFloat

    public init() {
        canvas = Color(uiColor: .systemGroupedBackground)
        card = Color(uiColor: .secondarySystemGroupedBackground)
        primaryText = Color(uiColor: .label)
        secondaryText = Color(uiColor: .secondaryLabel)
        accent = Color(uiColor: .tintColor)
        destructive = Color(uiColor: .systemRed)
        separator = Color(uiColor: .separator)
        cardRadius = 16
    }
}

private struct NotesThemeKey: EnvironmentKey { static let defaultValue = NotesTheme() }
private struct NotesStringsKey: EnvironmentKey { static let defaultValue = NotesStrings() }

public extension EnvironmentValues {
    var notesTheme: NotesTheme {
        get { self[NotesThemeKey.self] }
        set { self[NotesThemeKey.self] = newValue }
    }
    var notesStrings: NotesStrings {
        get { self[NotesStringsKey.self] }
        set { self[NotesStringsKey.self] = newValue }
    }
}

/// The one picture of a note, for card, search and detail.
struct NoteIconView: View {
    let icon: NoteIcon
    var size: CGFloat
    @Environment(\.notesTheme) private var theme

    var body: some View {
        Group {
            if let emoji = icon.emoji { Text(verbatim: emoji).font(.system(size: size)) }
            else { Image(systemName: icon.systemImage).font(.system(size: size)).foregroundStyle(theme.secondaryText) }
        }
        .accessibilityHidden(true)
    }
}

enum NotesKey {
    /// Length prefixes, so ("a/b", "c") and ("a", "b/c") stay different.
    static func make(_ parts: String...) -> String { parts.map { "\($0.utf8.count):\($0)" }.joined() }
    static func document(_ key: NoteDocumentKey) -> String { make(key.scope.accountID, key.scope.workspaceID, key.documentID) }
    /// What a dragged card carries. Another account does not accept it.
    static func dragged(_ id: String, in scope: NoteScope) -> String { make(scope.accountID, scope.workspaceID) + id }
    static func dropped(_ text: String, in scope: NoteScope) -> String? {
        let prefix = make(scope.accountID, scope.workspaceID)
        return text.hasPrefix(prefix) ? String(text.dropFirst(prefix.count)) : nil
    }
}
#endif
