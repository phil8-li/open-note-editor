import Foundation
import NotesCore
import XCTest

final class MotionGeometryTests: XCTestCase {
    func testCaptureLowersScaleRatherThanTruncatingTallerText() throws {
        let phone = try XCTUnwrap(NoteMotionGeometry(width: 320, height: 720, screenScale: 2))
        XCTAssertEqual(phone.height, 1040)
        XCTAssertEqual(phone.margin, 160)
        XCTAssertEqual(phone.pixelWidth, 640)
        let large = try XCTUnwrap(NoteMotionGeometry(width: 2732, height: 4100, screenScale: 3))
        XCTAssertGreaterThanOrEqual(Double(large.pixelHeight) / large.scale, 4420)
        XCTAssertLessThanOrEqual(max(large.pixelWidth, large.pixelHeight), 4096)
        XCTAssertLessThan(large.pixelWidth * large.pixelHeight * 32, 60_000_000)
        XCTAssertNil(NoteMotionGeometry(width: .infinity, height: 300, screenScale: 1))
    }

    func testFieldUsesNearestLetterAndFarthestCorner() throws {
        let word = NoteMotionRect(x: 30, y: 50, width: 40, height: 12)
        let field = try XCTUnwrap(NoteMotionField(words: [word], origin: nil))
        XCTAssertEqual(field.origin, NoteMotionPoint(x: 50, y: 26))
        XCTAssertEqual(field.minimum, 24)
        XCTAssertEqual(field.minimum + field.span, hypot(4, 36), accuracy: 0.001)
        let inside = try XCTUnwrap(NoteMotionField(words: [word], origin: .init(x: 31, y: 55)))
        XCTAssertEqual(inside.minimum, 0)
        XCTAssertNil(NoteMotionField(words: [], origin: nil))
    }
}
