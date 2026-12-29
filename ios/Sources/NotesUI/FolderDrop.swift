import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif
import NotesCore

/// The highlighted drop target, the receipt after release, or an idle folder.
public enum NoteFolderState: Equatable, Sendable { case closed, open, receiving }

/// A snapshot for the noninteractive copy, never the source of a library mutation.
@MainActor final class FolderFlight {
    let item: NoteItem
    let source: CGRect
    let start = Date()
    private var flight: NoteFolderGeometry.Flight

    init(item: NoteItem, source: CGRect) {
        self.item = item
        self.source = source
        flight = NoteFolderGeometry.Flight(source: source)
    }

    // Only the first dock sample is retained. The target is read in global coordinates every frame.
    func frame(at date: Date, target: CGRect, geometry: NoteFolderGeometry, hinge: CGFloat) -> NoteFolderGeometry.Flight.Frame? {
        let elapsed = date.timeIntervalSince(start) / 0.32
        guard elapsed < 1 else { return nil }
        return flight.frame(progress: NoteFolderGeometry.flightProgress(max(0, elapsed)),
                            target: target, geometry: geometry, hinge: hinge)
    }
}

/// One visual move at a time. A slow host reply cannot dismiss a newer move.
struct FolderDrop {
    private(set) var token: UUID?
    private(set) var flight: FolderFlight?
    private var targetID: String?
    private var hoverID: String?
    private var destination: String?
    private var receiving = false
    private var heldID: String?

    func pose(for id: String) -> NoteFolderState {
        if token != nil && destination == id { return receiving ? .receiving : .open }
        return targetID == id ? .open : .closed
    }

    func holdsOpen(_ id: String) -> Bool { heldID == id }

    func incoming(for id: String) -> FolderFlight? { destination == id ? flight : nil }

    func hides(_ id: String) -> Bool { flight?.item.id == id }

    mutating func target(_ id: String, active: Bool) {
        if active { targetID = id }
        else if targetID == id { targetID = nil }
    }

    mutating func hover(_ id: String, active: Bool) {
        if active { hoverID = id }
        else if hoverID == id { hoverID = nil }
        if heldID != hoverID {
            heldID = nil
            if destination == nil { token = nil }
        }
    }

    mutating func begin(folder: String, flight: FolderFlight?) -> UUID {
        let key = UUID()
        token = key
        destination = folder
        self.flight = flight
        receiving = false
        heldID = nil
        targetID = nil
        return key
    }

    mutating func arrive(_ key: UUID) {
        guard token == key else { return }
        flight = nil
        receiving = true
        heldID = hoverID == destination ? hoverID : nil
    }

    mutating func finish(_ key: UUID) {
        guard token == key else { return }
        flight = nil
        receiving = false
        // Keep the key while hovering, so a late rejection can still close the pocket.
        if heldID == nil { token = nil }
        destination = nil
    }

    mutating func cancel(_ key: UUID) {
        guard token == key else { return }
        heldID = nil
        finish(key)
    }
}

enum FolderCaptionMetrics {
    static func reserve(width: CGFloat, menu: CGFloat) -> CGFloat { min(width / 2, menu) }
    static func duration(overflow: CGFloat) -> Double {
        overflow <= 0 ? 0 : min(7, max(0.8, Double(overflow) / 32))
    }
}
