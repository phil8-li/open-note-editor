import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif
import NotesCore
import XCTest

final class FolderGeometryTests: XCTestCase {
    private let desktop = NoteFolderGeometry.desktop
    private let phone = NoteFolderGeometry.phone

    func testProjectionKeepsTheHingeFixedAndTheLipHorizontal() {
        XCTAssertEqual(desktop.lipY(progress: 0), 32)
        XCTAssertEqual(phone.lipY(progress: 0), 27)
        XCTAssertEqual(desktop.openLipY, 44.167696, accuracy: 0.000001)
        XCTAssertEqual(phone.openLipY, 37.199278, accuracy: 0.000001)
        XCTAssertEqual(desktop.finalIncomingCardTopY, 78.083848, accuracy: 0.000001)
        XCTAssertEqual(phone.finalIncomingCardTopY, 65.599639, accuracy: 0.000001)
        for art in [desktop, phone] {
            let bottom = CGPoint(x: art.width, y: art.height)
            XCTAssertEqual(art.project(bottom, progress: 1), bottom)
            let left = art.project(CGPoint(x: 0, y: art.height - art.pocketHeight), progress: 1)
            let right = art.project(CGPoint(x: art.width, y: art.height - art.pocketHeight), progress: 1)
            XCTAssertLessThan(left.x, 0)
            XCTAssertEqual(left.y, right.y)
            XCTAssertEqual(left.x + right.x, art.width, accuracy: 0.000001)
            XCTAssertEqual(right.y, art.openLipY)
        }
    }

    func testDesktopSheetsInPaintOrder() {
        checkSheets(desktop, count: 1, rest: [[24, 24, -1]], open: [[25, -16, -1]])
        checkSheets(desktop, count: 2, rest: [[29, 22, 1.5], [19, 26, -1.5]], open: [[42, -4, 13], [6, -6, -10]])
        checkSheets(desktop, count: 3, rest: [[34, 20, 1.5], [24, 24, -1], [14, 28, -1.5]],
                    open: [[42, -4, 13], [25, -16, -1], [6, -6, -10]])
    }

    func testPhoneSheetsInPaintOrder() {
        checkSheets(phone, count: 1, rest: [[20, 20, -1]], open: [[21, -13, -1]])
        checkSheets(phone, count: 2, rest: [[24, 19, 1.5], [16, 22, -1.5]], open: [[35, -3, 13], [5, -5, -10]])
        checkSheets(phone, count: 3, rest: [[28, 17, 1.5], [20, 20, -1], [12, 24, -1.5]],
                    open: [[35, -3, 13], [21, -13, -1], [5, -5, -10]])
    }

    private func checkSheets(_ art: NoteFolderGeometry, count: Int, rest: [[CGFloat]], open: [[CGFloat]],
                             file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(art.sheets(count: count, progress: 0).map { [$0.x, $0.y, $0.degrees] }, rest, file: file, line: line)
        XCTAssertEqual(art.sheets(count: count, progress: 1).map { [$0.x, $0.y, $0.degrees] }, open, file: file, line: line)
    }

    func testSheetCountAndLift() {
        XCTAssertTrue(phone.sheets(count: 0, progress: 1).isEmpty)
        XCTAssertTrue(desktop.sheets(count: -1, progress: 0).isEmpty)
        XCTAssertEqual(phone.sheets(count: .max, progress: 1), phone.sheets(count: 3, progress: 1))
        let pair = desktop.sheets(count: 2, progress: 0.5)
        XCTAssertEqual(pair.map(\.x), [35.5, 12.5])
        XCTAssertEqual(pair.map(\.y), [9, 10])
        XCTAssertEqual(pair.map(\.degrees), [7.25, -5.75])
    }

    func testWritingStartsInsideTheStroke() {
        let lines = desktop.writingLines
        XCTAssertEqual(lines.count, 3)
        for (line, expected) in zip(lines, [(12.1, 37.224), (19.1, 67.68), (26.1, 51.4368)]) {
            XCTAssertEqual(line.minX, 14.16, accuracy: 0.000001)
            XCTAssertEqual(line.minY, CGFloat(expected.0), accuracy: 0.000001)
            XCTAssertEqual(line.width, CGFloat(expected.1), accuracy: 0.000001)
            XCTAssertEqual(line.height, 2)
        }
        XCTAssertEqual(phone.writingLines.map(\.height), [2, 2, 2])
    }

    func testPaperCornersAreFourthPowersWithTangentsAtTheEdges() throws {
        let box = CGRect(x: 10, y: 5, width: 144, height: 80)
        let points = NoteFolderGeometry.paperPoints(box, radius: 30)
        XCTAssertEqual(points.count, 1 + 4 * 33)
        XCTAssertEqual(points.first, CGPoint(x: 40, y: 5))
        XCTAssertEqual(try XCTUnwrap(points.dropFirst().first), CGPoint(x: 124, y: 5))
        let centers = [CGPoint(x: 124, y: 35), CGPoint(x: 124, y: 55), CGPoint(x: 40, y: 55), CGPoint(x: 40, y: 35)]
        for (corner, center) in centers.enumerated() {
            for point in points.dropFirst(1 + corner * 33).prefix(33) {
                let x = (point.x - center.x) / 30
                let y = (point.y - center.y) / 30
                XCTAssertEqual(x * x * x * x + y * y * y * y, 1, accuracy: 0.000001)
            }
        }
        let inset = NoteFolderGeometry.paperPoints(box.insetBy(dx: 2, dy: 2), radius: 28)
        XCTAssertEqual(inset.first, CGPoint(x: 40, y: 7))
        XCTAssertTrue(NoteFolderGeometry.paperPoints(.zero, radius: 30).isEmpty)
    }

    func testFlightCurveSolvesTheTimeAxis() {
        XCTAssertEqual(NoteFolderGeometry.flightProgress(0), 0)
        XCTAssertEqual(NoteFolderGeometry.flightProgress(0.1), 0.401096896, accuracy: 0.000001)
        XCTAssertEqual(NoteFolderGeometry.flightProgress(0.2), 0.673978074, accuracy: 0.000001)
        XCTAssertEqual(NoteFolderGeometry.flightProgress(0.5), 0.961382548, accuracy: 0.000001)
        XCTAssertEqual(NoteFolderGeometry.flightProgress(1), 1)
    }

    func testApproachLiftsAndTracksTheLiveLip() {
        let source = CGRect(x: 260, y: 400, width: 192, height: 152)
        let target = CGRect(x: 40, y: 64, width: 144, height: 112)
        var flight = NoteFolderGeometry.Flight(source: source)
        XCTAssertEqual(flight.frame(progress: 0, target: target, geometry: desktop, hinge: 0).rect, source)
        let apex = flight.frame(progress: 0.3, target: target, geometry: desktop, hinge: 0)
        XCTAssertFalse(apex.docked)
        XCTAssertEqual(apex.degrees, -3)
        XCTAssertEqual(apex.rect.minY, 183.12, accuracy: 0.000001)
        XCTAssertEqual(apex.rect.minX, 162)
        XCTAssertEqual(apex.rect.size, CGSize(width: 144, height: 114))
        let dock = flight.frame(progress: 0.6, target: target, geometry: desktop, hinge: 1)
        XCTAssertTrue(dock.docked)
        XCTAssertEqual(dock.degrees, 0)
        XCTAssertEqual(dock.rect.midX, target.midX)
        XCTAssertEqual(dock.rect.maxY, target.minY + desktop.openLipY, accuracy: 0.000001)
    }

    func testQuickDropSamplesTheActualDockFrameAndFollowsScrolling() {
        var flight = NoteFolderGeometry.Flight(source: CGRect(x: 0, y: 0, width: 180, height: 360))
        let target = CGRect(x: 40, y: 64, width: 144, height: 112)
        let dock = flight.frame(progress: 0.68, target: target, geometry: desktop, hinge: 0.5)
        XCTAssertTrue(dock.docked)
        XCTAssertEqual(dock.rect.size, CGSize(width: 38, height: 76))
        XCTAssertEqual(dock.rect.maxY, 64 + 34.17784574, accuracy: 0.000001)
        let moved = target.offsetBy(dx: -28, dy: -20)
        let half = flight.frame(progress: 0.84, target: moved, geometry: desktop, hinge: 1)
        XCTAssertEqual(half.rect.midX, moved.midX)
        let top = 44 + (34.17784574 - 76) * 0.75 + 78.083848 * 0.25
        XCTAssertEqual(half.rect.minY, CGFloat(top), accuracy: 0.000001)
        let end = flight.frame(progress: 1, target: moved, geometry: desktop, hinge: 1)
        XCTAssertEqual(end.rect.minY, moved.minY + desktop.finalIncomingCardTopY, accuracy: 0.000001)
    }

    func testCompactPhoneScalesThePhoneArtAndCanFinishOnTheFirstFrame() {
        var flight = NoteFolderGeometry.Flight(source: CGRect(x: 0, y: 200, width: 240, height: 120))
        let scale: CGFloat = 88 / 120
        let target = CGRect(x: 12, y: 20, width: 88, height: 94 * scale)
        let end = flight.frame(progress: 1, target: target, geometry: phone, hinge: 0)
        XCTAssertTrue(end.docked)
        XCTAssertEqual(end.rect.midX, target.midX, accuracy: 0.000001)
        XCTAssertEqual(end.rect.minY, 20 + 65.599639 * scale, accuracy: 0.000001)
        XCTAssertEqual(end.rect.width, 80 * scale, accuracy: 0.000001)
        XCTAssertEqual(end.rect.height, 40 * scale, accuracy: 0.000001)
    }
}
