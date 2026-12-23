/**
 * Optional offline sync for one note. A central server orders the edits; this file keeps the local
 * queue, rebases it, survives restarts, and reports each edit that could not be kept.
 *
 * What it promises: after a sync every client has the document of the server, and each piece of text
 * is in that document, was removed by someone who had seen it, or is in a `NoteSyncConflict`.
 * What the host owns: the server, permission checks, the storage, and one open sync for each storage key.
 */
import { closeHistory } from "@tiptap/pm/history"
import { Slice, type Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model"
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state"
import { Mapping, ReplaceStep, Step, StepMap } from "@tiptap/pm/transform"

/** One commit. `steps` are ProseMirror step JSON values and start at document `version`. */
export type NoteSyncBatch = { clientId: string; seq: number; version: number; steps: unknown[] }

/**
 * The host's connection to the server. Both calls must reject when the network fails or the signal aborts.
 *
 * `push`: accept a batch only when `batch.version` is the current version, and answer `behind` otherwise.
 * A repeated `clientId` and `seq` with the same steps answers `accepted` and changes nothing, because the
 * first answer can be lost. The same `seq` with other steps must fail with `invalid-batch`.
 * `version` in an answer is the current version of the server.
 */
export type NoteSyncTransport = {
  pull(since: number, signal: AbortSignal): Promise<{ version: number; batches: NoteSyncBatch[] }>
  push(batch: NoteSyncBatch, signal: AbortSignal): Promise<{ status: "accepted" | "behind"; version: number }>
}

/** Any durable key-value store. `set` must replace a value completely or not at all. */
export type NoteSyncStorage = {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

/** An `EditorView`, or any object that holds a state. `dispatch` must update `state` before it returns. */
export type NoteSyncView = {
  readonly state: EditorState
  readonly composing?: boolean
  dispatch(transaction: Transaction): void
}

/**
 * An edit that sync could not keep.
 * - `target-removed`: someone removed the place of a local edit. `text` is what the user wrote there.
 * - `step-failed`: a local edit no longer fits the document.
 * - `unseen-removed`: a local delete also removed text of another person that this user had not seen yet.
 *
 * `text` is empty for a lost format, delete or image. `content` holds block JSON that `resolve` can restore.
 */
export type NoteSyncConflict = {
  id: string
  reason: "target-removed" | "step-failed" | "unseen-removed"
  text: string
  content: unknown[]
  blockId: string | null
}

export type NoteSyncStatus = {
  phase: "offline" | "syncing" | "synced" | "blocked" | "closed"
  version: number
  pendingSteps: number
  /** True when each local edit is on the server or in the storage. A crash loses edits only while this is false. */
  durable: boolean
  error: NoteSyncError | null
}

export type NoteSyncLimits = { pendingSteps: number; pendingBytes: number; batchSteps: number; conflicts: number }

export type NoteSync = {
  status(): NoteSyncStatus
  /** All unresolved conflicts. Those of an earlier session appear after the storage was read. */
  conflicts(): NoteSyncConflict[]
  /** Restore puts the content back as new blocks in one undo step. Returns false when nothing changed. */
  resolve(id: string, action: "restore" | "discard"): boolean
  setOnline(online: boolean): void
  /** Save now, try to sync now, and return the status after that attempt. */
  flush(): Promise<NoteSyncStatus>
  /** The server has news, or a composition ended in a view that is not an `EditorView`. */
  notify(): void
  /** Abort the open request, save, and stop. Later edits are not saved. */
  close(): Promise<void>
}

export type NoteSyncErrorCode = "invalid-batch" | "version-gap" | "outbox-full" | "storage-failed" | "transport-failed"

/** The message names the cause and the fix. It never contains note text. */
export class NoteSyncError extends Error {
  readonly code: NoteSyncErrorCode
  constructor(code: NoteSyncErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "NoteSyncError"
    this.code = code
  }
}

const MAX_BATCH_STEPS = 500
const DEFAULT_LIMITS: NoteSyncLimits = { pendingSteps: 10_000, pendingBytes: 8_000_000, batchSteps: MAX_BATCH_STEPS, conflicts: 1_000 }
const SAVE_DELAY_MS = 200
const BASE_INTERVAL_MS = 5_000
/** Confirmed steps that a saved record may carry before the whole document is written again. */
const BASE_STEPS = 200
/** Received steps in one transaction. ProseMirror keeps a document for each step until the transaction ends. */
const RECEIVE_STEPS = 500
/** Undo steps kept one by one in a rebase, times the top-level blocks that each of them copies. */
const REBASE_COPIES = 5_000_000
/** What one edit inside a run counts for in the byte limit, because undo keeps each edit in memory. */
const PART_BYTES = 16

type Part = { step: Step; inverted: Step; previous: Part | null }

/** One unsent step. A run of typing is one entry: an insertion of `size` at `from`, made of many parts. */
type Entry = {
  step: Step
  /** The range that this entry inserted, or null when it did more than insert. */
  run: { from: number; size: number } | null
  /** The single edits, last first. ProseMirror history has one item for each, so a rebase must repeat each one. */
  parts: Part
  count: number
  bytes: number
  /** Set when the entry goes into a batch. From then on nothing joins it, so a retry sends the same steps. */
  seq: number | null
  json?: string
}

type SyncState = {
  clientId: string
  session: string
  version: number
  seq: number
  base: ProseMirrorNode
  pending: readonly Entry[]
  bytes: number
}
type Repair = { id: string; was: ProseMirrorNode; now: ProseMirrorNode }
type Listeners = Set<() => void>
/** `near`: ids of the block and the blocks before it, nearest first. Restore uses the first that still exists. */
type StoredConflict = NoteSyncConflict & { near: string[] }

const syncKey = new PluginKey<SyncState>("openNoteEditorSync")
/** Steps that `loadNoteSync` returned, so the replay keeps the batch that was in flight before the restart. */
const loadedSteps = new WeakMap<Step, { seq: number | null; session: string; lastSeq: number }>()

const randomId = () => Array.from(crypto.getRandomValues(new Uint32Array(3)), part => part.toString(36)).join("")
const isBlock = (node: ProseMirrorNode) => node.type.name === "blockContainer"
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const stepJson = (entry: Entry) => entry.json ??= JSON.stringify(entry.step.toJSON())

function syncState(state: EditorState): SyncState {
  const own = syncKey.getState(state)
  if (!own) throw new Error("This editor state has no noteSyncPlugin. Add it when you create the state.")
  return own
}

/** The positions that a step reads or changes, or null for a step type that we do not know. */
function touched(step: Step): [number, number] | null {
  const { from, to, pos } = step as unknown as { from?: number; to?: number; pos?: number }
  if (typeof from === "number" && typeof to === "number") return [from, to]
  return typeof pos === "number" ? [pos, pos + 1] : null
}

function entryOf(step: Step, inverted: Step, seq: number | null = null): Entry {
  const inserts = step instanceof ReplaceStep && step.from === step.to && step.slice.size > 0
  const json = JSON.stringify(step.toJSON())
  return { step, run: inserts ? { from: step.from, size: step.slice.size } : null, parts: { step, inverted, previous: null }, count: 1, bytes: json.length, seq, json }
}

/** Add the steps of a local transaction. An edit inside text that is still unsent joins the entry of that text. */
function appendLocal(own: SyncState, tr: Transaction): SyncState {
  const pending = own.pending.slice()
  let { bytes, session, seq } = own
  tr.steps.forEach((step, i) => {
    const before = tr.docs[i], after = tr.docs[i + 1] ?? tr.doc, inverted = step.invert(before)
    const loaded = loadedSteps.get(step), last = pending.at(-1), range = touched(step)
    if (loaded) { session = loaded.session; seq = Math.max(seq, loaded.lastSeq) }
    if (!loaded && range && last?.run && last.seq === null && range[0] >= last.run.from && range[1] <= last.run.from + last.run.size) {
      const { from } = last.run, grown = after.content.size - before.content.size, size = last.run.size + grown, cost = PART_BYTES + Math.max(0, grown)
      pending[pending.length - 1] = {
        step: new ReplaceStep(from, from, after.slice(from, from + size)), run: { from, size },
        parts: { step, inverted, previous: last.parts }, count: last.count + 1, bytes: last.bytes + cost, seq: null,
      }
      bytes += cost
    } else {
      const entry = entryOf(step, inverted, loaded?.seq)
      pending.push(entry)
      bytes += entry.bytes
    }
  })
  return { ...own, pending, bytes, session, seq }
}

/**
 * Tracks the version of the document and the local edits that the server does not have.
 * Use a new `clientId` for each page load, or pass the result of `loadNoteSync`. One note needs one editor
 * state: mount a new editor for another note.
 */
export function noteSyncPlugin(options: { clientId: string; version: number }): Plugin {
  const listeners: Listeners = new Set()
  let queued = false
  const signal = () => {
    if (queued || !listeners.size) return
    queued = true
    queueMicrotask(() => { queued = false; for (const listener of listeners) listener() })
  }
  return new Plugin<SyncState>({
    key: syncKey,
    // History must keep one item for each step, or it cannot follow a rebase.
    historyPreserveItems: true,
    noteSyncListeners: listeners,
    state: {
      // The clock starts the sequence above every number that an earlier page load with this id used.
      init: (_config, state) => ({ clientId: options.clientId, session: randomId(), version: options.version, seq: Date.now(), base: state.doc, pending: [], bytes: 0 }),
      apply(tr, own) {
        const received = tr.getMeta(syncKey) as { state: SyncState } | undefined
        if (!received && !tr.docChanged) return own
        signal()
        return received ? received.state : appendLocal(own, tr)
      },
    },
    appendTransaction(transactions, _before, state) {
      const repairs = transactions.flatMap(tr => (tr.getMeta(syncKey) as { repairs: Repair[] } | undefined)?.repairs ?? [])
      return repairs.length ? repairMovedBlocks(state, repairs) : null
    },
    props: {
      handleDOMEvents: {
        compositionend() {
          // ProseMirror reads the composed text up to 20 ms after this event.
          if (listeners.size) setTimeout(signal, 30)
          return false
        },
      },
    },
  })
}

// ---------------------------------------------------------------------------------------------
// Rebase
// ---------------------------------------------------------------------------------------------

/** Ids of the blocks that a slice creates. Blocks that are open on the left only continue an existing block. */
function createdIds(content: Fragment, openStart: number, ids: string[] = []): string[] {
  content.forEach((node, _offset, i) => {
    const continues = i === 0 && openStart > 0
    if (!continues && isBlock(node)) ids.push(String(node.attrs.id))
    createdIds(node.content, continues ? openStart - 1 : 0, ids)
  })
  return ids
}

const sliceIds = (step: Step) => {
  const { slice } = step as unknown as { slice?: Slice }
  return slice ? createdIds(slice.content, slice.openStart) : []
}

function findBlock(doc: ProseMirrorNode, id: string): { node: ProseMirrorNode; pos: number } | null {
  let found: { node: ProseMirrorNode; pos: number } | null = null
  doc.descendants((node, pos) => {
    if (!found && isBlock(node) && node.attrs.id === id) found = { node, pos }
    return !found && !node.isTextblock
  })
  return found
}

function blockPlaces(doc: ProseMirrorNode, ids: ReadonlySet<string>): number[] {
  const places: number[] = []
  doc.descendants((node, pos) => { if (isBlock(node) && ids.has(String(node.attrs.id))) places.push(pos); return !node.isTextblock })
  return places
}

/** Topmost blocks that lie completely inside a range, by id. */
function wholeBlocks(doc: ProseMirrorNode, from: number, to: number): Map<string, { node: ProseMirrorNode; pos: number }> {
  const blocks = new Map<string, { node: ProseMirrorNode; pos: number }>()
  doc.nodesBetween(from, to, (node, pos) => {
    if (!isBlock(node) || pos < from || pos + node.nodeSize > to) return !node.isTextblock
    blocks.set(String(node.attrs.id), { node, pos })
    return false
  })
  return blocks
}

/** The content of a range as complete blocks, ready to insert elsewhere. Blocks named in `skip` are left out. */
function blocksBetween(doc: ProseMirrorNode, from: number, to: number, skip?: ReadonlySet<string>): ProseMirrorNode[] {
  const blocks: ProseMirrorNode[] = [], { blockContainer, paragraph } = doc.type.schema.nodes
  doc.nodesBetween(from, to, (node, pos, parent) => {
    const whole = pos >= from && pos + node.nodeSize <= to, body = Boolean(parent && isBlock(parent) && parent.firstChild === node)
    if (isBlock(node) && skip?.has(String(node.attrs.id))) return false
    if (isBlock(node) && whole) blocks.push(node)
    else if (body && whole) blocks.push(blockContainer.create(null, node))
    else if (node.isTextblock) {
      const text = node.content.cut(Math.max(0, from - pos - 1), Math.min(node.content.size, to - pos - 1))
      if (text.size) blocks.push(blockContainer.create(null, body ? node.type.create(node.attrs, text) : paragraph.create(null, text)))
    } else return true
    return false
  })
  return blocks
}

/** Text, an image or another leaf. An empty paragraph has none. */
function hasContent(block: ProseMirrorNode): boolean {
  let found = false
  block.descendants(node => { found ||= node.isLeaf; return !found })
  return found
}

const textOf = (blocks: readonly ProseMirrorNode[]) => blocks.map(block => block.textBetween(0, block.content.size, "\n").trim()).join("\n")

/** Collects lost content and joins it into one conflict for each block and reason. */
function conflictList(prefix: string) {
  const found = new Map<string, StoredConflict>(), outlines = new Map<ProseMirrorNode, { id: string; pos: number }[]>()
  return {
    list: () => [...found.values()],
    add(reason: NoteSyncConflict["reason"], doc: ProseMirrorNode, pos: number, blocks: readonly ProseMirrorNode[]) {
      const $pos = doc.resolve(Math.min(pos, doc.content.size))
      let blockId: string | null = null
      for (let depth = $pos.depth; depth > 0 && blockId === null; depth--) if (isBlock($pos.node(depth))) blockId = String($pos.node(depth).attrs.id)
      const text = textOf(blocks), content = blocks.map(block => block.toJSON() as unknown)
      const known = blockId === null ? undefined : found.get(`${reason}/${blockId}`)
      if (known) {
        known.text = [known.text, text].filter(Boolean).join("\n")
        known.content.push(...content)
        return
      }
      let outline = outlines.get(doc)
      if (!outline) {
        const all: { id: string; pos: number }[] = []
        doc.descendants((node, at) => { if (isBlock(node)) all.push({ id: String(node.attrs.id), pos: at }); return !node.isTextblock })
        outlines.set(doc, outline = all)
      }
      const before = outline.filter(block => block.pos < pos).slice(-64).map(block => block.id).reverse()
      const near = blockId === null ? before : [blockId, ...before.filter(id => id !== blockId)]
      found.set(`${reason}/${blockId ?? `:${found.size}`}`, { id: `${prefix}:${found.size}`, reason, text, content, blockId, near })
    },
  }
}

/**
 * Undo the unsent edits, apply the received steps, and apply the unsent edits again at their new places.
 * Each repeated edit mirrors its undo step, so positions inside it survive and `history` keeps its undo.
 */
function rebase(state: EditorState, own: SyncState, version: number, received: readonly Step[], joined = new Set<Entry>()): {
  tr: Transaction; base: ProseMirrorNode; pending: Entry[]; repairs: Repair[]; conflicts: StoredConflict[]
} {
  const { pending } = own, { tr } = state, local = state.doc
  // `places` has one map for each entry, where `tr.mapping` has one for each part.
  const places = new Mapping(), originals: ProseMirrorNode[] = []
  let undone = 0
  const undoIndex: number[] = []
  for (let i = pending.length - 1; i >= 0; i--) {
    const entry = pending[i]
    if (joined.has(entry)) {
      tr.step(new ReplaceStep(entry.run!.from, entry.run!.from + entry.run!.size, Slice.empty))
      // History counts one step for each of its items. Empty steps keep the count.
      for (let extra = 1; extra < entry.count; extra++) tr.step(new ReplaceStep(0, 0, Slice.empty))
    } else for (let part: Part | null = entry.parts; part; part = part.previous) tr.step(part.inverted)
    undone += entry.count
    undoIndex[i] = undone - 1
    places.appendMap(entry.step.getMap().invert())
    originals[i] = tr.doc
  }

  let foreign: [number, number][] = []
  for (const step of received) {
    let failed: unknown
    try { failed = tr.maybeStep(step).failed } catch { failed = true }
    if (failed) throw new NoteSyncError("invalid-batch", "A received edit does not fit this document. Load the note again from the server.")
    if (!pending.length) continue
    const map = step.getMap()
    places.appendMap(map)
    foreign = mapRanges(foreign, map)
    map.forEach((_from, _to, from, to) => { if (to > from) foreign = joinRange(foreign, from, to) })
  }
  const base = tr.doc
  if (!pending.length) {
    keepSelection(tr, state, tr.mapping)
    return { tr, base, pending: [], repairs: [], conflicts: [] }
  }
  const foreignIds = new Set(received.flatMap(sliceIds))
  let foreignAt = tr.steps.length

  /** Text that the received steps inserted. It includes text that someone moved or joined to another block. */
  let foreignText: string | undefined
  const textIsElsewhere = (id: string, node: ProseMirrorNode) => {
    foreignText ??= received.map(step => {
      const { slice } = step as unknown as { slice?: Slice }
      return slice ? slice.content.textBetween(0, slice.content.size, "\n") : ""
    }).join("\n")
    // The other person moved the text as it was before the unsent edits.
    return [node, originals.length ? findBlock(originals[0], id)?.node : undefined].some(block => block?.textContent && foreignText!.includes(block.textContent))
  }

  const later = new Mapping(pending.map(entry => entry.step.getMap()))
  /** Did a dropped edit change a block of the local user? Then the version of the server can lack text of it. */
  const changedByDropped = (from: number, to: number, before: number) => dropped.some(({ index }) => {
    const rest = later.slice(index + 1, before)
    let inside = false
    pending[index].step.getMap().forEach((_from, _to, start, end) => { inside ||= Math.max(rest.map(start, 1), from) <= Math.min(rest.map(end, -1), to) })
    return inside
  })
  const kept: Entry[] = [], dropped: { index: number; reason: "target-removed" | "step-failed" }[] = []
  const swallowed: { doc: ProseMirrorNode; from: number; to: number }[] = [], moved = new Map<string, Repair>(), notRemoved = new Set<string>()
  for (let i = 0; i < pending.length; i++) {
    const entry = pending[i], original = originals[i], now = tr.doc
    const drop = (reason: "target-removed" | "step-failed") => {
      dropped.push({ index: i, reason })
      entry.step.getMap().forEach((from, to) => {
        if (to > from) for (const [id, { node }] of wholeBlocks(original, from, to)) if (reason === "step-failed" || textIsElsewhere(id, node)) notRemoved.add(id)
      })
    }
    const step = entry.step.map(places.slice(pending.length - i)) ?? followMovedBlock(entry.step, original, now, foreignIds)
    if (!step) { drop("target-removed"); continue }
    // Two people moved one block: keep the move that the server has, not a second copy of the block. A move is a
    // delete and an insert, so when the delete could not run, the insert would also make a copy.
    const copies = foreignIds.size || dropped.length
      ? sliceIds(entry.step).some(id => notRemoved.has(id) || (dropped.length || foreignIds.has(id)) && findBlock(now, id) && !findBlock(original, id)) : false
    if (copies) { drop("step-failed"); continue }
    // What this step takes with it. It counts only when the step runs.
    const taken: typeof swallowed = [], changed: Repair[] = [], elsewhere: string[] = []
    if (!entry.run) {
      const before: [number, number][] = [], after: [number, number][] = []
      entry.step.getMap().forEach((from, to) => { if (to > from) before.push([from, to]) })
      step.getMap().forEach((from, to) => { if (to > from) after.push([from, to]) })
      const known = new Map(before.flatMap(([from, to]) => [...wholeBlocks(original, from, to)]))
      const covered = new Set(after.flatMap(([from, to]) => [...wholeBlocks(now, from, to).keys()])), missing = [...known.keys()].filter(id => !covered.has(id))
      // A block that the delete no longer reaches stays in the note, so the delete did not work.
      if (missing.length) {
        if (blockPlaces(now, new Set(missing)).some(pos => !after.some(([from, to]) => pos >= from && pos < to))) { drop("step-failed"); continue }
        for (const id of missing) if (textIsElsewhere(id, known.get(id)!.node)) elsewhere.push(id)
      }
      if (after.length) {
        for (; foreignAt < tr.steps.length; foreignAt++) foreign = mapRanges(foreign, tr.mapping.maps[foreignAt])
        // The two ends of a delete can end up in different places, for example when a block moved away. Then the
        // range covers text that the user never selected, and the delete must not run.
        const back = places.slice(pending.length - i).invert()
        const wasSelected = (from: number, to: number): boolean => {
          const start = back.map(from, 1), end = back.map(to - 1, 1), middle = (from + to) >> 1
          if (![start, end].every(old => before.some(range => old >= range[0] && old < range[1]))) return false
          // A long piece that kept its length is still whole. Look at each letter of a short one.
          return to - from === 1 || (to - from > 256 && end - start === to - from - 1) || (wasSelected(from, middle) && wasSelected(middle, to))
        }
        const arrived = after.flatMap(([from, to]) => foreign.map(([start, end]): [number, number] => [Math.max(start, from), Math.min(end, to)]).filter(([start, end]) => end > start))
        if (after.some(([from, to]) => !leavesBetween(now, from, to, arrived).every(piece => wasSelected(...piece)))) { drop("step-failed"); continue }
        let unseen = arrived
        for (const [from, to] of after) {
          for (const [id, { node, pos }] of wholeBlocks(now, from, to)) {
            const was = known.get(id)
            if (was && !was.node.eq(node) && !changedByDropped(was.pos, was.pos + was.node.nodeSize, i)) changed.push({ id, was: was.node, now: node })
            // A block that someone split off holds text that is not new. Report the block, not only the new part.
            if (!was && foreignIds.has(id)) unseen = joinRange(unseen, pos, pos + node.nodeSize)
          }
        }
        for (const [from, to] of unseen) taken.push({ doc: now, from, to })
      }
    }

    const first = undoIndex[i], shift = entry.run ? StepMap.offset((step as ReplaceStep).from - entry.run.from) : null
    let next: Entry
    const single = entry.count === 1 || joined.has(entry)
    let refused: unknown
    try { refused = (single ? tr.maybeStep(step) : step.apply(now)).failed } catch { refused = true }
    if (refused) { drop("step-failed"); continue }
    swallowed.push(...taken)
    for (const repair of changed) moved.set(repair.id, repair)
    for (const id of elsewhere) notRemoved.add(id)
    if (single) {
      mirror(tr, first)
      next = entryOf(step, step.invert(now), entry.seq)
    } else {
      const parts: Part[] = []
      for (let part: Part | null = entry.parts; part; part = part.previous) parts.push(part)
      let previous: Part | null = null
      for (let j = parts.length - 1, index = first; j >= 0; j--, index--) {
        const part = parts[j].step.map(shift!), at: ProseMirrorNode = tr.doc
        let failed: unknown = !part
        try { failed ||= tr.maybeStep(part!).failed } catch { failed = true }
        // The whole run fits but this part of it does not: start again with each run as one step.
        if (failed) return rebase(state, own, version, received, new Set(pending.filter(({ run, count }) => run && count > 1)))
        mirror(tr, index)
        previous = { step: part!, inverted: part!.invert(at), previous }
      }
      next = { ...entry, step, run: { from: (step as ReplaceStep).from, size: entry.run!.size }, parts: previous!, json: undefined }
    }
    places.appendMap(step.getMap(), pending.length - 1 - i)
    kept.push(next)
  }

  const conflicts = conflictList(`${own.clientId}:${version}`)
  const lost: { from: number; to: number; reason: "target-removed" | "step-failed" }[] = []
  for (const { index, reason } of dropped) {
    const rest = later.slice(index + 1), { step, run } = pending[index]
    // The user typed something and removed it again.
    if (run && !run.size) continue
    let inserts = false, removes = false
    step.getMap().forEach((from, to, start, end) => {
      removes ||= to > from
      if (end <= start) return
      inserts = true
      const range = { from: rest.map(start, 1), to: rest.map(end, -1), reason }
      if (range.to > range.from) lost.push(range)
    })
    // Text that the user had removed again is not a loss. A lost format or delete has no text to show.
    if (!inserts || removes) conflicts.add(reason, local, rest.map(touched(step)?.[0] ?? 0), [])
  }
  lost.sort((a, b) => a.from - b.from)
  let reached = 0
  for (const { from, to, reason } of lost) {
    if (to <= reached) continue
    const blocks = blocksBetween(local, Math.max(from, reached), to)
    reached = to
    // A block that the other person only moved is still in the note.
    const missing = blocks.filter(block => !(dropped.length && foreignIds.has(String(block.attrs.id)) && findBlock(tr.doc, String(block.attrs.id))?.node.eq(block)))
    conflicts.add(reason, local, from, missing)
  }
  // A parent comes before a block that was moved into it: the repair of the child changes the parent.
  const repairs = [...moved.values()].filter(({ id, was }) => findBlock(tr.doc, id)?.node.eq(was)).sort((a, b) => b.was.nodeSize - a.was.nodeSize), repaired = new Set(repairs.map(repair => repair.id))
  for (const { doc, from, to } of swallowed) {
    const blocks = blocksBetween(doc, from, to, repaired).filter(hasContent)
    if (blocks.length) conflicts.add("unseen-removed", doc, from, blocks)
  }

  keepSelection(tr, state, places)
  return { tr: tr.setMeta("rebased", undone), base, pending: kept, repairs, conflicts: conflicts.list() }
}

/** A caret stays before text that arrives at the same place, as it does while the user types. */
function keepSelection(tr: Transaction, { selection, storedMarks }: EditorState, places: Mapping) {
  if (selection instanceof TextSelection) {
    const anchor = places.map(selection.anchor, -1), head = places.map(selection.head, -1)
    if (tr.selection.anchor !== anchor || tr.selection.head !== head) tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head), -1))
  } else tr.setSelection(selection.map(tr.doc, places))
  if (storedMarks) tr.setStoredMarks(storedMarks)
}

function mirror(tr: Transaction, undoIndex: number) {
  (tr.mapping as unknown as { setMirror(a: number, b: number): void }).setMirror(undoIndex, tr.steps.length - 1)
}

/** Each piece of text, image or other leaf in a range, without the parts in `except`. */
function leavesBetween(doc: ProseMirrorNode, from: number, to: number, except: readonly [number, number][]): [number, number][] {
  const pieces: [number, number][] = []
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isLeaf) return true
    const end = Math.min(to, pos + node.nodeSize)
    for (let at = Math.max(from, pos); at < end;) {
      const hole = except.find(range => range[0] <= at && range[1] > at)
      const next = hole ? hole[1] : Math.min(end, ...except.filter(range => range[0] > at).map(range => range[0]))
      if (!hole) pieces.push([at, next])
      at = next
    }
    return false
  })
  return pieces
}

function mapRanges(ranges: [number, number][], map: StepMap): [number, number][] {
  return ranges.flatMap(([from, to]): [number, number][] => {
    const start = map.map(from, 1), end = map.map(to, -1)
    return end > start ? [[start, end]] : []
  })
}

/** Add a range, so that no two ranges overlap. */
function joinRange(ranges: [number, number][], from: number, to: number): [number, number][] {
  const apart = ranges.filter(([start, end]) => {
    if (end < from || start > to) return true
    from = Math.min(from, start)
    to = Math.max(to, end)
    return false
  })
  return [...apart, [from, to]]
}

/** An edit inside a block that someone moved goes to the new place when the block is otherwise unchanged. */
function followMovedBlock(step: Step, original: ProseMirrorNode, now: ProseMirrorNode, foreignIds: ReadonlySet<string>): Step | null {
  const range = touched(step)
  if (!range) return null
  const $from = original.resolve(range[0])
  for (let depth = $from.sharedDepth(range[1]); depth > 0; depth--) {
    const node = $from.node(depth)
    if (!isBlock(node)) continue
    const target = foreignIds.has(String(node.attrs.id)) ? findBlock(now, String(node.attrs.id)) : null
    return target?.node.eq(node) ? step.map(StepMap.offset(target.pos - $from.before(depth))) : null
  }
  return null
}

/** The local user moved a block while others edited it. The move carried the old content, so put the edits back. */
function repairMovedBlocks(state: EditorState, repairs: readonly Repair[]): Transaction | null {
  const { tr } = state
  for (const { id, was, now } of repairs) {
    const target = findBlock(tr.doc, id)
    if (!target?.node.eq(was)) continue
    if (!was.sameMarkup(now)) { tr.replaceWith(target.pos, target.pos + target.node.nodeSize, now); continue }
    const start = was.content.findDiffStart(now.content), end = was.content.findDiffEnd(now.content)
    if (start === null || !end) continue
    const overlap = Math.max(0, start - Math.min(end.a, end.b)), at = target.pos + 1
    tr.replace(at + start, at + end.a + overlap, now.slice(start, end.b + overlap))
  }
  return tr.docChanged ? tr.setMeta("addToHistory", false) : null
}

// ---------------------------------------------------------------------------------------------
// The parts below createNoteSync
// ---------------------------------------------------------------------------------------------

function parseSteps(schema: Schema, steps: readonly unknown[]): Step[] {
  try {
    return steps.map(step => Step.fromJSON(schema, step))
  } catch {
    // The original error can quote the document, so it does not travel with this one.
    throw new NoteSyncError("invalid-batch", "An edit has a format that this editor cannot read. Update the editor, then load the note again.")
  }
}

/**
 * One transaction that applies the batches after the current version and moves the unsent edits on top.
 * Dispatch it before the state changes. A batch of this client that was in flight becomes confirmed.
 */
export function receiveNoteBatches(state: EditorState, batches: readonly NoteSyncBatch[]): { transaction: Transaction; conflicts: NoteSyncConflict[] } {
  let own = syncState(state)
  const received: Step[] = [], { schema } = state
  let { version } = own
  for (const batch of batches) {
    if (batch.version < version) continue
    if (batch.version > version) throw new NoteSyncError("version-gap", `The server answered from version ${batch.version}, but this note is at version ${version}. Load the note again. Unsent edits stay in the storage.`)
    if (batch.clientId === own.clientId && own.pending.length && own.pending[0].seq === batch.seq) {
      if (received.length) throw new NoteSyncError("invalid-batch", "The server returned an edit of this client after edits that it did not know. Load the note again.")
      const count = own.pending.findIndex(entry => entry.seq !== batch.seq), sent = own.pending.slice(0, count < 0 ? undefined : count), rest = own.pending.slice(sent.length)
      if (sent.length !== batch.steps.length) throw new NoteSyncError("invalid-batch", "The server has another version of an edit of this client. Give each editor its own client id, and load the note again.")
      const base = rest.length ? sent.reduce((doc, { step }) => step.apply(doc).doc!, own.base) : state.doc
      own = { ...own, base, pending: rest, seq: Math.max(own.seq, batch.seq), bytes: rest.reduce((sum, entry) => sum + entry.bytes, 0) }
    } else {
      received.push(...parseSteps(schema, batch.steps))
      if (batch.clientId === own.clientId) own = { ...own, seq: Math.max(own.seq, batch.seq) }
    }
    version++
  }
  if (!received.length) {
    const transaction = state.tr.setMeta("addToHistory", false).setMeta(syncKey, { state: { ...own, version }, repairs: [] })
    return { transaction, conflicts: [] }
  }
  // Each repeated edit copies the list of top-level blocks. Past the budget a run of typing becomes one undo step.
  const parts = own.pending.reduce((sum, entry) => sum + entry.count, 0)
  const heavy = parts * (state.doc.firstChild?.childCount ?? 0) > REBASE_COPIES ? own.pending.filter(entry => entry.run && entry.count > 1) : []
  const { tr, base, pending, repairs, conflicts } = rebase(state, own, version, received, new Set(heavy))
  const next: SyncState = { ...own, version, base, pending, bytes: pending.reduce((sum, entry) => sum + entry.bytes, 0) }
  return { transaction: tr.setMeta("addToHistory", false).setMeta(syncKey, { state: next, repairs }), conflicts }
}

/**
 * The next batch to push, or null. The answer stays the same until `receiveNoteBatches` confirms or moves it,
 * so a retry after a lost answer is safe. Later edits go into the batch after it.
 */
export function nextNoteBatch(state: EditorState, limit = MAX_BATCH_STEPS): NoteSyncBatch | null {
  const { clientId, version, seq, pending } = syncState(state)
  if (!pending.length) return null
  if (pending[0].seq === null) for (const entry of pending.slice(0, Math.max(1, Math.min(limit, MAX_BATCH_STEPS)))) entry.seq = seq + 1
  const sent = pending.filter(entry => entry.seq === pending[0].seq)
  return { clientId, seq: pending[0].seq!, version, steps: sent.map(entry => entry.step.toJSON() as unknown) }
}

/**
 * An in-memory server for tests, demos and one process. A real server must store the document, the batch and the
 * last `seq` of the client in one commit, and must check the permission of the caller before each call.
 * The log is never shortened here, so memory grows with the number of edits.
 */
export function createNoteAuthority(options: { doc: ProseMirrorNode; version?: number }): NoteSyncTransport & { readonly doc: ProseMirrorNode; readonly version: number } {
  const start = options.version ?? 0, log: NoteSyncBatch[] = [], clients = new Map<string, number>()
  let { doc } = options
  const version = () => start + log.length
  const invalid = (message: string) => new NoteSyncError("invalid-batch", message)
  return {
    get doc() { return doc },
    get version() { return version() },
    async pull(since) {
      return { version: version(), batches: log.slice(Math.max(0, since - start)) }
    },
    async push(batch) {
      if (!batch || typeof batch !== "object" || typeof batch.clientId !== "string" || !batch.clientId || !isCount(batch.seq) || !isCount(batch.version)
        || !Array.isArray(batch.steps) || !batch.steps.length || batch.steps.length > MAX_BATCH_STEPS) {
        throw invalid(`A batch needs a client id, a sequence number, a version and 1 to ${MAX_BATCH_STEPS} steps.`)
      }
      const { clientId, seq } = batch, json = JSON.stringify(batch.steps)
      if (seq <= (clients.get(clientId) ?? -1)) {
        const stored = log.findLast(entry => entry.clientId === clientId && entry.seq === seq)
        if (!stored || JSON.stringify(stored.steps) !== json) throw invalid("Two editors use one client id. Give each editor its own id.")
        return { status: "accepted", version: version() }
      }
      if (batch.version !== version()) return { status: "behind", version: version() }
      const copy = JSON.parse(json) as unknown[]
      let next = doc, changed: [number, number][] = []
      for (const step of parseSteps(doc.type.schema, copy)) {
        try { next = step.apply(next).doc! } catch { next = null! }
        if (!next) throw invalid("A step does not fit the document. Pull, rebase and send the batch again.")
        const map = step.getMap(), range = touched(step)
        changed = changed.map(([from, to]) => [map.map(from, -1), map.map(to, 1)])
        if (range) changed.push([map.map(range[0], -1), map.map(range[1], 1)])
      }
      try {
        // `replace` checks the nodes along its path. Blocks that arrived in a step still need a full check.
        const group = next.childCount === 1 ? next.firstChild! : next, inside = group === next ? 0 : 1
        if (!group.type.validContent(group.content)) throw new RangeError()
        group.forEach((node, offset) => {
          const from = offset + inside
          if (changed.some(range => range[0] <= from + node.nodeSize && range[1] >= from)) node.check()
        })
      } catch { throw invalid("The batch makes a document that the schema does not allow.") }
      doc = next
      log.push({ clientId, seq, version: batch.version, steps: copy })
      clients.set(clientId, seq)
      return { status: "accepted", version: version() }
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------------------------

/**
 * `<key>/head` names the other two values and is the commit point of a save. A value that a head names is never
 * written again, so a crash between two writes leaves the older record complete.
 */
type Head = {
  v: 1; clientId: string; session: string; version: number
  /** Number of the `base` and the `pending` value. The base is older when only the edits changed. */
  base: number; pending: number
  unsent: number
  /** The batch that was in flight, or null. */
  seq: number | null
  /** The last confirmed number, so that a clock that goes back cannot repeat one. */
  lastSeq: number
  conflicts: StoredConflict[]
  /** Values that this save replaced. The next save deletes them if a crash came first. */
  trash: string[]
}

const damaged = () => new NoteSyncError("storage-failed", "The saved copy of this note is damaged. Load the note from the server. Nothing was deleted.")

function parseHead(text: string): Head {
  let head: Head
  try { head = JSON.parse(text) as Head } catch { throw damaged() }
  if (head?.v !== 1 || typeof head.clientId !== "string" || ![head.version, head.base, head.pending, head.unsent, head.lastSeq].every(isCount) || !Array.isArray(head.conflicts) || !Array.isArray(head.trash)) throw damaged()
  return head
}

/**
 * Read a saved note. Build the state from `doc` with `noteSyncPlugin(saved)`, then apply the `pending` steps in one
 * transaction and create the sync. Returns null when nothing is saved. A damaged record throws and stays in place.
 */
export async function loadNoteSync(storage: NoteSyncStorage, key: string, schema: Schema): Promise<{ clientId: string; version: number; doc: ProseMirrorNode; pending: Step[] } | null> {
  const read = async (name: string) => {
    try { return await storage.get(`${key}/${name}`) } catch (cause) {
      throw new NoteSyncError("storage-failed", "The saved copy of this note could not be read. Try again.", { cause })
    }
  }
  const text = await read("head")
  if (text === null) return null
  const head = parseHead(text), [base, record] = [await read(`base/${head.base}`), await read(`pending/${head.pending}`)]
  try {
    const { since, pending } = JSON.parse(record!) as { since: unknown[][]; pending: [number | null, unknown][] }
    let doc = schema.nodeFromJSON(JSON.parse(base!))
    for (const step of since.flat()) doc = Step.fromJSON(schema, step).apply(doc).doc!
    let end = doc
    const steps = pending.map(([seq, json]) => {
      const step = Step.fromJSON(schema, json)
      end = step.apply(end).doc!
      loadedSteps.set(step, { seq, session: head.session, lastSeq: head.lastSeq })
      return step
    })
    end.check()
    // Without unsent edits the old id has no purpose, and a new one cannot repeat a number.
    return { clientId: steps.length ? head.clientId : randomId(), version: head.version, doc, pending: steps }
  } catch { throw damaged() }
}

// ---------------------------------------------------------------------------------------------
// createNoteSync
// ---------------------------------------------------------------------------------------------

/** The lost content as new blocks after the nearest block that still exists, or null when there is none. */
function restoreConflict(state: EditorState, conflict: StoredConflict): Transaction | null {
  const ends = new Map<string, number>(), used = new Set<string>()
  state.doc.descendants((node, pos) => { if (isBlock(node)) ends.set(String(node.attrs.id), pos + node.nodeSize); return !node.isTextblock })
  const fresh = (node: ProseMirrorNode): ProseMirrorNode => {
    const content: ProseMirrorNode[] = []
    node.forEach(child => content.push(child.isText ? child : fresh(child)))
    const { id } = node.attrs, copy = isBlock(node) && (!id || ends.has(String(id)) || used.has(String(id)))
    if (id) used.add(String(id))
    const attrs = copy ? { ...node.attrs, id: randomId() } : node.attrs
    return node.type.create(attrs, content, node.marks)
  }
  try {
    const blocks = conflict.content.map(json => fresh(state.schema.nodeFromJSON(json)))
    if (!blocks.length) return null
    for (const block of blocks) block.check()
    const near = conflict.near.find(id => ends.has(id))
    return closeHistory(state.tr).insert(near === undefined ? 1 : ends.get(near)!, blocks)
  } catch { return null }
}

/**
 * Keep one mounted note in sync. It starts online and pulls at once; call `setOnline(false)` right after it to
 * start offline. Editing never waits for the network or the storage. A transport that never answers holds the loop
 * until `setOnline(false)` or `close()`, so give your requests a time limit.
 */
export function createNoteSync(options: {
  view: NoteSyncView
  transport: NoteSyncTransport
  storage?: NoteSyncStorage
  /** Prefix of the storage keys. It must name one note, and one open editor at a time. */
  key?: string
  onStatus?(status: NoteSyncStatus): void
  onConflict?(conflict: NoteSyncConflict): void
  limits?: Partial<NoteSyncLimits>
}): NoteSync {
  const { view, transport, storage, key = "open-note-editor" } = options, limits = { ...DEFAULT_LIMITS, ...options.limits }
  const { session } = syncState(view.state), listeners = (syncKey.get(view.state)!.spec.noteSyncListeners as Listeners)
  let online = true, closed = false, ended: Promise<void> | null = null
  let conflicts: readonly StoredConflict[] = []
  /** `stop` needs the host. `failure` passes: the loop tries again. */
  let stop: NoteSyncError | null = null, failure: NoteSyncError | null = null, storageError: NoteSyncError | null = null
  let news = 1, pulled = 0, serverVersion = 0, attempts = 0, hurry = false, cut = false
  let request: AbortController | null = null, saveTimer: ReturnType<typeof setTimeout> | undefined
  let waiting: (() => void)[] = []
  let wake = () => {}, woken = new Promise<void>(resolve => { wake = resolve })
  const poke = () => { wake(); woken = new Promise<void>(resolve => { wake = resolve }) }
  /** An error in a callback of the host must not look like a network error. */
  const tell = <T>(callback: ((value: T) => void) | undefined, value: T) => {
    try { callback?.(value) } catch (error) { queueMicrotask(() => { throw error }) }
  }

  /** A host that puts another note into the same editor must not mix the two notes. */
  const checkNote = () => {
    if (syncState(view.state).session !== session) throw stop = new NoteSyncError("version-gap", "The editor holds another note now. Close this sync, and mount one editor for each note.")
  }

  // --- Status ---

  const full = ({ pending, bytes }: SyncState) => pending.length >= limits.pendingSteps || bytes >= limits.pendingBytes
  const crowded = () => conflicts.length >= limits.conflicts
  const status = (): NoteSyncStatus => {
    const own = syncState(view.state), { version, pending } = own
    const durable = (!pending.length || Boolean(saved?.complete && saved.pending === pending)) && (!conflicts.length || saved?.conflicts === conflicts)
    const limit = full(own) ? new NoteSyncError("outbox-full", `${pending.length} edits wait for the server. Go online, or copy the note. New edits are not saved on this device.`)
      : crowded() ? new NoteSyncError("outbox-full", `${conflicts.length} conflicts wait for a decision. Restore or discard some of them.`) : null
    return {
      phase: closed ? "closed" : stop || limit ? "blocked" : !online || failure ? "offline" : pending.length || pulled !== news ? "syncing" : "synced",
      version, pendingSteps: pending.length, durable, error: stop ?? limit ?? storageError ?? failure,
    }
  }
  let last: NoteSyncStatus | null = null
  const report = () => {
    const next = status()
    if (last && last.phase === next.phase && last.version === next.version && last.pendingSteps === next.pendingSteps && last.durable === next.durable
      && last.error?.code === next.error?.code && last.error?.message === next.error?.message) return
    last = next
    tell(options.onStatus, next)
  }

  // --- Storage ---

  let stored: Head | null = null, saved: { pending: readonly Entry[]; conflicts: readonly StoredConflict[]; complete: boolean } | null = null
  let opened = false, adopted = false, trash: string[] = [], baseVersion: number | null = null, baseTime = 0
  /** Confirmed batches after the stored base, so that a save does not write the whole document each time. */
  let since: { version: number; steps: string; count: number }[] = []

  async function open() {
    const text = await storage!.get(`${key}/head`), head = text === null ? null : parseHead(text)
    if (head?.unsent && head.session !== session) {
      throw new NoteSyncError("storage-failed", "The storage has unsent edits of an earlier session. Open the note with loadNoteSync and apply its pending steps first.")
    }
    if (head && !adopted) conflicts = [...head.conflicts, ...conflicts]
    adopted = opened = true
    stored = head
    saved = null
    trash = head?.trash ?? []
    baseVersion = null
  }

  async function write() {
    if (!storage || stop?.code === "storage-failed") return
    try {
      checkNote()
      if (!opened) await open()
      const own = syncState(view.state), seq = own.pending[0]?.seq ?? null, lost = conflicts
      if (saved?.pending === own.pending && saved.conflicts === lost && stored!.version === own.version && stored!.seq === seq) { storageError = null; return }
      const number = (stored?.pending ?? 0) + 1, old = trash.slice(-1_000)
      let steps = since.filter(batch => batch.version >= (baseVersion ?? Infinity) && batch.version < own.version), base = stored?.base ?? 0
      const large = steps.reduce((sum, batch) => sum + batch.count + batch.steps.length / 5_000, 0) >= BASE_STEPS && Date.now() - baseTime >= BASE_INTERVAL_MS
      const whole = baseVersion === null || steps.length !== own.version - baseVersion || large
      if (whole) {
        if (stored) old.push(`${key}/base/${base}`)
        base = number
        steps = []
        await storage.set(`${key}/base/${base}`, JSON.stringify(own.base.toJSON()))
      }
      // The oldest edits fit below the limit, and a record that ends early is still a complete document. A batch
      // in flight is always saved completely, or a restart could not recognize it.
      let count = 0
      for (let bytes = 0; count < own.pending.length; count++) {
        bytes += own.pending[count].bytes
        if (own.pending[count].seq === null && (count >= limits.pendingSteps || bytes > limits.pendingBytes)) break
      }
      const pending = own.pending.slice(0, count).map(entry => `[${entry.seq},${stepJson(entry)}]`)
      await storage.set(`${key}/pending/${number}`, `{"since":[${steps.map(batch => batch.steps).join()}],"pending":[${pending.join()}]}`)
      if (stored) old.push(`${key}/pending/${stored.pending}`)
      const head: Head = { v: 1, clientId: own.clientId, session: own.session, version: own.version, base, pending: number, unsent: count, seq, lastSeq: own.seq, conflicts: [...lost], trash: old }
      // When this write fails nobody knows which head is stored, so the next save reads it first.
      opened = false
      await storage.set(`${key}/head`, JSON.stringify(head))
      opened = true
      stored = head
      saved = { pending: own.pending, conflicts: lost, complete: count === own.pending.length }
      if (whole) { baseVersion = own.version; baseTime = Date.now(); since = since.filter(batch => batch.version >= own.version) }
      storageError = null
      trash = old
      // The save is complete here. A delete that fails is repeated after the next save.
      try { for (const name of old) await storage.delete(name); trash = [] } catch { /* See `trash`. */ }
    } catch (cause) {
      if (cause instanceof NoteSyncError) stop = cause
      else storageError = new NoteSyncError("storage-failed", "This device could not save the note. Free some space. The next edit tries again.", { cause })
    } finally { report() }
  }
  /** One write at a time, each with the newest state. */
  let saves = Promise.resolve()
  const save = () => {
    clearTimeout(saveTimer)
    saveTimer = undefined
    return saves = saves.then(write)
  }
  const saveSoon = () => { if (storage && !closed) saveTimer ??= setTimeout(save, SAVE_DELAY_MS) }

  /**
   * After a crash the stored record must recognize this batch when the server returns it. If it does not, the
   * restart would send the same edits a second time.
   */
  const mayPush = (batch: NoteSyncBatch) => !storage || (opened && (!stored?.unsent || (stored.seq === batch.seq && stored.version === batch.version)))

  // --- Sync loop ---

  async function call<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = request = new AbortController()
    if (closed || !online) controller.abort()
    controller.signal.throwIfAborted()
    try {
      return await Promise.race([run(controller.signal), new Promise<never>((_, reject) => { controller.signal.addEventListener("abort", () => reject(controller.signal.reason)) })])
    } finally { request = null }
  }

  /** Never touch the document while an input method composes text. */
  const composed = async () => { while (view.composing && !closed) await woken }

  function receive(batches: readonly NoteSyncBatch[]) {
    checkNote()
    const { version } = syncState(view.state), { transaction, conflicts: found } = receiveNoteBatches(view.state, batches)
    const added = batches.filter(batch => batch.version >= version)
    if (!added.length) return
    try { view.dispatch(transaction) } catch (error) { tell(() => { throw error }, null) }
    if (syncState(view.state).version !== version + added.length) throw new NoteSyncError("invalid-batch", "The editor did not accept the received edits. Check the plugins that filter transactions.")
    // A list that no save could use for this long is dropped. The next save then writes the whole document.
    if (since.length > 10 * BASE_STEPS) since = []
    if (storage) for (const batch of added) since.push({ version: batch.version, steps: JSON.stringify(batch.steps), count: batch.steps.length })
    if (found.length) conflicts = [...conflicts, ...found as StoredConflict[]]
    for (const conflict of found) tell(options.onConflict, conflict)
    saveSoon()
    report()
  }

  async function pull() {
    const seen = news, { version } = syncState(view.state)
    const answer = await call(signal => transport.pull(version, signal))
    if (!isCount(answer?.version) || !Array.isArray(answer.batches) || !answer.batches.every(batch => isCount(batch?.version) && Array.isArray(batch.steps))) {
      throw new NoteSyncError("transport-failed", "The server sent an answer that is not a list of batches. Check the transport.")
    }
    if (answer.version < Math.max(serverVersion, version)) throw new NoteSyncError("transport-failed", `The server answered with version ${answer.version}, which is older than this note. It will be asked again.`)
    serverVersion = answer.version
    const batches = answer.batches.filter(batch => batch.version >= version)
    if (!batches.length && answer.version > version) throw new NoteSyncError("version-gap", `The server no longer has the edits after version ${version}. Load the note again. Unsent edits stay in the storage.`)
    for (let i = 0; i < batches.length && !closed && !crowded();) {
      const start = i
      for (let steps = 0; i < batches.length && (i === start || steps + batches[i].steps.length <= RECEIVE_STEPS); i++) steps += batches[i].steps.length
      await composed()
      if (!closed) receive(batches.slice(start, i))
      // A long absence brings many edits. Let the page draw between two groups.
      if (i < batches.length) await new Promise(resolve => setTimeout(resolve))
    }
    if (syncState(view.state).version >= answer.version) pulled = seen
  }

  async function push() {
    const batch = nextNoteBatch(view.state, limits.batchSteps)!
    if (storage) await save()
    if (!mayPush(batch)) throw stop ?? storageError
    const answer = await call(signal => transport.push(batch, signal))
    if (answer?.status !== "accepted" && answer?.status !== "behind" || !isCount(answer.version)) throw new NoteSyncError("transport-failed", "The server sent an answer that is not a push result. Check the transport.")
    serverVersion = Math.max(serverVersion, answer.version)
    if (answer.status === "accepted") {
      await composed()
      if (!closed) receive([batch])
    } else if (answer.version <= batch.version) throw new NoteSyncError("transport-failed", `The server is at version ${answer.version} and refused an edit for version ${batch.version}. It will be asked again.`)
    if (serverVersion > syncState(view.state).version) news++
  }

  const settle = () => { for (const resolve of waiting.splice(0)) resolve() }

  async function run() {
    await null
    if (storage) await save()
    while (!closed) {
      if (!online || stop || crowded() || (pulled === news && !syncState(view.state).pending.length)) {
        report()
        settle()
        await woken
        continue
      }
      report()
      hurry = cut = false
      try {
        checkNote()
        if (pulled !== news) await pull()
        else await push()
        failure = null
        attempts = 0
      } catch (cause) {
        // The result of a failed request is unknown. Ask the server first, then send again.
        news++
        if (closed || !online || cut) continue
        const { code } = (cause ?? {}) as { code?: string }
        if (code === "invalid-batch" || code === "version-gap") {
          stop = cause instanceof NoteSyncError ? cause : new NoteSyncError(code, "The server refused the edits of this note. Load the note again. Unsent edits stay in the storage.", { cause })
        } else if (code !== "storage-failed") {
          failure = cause instanceof NoteSyncError ? cause : new NoteSyncError("transport-failed", "The server could not be reached. It will be asked again.", { cause })
        }
        report()
        settle()
        if (stop) continue
        let due = false
        const delay = Math.min(30_000, 1_000 * 2 ** attempts++) * (0.5 + Math.random() / 2), timer = setTimeout(() => { due = true; poke() }, delay)
        while (!due && !hurry && online && !closed) await woken
        clearTimeout(timer)
      }
    }
    settle()
  }

  const onEdit = () => { if (syncState(view.state).pending !== saved?.pending) saveSoon(); report(); poke() }
  /** Ask the server again now, also after an error that stopped the loop. */
  const restart = () => {
    news++
    hurry = true
    stop = null
    poke()
  }
  listeners.add(onEdit)
  const loop = run()

  return {
    status,
    conflicts: () => [...conflicts],
    resolve(id, action) {
      const conflict = conflicts.find(entry => entry.id === id)
      if (!conflict || closed) return false
      if (action === "restore") {
        const before = view.state, transaction = view.composing ? null : restoreConflict(before, conflict)
        if (!transaction) return false
        view.dispatch(transaction)
        if (view.state.doc === before.doc) return false
      }
      conflicts = conflicts.filter(entry => entry !== conflict)
      saveSoon()
      report()
      poke()
      return true
    },
    setOnline(next) {
      if (closed || online === next) return
      online = next
      if (next) restart()
      else { cut = true; request?.abort(); poke() }
      report()
    },
    async flush() {
      if (closed) return status()
      const done = new Promise<void>(resolve => { waiting.push(resolve) })
      restart()
      await save()
      await done
      await saves
      return status()
    },
    notify() { if (!closed) restart() },
    close() {
      return ended ??= (async () => {
        closed = true
        request?.abort()
        poke()
        await loop
        await save()
        listeners.delete(onEdit)
        report()
      })()
    },
  }
}
