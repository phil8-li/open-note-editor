#if canImport(UIKit) && canImport(Metal)
import Metal
import NotesCore
import SwiftUI
import UIKit
import XCTest
@testable import NotesUI

@MainActor final class FormatTransitionTests: XCTestCase {
    private func editor() -> (UIWindow, UITextView, NoteTextFormatTransitionController) {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 700))
        let host = UIViewController()
        window.rootViewController = host
        let view = UITextView(usingTextLayoutManager: true)
        view.frame = window.bounds
        view.text = "Garden notes  花园手记\nCollect mint and thyme.\nCafé"
        view.font = .systemFont(ofSize: 16)
        host.view.addSubview(view)
        window.makeKeyAndVisible()
        view.layoutIfNeeded()
        let control = NoteTextFormatTransitionController(textView: view)
        control.reduceMotion = { false }
        return (window, view, control)
    }

    func testDefaultStyleAndFallbackNeverDelayTheEdit() {
        let (window, view, control) = editor()
        defer { window.isHidden = true }
        XCTAssertEqual(EnvironmentValues().noteFormatTransitionStyle, .siriWave)
        XCTAssertEqual(control.style, .siriWave)
        control.deviceProvider = { nil }
        view.selectedRange = NSRange(location: 2, length: 1)
        let offset = view.contentOffset
        var completions = 0
        control.perform(changes: { view.text = "Garden notes\nA new line." }, completion: { completions += 1 })
        XCTAssertEqual(view.text, "Garden notes\nA new line.")
        XCTAssertEqual(view.selectedRange, NSRange(location: 2, length: 1))
        XCTAssertEqual(view.contentOffset, offset)
        XCTAssertEqual(completions, 1)
        XCTAssertNil(view.layer.mask)
    }

    func testReducedMotionIsOnlyACrossfadeAndEditingInterruptsSynchronously() {
        let (window, view, control) = editor()
        defer { window.isHidden = true }
        control.reduceMotion = { true }
        control.deviceProvider = { XCTFail("Reduced motion must not acquire a GPU"); return nil }
        for style in NoteFormatTransitionStyle.allCases {
            control.style = style
            control.perform(changes: { view.font = .boldSystemFont(ofSize: 19) })
            XCTAssertTrue(control.isRunning)
            XCTAssertTrue(view.isEditable)
            view.textStorage.append(NSAttributedString(string: "!"))
            XCTAssertTrue(view.text.hasSuffix("!"))
            XCTAssertFalse(control.isRunning)
            XCTAssertNil(view.layer.mask)
        }
    }

    func testBackgroundAndResizeRestoreTheView() async throws {
        let (window, view, control) = editor()
        defer { window.isHidden = true }
        control.reduceMotion = { true }
        control.perform(changes: { view.font = .boldSystemFont(ofSize: 18) })
        XCTAssertTrue(control.isRunning)
        NotificationCenter.default.post(name: UIApplication.willResignActiveNotification, object: nil)
        XCTAssertFalse(control.isRunning)
        control.perform(changes: { view.font = .systemFont(ofSize: 16) })
        view.bounds.size.width -= 24
        try await Task.sleep(for: .milliseconds(55))
        XCTAssertFalse(control.isRunning)
        XCTAssertNil(view.layer.mask)
    }

    func testActiveTransitionCancelsOnScroll() {
        let (window, view, control) = editor()
        defer { window.isHidden = true }
        view.text = (0..<60).map { "Line \($0): Garden notes with mint and thyme." }.joined(separator: "\n")
        view.layoutIfNeeded()
        control.reduceMotion = { true }
        control.perform(changes: { view.font = .boldSystemFont(ofSize: 18) })
        XCTAssertTrue(control.isRunning)
        view.setContentOffset(CGPoint(x: 0, y: 48), animated: false)
        XCTAssertFalse(control.isRunning)
        XCTAssertNil(view.layer.mask)
    }

    func testSceneDeactivationCancelsImmediately() {
        let (window, view, control) = editor()
        defer { window.isHidden = true }
        control.reduceMotion = { true }
        for name in [UIScene.willDeactivateNotification, UIScene.didEnterBackgroundNotification, UIScene.willConnectNotification] {
            control.perform(changes: { view.font = .boldSystemFont(ofSize: 18) })
            XCTAssertTrue(control.isRunning)
            NotificationCenter.default.post(name: name, object: nil)
            XCTAssertFalse(control.isRunning)
            XCTAssertNil(view.layer.mask)
        }
    }

    func testScrolledDocumentRestoresSelectionAndOffsetWithoutCancelling() {
        let (window, view, control) = editor()
        defer { window.isHidden = true }
        let longText = (0..<80).map { "Paragraph \($0): Fresh basil, rosemary, and parsley." }.joined(separator: "\n")
        view.text = longText
        view.layoutIfNeeded()
        let savedOffset = CGPoint(x: 0, y: 180)
        let savedSelection = NSRange(location: 4, length: 5)
        view.setContentOffset(savedOffset, animated: false)
        view.selectedRange = savedSelection
        view.setContentOffset(savedOffset, animated: false)
        view.layoutIfNeeded()
        control.reduceMotion = { true }
        control.perform(changes: {
            view.text = longText.replacingOccurrences(of: "Paragraph 0", with: "Heading 0")
        })
        XCTAssertTrue(control.isRunning)
        XCTAssertEqual(view.selectedRange, savedSelection)
        XCTAssertEqual(view.contentOffset.y, savedOffset.y, accuracy: 1)
        control.cancel()
        XCTAssertFalse(control.isRunning)
        XCTAssertNil(view.layer.mask)
    }

    func testFiftyRapidRunsLeaveNoResidualState() {
        let (window, view, control) = editor()
        defer { window.isHidden = true }
        control.reduceMotion = { true }
        let baseSubviews = view.superview?.subviews.count ?? 0
        let baseSublayers = view.layer.sublayers?.count ?? 0
        let styles = NoteFormatTransitionStyle.allCases
        var completions = 0
        for run in 0..<50 {
            control.style = styles[run % styles.count]
            let size: CGFloat = run.isMultiple(of: 2) ? 18 : 16
            control.perform(changes: { view.font = .systemFont(ofSize: size) }, completion: { completions += 1 })
            if run.isMultiple(of: 3) { control.cancel() }
        }
        control.cancel()
        XCTAssertEqual(completions, 50)
        XCTAssertFalse(control.isRunning)
        XCTAssertNil(view.layer.mask)
        XCTAssertEqual(view.superview?.subviews.count ?? 0, baseSubviews)
        XCTAssertEqual(view.layer.sublayers?.count ?? 0, baseSublayers)
    }
}

/// Mirrors the synthetic stroke fixture from the web parity command. No system fonts or snapshots.
final class MotionMetalPictureTests: XCTestCase {
    private typealias Reference = NoteMotionShaderReference

    private func fixture(scale: Int, dark: Bool, formatted: Bool) throws -> (MotionCapture, Reference.ImageBuffer) {
        let g = try XCTUnwrap(NoteMotionGeometry(width: 128, height: 68, screenScale: Double(scale), margin: 0))
        let width = g.pixelWidth, height = g.pixelHeight
        var rgba = [UInt8](repeating: 0, count: width * height * 4)
        let rgb = dark ? [250.0, 250, 250] : [12.0, 16, 20]
        let s = Double(scale)
        func stroke(_ x: Double, _ y: Double, _ x2: Double, _ y2: Double, _ radius: Double) {
            let pad = radius+1, dx = x2-x, dy = y2-y
            let x0 = max(0, Int(floor((min(x,x2)-pad)*s))), x1 = min(width-1, Int(ceil((max(x,x2)+pad)*s)))
            let y0 = max(0, Int(floor((min(y,y2)-pad)*s))), y1 = min(height-1, Int(ceil((max(y,y2)+pad)*s)))
            for iy in y0...y1 {
                for ix in x0...x1 {
                    let u = (Double(ix)+0.5)/s-x, v = (Double(iy)+0.5)/s-y
                    let t = NoteMotionMath.clamp01((u*dx + v*dy)/(dx*dx + dy*dy))
                    let a = 1 - NoteMotionMath.smoothstep(radius-0.55, radius+0.55, hypot(u-dx*t,v-dy*t))
                    if a <= 0.002 { continue }
                    let i = (iy*width+ix)*4
                    let next = max(Double(rgba[i+3])/255, a)
                    for j in 0..<3 { rgba[i+j] = UInt8((rgb[j]*next).rounded()) }
                    rgba[i+3] = UInt8((255*next).rounded())
                }
            }
        }
        func word(_ x: Double, _ y: Double, _ count: Int, _ h: Double, _ w: Double) {
            for i in 0..<count {
                let left = x + Double(i)*h*0.62, right = left + h*0.44
                switch (i * 7 + Int(x)) % 4 {
                case 0:
                    stroke(left,y,left,y+h,w); stroke(right,y,right,y+h,w); stroke(left,y+h/2,right,y+h/2,w)
                case 1:
                    stroke(left,y,right,y,w); stroke(left,y+h,right,y+h,w)
                    stroke(left,y,left,y+h,w); stroke(right,y,right,y+h,w)
                case 2:
                    stroke(left,y+h,left+h*0.22,y,w); stroke(left+h*0.22,y,right,y+h,w)
                default:
                    stroke(left,y,right,y+h,w); stroke(right,y,left,y+h,w)
                }
            }
        }
        word(8, formatted ? 8 : 10, 9, formatted ? 14 : 10, formatted ? 1.15 : 0.72)
        word(8,30,12,9.5,0.72)
        if formatted { stroke(12,51,12.01,51,2) }
        word(formatted ? 20 : 8,46,10,9.5,0.72)
        let capture = MotionCapture(geometry: g, bytes: Data(rgba), stride: width*4, lines: [], origin: .zero, scale: s)
        return (capture, Reference.ImageBuffer(width: width, height: height, data: rgba))
    }

    func testWaveAgainstReference() throws { try compare(.siriWave) }
    func testInkAgainstReference() throws { try compare(.ink) }
    func testBlueprintAgainstReference() throws { try compare(.blueprint) }

    private func blueprintFixture() -> [Reference.BlueprintLineBand] {
        [
            Reference.BlueprintLineBand(x: 8, y: 8, w: 80, h: 14, normY: 0.15, isPromotedHeading: true),
            Reference.BlueprintLineBand(x: 8, y: 30, w: 76, h: 10, normY: 0.5, isPromotedHeading: false),
            Reference.BlueprintLineBand(x: 20, y: 46, w: 64, h: 10, normY: 0.85, isPromotedHeading: false),
        ]
    }

    private func inkFixture() -> [Reference.InkLineBand] {
        let rows: [(Double, Double, Double, Double, Double, Double, Double, Double)] = [
            (0,26,8,8,80,14,0,1), (26,16,8,30,76,10,0.45,NoteMotionSpec.inkParagraph),
            (42,26,20,46,64,10,0.9,NoteMotionSpec.inkList)
        ]
        return rows.map { (top, height, x, y, w, h, distance, amount) in
            let timing = NoteMotionInk.lineTiming(distance: distance, width: w, isHeading: amount == 1, isRTL: false)
            return Reference.InkLineBand(bandX: 0, bandY: top, bandW: 128, bandH: height, destX: x, destY: y, destW: w, destH: h,
                                         startMs: timing.startMs, spanMs: timing.spanMs, amount: amount, leadMs: timing.leadMs,
                                         bulletX: x == 20 ? 12 : 0, bulletY: x == 20 ? 51 : 0, hasBullet: x == 20,
                                         holdMs: x == 8 && y == 30 ? NoteMotionSpec.inkHoldSameMs : NoteMotionSpec.inkHoldChangedMs)
        }
    }

    private func compare(_ style: NoteFormatTransitionStyle) throws {
        guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("A Metal-capable simulator or device is required") }
        for scale in [2, 3] {
            for dark in [false, true] {
                let (source, before) = try fixture(scale: scale, dark: dark, formatted: false)
                let (target, after) = try fixture(scale: scale, dark: dark, formatted: true)
                let theme: NoteMotionTheme = dark ? .dark : .light
                let color = dark ? NoteMotionSpec.RGB(bytes: 250, 250, 250) : NoteMotionSpec.RGB(bytes: 12, 16, 20)
                var scene = MotionScene(style: style, viewport: SIMD4(128,68,Float(scale),dark ? 1 : 0),
                                        field: SIMD4(64,-10,12,64), ink: SIMD4(Float(color.r), Float(color.g), Float(color.b), 0.1),
                                        gain: 1, seed: 1234)
                let ink = inkFixture()
                let blueprint = blueprintFixture()
                if style == .ink {
                    scene.lines = ink.map { row in
                        let center = Float(row.bandY + row.bandH / 2)
                        return MotionStrip(band: SIMD4(center,center,center,Float(row.bandH / 2)),
                                           bounds: SIMD4(Float(row.destX),Float(row.destY)-center,Float(row.destW),Float(row.destH)),
                                           timing: SIMD4(Float(row.startMs),Float(row.spanMs),Float(row.amount),Float(row.leadMs)),
                                           marker: SIMD4(Float(row.bulletX),Float(row.bulletY)-center,row.hasBullet ? 1 : 0,Float(row.holdMs)))
                    }
                } else if style == .blueprint {
                    scene.lines = blueprint.map { row in
                        let box = SIMD4(Float(row.x), Float(row.y), Float(row.w), Float(row.h))
                        return MotionStrip(band: box, bounds: box,
                                           timing: SIMD4(Float(row.normY), row.isPromotedHeading ? 1 : 0, 0, 0))
                    }
                }
                let program = try XCTUnwrap(MotionMetalProgram(device: device, scene: scene, source: source, target: target, format: .rgba8Unorm))
                let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: after.width,
                                                                  height: after.height, mipmapped: false)
                desc.storageMode = .shared
                desc.usage = .renderTarget
                let result = try XCTUnwrap(device.makeTexture(descriptor: desc))
                for percent in [0,4,8,16,25,33,42,50,62,75,88,100] {
                    let t = Double(percent)/100
                    let command = try XCTUnwrap(program.draw(progress: t, into: result))
                    command.commit()
                    let expected: Reference.ImageBuffer
                    switch style {
                    case .ink:
                        expected = Reference.renderInk(before: before, after: after, frameX: 0, frameY: 0, scale: Double(scale),
                                                       timeMs: t * NoteMotionSpec.inkDurationMs, seed: 1234, theme: theme,
                                                       inkRGB: color, gain: 1, lines: ink)
                    case .blueprint:
                        expected = Reference.renderBlueprint(before: before, after: after, scale: Double(scale),
                                                             t: t, theme: theme, lines: blueprint)
                    case .siriWave:
                        expected = Reference.renderSiriWave(before: before, after: after, scale: Double(scale), t: t, theme: theme,
                                                            originX: 64, originY: -10, eMin: 12, eRange: 64, crestWidth: 0.1, gain: 1, speed: 1)
                    }
                    command.waitUntilCompleted() // Offscreen test only. Playback never waits for a GPU fence.
                    XCTAssertEqual(command.status, .completed)
                    var bytes = [UInt8](repeating: 0, count: after.data.count)
                    bytes.withUnsafeMutableBytes { buffer in
                        if let base = buffer.baseAddress {
                            result.getBytes(base, bytesPerRow: after.width*4,
                                            from: MTLRegionMake2D(0, 0, after.width, after.height), mipmapLevel: 0)
                        }
                    }
                    let largest = zip(bytes, expected.data).reduce(0) { max($0, abs(Int($1.0)-Int($1.1))) }
                    XCTAssertLessThanOrEqual(largest, 2, "\(style) at \(percent)%, \(theme), \(scale)x")
                }
            }
        }
    }
}
#endif
