#if canImport(UIKit)
import SwiftUI

/// A note preview. Wrap it in a button or add a drag source to supply interactions.
public struct NoteCardView: View {
    private let title: String
    private let excerpt: String
    private let date: Date
    private let thumbnail: Image?
    private let icon: NoteIcon?
    private let favorite: Bool
    private let failed: Bool
    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 22
    @ScaledMetric(relativeTo: .subheadline) private var excerptSize: CGFloat = 15
    @ScaledMetric(relativeTo: .footnote) private var dateSize: CGFloat = 14
    @Environment(\.notesStrings) private var strings
    @Environment(\.notesTheme) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast

    public init(title: String = "", excerpt: String = "", date: Date, thumbnail: Image? = nil,
                icon: NoteIcon? = nil, favorite: Bool = false, failed: Bool = false) {
        self.title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        self.excerpt = excerpt.trimmingCharacters(in: .whitespacesAndNewlines)
        self.date = date
        self.thumbnail = thumbnail
        self.icon = icon
        self.favorite = favorite
        self.failed = failed
    }

    public init(item: NoteItem, thumbnail: Image? = nil, failed: Bool = false) {
        self.init(title: item.title, excerpt: item.excerpt, date: item.modifiedAt, thumbnail: thumbnail,
                  icon: item.icon, favorite: item.isFavorite, failed: failed)
    }

    public var body: some View {
        let shape = PaperSquircle(radius: theme.cardRadius)
        let paper = PaperMaterial(theme: theme, scheme: scheme, contrast: contrast)
        VStack(alignment: .leading, spacing: 8) {
            if icon != nil || favorite {
                HStack {
                    if let icon { NoteIconView(icon: icon, size: 20) }
                    if favorite {
                        Image(systemName: "star.fill").font(.caption).foregroundStyle(theme.accent)
                            .accessibilityLabel(strings.favorite)
                    }
                    Spacer(minLength: 44) // Keep the More button clear.
                }
                .frame(minHeight: 22)
            }
            if let thumbnail {
                Color.clear.frame(height: 88)
                    .overlay { thumbnail.resizable().scaledToFill() }
                    .clipShape(PaperSquircle(radius: max(0, theme.cardRadius - 6)))
                    .accessibilityHidden(true)
            }
            Text(verbatim: title.isEmpty ? strings.untitled : title)
                .font(.system(size: titleSize, weight: .semibold))
                .foregroundStyle(theme.primaryText)
                .lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
            if !excerpt.isEmpty {
                Text(verbatim: excerpt).font(.system(size: excerptSize)).foregroundStyle(theme.secondaryText).lineLimit(4)
            }
            Spacer(minLength: 0)
            Text(date, style: .date).font(.system(size: dateSize)).foregroundStyle(theme.secondaryText)
            if failed { Label(strings.failedItem, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(theme.destructive) }
        }
        .multilineTextAlignment(.leading)
        .padding(14)
        .frame(maxWidth: .infinity, minHeight: 208, alignment: .topLeading)
        .background {
            ZStack {
                PaperElevation(shape: shape, material: paper)
                shape.fill(theme.card == NotesTheme().card ? paper.fill : theme.card)
                if !paper.castsShadows { shape.strokeBorder(paper.edge, lineWidth: 1) }
                else if paper.dark {
                    shape.fill(paper.edge).mask {
                        ZStack { Color.white; shape.offset(y: 1).blendMode(.destinationOut) }.compositingGroup()
                    }
                }
            }
        }
        .contentShape(shape)
        .accessibilityElement(children: .combine)
    }
}
#endif
