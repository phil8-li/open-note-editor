import type { ReactNode } from "react"
import type { Node } from "@tiptap/pm/model"
import type { Transaction } from "@tiptap/pm/state"
import { isHistoryTransaction } from "@tiptap/pm/history"
import { AttrStep } from "@tiptap/pm/transform"
import { sha256 } from "./engine/digest.ts"
import type { NoteAnchor } from "./engine/anchors.ts"

type Point = Pick<NoteAnchor, "blockId" | "offset">
/** Versioned storage beside the note. Offsets are in UTF-16 units, end exclusive. */
export type NoteCommentRange = {
  version: 1
  start: Point
  end: Point
  quote: string
  fingerprint: string
  detached?: true
}
export type NoteCommentPerson = { id: string; name: string; kind: "person" | "assistant"; avatar?: ReactNode }
export type NoteCommentDraft = { body: string; mentions?: { start: number; end: number; id: string }[] }
export type NoteCommentEntry = NoteCommentDraft & {
  id: string
  author: NoteCommentPerson | null
  canDelete?: boolean
  createdAt: string
  state?: "sending" | "working" | "failed" | "stopped" | "idle"
  reason?: string
  suggestion?: { text: string }
}
export type NoteCommentThread = {
  id: string
  range: NoteCommentRange | null
  resolved: boolean
  comments: NoteCommentEntry[]
}
type Result = void | Promise<void>
export type StoredDraft = NoteCommentDraft & { range?: NoteCommentRange }
export type NoteCommentDraftStore = {
  get(id: string): StoredDraft | undefined
  set(id: string, value: StoredDraft | undefined): void
}
export type NoteCommentOptions = {
  drafts?: NoteCommentDraftStore
  mentions: readonly NoteCommentPerson[]
  capabilities: { comment?: boolean; resolve?: boolean; delete?: boolean; applySuggestion?: boolean }
  create(range: NoteCommentRange, draft: NoteCommentDraft): void | string | Promise<void | string>
  reply(threadId: string, draft: NoteCommentDraft): Result
  resolve?(threadId: string): Result
  reopen?(threadId: string): Result
  delete?(entry: NoteCommentEntry): Result
  retry?(entry: NoteCommentEntry): Result
  stop?(entry: NoteCommentEntry): Result
  applySuggestion?(threadId: string, entry: NoteCommentEntry): void | boolean | Promise<void | boolean>
}

/** Split plain text into literal and mentioned runs. Offsets are UTF-16, end exclusive. */
export function commentParts({ body, mentions }: NoteCommentDraft) {
  const runs: { text: string; id?: string }[] = []
  let cursor = 0
  for (const { start, end, id } of mentions ?? []) {
    if (!id || !Number.isInteger(start) || !Number.isInteger(end) || start < cursor ||
      body[start] !== "@" || end <= start + 1 || end > body.length) continue
    if (cursor < start) runs.push({ text: body.slice(cursor, start) })
    runs.push({ text: body.slice(start, end), id })
    cursor = end
  }
  if (cursor < body.length) runs.push({ text: body.slice(cursor) })
  return runs
}

// A textarea edit replaces one interval. An edited name becomes ordinary text.
export function editCommentDraft(draft: NoteCommentDraft, body: string, selection?: [number, number], inputType?: string): NoteCommentDraft {
  const old = draft.body, delta = body.length - old.length
  if (selection && selection[0] === selection[1] && delta < 0 && inputType?.startsWith("delete")) {
    const caret = selection[0]
    selection = inputType.endsWith("Backward") ? [caret + delta, caret] : [caret, caret - delta]
  }
  let start = 0, end = old.length
  while (start < (selection?.[0] ?? old.length) && old[start] === body[start]) start++
  while (end > (selection?.[1] ?? start) && end + delta > start && old[end - 1] === body[end + delta - 1]) end--
  const mentions = draft.mentions?.flatMap(m => m.end <= start ? [m] : m.start >= end
    ? [{ ...m, start: m.start + delta, end: m.end + delta }] : [])
  return mentions?.length ? { body, mentions } : { body }
}

export function insertCommentMention(draft: NoteCommentDraft, start: number, end: number, person: NoteCommentPerson) {
  const name = "@" + person.name
  const next = editCommentDraft(draft, draft.body.slice(0, start) + name + " " + draft.body.slice(end), [start, end])
  const mentions = next.mentions ?? []
  mentions.push({ start, end: start + name.length, id: person.id })
  return { body: next.body, mentions: mentions.sort((a, b) => a.start - b.start) }
}

const leaf = (node: Node) => node.type.name === "hardBreak" ? "\n" : "\ufffc"
const quoteAt = (doc: Node, from: number, to: number) => doc.textBetween(from, to, "\n", leaf)
type Block = { node: Node; pos: number }
function blockAt(doc: Node, pos: number): Block | null {
  const p = doc.resolve(pos)
  if (!p.parent.inlineContent) return null
  for (let depth = p.depth - 1; depth > 0; depth--) {
    const node = p.node(depth)
    if (node.type.name === "blockContainer" && node.attrs.id) return { node, pos: p.start(depth) + 1 }
  }
  return null
}
const point = (block: Block, pos: number): Point => ({ blockId: block.node.attrs.id, offset: pos - block.pos })
const body = ({ node }: Block) => quoteAt(node.firstChild!, 0, node.firstChild!.content.size)

const fingerprints = new WeakMap<Node, WeakMap<Node, string>>()
function fingerprint(a: Block, b: Block) {
  let ends = fingerprints.get(a.node)
  if (!ends) fingerprints.set(a.node, ends = new WeakMap())
  let hash = ends.get(b.node)
  if (!hash) {
    const text = a.pos === b.pos ? body(a) : body(a) + "\n" + body(b)
    hash = Array.from(sha256(text).subarray(0, 4), word => word.toString(16).padStart(8, "0")).join("")
    ends.set(b.node, hash)
  }
  return hash
}

/** Capture a quote and the SHA-256 fingerprint of its endpoint text. */
export function commentRange(doc: Node, from: number, to: number): NoteCommentRange | null {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= to || to > doc.content.size) return null
  const a = blockAt(doc, from), b = blockAt(doc, to)
  if (!a || !b) return null
  const quote = quoteAt(doc, from, to)
  if (!quote) return null
  return { version: 1, start: point(a, from), end: point(b, to), quote, fingerprint: fingerprint(a, b) }
}

type Endpoint = Point & { content: Node["content"]; removed?: true }
export type LocatedComment = {
  status: "attached" | "changed" | "detached"
  from: number
  to: number
  range: NoteCommentRange | null
  remembered?: [Endpoint, Endpoint]
  /** Live block ids when a split or join has changed an endpoint. */
  moved?: [string, string]
}

// Missing and ambiguous ids are different. Share the lazy walk across one batch.
export function commentLookup(doc: Node) {
  let blocks: Map<string, Block | null> | undefined
  return (id: string) => {
    if (!blocks) {
      blocks = new Map()
      doc.descendants((node, pos) => {
        if (node.type.name === "blockContainer") {
          const id = node.attrs.id
          blocks!.set(id, blocks!.has(id) ? null : { node, pos: pos + 2 })
          return node.childCount > 1
        }
        return !node.inlineContent
      })
    }
    return blocks.get(id)
  }
}

const missing = (range: NoteCommentRange | null, detached: boolean): LocatedComment =>
  ({ status: detached ? "detached" : "changed", range, from: -1, to: -1 })
function attached(range: NoteCommentRange, from: number, to: number,
  first = range.start.blockId, last = range.end.blockId): LocatedComment {
  const result: LocatedComment = { status: "attached", range, from, to }
  if (first !== range.start.blockId || last !== range.end.blockId) result.moved = [first, last]
  return result
}

export const equalRange = (a: NoteCommentRange | null, b: NoteCommentRange | null) => a === b || !!a && !!b &&
  a.version === 1 && b.version === 1 && a.fingerprint === b.fingerprint && a.detached === b.detached &&
  a.quote === b.quote && a.start.blockId === b.start.blockId && a.start.offset === b.start.offset &&
  a.end.blockId === b.end.blockId && a.end.offset === b.end.offset

export function locateComment(doc: Node, range: NoteCommentRange | null, lookup = commentLookup(doc)): LocatedComment {
  if (!range || range.detached) return missing(range, true)
  if (range.version !== 1) return missing(range, false)
  const { start, end } = range
  const a = lookup(start.blockId), b = lookup(end.blockId)
  if (!a || !b) return missing(range, a === undefined || b === undefined)
  const from = a.pos + start.offset, to = b.pos + end.offset
  return equalRange(range, commentRange(doc, from, to)) ? attached(range, from, to) : missing(range, false)
}

// Use the original coordinate space for the fast path, even for multiple steps.
export function commentChanges(tr: Transaction) {
  let from = Infinity, to = -1
  const identities = new Set<string>()
  function collect(doc: Node, start: number, end: number) {
    doc.nodesBetween(start, end, node => {
      if (node.type.name === "blockContainer") identities.add(node.attrs.id)
      return !node.inlineContent
    })
  }
  const edited = new Map<string, Node>()
  for (let i = tr.steps.length - 1; i >= 0; i--) {
    const step = tr.steps[i], map = tr.mapping.maps[i]
    const before = tr.docs[i], after = tr.docs[i + 1] ?? tr.doc
    if (step instanceof AttrStep && step.attr === "id") {
      identities.add(before.nodeAt(step.pos)!.attrs.id)
      identities.add(after.nodeAt(step.pos)!.attrs.id)
    }
    if (to >= 0) {
      const back = map.invert()
      from = back.map(from, -1)
      to = back.map(to, 1)
    }
    map.forEach((left, right, start, end) => {
      from = Math.min(from, left)
      to = Math.max(to, right)
      const a = blockAt(before, left), b = blockAt(after, start)
      if (!a || !b || !before.resolve(left).sameParent(before.resolve(right)) ||
          !after.resolve(start).sameParent(after.resolve(end))) {
        collect(before, left, right)
        collect(after, start, end)
      } else if (!edited.has(b.node.attrs.id)) edited.set(b.node.attrs.id, b.node)
    })
  }
  const origin: Transaction = tr.getMeta("appendedTransaction") ?? tr
  const collaborativeUndo = origin.getMeta("y-sync$")?.isUndoRedoOperation === true
  const history = isHistoryTransaction(origin) || collaborativeUndo
  const replaced = from <= 1 && to >= tr.before.content.size - 1
  return { from, to, identities, edited, history, replaced, collaborativeUndo, before: commentLookup(tr.before), delta: tr.doc.content.size - tr.before.content.size, lookup: commentLookup(tr.doc) }
}

function remember(doc: Node, pos: number): Endpoint {
  const block = blockAt(doc, pos)!
  return { ...point(block, pos), content: block.node.content }
}

export function mapComment(old: LocatedComment, tr: Transaction, change = commentChanges(tr)): LocatedComment {
  const { range, remembered: memory, status } = old
  if (!range || !tr.docChanged || range.version !== 1) return old
  const { identities, lookup, history, delta } = change
  if (!memory && status !== "attached") return change.replaced ? locateComment(tr.doc, range, lookup) : old
  if (status === "detached" && memory) {
    // A history transaction may undo an edit on a *different* paragraph
    // with the same id and text. Local undo restores the removed fragment.
    // Collaborative undo can rebuild it, but must bring back a missing id.
    if (!history || memory.some(p => p.removed && (
      !identities.has(p.blockId) || change.before(p.blockId) !== undefined ||
      (!change.collaborativeUndo && lookup(p.blockId)?.node.content !== p.content)
    ))) return old
  }
  const first = old.moved?.[0] ?? range.start.blockId, last = old.moved?.[1] ?? range.end.blockId
  if (!memory && !identities.has(first) && !identities.has(last)) {
    if (old.to < change.from) return old
    if (old.from > change.to) return delta ? { ...old, from: old.from + delta, to: old.to + delta } : old
  }

  // A join removes the opening tokens of the old block. An id change alone does not.
  function mappedId(pos: number, previous: number, id: string) {
    const next = blockAt(tr.doc, pos)?.node.attrs.id
    if (!next || identities.has(next) && !lookup(next)) return
    if (next === id || lookup(id)) return next
    const before = blockAt(tr.before, previous)
    if (before && tr.mapping.mapResult(before.pos - 1).deletedAcross) return next
  }
  const side = memory ? -1 : 1
  const from = old.from < 0 ? -1 : tr.mapping.map(old.from, side)
  const to = old.to < 0 ? -1 : tr.mapping.map(old.to, -side)
  const recover = !memory || history && (old.from < 0 || old.from <= change.to && old.to >= change.from)
  if (recover && from >= 0 && from < to &&
      quoteAt(tr.doc, from, to) === range.quote) {
    const a = mappedId(from, old.from, first), b = mappedId(to, old.to, last)
    if (a && b) return attached(range, from, to, a, b)
  }

  const remembered = memory ?? [remember(tr.before, old.from), remember(tr.before, old.to)]
  const [start, end] = remembered
  if (remembered.some(p => identities.has(p.blockId) || recover && change.edited.get(p.blockId)?.content.eq(p.content))) {
    const a = lookup(start.blockId), b = lookup(end.blockId)
    if (!a || !b) return {
      ...missing(range, a === undefined || b === undefined),
      remembered: [a === undefined ? { ...start, removed: true } : start, b === undefined ? { ...end, removed: true } : end],
    }
    // Without a saved memory the block never left the note between two states. Its type may change, its words and marks may not.
    const same = (now: Block, was: Endpoint) => now.node.content.eq(was.content) || !memory
      && !!now.node.firstChild?.isTextblock && !!was.content.firstChild?.isTextblock
      && now.node.firstChild.content.eq(was.content.firstChild.content)
    if (recover && same(a, start) && same(b, end)) {
      const left = a.pos + start.offset, right = b.pos + end.offset
      if (left < right && quoteAt(tr.doc, left, right) === range.quote) return attached(range, left, right, start.blockId, end.blockId)
    }
  }
  return { status: status === "detached" ? status : "changed", range, from, to, remembered }
}

export function innermostComment(spans: Map<string, { from: number; to: number }>, pos: number) {
  let id: string | null = null, length = Infinity
  for (const [key, { from, to }] of spans) {
    if (from <= pos && pos < to && to - from < length) { id = key; length = to - from }
  }
  return id
}

/** Place cards around the active line, shifting overflowing predecessors below it. */
export function layoutCommentCards(cards: { id: string; top: number; height: number }[], active: string | null) {
  const sorted = cards.slice().sort((a, b) => a.top - b.top)
  const pivot = sorted.findIndex(card => card.id === active)
  const tops = new Map<string, number>()
  let ceiling = sorted[pivot]?.top ?? 0
  let i = pivot - 1
  for (; i >= 0; i--) {
    const card = sorted[i], top = Math.min(card.top, ceiling - card.height - 12)
    if (top < 0) break
    tops.set(card.id, top)
    ceiling = top
  }
  let floor = 0
  const below = pivot < 0 ? sorted : [sorted[pivot], ...sorted.slice(0, i + 1), ...sorted.slice(pivot + 1)]
  for (const card of below) {
    const top = card.id === active ? card.top : Math.max(floor, card.top)
    tops.set(card.id, top)
    floor = top + card.height + 12
  }
  return tops
}

export function commentPopover(line: { left: number; top: number; bottom: number }, width: number, height: number, vw: number, vh: number) {
  const y = line.bottom + 8 + height <= vh - 8 ? line.bottom + 8 : line.top - height - 8
  return { left: Math.max(8, Math.min(line.left, vw - width - 8)), top: Math.max(8, Math.min(y, vh - height - 8)) }
}
