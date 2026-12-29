#if canImport(UIKit)
import SwiftUI

/// Compact rows scale the phone art, not the desktop art.
public enum NoteFolderSize: Sendable {
    case desktop, phone, compact
    var geometry: NoteFolderGeometry { self == .desktop ? .desktop : .phone }
    var width: CGFloat { self == .compact ? 88 : geometry.width }
}

private struct FolderSizeKey: EnvironmentKey { static let defaultValue = NoteFolderSize.desktop }
private extension EnvironmentValues {
    var folderSize: NoteFolderSize {
        get { self[FolderSizeKey.self] }
        set { self[FolderSizeKey.self] = newValue }
    }
}

/// Wrap on wide surfaces; scroll one accessible row in narrower containers.
public struct NoteFolderRow<Content: View>: View {
    private let content: Content
    @State private var wide = false
    @ScaledMetric(relativeTo: .caption) private var track: CGFloat = 100

    public init(@ViewBuilder content: () -> Content) { self.content = content() }

    public var body: some View {
        Group {
            if wide {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 144, maximum: 144), spacing: 28, alignment: .topLeading)],
                          alignment: .leading, spacing: 28) {
                    content
                }
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(alignment: .top, spacing: max(4, track - 88 + 4)) { content }
                }
                .scrollClipDisabled()
            }
        }
        .environment(\.folderSize, wide ? .desktop : .compact)
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: Bool.self) { $0.size.width >= 768 } action: { wide = $0 }
    }
}

/// A labeled folder. Put the view inside a button for navigation; its artwork is decorative.
public struct NoteFolderView: View {
    private let name: String
    private let count: Int
    private let state: NoteFolderState
    private let size: NoteFolderSize?
    private let reservesMenuSpace: Bool
    private var heldOpen = false
    private var incoming: FolderFlight?
    @State private var hovering = false
    @Environment(\.folderSize) private var rowSize
    @Environment(\.notesStrings) private var strings
    @Environment(\.notesTheme) private var theme
    @Environment(\.isFocused) private var focused
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(name: String, count: Int = 0, state: NoteFolderState = .closed,
                size: NoteFolderSize? = nil, reservesMenuSpace: Bool = false) {
        self.name = name
        self.count = max(0, count)
        self.state = state
        self.size = size
        self.reservesMenuSpace = reservesMenuSpace
    }

    init(_ folder: NoteFolder, drop: FolderDrop) {
        self.init(name: folder.name, count: folder.noteCount, state: drop.pose(for: folder.id))
        heldOpen = drop.holdsOpen(folder.id)
        incoming = drop.incoming(for: folder.id)
    }

    public var body: some View {
        let format = size ?? rowSize
        VStack(alignment: .leading, spacing: 8) {
            FolderArtwork(size: format, count: count, state: state, heldOpen: heldOpen, incoming: incoming)
                .accessibilityHidden(true)
                .allowsHitTesting(false)
            FolderCaption(name: name, active: hovering || focused, pinned: reservesMenuSpace,
                          fullTitle: reduceMotion || typeSize.isAccessibilitySize)
                .font(format == .compact ? .caption : .subheadline)
                .fontWeight(.medium)
                .foregroundStyle(theme.primaryText)
                .padding(.horizontal, 2)
        }
        .frame(width: format.width, alignment: .leading)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: name))
        .accessibilityValue(count == 1 ? strings.oneNote : strings.count(strings.noteCount, count))
    }
}

private struct FolderCaption: View {
    let name: String
    let active: Bool
    let pinned: Bool
    let fullTitle: Bool
    @Environment(\.layoutDirection) private var direction
    @ScaledMetric private var menuWidth: CGFloat = 40
    @State private var labelWidth: CGFloat = 0
    @State private var available: CGFloat = 0
    @State private var width: CGFloat = 0

    var body: some View {
        let reserve = FolderCaptionMetrics.reserve(width: width, menu: pinned ? menuWidth : 0)
        Group {
            if fullTitle {
                Text(verbatim: name).fixedSize(horizontal: false, vertical: true)
            } else {
                let overflow = max(0, labelWidth - available)
                let glide = FolderCaptionMetrics.duration(overflow: overflow)
                let shift = direction == .rightToLeft ? overflow : -overflow
                Text(verbatim: name)
                    .lineLimit(1).fixedSize(horizontal: true, vertical: false)
                    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { labelWidth = $0 }
                    .offset(x: active ? shift : 0)
                    .animation(active ? .timingCurve(0.45, 0, 0.55, 1, duration: glide).delay(0.3)
                                      : .timingCurve(0.22, 1, 0.36, 1, duration: 0.25), value: active)
                    .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { available = $0 }
                    .clipped()
                    .mask {
                        HStack(spacing: 0) {
                            Color.black
                            if overflow > 0 {
                                LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
                                    .frame(width: min(12, available / 2))
                                    .opacity(active ? 0 : 1)
                                    .background(Color.black.opacity(active ? 1 : 0))
                                    .animation(active ? .easeOut(duration: 0.15).delay(glide + 0.15) : .easeIn(duration: 0.25), value: active)
                            }
                        }
                    }
            }
        }
        .padding(.trailing, reserve)
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }
}
#endif
