import Foundation
import XCTest
@testable import NotesCore

/// E10. These numbers are only for the codec and the operations on this machine. They say nothing about a device or the screen.
@MainActor final class BenchmarkTests: XCTestCase {
    private func measure(_ name: String, samples: Int = 40, limit: Double, _ work: () throws -> Void) rethrows {
        var times: [Double] = []
        let clock = ContinuousClock()
        for _ in 0..<samples {
            let time = try clock.measure(work)
            times.append(Double(time.components.attoseconds) / 1e15 + Double(time.components.seconds) * 1e3)
        }
        times.sort()
        let p50 = times[samples / 2], p95 = times[min(samples - 1, Int(Double(samples) * 0.95))]
        print("E10 core | \(name) | n=\(samples) | p50=\(String(format: "%.3f", p50)) ms | p95=\(String(format: "%.3f", p95)) ms")
        // Wide limits: they catch work that grows with the square of the note, not a slow machine.
        XCTAssertLessThan(p50, limit, name)
    }

    private func notes() throws -> [(String, NoteFile)] {
        let sentence = "Plain words, 你好, and 👋🏽 in one line. "
        let long = String(repeating: sentence, count: 100_000 / sentence.utf16.count + 1)
        let unknown = try NoteJSON.parse(Data(#"{"type":"futureChart","payload":{"n":-0.50,"list":[1,2.0,null]},"children":[]}"#.utf8))
        return [
            ("short note", Fixture.note("one", "two", "three")),
            ("100,000 characters", .new(blocks: stride(from: 0, to: long.count, by: 500).enumerated().map { index, at in
                Fixture.paragraph("b\(index + 1)", String(long.dropFirst(at).prefix(500)))
            })),
            ("1,000 blocks", .new(blocks: (1...1_000).map { Fixture.paragraph("b\($0)", "Block \($0) with a few words") })),
            ("long list", .new(blocks: (1...1_000).map { Fixture.paragraph("b\($0)", "Item \($0)", type: "numberedListItem") })),
            ("unknown blocks", .new(blocks: [Fixture.paragraph("b1", "one")] + (0..<1_000).map { index in
                var object = unknown.objectValue!
                object["id"] = .string("u\(index)")
                return NoteBlock(json: .object(object))
            }))
        ]
    }

    func testCodecAndTyping() async throws {
        for (name, file) in try notes() {
            let data = try NoteDocumentCodec.encode(file)
            try measure("\(name), decode and projection", limit: 1_500) { _ = NoteEditorProjection(file: try NoteDocumentCodec.decode(data)) }
            try measure("\(name), encode", limit: 1_000) { _ = try NoteDocumentCodec.encode(file) }

            let host = TestHost()
            await host.put(file, noteVersion("v1"), at: key())
            let session = await openSession(host)
            var projection = NoteEditorProjection(file: session.file)
            let id = session.file.blocks.last { $0.access == .text }!.id!
            let line = projection.lines.firstIndex { $0.blockID == id }!
            try measure("\(name), one typed letter", samples: 200, limit: 200) {
                let operations = projection.change(line: line, to: projection.lines[line].text + "x", in: session.file)
                try session.apply(operations, coalesce: true)
                projection.update(line: line, block: session.file.block(id: id)!)
            }
            XCTAssertTrue(session.file.text(id)!.hasSuffix("xxx"))
        }
    }

    func testInterruptedAttachment() async throws {
        var times: [Double] = []
        let clock = ContinuousClock()
        for _ in 0..<40 {
            let host = TestHost(), gate = Gate()
            await host.put(Fixture.note("one", "two"), noteVersion("v1"), at: key())
            await host.configure { $0.uploadGate = gate }
            let session = await openSession(host)
            session.selection = caret("b1", 0)
            let model = NoteAttachmentModel(session: session, host: host)
            model.add(fileURL: URL(fileURLWithPath: "/tmp/example.png"), contentType: "image/png")
            await gate.arrived()
            let time = try clock.measure { try session.apply([.remove(ids: ["b1"])]) }
            XCTAssertTrue(model.uploads.isEmpty)
            await gate.open()
            times.append(Double(time.components.attoseconds) / 1e15)
        }
        times.sort()
        print("E10 core | interrupted attachment, cancel | n=40 | p50=\(String(format: "%.3f", times[20])) ms | p95=\(String(format: "%.3f", times[38])) ms")
    }
}
