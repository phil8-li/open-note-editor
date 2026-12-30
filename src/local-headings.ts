import type { NoteFormatPlan, NoteFormatSource } from "./auto-format.ts"

/** A sparse preview. Pass all eligible sources so an unselected paragraph can
 * provide context. Only the returned IDs are candidates for approval. */
export function localHeadingPlan(
  sources: readonly NoteFormatSource[],
  selected: ReadonlySet<string> | null = null,
): NoteFormatPlan {
  const blocks: NoteFormatPlan["blocks"] = []
  const seen = new Set<string>()
  for (const [index, source] of sources.entries()) {
    if (!source.id || seen.has(source.id)) return { blocks: [] }
    seen.add(source.id)
    if (source.kind !== "paragraph" || (selected && !selected.has(source.id))) continue
    const text = source.text.trim()
    if (!text || text.length > 64 || /[\r\n\v\f\u0085\u2028\u2029]/u.test(text)) continue
    const next = sources[index + 1]
    if (/[:：]$/u.test(text) || (next && text.length <= 32 &&
        next.text.length > 2 * text.length && !/[.!?。！？;；,，]$/u.test(text))) {
      blocks.push({ id: source.id, segments: [{ text: source.text, kind: "heading", level: 2 }] })
    }
  }
  return { blocks }
}
