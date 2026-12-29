import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif
import XCTest
@testable import NotesUI

final class FolderInteractionTests: XCTestCase {
    func testCancelledTargetAndRejectedPersistenceResetThePose() {
        var drop = FolderDrop()
        drop.target("reading", active: true)
        XCTAssertEqual(drop.pose(for: "reading"), .open)
        drop.target("reading", active: false)
        XCTAssertEqual(drop.pose(for: "reading"), .closed)
        let token = drop.begin(folder: "reading", flight: nil)
        XCTAssertEqual(drop.pose(for: "reading"), .open)
        drop.cancel(token)
        drop.arrive(token)
        XCTAssertEqual(drop.pose(for: "reading"), .closed)
        XCTAssertNil(drop.token)
    }

    func testReceiptWithoutFlightStaysRaisedOnlyUntilPointerExit() {
        var drop = FolderDrop()
        drop.hover("travel", active: true)
        let token = drop.begin(folder: "travel", flight: nil)
        drop.target("travel", active: false)
        XCTAssertEqual(drop.pose(for: "travel"), .open)
        drop.arrive(token)
        XCTAssertEqual(drop.pose(for: "travel"), .receiving)
        XCTAssertTrue(drop.holdsOpen("travel"))
        drop.finish(token)
        XCTAssertTrue(drop.holdsOpen("travel"))
        XCTAssertEqual(drop.pose(for: "travel"), .closed) // No longer the active rim.
        drop.hover("travel", active: false)
        drop.hover("travel", active: true)
        XCTAssertFalse(drop.holdsOpen("travel"))
    }

    func testHostRejectsAfterAReceiptAndBeforePointerExit() {
        var drop = FolderDrop()
        drop.hover("travel", active: true)
        let key = drop.begin(folder: "travel", flight: nil)
        drop.arrive(key)
        drop.finish(key)
        drop.cancel(key)
        XCTAssertFalse(drop.holdsOpen("travel"))
        XCTAssertNil(drop.token)
    }

    func testLeavingOneTargetDoesNotCloseTheNext() {
        var drop = FolderDrop()
        drop.target("reading", active: true)
        drop.target("weather", active: true)
        drop.target("reading", active: false)
        XCTAssertEqual(drop.pose(for: "weather"), .open)
        XCTAssertEqual(drop.pose(for: "reading"), .closed)
    }

    func testLateCompletionsCannotStopANewFlight() {
        var drop = FolderDrop()
        let first = drop.begin(folder: "reading", flight: nil)
        let second = drop.begin(folder: "weather", flight: nil)
        drop.arrive(first)
        drop.cancel(first)
        drop.finish(first)
        XCTAssertEqual(drop.pose(for: "weather"), .open)
        XCTAssertEqual(drop.pose(for: "reading"), .closed)
        drop.arrive(second)
        XCTAssertFalse(drop.holdsOpen("weather"))
        XCTAssertEqual(drop.pose(for: "weather"), .receiving)
        drop.finish(second)
        XCTAssertNil(drop.token)
    }

    func testCaptionReserveGlideBoundsAndUnclippedTitle() {
        XCTAssertEqual(FolderCaptionMetrics.reserve(width: 88, menu: 80), 44)
        XCTAssertEqual(FolderCaptionMetrics.reserve(width: 144, menu: 40), 40)
        XCTAssertEqual(FolderCaptionMetrics.duration(overflow: 0), 0)
        XCTAssertEqual(FolderCaptionMetrics.duration(overflow: 3), 0.8)
        XCTAssertEqual(FolderCaptionMetrics.duration(overflow: 64), 2)
        XCTAssertEqual(FolderCaptionMetrics.duration(overflow: 300), 7)
    }

    @MainActor func testSourceCardIsHiddenOnlyDuringFlight() {
        let road = NoteItem(id: "road", folderID: nil, title: "Journey", excerpt: "", icon: NoteIcon(),
                            modifiedAt: .distantPast, version: NoteVersion(rawValue: "v1"), capabilities: [.read, .move])
        let sea = NoteItem(id: "sea", folderID: nil, title: "Coast", excerpt: "", icon: NoteIcon(),
                           modifiedAt: .distantPast, version: NoteVersion(rawValue: "v1"), capabilities: [.read, .move])
        let box = CGRect(x: 20, y: 200, width: 160, height: 180)
        var drop = FolderDrop()
        XCTAssertFalse(drop.hides("road"))
        let first = drop.begin(folder: "travel", flight: FolderFlight(item: road, source: box))
        XCTAssertTrue(drop.hides("road"))
        XCTAssertFalse(drop.hides("sea"))
        let second = drop.begin(folder: "reading", flight: FolderFlight(item: sea, source: box))
        XCTAssertFalse(drop.hides("road"))
        XCTAssertTrue(drop.hides("sea"))
        drop.cancel(first)
        XCTAssertTrue(drop.hides("sea"))
        drop.arrive(second)
        XCTAssertFalse(drop.hides("sea"))
        let third = drop.begin(folder: "travel", flight: FolderFlight(item: road, source: box))
        XCTAssertTrue(drop.hides("road"))
        drop.cancel(third)
        XCTAssertFalse(drop.hides("road"))
    }
}

#if canImport(UIKit)
import SwiftUI
import UIKit

@MainActor final class FolderAndCardTests: XCTestCase {
    func testPaperUsesInsetLameCorners() {
        let box = CGRect(x: 10, y: 15, width: 144, height: 80)
        let path = PaperSquircle(radius: 30).inset(by: 2).path(in: box)
        XCTAssertEqual(path.boundingRect, box.insetBy(dx: 2, dy: 2))
        XCTAssertFalse(path.contains(CGPoint(x: 13, y: 18)))
        XCTAssertTrue(path.contains(CGPoint(x: 18, y: 23))) // Inside a squircle, outside a circle.
    }

    func testFlightIsRemovedOnArrivalAndOnRejection() throws {
        let item = NoteItem(id: "road", folderID: nil, title: "Journey", excerpt: "", icon: NoteIcon(),
                            modifiedAt: .distantPast, version: NoteVersion(rawValue: "v1"), capabilities: [.read, .move])
        let source = CGRect(x: 30, y: 400, width: 176, height: 220)
        let target = CGRect(x: 30, y: 120, width: 120, height: 94)
        let flight = FolderFlight(item: item, source: source)
        var drop = FolderDrop()
        let token = drop.begin(folder: "travel", flight: flight)
        XCTAssertNil(drop.incoming(for: "reading"))
        let copy = try XCTUnwrap(drop.incoming(for: "travel"))
        let dock = try XCTUnwrap(copy.frame(at: flight.start.addingTimeInterval(0.07), target: target, geometry: .phone, hinge: 0.5))
        XCTAssertTrue(dock.docked)
        XCTAssertEqual(dock.rect.maxY, target.minY + NoteFolderGeometry.phone.lipY(progress: 0.5), accuracy: 0.001)
        XCTAssertNil(copy.frame(at: flight.start.addingTimeInterval(0.33), target: target, geometry: .phone, hinge: 1))
        drop.arrive(token)
        XCTAssertNil(drop.incoming(for: "travel"))
        let next = drop.begin(folder: "reading", flight: FolderFlight(item: item, source: source))
        drop.cancel(next)
        XCTAssertNil(drop.incoming(for: "reading"))
    }

    func testCompactUsesPhoneDrawing() {
        XCTAssertEqual(NoteFolderSize.compact.geometry, .phone)
        XCTAssertEqual(NoteFolderSize.compact.width, 88)
        XCTAssertEqual(NoteFolderSize.phone.width, 120)
        XCTAssertEqual(NoteFolderSize.desktop.geometry, .desktop)
    }

    func testThemeAndHighContrastUseTheLivePalette() {
        var theme = NotesTheme()
        theme.canvas = .orange
        theme.primaryText = .purple
        theme.accent = .green
        let paper = PaperMaterial(theme: theme, scheme: .dark, contrast: .increased)
        XCTAssertEqual(paper.fill, .orange)
        XCTAssertEqual(paper.edge, .purple)
        XCTAssertEqual(paper.rim, .green)
        XCTAssertFalse(paper.castsShadows)
    }

    func testAccessibilityLongNameGrowsInsteadOfClipping() {
        let name = "Reading list for the next journey"
        let view = NoteFolderView(name: name, count: 4, state: .open, size: .compact)
        let resting = UIHostingController(rootView: view).sizeThatFits(in: CGSize(width: 88, height: 1600))
        let full = UIHostingController(rootView: view.dynamicTypeSize(.accessibility3)).sizeThatFits(in: CGSize(width: 88, height: 1600))
        XCTAssertGreaterThan(full.height, resting.height)
    }

    func testCardFillsColumnWithOrWithoutContent() {
        let empty = NoteCardView(title: " ", excerpt: "", date: .distantPast)
        let illustrated = NoteCardView(title: "Journey", excerpt: "It rained", date: .distantPast,
                                       thumbnail: Image(systemName: "cloud.rain"))
        let bounds = CGSize(width: 350, height: 900)
        let size = UIHostingController(rootView: empty).sizeThatFits(in: bounds)
        XCTAssertGreaterThan(size.width, 390 * 0.7)
        XCTAssertGreaterThanOrEqual(size.height, 208)
        let large = UIHostingController(rootView: illustrated.dynamicTypeSize(.accessibility3)).sizeThatFits(in: bounds)
        XCTAssertGreaterThan(large.width, 390 * 0.7)
        XCTAssertGreaterThan(large.height, 208)
    }
}
#endif
