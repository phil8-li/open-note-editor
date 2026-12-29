// Flap and sheet fan adapted from Rare UI, revision 3737a455939eeafa60dc3b5950803a55eaa69474.
/*
MIT License

Copyright (c) 2026 Swami Malode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

*/
#if canImport(UIKit)
import SwiftUI

/// The control points after the shoulder and each corner are the reflected SVG S controls.
private func folderBack(_ art: NoteFolderGeometry) -> Path {
    var path = Path()
    func curve(_ x1: CGFloat, _ y1: CGFloat, _ x2: CGFloat, _ y2: CGFloat, _ x: CGFloat, _ y: CGFloat) {
        path.addCurve(to: CGPoint(x: x, y: y), control1: CGPoint(x: x1, y: y1), control2: CGPoint(x: x2, y: y2))
    }
    if art == .desktop {
        path.move(to: CGPoint(x: 2.5, y: 91))
        path.addLine(to: CGPoint(x: 2.5, y: 30))
        curve(2.5, 17.02, 2.5, 9.881, 7.1905, 5.1905)
        curve(11.881, 0.5, 19.02, 0.5, 32, 0.5)
        path.addLine(to: CGPoint(x: 56, y: 0.5))
        curve(66.71, 0.5, 69.65, 0.5, 77, 7.5)
        curve(84.35, 14.5, 87.29, 14.5, 98, 14.5)
        path.addLine(to: CGPoint(x: 112, y: 14.5))
        curve(124.98, 14.5, 132.119, 14.5, 136.8095, 19.1905)
        curve(141.5, 23.881, 141.5, 31.02, 141.5, 44)
        path.addLine(to: CGPoint(x: 141.5, y: 91))
    } else {
        path.move(to: CGPoint(x: 2.5, y: 76))
        path.addLine(to: CGPoint(x: 2.5, y: 25))
        curve(2.5, 14.22, 2.5, 8.291, 6.3955, 4.3955)
        curve(10.291, 0.5, 16.22, 0.5, 27, 0.5)
        path.addLine(to: CGPoint(x: 46.666667, y: 0.5))
        curve(55.591667, 0.5, 58.041667, 0.5, 64.166667, 6.5)
        curve(70.291667, 12.5, 72.741667, 12.5, 81.666667, 12.5)
        path.addLine(to: CGPoint(x: 93, y: 12.5))
        curve(103.78, 12.5, 109.709, 12.5, 113.6045, 16.3955)
        curve(117.5, 20.291, 117.5, 26.22, 117.5, 37)
        path.addLine(to: CGPoint(x: 117.5, y: 76))
    }
    path.closeSubpath()
    return path
}

/// Project both the outside contour and its inset in the same coordinate space as the flight.
private struct Pocket: InsettableShape {
    let art: NoteFolderGeometry
    let hinge: CGFloat
    var inset: CGFloat = 0

    func inset(by amount: CGFloat) -> Pocket { Pocket(art: art, hinge: hinge, inset: inset + amount) }

    func path(in rect: CGRect) -> Path {
        let box = CGRect(x: 0, y: art.height - art.pocketHeight, width: art.width, height: art.pocketHeight)
        let points = NoteFolderGeometry.paperPoints(box.insetBy(dx: inset, dy: inset), radius: art.pocketRadius - inset)
        var path = Path()
        path.addLines(points.map { art.project($0, progress: hinge) })
        path.closeSubpath()
        return path
    }
}

private struct Hinge {
    let from: CGFloat
    let raised: Bool
    let start = Date()

    func value(at time: Date) -> CGFloat {
        let spring = raised ? Spring(duration: 0.24, bounce: 0) : Spring(duration: 0.18, bounce: 0.08)
        return spring.value(fromValue: from, toValue: raised ? 1 : 0, initialVelocity: 0,
                            time: max(0, time.timeIntervalSince(start)))
    }
}

struct FolderArtwork: View {
    let size: NoteFolderSize
    let count: Int
    let state: NoteFolderState
    let heldOpen: Bool
    let incoming: FolderFlight?
    @Environment(\.notesTheme) private var theme
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hinge: Hinge?
    @State private var settled: CGFloat?
    @State private var receipt: Date?
    private var raised: Bool { state == .open || heldOpen }
    private var art: NoteFolderGeometry { size.geometry }
    private var scale: CGFloat { size.width / art.width }
    private var stationary: Bool { hinge == nil && incoming == nil && receipt == nil }

    var body: some View {
        let paper = PaperMaterial(theme: theme, scheme: scheme, contrast: contrast)
        GeometryReader { proxy in
            if reduceMotion {
                ZStack {
                    drawing(paper, hinge: 0, open: false, frame: nil, target: .zero).opacity(raised ? 0 : 1)
                    drawing(paper, hinge: 1, open: true, frame: nil, target: .zero).opacity(raised ? 1 : 0)
                }
                .animation(.spring(duration: 0.15, bounce: 0), value: raised)
            } else {
                TimelineView(.animation(paused: stationary)) { tick in
                    let target: CGRect = incoming == nil ? .zero : proxy.frame(in: .global)
                    let progress = hinge?.value(at: tick.date) ?? settled ?? (raised ? 1 : 0)
                    let frame = incoming?.frame(at: tick.date, target: target, geometry: art, hinge: progress)
                    drawing(paper, hinge: progress, open: raised, frame: frame, target: target)
                        .scaleEffect(x: 1, y: compression(at: tick.date), anchor: .bottom)
                        .animation(receipt == nil ? .spring(duration: 0.18, bounce: 0.08) : nil, value: receipt)
                        .onChange(of: tick.date) { _, date in
                            if let hinge, date.timeIntervalSince(hinge.start) > 0.55 {
                                settled = hinge.raised ? 1 : 0
                                self.hinge = nil
                            }
                        }
                }
            }
        }
        .frame(width: size.width, height: art.height * scale)
        .onAppear { settled = raised ? 1 : 0 }
        .onChange(of: raised) { old, new in
            guard !reduceMotion else { return }
            hinge = Hinge(from: hinge?.value(at: Date()) ?? (old ? 1 : 0), raised: new)
        }
        .onChange(of: state) { _, new in receipt = new == .receiving && !reduceMotion ? Date() : nil }
        .onChange(of: reduceMotion) { hinge = nil; receipt = nil; settled = raised ? 1 : 0 }
    }

    private func compression(at date: Date) -> CGFloat {
        guard let receipt else { return 1 }
        let t = min(1, max(0, date.timeIntervalSince(receipt) / 0.25))
        return 1 - 0.025 * sin(.pi * NoteFolderGeometry.flightProgress(t))
    }

    private func drawing(_ paper: PaperMaterial, hinge: CGFloat, open: Bool,
                         frame: NoteFolderGeometry.Flight.Frame?, target: CGRect) -> some View {
        let rim = state == .open ? paper.rim : paper.edge
        let edge: CGFloat = state == .open ? 2 : 1
        let back = folderBack(art)
        let fade: Animation? = state == .receiving ? .timingCurve(0.22, 1, 0.36, 1, duration: 0.15) : nil
        return ZStack {
            back.fill(paper.fill)
            back.fill(paper.foreground.opacity(0.045))
            back.stroke(rim, lineWidth: edge).animation(fade, value: state)
            sheets(paper, open: open)
            if let frame, let incoming {
                let card = NoteCardView(item: incoming.item)
                    .frame(width: incoming.source.width, height: incoming.source.height)
                    .scaleEffect(frame.rect.width / incoming.source.width / scale)
                    .rotationEffect(.degrees(frame.degrees))
                    .position(x: (frame.rect.midX - target.minX) / scale, y: (frame.rect.midY - target.minY) / scale)
                if frame.docked { card.clipShape(documentClip) }
                else { card.zIndex(1) }
            }
            pocket(paper, hinge: hinge, rim: rim, edge: edge, fade: fade)
        }
        .frame(width: art.width, height: art.height)
        .scaleEffect(scale)
        .frame(width: size.width, height: art.height * scale)
    }

    private var documentClip: Path {
        Path(CGRect(x: -art.width, y: -art.height, width: art.width * 3, height: art.height * 1.92))
    }

    private func sheets(_ paper: PaperMaterial, open: Bool) -> some View {
        let poses = art.sheets(count: count, progress: open ? 1 : 0)
        let sheet = PaperSquircle(radius: art.sheetRadius)
        let rect = CGRect(x: 0, y: 0, width: art.sheetWidth, height: art.sheetHeight)
        let outline = Path { path in
            path.addPath(sheet.path(in: rect))
            path.addPath(sheet.inset(by: 1).path(in: rect))
        }
        return ZStack {
            ForEach(poses.indices, id: \.self) { index in
                let pose = poses[index]
                let lift = Animation.spring(duration: 0.24, bounce: 0.20).delay(0.02 * Double(index + 1))
                let close = Animation.spring(duration: 0.18, bounce: 0.08)
                ZStack {
                    sheet.fill(paper.fill)
                    outline.fill(paper.edge, style: FillStyle(eoFill: true))
                    if paper.castsShadows {
                        Path { $0.addRects(art.writingLines) }.fill(paper.foreground.opacity(0.08)).opacity(open ? 1 : 0)
                    }
                }
                .frame(width: art.sheetWidth, height: art.sheetHeight)
                .rotationEffect(.degrees(pose.degrees))
                .position(x: pose.x + art.sheetWidth / 2, y: pose.y + art.sheetHeight / 2)
                .animation(reduceMotion ? nil : (open ? lift : close), value: open)
            }
        }
        .frame(width: art.width, height: art.height)
        .clipShape(documentClip)
    }

    private func pocket(_ paper: PaperMaterial, hinge: CGFloat, rim: Color, edge: CGFloat, fade: Animation?) -> some View {
        let shape = Pocket(art: art, hinge: hinge)
        let rect = CGRect(x: 0, y: 0, width: art.width, height: art.height)
        let outer = shape.path(in: rect)
        let outline = Path { path in
            path.addPath(outer)
            path.addPath(shape.inset(by: edge).path(in: rect))
        }
        return ZStack {
            if art == .phone { PaperElevation(shape: shape, material: paper, scale: 0.5) }
            if paper.castsShadows {
                let bounds = outer.boundingRect
                outer.fill(paper.ink.opacity(0.04)).blur(radius: 1.5).offset(y: -1)
                    .clipShape(Path(CGRect(x: bounds.minX, y: 0, width: bounds.width, height: bounds.midY)))
            }
            outer.fill(paper.fill)
            outline.fill(rim, style: FillStyle(eoFill: true)).animation(fade, value: state)
        }
    }
}
#endif
