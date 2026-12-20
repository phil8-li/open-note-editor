import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import type { EditorState } from "@tiptap/pm/state"

export type FormatOpportunityReason =
  | "ordinal-steps"
  | "parallel-list"
  | "dense-paragraph"
  | "section-heading"

export type FormatOpportunity = {
  blockId: string
  blockIds: readonly string[]
  reason: FormatOpportunityReason
  /** Concrete 2-word pill label (portable-content-design). */
  label: string
  /** Specific accessible name for aria-label. */
  ariaLabel: string
  /** Concise tooltip adding unseen context (never repeating visible text). */
  tooltip: string
  priority: number
}

export type SelectionFormatOpportunity = {
  from: number
  to: number
  blockIds: readonly string[]
  isPartialBlock: boolean
  selectedLength: number
  label: string
}

const FORMATABLE_TEXT_KINDS = new Set(["paragraph", "heading", "bulletListItem", "numberedListItem"])
const ALREADY_FORMATTED_KINDS = new Set(["heading", "bulletListItem", "numberedListItem", "checkListItem", "quote"])
const RICH_OR_OPAQUE_KINDS = new Set(["image", "video", "audio", "table", "codeBlock", "file", "divider"])
const TEXT_SIBLING_KINDS = new Set(["paragraph", "bulletListItem", "numberedListItem", "checkListItem", "quote"])

const LIST_INTENT_HEADING_RE =
  /\b(?:findings?|questions?|actions?|items?|follow-?ups?|next steps|highlights?|risks?|takeaways?|todos?)\b|待办|要点|问题|发现|事项/iu
const EN_STEP_RE = /(?:^|(?<=\s))step\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b[:.)]?\s*/giu
const EN_ORDINAL_RE = /(?:^|(?<=\s))(?:First|Second|Third|Fourth|Fifth),\s*/gu
const NUM_ORDINAL_RE = /(?:^|(?<=[\s;；。！？\n]))(\d{1,2})[.)]\s+(?=\S)/gu
const ZH_ORDINAL_RE =
  /(?:^|(?<=[。！？；，,\s\n]))(?:第[一二三四五六七八九十\d]+[、.：:，,\s]?|首先[，,：:]?|其次[，,：:]?|最后[，,：:]?)/gu
const INLINE_BULLET_RE = /(?:^|(?<=[\s\n;；。！？]))[-•*]\s+(?=\S)/gu
const INLINE_TODO_RE =
  /(?:(?:^|(?<=[\s\n;；。！？，,]))todo(?:\s*[:：-]\s*|\s+)|待办(?:事项)?(?:\s*[:：]\s*|\s+))(?=\S)/giu
const FILLER_RE = /(?:(?:^|(?<=\s))(?:uh|um|like|you know)(?=\s|$)|那个|然后呢|就是说|嗯(?=\s))/giu
const HEADING_DISQUALIFYING_PREFIX_RE =
  /^(?:[-•*]|\d+[.)]|Step\s+\d+|First,|Second,|Third,|Fourth,|Fifth,|首先|其次|最后|第[一二三四五六七八九十\d]+)/iu

const OPPORTUNITY_COPY: Record<
  FormatOpportunityReason,
  { priority: number; label: string; ariaLabel: string; tooltip: string }
> = {
  "ordinal-steps": {
    priority: 100,
    label: "Format steps",
    ariaLabel: "Auto-format as numbered steps",
    tooltip: "Turn inline steps into a numbered list",
  },
  "parallel-list": {
    priority: 85,
    label: "Make list",
    ariaLabel: "Auto-format as bullet list",
    tooltip: "Split parallel items into a bullet list",
  },
  "dense-paragraph": {
    priority: 75,
    label: "Split text",
    ariaLabel: "Auto-format and split dense paragraph",
    tooltip: "Break long paragraph at topic shift",
  },
  "section-heading": {
    priority: 55,
    label: "Make heading",
    ariaLabel: "Auto-format as section heading",
    tooltip: "Promote short label into a section heading",
  },
}

type BlockEntry = {
  id: string
  kind: string
  text: string
  plain: boolean
  isToggleable: boolean
  isRich: boolean
}

function extractBodyText(body: ProseMirrorNode): { text: string; plain: boolean } {
  let text = ""
  let plain = true
  body.forEach((inline) => {
    if (inline.isText) text += inline.text
    else if (inline.type.name === "hardBreak") text += "\n"
    else if (inline.isInline && inline.isAtom) text += "\uFFFC"
    else plain = false
  })
  return { text, plain }
}

function computeCjkRatio(text: string): number {
  const compact = text.replace(/\s+/gu, "")
  if (!compact.length) return 0
  const cjk = compact.match(/[\u3400-\u9fff\u3000-\u303f\u3040-\u30ff]/gu)?.length ?? 0
  return cjk / compact.length
}

function splitSentences(text: string): string[] {
  const breaks: number[] = []
  const re = /(?:[.!?]["”'’)]*\s+|[。！？][”’」』）】]*\s*)/gu
  for (const match of text.matchAll(re)) {
    const end = (match.index ?? 0) + match[0].length
    if (end > 0 && end < text.length) breaks.push(end)
  }
  if (!breaks.length) return [text]
  const raw: string[] = []
  let cursor = 0
  for (const pos of breaks) {
    raw.push(text.slice(cursor, pos))
    cursor = pos
  }
  raw.push(text.slice(cursor))
  const merged: string[] = []
  for (const part of raw) {
    if (merged.length && part.trim().length < 10) {
      merged[merged.length - 1] += part
    } else {
      merged.push(part)
    }
  }
  return merged
}

function countSpacedMatches(text: string, re: RegExp, minGap = 4): number {
  let count = 0
  let lastIndex = -Infinity
  for (const match of text.matchAll(re)) {
    const idx = match.index ?? 0
    if (idx > lastIndex + minGap) {
      count++
      lastIndex = idx
    }
  }
  return count
}

function hasSequentialNumericOrdinals(text: string): boolean {
  const items: { num: number; idx: number }[] = []
  for (const match of text.matchAll(NUM_ORDINAL_RE)) {
    const idx = match.index ?? 0
    const num = Number(match[1])
    if (!Number.isInteger(num) || num < 1) continue
    if (items.length === 0 || idx > items[items.length - 1].idx + 4) {
      items.push({ num, idx })
    }
  }
  if (items.length < 2) return false
  let sequential = 1
  for (let i = 1; i < items.length; i++) {
    if (items[i].num === items[i - 1].num + 1) {
      sequential++
      if (sequential >= 2 && items[i - 1].num <= 2) return true
    }
  }
  return false
}

function hasOrdinalSteps(text: string): boolean {
  if (countSpacedMatches(text, EN_STEP_RE) >= 2) return true
  if (countSpacedMatches(text, EN_ORDINAL_RE) >= 2) return true
  if (countSpacedMatches(text, ZH_ORDINAL_RE) >= 2) return true
  if (hasSequentialNumericOrdinals(text)) return true
  return false
}

function hasInlineListMarkers(text: string): boolean {
  if (countSpacedMatches(text, INLINE_BULLET_RE) >= 2) return true
  if (countSpacedMatches(text, INLINE_TODO_RE) >= 2) return true
  return false
}

function isSectionHeadingCandidateText(text: string): boolean {
  if (text.includes("\uFFFC")) return false
  const trimmed = text.trim()
  if (trimmed.length < 2 || trimmed.length > 48) return false
  if (/[\r\n.!?。！？]/u.test(trimmed)) return false
  if (HEADING_DISQUALIFYING_PREFIX_RE.test(trimmed)) return false
  return true
}

function isDenseParagraph(text: string, sentences: readonly string[]): boolean {
  const trimmed = text.trim()
  const cjk = computeCjkRatio(trimmed)
  if (cjk > 0.3) {
    if (trimmed.length >= 95 && sentences.length >= 3) return true
  } else {
    if (trimmed.length >= 260 && sentences.length >= 3) return true
  }

  // Detect unpunctuated or filler-heavy dictated run-on prose.
  const hasTerminalPunct = /[.!?。！？]/u.test(trimmed)
  if (!hasTerminalPunct) {
    if ((cjk > 0.3 && trimmed.length >= 95) || (cjk <= 0.3 && trimmed.length >= 200)) return true
    const fillers = countSpacedMatches(trimmed, FILLER_RE, 1)
    if (fillers >= 2 && ((cjk > 0.3 && trimmed.length >= 60) || (cjk <= 0.3 && trimmed.length >= 120))) {
      return true
    }
  }
  return false
}

function makeOpportunity(blockId: string, reason: FormatOpportunityReason): FormatOpportunity {
  const meta = OPPORTUNITY_COPY[reason]
  return {
    blockId,
    blockIds: [blockId],
    reason,
    label: meta.label,
    ariaLabel: meta.ariaLabel,
    tooltip: meta.tooltip,
    priority: meta.priority,
  }
}

/**
 * Inspect top-level `blockContainer` nodes in document order and identify
 * unformatted prose blocks that benefit from structural auto-formatting.
 * Rich media/opaque blocks and already-formatted blocks are skipped cleanly.
 */
export function detectFormatOpportunities(doc: ProseMirrorNode): FormatOpportunity[] {
  const entries: BlockEntry[] = []

  doc.descendants((node) => {
    if (node.type.name !== "blockContainer") return
    const body = node.firstChild
    if (!body) return false
    const kind = body.type.name
    const id = typeof node.attrs.id === "string" ? node.attrs.id : ""
    const isRich = RICH_OR_OPAQUE_KINDS.has(kind)
    if (isRich) {
      entries.push({ id, kind, text: "", plain: false, isToggleable: false, isRich: true })
      return false
    }
    const { text, plain } = extractBodyText(body)
    const visible = text.replaceAll("\uFFFC", "").trim()
    if (!visible) return false
    entries.push({
      id,
      kind,
      text,
      plain,
      isToggleable: Boolean(body.attrs?.isToggleable),
      isRich: false,
    })
    return false
  })

  const opportunities: FormatOpportunity[] = []

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (!entry.id || entry.isRich || entry.isToggleable || !entry.plain) continue
    if (ALREADY_FORMATTED_KINDS.has(entry.kind)) continue
    if (entry.kind !== "paragraph") continue

    const text = entry.text
    const prev = i > 0 ? entries[i - 1] : null
    const next = i + 1 < entries.length ? entries[i + 1] : null

    if (hasOrdinalSteps(text)) {
      opportunities.push(makeOpportunity(entry.id, "ordinal-steps"))
      continue
    }

    const sentences = splitSentences(text)
    const prevIsListIntentHeading = Boolean(
      prev &&
      !prev.isRich &&
      (prev.kind === "heading" || (prev.kind === "paragraph" && isSectionHeadingCandidateText(prev.text))) &&
      LIST_INTENT_HEADING_RE.test(prev.text),
    )

    if ((prevIsListIntentHeading && sentences.length >= 2) || hasInlineListMarkers(text)) {
      opportunities.push(makeOpportunity(entry.id, "parallel-list"))
      continue
    }

    if (isDenseParagraph(text, sentences)) {
      opportunities.push(makeOpportunity(entry.id, "dense-paragraph"))
      continue
    }

    if (
      isSectionHeadingCandidateText(text) &&
      next &&
      !next.isRich &&
      TEXT_SIBLING_KINDS.has(next.kind)
    ) {
      opportunities.push(makeOpportunity(entry.id, "section-heading"))
    }
  }

  return opportunities
}

/**
 * Inspect the active ProseMirror selection and identify every formatable text
 * block intersecting `[from, to]`, distinguishing partial intra-block selection
 * from whole-block and multi-block selections.
 */
export function detectSelectionFormatOpportunity(state: EditorState): SelectionFormatOpportunity | null {
  const { selection, doc } = state
  if (selection.empty) return null
  const { from, to } = selection
  if (from >= to) return null

  const matched: {
    id: string
    fullText: string
    relStart: number
    relEnd: number
    selectedText: string
  }[] = []

  doc.descendants((node, pos) => {
    if (node.type.name !== "blockContainer") return
    const body = node.firstChild
    if (!body || !FORMATABLE_TEXT_KINDS.has(body.type.name)) return false
    if (body.attrs?.isToggleable) return false
    if (typeof node.attrs.id !== "string" || !node.attrs.id) return false

    const contentStart = pos + 2
    const contentEnd = contentStart + body.content.size
    const selStart = Math.max(from, contentStart)
    const selEnd = Math.min(to, contentEnd)
    if (selStart >= selEnd) return false

    const { text, plain } = extractBodyText(body)
    if (!plain || !text.replaceAll("\uFFFC", "").trim()) return false

    const relStart = selStart - contentStart
    const relEnd = selEnd - contentStart
    const selectedText = text.slice(relStart, relEnd)
    if (!selectedText.replaceAll("\uFFFC", "").trim()) return false

    matched.push({
      id: node.attrs.id,
      fullText: text,
      relStart,
      relEnd,
      selectedText,
    })
    return false
  })

  if (!matched.length) return null

  const isPartialBlock =
    matched.length === 1 &&
    (matched[0].fullText.slice(0, matched[0].relStart).trim().length > 0 ||
      matched[0].fullText.slice(matched[0].relEnd).trim().length > 0)

  const selectedLength = matched.reduce((sum, item) => sum + item.selectedText.length, 0)

  return {
    from,
    to,
    blockIds: matched.map(item => item.id),
    isPartialBlock,
    selectedLength,
    label: "Auto-format",
  }
}

export type ExecutableSelectionFormat = {
  eligible: boolean
  reason: string
  opportunity: SelectionFormatOpportunity | null
}

/**
 * Single eligibility gate shared by Selection toolbar `Format`, `Mod+Shift+F`, and execution:
 * requires an active formatable selection containing at least one paragraph block.
 */
export function detectExecutableSelectionFormat(state: EditorState): ExecutableSelectionFormat {
  const opportunity = detectSelectionFormatOpportunity(state)
  if (!opportunity) {
    return { eligible: false, reason: "Nothing to format", opportunity: null }
  }
  const wanted = new Set(opportunity.blockIds)
  let hasParagraph = false
  state.doc.descendants(node => {
    if (hasParagraph) return false
    if (node.type.name === "blockContainer" && typeof node.attrs.id === "string" && wanted.has(node.attrs.id)) {
      if (node.firstChild?.type.name === "paragraph") hasParagraph = true
      return false
    }
    return true
  })
  if (!hasParagraph) {
    return { eligible: false, reason: "Selection is already formatted", opportunity }
  }
  return { eligible: true, reason: "", opportunity }
}
