import Foundation
import NotesCore
import XCTest

final class MotionParityTests: XCTestCase {
    private let tol = 0.001

    private struct VectorFile: Decodable {
        struct SeedSample: Decodable { let pct: Int; let px, py, grain, noise: Double }
        struct SeedVector: Decodable { let seed, ox, oy: UInt32; let samples: [SeedSample] }
        struct InkTiming: Decodable { let distance, width: Double; let heading, rtl: Bool; let startMs, spanMs, leadMs: Double }
        struct InkPressure: Decodable { let pressure, gain: Double }
        struct InkGlide: Decodable { let elapsedMs, progress: Double }
        struct SiriWave: Decodable {
            let waveS, t, speed, gain, crestWidth: Double
            let front, gate, lens, crest, done, cool, morph, dissolve, emerge, pushPx, blurPx, wake, glow, fringe: Double
        }
        struct Spectrum: Decodable { let theme: String; let phase, r, g, b: Double }
        struct Blueprint: Decodable {
            let t, normY: Double; let isPromotedHeading: Bool
            let sourceOpacity, reveal, revealOpacity, wireOpacity, outlineOpacity, tint: Double
        }
        struct PressStep: Decodable {
            let lengthSec: Double; let radiusPt, force: Double?
            let combined, lengthMean, lengthSpread: Double; let lengthCount: Int
            let radiusMean, radiusSpread: Double; let radiusCount: Int
        }
        struct PressRise: Decodable { let elapsedMs, progress: Double }

        let seedCount: Int
        let seedVectors: [SeedVector]
        let inkTiming: [InkTiming]
        let inkPressure: [InkPressure]
        let inkGlide: [InkGlide]
        let siriWave: [SiriWave]
        let spectrum: [Spectrum]
        let blueprint: [Blueprint]
        let press: [PressStep]
        let pressRise: [PressRise]
    }

    private func repoRoot() -> URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // NotesCoreTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // repo root
    }

    func testStyleDefaultsAliasesAndLimits() {
        XCTAssertEqual(NoteFormatTransitionStyle.default, .siriWave)
        XCTAssertEqual(NoteFormatTransitionStyle(parsing: nil), .siriWave)
        XCTAssertEqual(NoteFormatTransitionStyle(parsing: "unknown"), .siriWave)
        XCTAssertEqual(NoteFormatTransitionStyle(parsing: "siri"), .siriWave)
        XCTAssertEqual(NoteFormatTransitionStyle(parsing: "waves"), .siriWave)
        XCTAssertEqual(NoteFormatTransitionStyle(parsing: "siri-wave"), .siriWave)
        XCTAssertEqual(NoteFormatTransitionStyle(parsing: "blueprint"), .blueprint)
        XCTAssertEqual(NoteFormatTransitionStyle(parsing: "ink"), .ink)

        XCTAssertLessThanOrEqual(NoteFormatTransitionStyle.ink.durationMs(), 650)
        XCTAssertLessThanOrEqual(NoteFormatTransitionStyle.ink.durationMs(direction: .formattedToRaw), 650)
        XCTAssertLessThanOrEqual(NoteFormatTransitionStyle.siriWave.durationMs(), 1000)
        XCTAssertLessThanOrEqual(NoteFormatTransitionStyle.blueprint.durationMs(), 1000)
        for style in NoteFormatTransitionStyle.allCases {
            XCTAssertLessThanOrEqual(style.reducedMotionMs, 160)
            XCTAssertEqual(style.firstFrameSkipMs, 250)
        }
        XCTAssertFalse(NoteMotionMath.shouldSkipFirstFrame(elapsedMs: 249.9))
        XCTAssertTrue(NoteMotionMath.shouldSkipFirstFrame(elapsedMs: 250.0))
        XCTAssertTrue(NoteMotionMath.shouldSkipFirstFrame(elapsedMs: .nan))
        XCTAssertLessThanOrEqual(NoteMotionSpec.inkStroke, 0.4)
        XCTAssertLessThanOrEqual(NoteMotionSpec.inkHeadingReach, 1.5)
        XCTAssertLessThanOrEqual(NoteMotionSpec.inkBodyReach, 1.5)
        XCTAssertLessThanOrEqual(NoteMotionSpec.inkBend, 2.0)
    }

    func testPressSessionCancelDoesNotLearn() {
        var cal = NoteMotionPressCalibration()
        let initial = cal
        var session = NoteMotionPressSession()
        session.begin(atMs: 100, radiusPt: 24, force: 0.3)
        XCTAssertEqual(session.progress(atMs: 100), 0, accuracy: tol)
        XCTAssertEqual(session.progress(atMs: 170), 0.5, accuracy: tol)
        XCTAssertEqual(session.progress(atMs: 240), 1.0, accuracy: tol)
        session.cancel()
        XCTAssertNil(session.startedAtMs)
        XCTAssertEqual(cal, initial)

        session.begin(atMs: 500, radiusPt: 28, force: 0.5)
        let pressure = session.release(atMs: 620, calibration: &cal)
        XCTAssertGreaterThan(pressure, 0)
        XCTAssertLessThanOrEqual(pressure, 1)
        XCTAssertEqual(cal.lengthCount, 1)
        XCTAssertEqual(cal.radiusCount, 1)
    }

    func testOriginResolution() {
        let stage = NoteMotionPoint(x: 40, y: 120)
        let vp = NoteMotionOrigin(x: 100, y: 200, width: 40, height: 20, coordinateSpace: .viewport)
        XCTAssertEqual(vp.resolve(stageOrigin: stage), NoteMotionPoint(x: 80, y: 90))
        let st = NoteMotionOrigin(x: 100, y: 200, width: 40, height: 20, coordinateSpace: .stage)
        XCTAssertEqual(st.resolve(stageOrigin: stage), NoteMotionPoint(x: 120, y: 210))
    }

    func testCrossPlatformVectorsMatchWithinTolerance() throws {
        let url = repoRoot().appendingPathComponent("test/fixtures/motion-vectors.json")
        let data = try Data(contentsOf: url)
        let vf = try JSONDecoder().decode(VectorFile.self, from: data)
        XCTAssertGreaterThanOrEqual(vf.seedCount, 200)

        for sv in vf.seedVectors {
            let off = NoteMotionNoise.seedOffset(sv.seed)
            XCTAssertEqual(off.x, sv.ox)
            XCTAssertEqual(off.y, sv.oy)
            let mat = NoteMotionInk.material(seed: sv.seed)
            XCTAssertEqual(mat.particleLimit, NoteMotionSpec.inkParticleLimit)
            XCTAssertLessThanOrEqual(mat.particleLimit, 24)
            XCTAssertLessThanOrEqual(mat.headingReach, 1.5)
            XCTAssertLessThanOrEqual(mat.bodyReach, 1.5)
            XCTAssertLessThanOrEqual(mat.bend, 2.0)
            for s in sv.samples {
                let g = NoteMotionNoise.grain(x: s.px, y: s.py, offsetX: Double(off.x), offsetY: Double(off.y))
                let n = NoteMotionNoise.noise(x: s.px, y: s.py, offsetX: Double(off.x), offsetY: Double(off.y))
                XCTAssertEqual(g, s.grain, accuracy: tol, "grain seed=\(sv.seed) pct=\(s.pct)")
                XCTAssertEqual(n, s.noise, accuracy: tol, "noise seed=\(sv.seed) pct=\(s.pct)")
            }
        }

        for v in vf.inkTiming {
            let got = NoteMotionInk.lineTiming(distance: v.distance, width: v.width, isHeading: v.heading, isRTL: v.rtl)
            XCTAssertEqual(got.startMs, v.startMs, accuracy: tol)
            XCTAssertEqual(got.spanMs, v.spanMs, accuracy: tol)
            XCTAssertEqual(got.leadMs, v.leadMs, accuracy: tol)
        }

        for v in vf.inkPressure {
            XCTAssertEqual(NoteMotionInk.pressureGain(v.pressure), v.gain, accuracy: tol)
        }

        for v in vf.inkGlide {
            XCTAssertEqual(NoteMotionInk.glideProgress(elapsedMs: v.elapsedMs), v.progress, accuracy: tol)
        }

        for v in vf.siriWave {
            let got = NoteMotionSiriWave.unitFrame(waveS: v.waveS, at: v.t, speed: v.speed, gain: v.gain, crestWidth: v.crestWidth)
            XCTAssertEqual(got.front, v.front, accuracy: tol)
            XCTAssertEqual(got.gate, v.gate, accuracy: tol)
            XCTAssertEqual(got.lens, v.lens, accuracy: tol)
            XCTAssertEqual(got.crest, v.crest, accuracy: tol)
            XCTAssertEqual(got.done, v.done, accuracy: tol)
            XCTAssertEqual(got.cool, v.cool, accuracy: tol)
            XCTAssertEqual(got.morph, v.morph, accuracy: tol)
            XCTAssertEqual(got.dissolve, v.dissolve, accuracy: tol)
            XCTAssertEqual(got.emerge, v.emerge, accuracy: tol)
            XCTAssertEqual(got.pushPx, v.pushPx, accuracy: tol)
            XCTAssertEqual(got.blurPx, v.blurPx, accuracy: tol)
            XCTAssertEqual(got.wake, v.wake, accuracy: tol)
            XCTAssertEqual(got.glow, v.glow, accuracy: tol)
            XCTAssertEqual(got.fringe, v.fringe, accuracy: tol)
        }

        for v in vf.spectrum {
            let theme: NoteMotionTheme = v.theme == "dark" ? .dark : .light
            let got = NoteMotionSiriWave.spectrum(theme: theme, phase: v.phase)
            XCTAssertEqual(got.r, v.r, accuracy: tol)
            XCTAssertEqual(got.g, v.g, accuracy: tol)
            XCTAssertEqual(got.b, v.b, accuracy: tol)
        }

        for v in vf.blueprint {
            let got = NoteMotionBlueprint.lineState(at: v.t, normY: v.normY, isPromotedHeading: v.isPromotedHeading)
            XCTAssertEqual(got.sourceOpacity, v.sourceOpacity, accuracy: tol)
            XCTAssertEqual(got.reveal, v.reveal, accuracy: tol)
            XCTAssertEqual(got.revealOpacity, v.revealOpacity, accuracy: tol)
            XCTAssertEqual(got.wireOpacity, v.wireOpacity, accuracy: tol)
            XCTAssertEqual(got.outlineOpacity, v.outlineOpacity, accuracy: tol)
            XCTAssertEqual(got.tint, v.tint, accuracy: tol)
        }

        var cal = NoteMotionPressCalibration()
        for (i, v) in vf.press.enumerated() {
            let combined = cal.combine(lengthSec: v.lengthSec, radiusPt: v.radiusPt, force: v.force)
            XCTAssertEqual(combined, v.combined, accuracy: tol, "press[\(i)] combined")
            cal = cal.updating(lengthSec: v.lengthSec, radiusPt: v.radiusPt)
            XCTAssertEqual(cal.lengthMean, v.lengthMean, accuracy: tol, "press[\(i)] lengthMean")
            XCTAssertEqual(cal.lengthSpread, v.lengthSpread, accuracy: tol, "press[\(i)] lengthSpread")
            XCTAssertEqual(cal.lengthCount, v.lengthCount)
            XCTAssertEqual(cal.radiusMean, v.radiusMean, accuracy: tol, "press[\(i)] radiusMean")
            XCTAssertEqual(cal.radiusSpread, v.radiusSpread, accuracy: tol, "press[\(i)] radiusSpread")
            XCTAssertEqual(cal.radiusCount, v.radiusCount)
        }

        for v in vf.pressRise {
            XCTAssertEqual(NoteMotionPressCalibration.pressProgress(elapsedMs: v.elapsedMs), v.progress, accuracy: tol)
        }
    }

    /// Invoked by `scripts/motion-picture-parity.mjs` with `MOTION_PICTURE_DIR=<dir>` to render
    /// identical RGBA inputs through `NoteMotionShaderReference` across 12 times × light/dark × 2x/3x.
    func testPictureParityIfConfigured() throws {
        guard let dirPath = ProcessInfo.processInfo.environment["MOTION_PICTURE_DIR"], !dirPath.isEmpty else {
            return
        }
        struct Job: Decodable {
            let id: String
            let style: String
            let width: Int
            let height: Int
            let scale: Double
            let theme: String
            let beforeFile: String
            let afterFile: String
            let outFile: String
            let timeMs: Double?
            let t: Double?
            let seed: UInt32?
            let inkRGB: [Double]?
            let gain: Double?
            let inkLines: [NoteMotionShaderReference.InkLineBand]?
            let originX: Double?
            let originY: Double?
            let eMin: Double?
            let eRange: Double?
            let crestWidth: Double?
            let speed: Double?
            let bpLines: [NoteMotionShaderReference.BlueprintLineBand]?
        }
        struct Manifest: Decodable { let jobs: [Job] }

        let dir = URL(fileURLWithPath: dirPath)
        let manifest = try JSONDecoder().decode(Manifest.self, from: Data(contentsOf: dir.appendingPathComponent("manifest.json")))
        var cache: [String: NoteMotionShaderReference.ImageBuffer] = [:]
        func load(_ file: String, w: Int, h: Int) throws -> NoteMotionShaderReference.ImageBuffer {
            if let hit = cache[file] { return hit }
            let raw = try Data(contentsOf: dir.appendingPathComponent(file))
            let buf = NoteMotionShaderReference.ImageBuffer(width: w, height: h, data: [UInt8](raw))
            cache[file] = buf
            return buf
        }

        for job in manifest.jobs {
            let before = try load(job.beforeFile, w: job.width, h: job.height)
            let after = try load(job.afterFile, w: job.width, h: job.height)
            let theme: NoteMotionTheme = job.theme == "dark" ? .dark : .light
            let rendered: NoteMotionShaderReference.ImageBuffer
            switch job.style {
            case "ink":
                let c = job.inkRGB ?? [0, 0, 0]
                rendered = NoteMotionShaderReference.renderInk(
                    before: before, after: after, frameX: 0, frameY: 0, scale: job.scale,
                    timeMs: job.timeMs ?? 0, seed: job.seed ?? 1234, theme: theme,
                    inkRGB: NoteMotionSpec.RGB(c[0], c[1], c[2]),
                    gain: job.gain ?? 1.0, lines: job.inkLines ?? []
                )
            case "siri-wave":
                rendered = NoteMotionShaderReference.renderSiriWave(
                    before: before, after: after, scale: job.scale, t: job.t ?? 0, theme: theme,
                    originX: job.originX ?? 0, originY: job.originY ?? 0,
                    eMin: job.eMin ?? 0, eRange: job.eRange ?? 1,
                    crestWidth: job.crestWidth ?? NoteMotionSpec.siriWaveCrestWidth,
                    gain: job.gain ?? 1.0, speed: job.speed ?? 1.0
                )
            case "blueprint":
                rendered = NoteMotionShaderReference.renderBlueprint(
                    before: before, after: after, scale: job.scale, t: job.t ?? 0, theme: theme,
                    lines: job.bpLines ?? []
                )
            default:
                XCTFail("Unknown style \(job.style)")
                return
            }
            try Data(rendered.data).write(to: dir.appendingPathComponent(job.outFile))
        }
    }
}
