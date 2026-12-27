import Foundation

public struct NoteTextPosition: Hashable, Codable, Sendable {
    public var blockID: String
    public var cell: NoteCellIndex?
    public var utf16Offset: Int
    public init(blockID: String, cell: NoteCellIndex? = nil, utf16Offset: Int) {
        self.blockID = blockID
        self.cell = cell
        self.utf16Offset = utf16Offset
    }
    public static func == (a: Self, b: Self) -> Bool { a.utf16Offset == b.utf16Offset && a.cell == b.cell && sameBytes(a.blockID, b.blockID) }
    public func hash(into hasher: inout Hasher) {
        hasher.combine(bytesOf: blockID)
        hasher.combine(cell)
        hasher.combine(utf16Offset)
    }
}

public struct NoteSelection: Hashable, Codable, Sendable {
    public var anchor: NoteTextPosition
    public var head: NoteTextPosition
    public init(anchor: NoteTextPosition, head: NoteTextPosition) {
        self.anchor = anchor
        self.head = head
    }
    public init(caret: NoteTextPosition) { self.init(anchor: caret, head: caret) }
    public var isCollapsed: Bool { anchor == head }
}

/// While an input method composes, no code may set text, attributes or selection of the text view. Work waits here.
@MainActor public final class NoteCompositionGate {
    public private(set) var isComposing = false
    private var queue: [@MainActor () -> Void] = []
    private var isDraining = false

    public init() {}

    /// From `markedTextRange != nil`. False runs the queue in order.
    public func setComposing(_ composing: Bool) {
        isComposing = composing
        if !composing { drain() }
    }

    /// Without a composition the work has run when this returns, also inside of other work. So the caller can read the result.
    public func whenSettled(_ work: @escaping @MainActor () -> Void) {
        if isComposing { queue.append(work) } else { work() }
    }

    /// On a change of document or scope.
    public func cancelAll() { queue.removeAll() }

    private func drain() {
        guard !isDraining else { return }
        isDraining = true
        defer { isDraining = false }
        // Work can start a new composition. The rest waits for its end.
        while !isComposing, !queue.isEmpty { queue.removeFirst()() }
    }
}
