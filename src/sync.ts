/**
 * Optional offline sync for one note. A central server orders the edits; this file keeps the local
 * queue, rebases it, survives restarts, and reports each edit that could not be kept.
 *
 * What it promises: after a sync every client has the document of the server, and each piece of text
 * is in that document, was removed by someone who had seen it, or is in a `NoteSyncConflict`.
 * What the host owns: the server, permission checks, the storage, and one open sync for each storage key.
 */
import { closeHistory } from "@tiptap/pm/history"
import { Fragment, Slice, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model"
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state"
import { AttrStep, Mapping, ReplaceStep, Step, StepMap, Transform } from "@tiptap/pm/transform"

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

/** `pendingBytes` counts the characters of the unsent edits as JSON, plus 16 for each edit that undo keeps. */
export type NoteSyncLimits = { pendingSteps: number; pendingBytes: number; batchSteps: number; conflicts: number }

export type NoteSync = {
  status(): NoteSyncStatus
  /** All unresolved conflicts. Those of an earlier session appear after the storage was read. */
  conflicts(): NoteSyncConflict[]
  /** Restore puts the content back as new blocks in one undo step. Returns false when nothing changed. */
  resolve(id: string, action: "restore" | "discard"): boolean
  setOnline(online: boolean): void
  /**
   * Save now, try to sync now, and return the status after that attempt. It also tries again after an error that
   * blocked the sync. While the user composes text online, it waits for the end of the composition.
   */
  flush(): Promise<NoteSyncStatus>
  /** The server has news, or a composition ended in a view that is not an `EditorView`. It does not end `blocked`. */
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
/** Characters of one run as JSON. A run is one step, and a server can refuse a request that is too large. */
const RUN_BYTES = 256_000
/** What one edit inside a run counts for in the byte limit, because undo keeps each edit in memory. */
const PART_BYTES = 16
/** Ids of own blocks that an undo may remove for good. After that many newer ones, an undo keeps the block. */
const MADE_BLOCKS = 10_000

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
  addToHistory: boolean
  /** True for text of another person that this client put back, after a move of the user or after an undo. */
  repair?: boolean
  /** True for the insert of a block that another person had moved too. An undo of it would remove their block. */
  shared?: boolean
  /** True when it belongs to the entry before it, as the insert of a move does. A batch does not end between the two. */
  tied?: boolean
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
type Ranges = readonly (readonly [number, number])[]
/** Steps of a transaction with the same number belong together: the first deletes a block, the second inserts it again elsewhere. */
type Moves = readonly (readonly [number, number])[]
/** Numbers of the steps of `shared` entries. */
type Shared = readonly number[]
/** `now` is null when the block goes away. */
type Repair = { id: string; was: ProseMirrorNode; now: ProseMirrorNode | null }
/** Text of the last confirmed document: its start in its block there, and its position now, or the last one before it was deleted. */
type Piece = { at: number; text: string; pos: number | null; id: string | null; offset: number }
/** Text that the user typed at `from` and then moved, or that the rebase put into another block. It is at `to` before step `next`. */
type Strayed = { index: number; text: string; from: number; to: number; next: number }
type Listeners = Set<(composed: boolean) => void>
/** `near`: ids of the block and the blocks before it, nearest first. Restore uses the first that still exists. */
type StoredConflict = NoteSyncConflict & { near: string[] }

const syncKey = new PluginKey<SyncState>("openNoteEditorSync")
/** Steps that `loadNoteSync` returned, so the replay keeps the batch that was in flight before the restart. */
const loadedSteps = new WeakMap<Step, { seq: number | null; session: string; lastSeq: number }>()

const randomId = () => Array.from(crypto.getRandomValues(new Uint32Array(3)), part => part.toString(36)).join("")
const isBlock = (node: ProseMirrorNode) => node.type.name === "blockContainer"
const idOf = (block: ProseMirrorNode) => String(block.attrs.id)
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isName = (value: unknown) => typeof value === "string" && value !== ""
const stepJson = (entry: Entry) => entry.json ??= JSON.stringify(entry.step.toJSON())

function syncState(state: EditorState): SyncState {
  const own = syncKey.getState(state)
  if (!own) throw new Error("This editor state has no noteSyncPlugin. Add it when you create the state.")
  return own
}

const removeRun = ({ run }: Entry) => new ReplaceStep(run!.from, run!.from + run!.size, Slice.empty)

/** The positions that a step reads or changes, or null for a step type that we do not know. */
function touched(step: Step): [number, number] | null {
  const { from, to, pos } = step as unknown as { from?: number; to?: number; pos?: number }
  if (typeof from === "number" && typeof to === "number") return [from, to]
  return typeof pos === "number" ? [pos, pos + 1] : null
}

const isInsert = (step: Step): step is ReplaceStep => step instanceof ReplaceStep && step.from === step.to

function entryOf(step: Step, inverted: Step, addToHistory: boolean, seq: number | null = null): Entry {
  const inserts = isInsert(step) && step.slice.size > 0
  const json = JSON.stringify(step.toJSON())
  return { step, run: inserts ? { from: step.from, size: step.slice.size } : null, parts: { step, inverted, previous: null }, count: 1, bytes: json.length, addToHistory, seq, json }
}

/** Length of a range as JSON, with one position on each side, so that text which joins its neighbour is not a new node. */
const jsonSize = (doc: ProseMirrorNode, from: number, to: number) => JSON.stringify(doc.slice(Math.max(0, from - 1), Math.min(doc.content.size, to + 1)).toJSON()).length

/** The text of a step that only types text without a format into text without a format. Each letter comes here, so it is fast. */
function plainText(step: Step, before: ProseMirrorNode): string | null {
  if (!isInsert(step)) return null
  const { firstChild, childCount } = step.slice.content
  return childCount === 1 && firstChild!.isText && !firstChild!.marks.length && !before.resolve(step.from).marks().length ? firstChild!.text! : null
}

/** Add the steps of a local transaction. An edit inside text that is still unsent joins the entry of that text. */
function appendLocal(own: SyncState, tr: Transaction): SyncState {
  const pending = own.pending.slice(), addToHistory = tr.getMeta("addToHistory") !== false
  let { bytes, session, seq } = own
  tr.steps.forEach((step, i) => {
    const before = tr.docs[i], after = tr.docs[i + 1] ?? tr.doc, inverted = step.invert(before)
    const loaded = loadedSteps.get(step), last = pending.at(-1), range = touched(step)
    if (loaded) { session = loaded.session; seq = Math.max(seq, loaded.lastSeq) }
    if (!loaded && range && last?.run && last.seq === null && last.bytes < RUN_BYTES && range[0] >= last.run.from && range[1] <= last.run.from + last.run.size) {
      const { from } = last.run, grown = after.content.size - before.content.size, size = last.run.size + grown
      const plain = plainText(step, before)
      // A format or an attribute can be long and still add no position.
      const cost = PART_BYTES + (plain === null ? Math.max(0, jsonSize(after, range[0], range[1] + grown) - jsonSize(before, ...range)) : JSON.stringify(plain).length)
      pending[pending.length - 1] = {
        step: new ReplaceStep(from, from, after.slice(from, from + size)), run: { from, size },
        parts: { step, inverted, previous: last.parts }, count: last.count + 1, bytes: last.bytes + cost, addToHistory: last.addToHistory || addToHistory, seq: null,
      }
      bytes += cost
    } else {
      const entry = entryOf(step, inverted, addToHistory, loaded?.seq)
      entry.repair = i >= ((tr.getMeta("openNoteEditorSyncRepair") as number | undefined) ?? Infinity)
      entry.tied = !loaded && (i > 0 || tr.getMeta("appendedTransaction") !== undefined)
      pending.push(entry)
      bytes += entry.bytes
    }
  })
  // Repairs bring back what a move of the user left out. In a batch of their own, others would see the note without that
  // text and take it for deleted. So all from the first moved or new block on goes together.
  if (tr.getMeta("openNoteEditorSyncRepair") === 0) for (let i = pending.findIndex(({ step }) => stepIds(step).length) + 1; i > 0 && i < pending.length; i++) pending[i] = { ...pending[i], tied: true }
  return { ...own, pending, bytes, session, seq }
}

/**
 * Tracks the version of the document and the local edits that the server does not have.
 * Use a new `clientId` for each page load, or pass the result of `loadNoteSync`. One note needs one editor
 * state: mount a new editor for another note.
 */
export function noteSyncPlugin(options: { clientId: string; version: number }): Plugin {
  const listeners: Listeners = new Set(), mounted: { view: NoteSyncView | null } = { view: null }
  let queued = false
  /** Blocks that this client made. An undo may remove these for good. Any other block it inserted was only moved. */
  const made = new Set<string>()
  const signal = () => {
    if (queued || !listeners.size) return
    queued = true
    queueMicrotask(() => { queued = false; for (const listener of listeners) listener(false) })
  }
  return new Plugin<SyncState>({
    key: syncKey,
    // History must keep one item for each step, or it cannot follow a rebase.
    historyPreserveItems: true,
    noteSyncListeners: listeners,
    noteSyncMounted: mounted,
    view(view) {
      mounted.view = view
      return {}
    },
    state: {
      // The clock starts the sequence above every number that an earlier page load with this id used.
      init: (_config, state) => ({ clientId: options.clientId, session: randomId(), version: options.version, seq: Date.now(), base: state.doc, pending: [], bytes: 0 }),
      apply(tr, own) {
        const received = tr.getMeta(syncKey) as { state: SyncState } | undefined
        if (!received && !tr.docChanged) return own
        signal()
        if (received) return received.state
        if (tr.getMeta("openNoteEditorSyncRepair") === undefined) {
          for (const id of made) { if (made.size <= MADE_BLOCKS) break; made.delete(id) }
          for (const id of newIds(tr)) made.add(id)
        }
        return appendLocal(own, tr)
      },
    },
    // An undo is completed here and not in `appendTransaction`, because `history` records what a plugin adds after an undo
    // only in one of its two branches.
    filterTransaction(tr, state) {
      completeUndo(tr, state, made)
      return true
    },
    appendTransaction(transactions, before, state) {
      const repairs = transactions.flatMap(tr => (tr.getMeta(syncKey) as { repairs: Repair[] } | undefined)?.repairs ?? [])
      const { tr } = state
      for (const one of transactions) completeHistory(state, one)
      for (const repair of repairs) {
        if (repairMovedBlock(tr, repair) || !repair.now) continue
        // Another plugin changed the block first. The version with the edits of others comes beside it.
        const now = blocksIn(tr.doc), found = counter(tr.doc)
        if (![...blocksIn(repair.now).values()].some(block => movedWords(block, now).some(([word]) => !found(word, true)))) continue
        const list = conflictList("")
        list.add("unseen-removed", tr.doc, (findBlock(tr.doc, repair.id)?.pos ?? 0) + 1, [repair.now])
        for (const conflict of list.list()) insertLost(tr, conflict)
      }
      if (tr.docChanged) tr.setMeta("addToHistory", false).setMeta("openNoteEditorSyncRepair", 0)
      return renameCopies(tr, [...transactions, tr], before.doc) || tr.docChanged ? tr : null
    },
    props: {
      handleDOMEvents: {
        compositionend() {
          for (const listener of listeners) listener(true)
          return false
        },
      },
    },
  })
}

// ---------------------------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------------------------

/** The parts of the state of `prosemirror-history` that this file reads. An event ends with the item that has a selection. */
type HistoryItem = { map: StepMap; step?: Step; selection?: unknown; mirrorOffset?: number }
type HistoryBranch = { items: { length: number; get(at: number): HistoryItem }; remapping(from: number, to: number): Mapping; addMaps(maps: readonly StepMap[]): HistoryBranch
  addTransform(transform: { steps: Step[]; docs: ProseMirrorNode[]; mapping: { maps: readonly StepMap[] } }, selection: undefined, options: { depth: number }, preserveItems: boolean): HistoryBranch }
type HistoryBranches = { done: HistoryBranch; undone: HistoryBranch }

const historyOf = (state: EditorState) => state.plugins.find(plugin => (plugin as unknown as { key: string }).key.startsWith("history$"))
const branchesOf = (state: EditorState) => historyOf(state)!.getState(state) as HistoryBranches

/**
 * What `prosemirror-history` does not write down, and an undo needs later.
 * - What a plugin adds after an undo is only in the redo branch. The other branch then has fewer items than this client
 *   has unsent edits, and the next rebase gives the edits wrong places.
 * - Another person moved a block: a delete and an insert. Without a link between the two, the edits that the user made
 *   in the block are gone, and an undo of them does nothing.
 * - Both moved one block, and only the insert of the user was left. An undo of it alone would remove the block.
 */
function completeHistory(state: EditorState, tr: Transaction) {
  const history = historyOf(state), { moves = [], shared = [] } = (tr.getMeta(syncKey) ?? {}) as { moves?: Moves; shared?: Shared }
  if (!history) return
  const branches = branchesOf(state), { done, undone } = branches
  const meta = (tr.getMeta("appendedTransaction") as Transaction | undefined)?.getMeta(history) as { redo: boolean } | undefined
  if (meta) { const other = meta.redo ? "undone" : "done"; branches[other] = branches[other].addMaps(tr.mapping.maps) }
  for (const { items } of [done, undone]) for (const [from, to] of moves) {
    let inserted = 0
    for (let at = items.length - 1, first = at - tr.steps.length; at > first && at >= 0; at--) {
      const item = items.get(at)
      if (item.map === tr.mapping.maps[to]) inserted = at
      if (item.map === tr.mapping.maps[from] && inserted) items.get(inserted).mirrorOffset = inserted - at
    }
  }
  for (const { items } of [done, undone]) for (const step of shared) for (let at = items.length - 1, first = at - tr.steps.length; at > first && at >= 0; at--) {
    if (items.get(at).map === tr.mapping.maps[step] && items.get(at).step) items.get(at).step = new ReplaceStep(0, 0, Slice.empty)
  }
}

/** Where each letter of a range is now. A letter that was deleted has no place. */
function placesOf(from: number, to: number, maps: Mapping, places: [number, number][] = []): [number, number][] {
  const start = maps.mapResult(from, 1), end = maps.mapResult(to - 1, 1), middle = (from + to) >> 1
  // A long piece that kept its length is still whole. Look at each letter of a short one.
  if (to - from === 1 || (to - from > 256 && end.pos - start.pos === to - from - 1)) return start.deleted ? places : joinRange(places, start.pos, end.pos + 1)
  return placesOf(middle, to, maps, placesOf(from, middle, maps, places))
}

/**
 * For each step of an undo or a redo, the ranges that it was made to remove. The step itself can remove more: what
 * another person wrote between them since then. `missing` is the text of steps that have no place any more, for example
 * the second half of a move. This repeats how `prosemirror-history` finds the steps.
 */
function meantRanges({ items, remapping }: HistoryBranch, root: Transaction): { meant: Ranges[]; missing: string } {
  const meant: Ranges[] = []
  let missing = ""
  let first = items.length - 1
  while (first > 0 && !items.get(first).selection) first--
  const maps = remapping.call({ items }, first, items.length)
  let at = maps.maps.length
  for (let i = items.length - 1; i >= first; i--) {
    const { step } = items.get(i), since = maps.slice(at), now = step?.map(since), applied = root.steps[meant.length]
    at--
    if (!step) continue
    if (!now || !applied || JSON.stringify(now) !== JSON.stringify(applied)) {
      const { slice } = step as unknown as { slice?: Slice }
      if (slice?.size) missing += `\n${slice.content.textBetween(0, slice.content.size, "\n", "\ufffc")}`
      continue
    }
    const ranges: (readonly [number, number])[] = []
    step.getMap().forEach((from, to) => { if (to > from) ranges.push(...placesOf(from, to, since)) })
    maps.appendMap(root.mapping.maps[meant.length], at)
    meant.push(ranges)
  }
  return { meant, missing }
}

/** Ids that a transaction inserts and does not also delete, as a move does. */
function newIds(tr: Transaction): Set<string> {
  const ids = new Set(tr.steps.flatMap(stepIds))
  if (ids.size) tr.mapping.maps.forEach((map, i) => removedIds(tr.docs[i], map, id => ids.delete(id)))
  return ids
}

/** Correct an undo or a redo before it is applied: it takes back only the own edits, and brings no block back that is there. */
function completeUndo(tr: Transaction, state: EditorState, made: ReadonlySet<string>) {
  const history = historyOf(state), meta = history && tr.getMeta(history) as { redo: boolean; historyState: HistoryBranches } | undefined, count = tr.steps.length
  if (!meta || !count || tr.getMeta("openNoteEditorSyncRepair") !== undefined) return
  tr.setMeta("openNoteEditorSyncRepair", count)
  let kept = false
  try {
    const meant = meantRanges(branchesOf(state)[meta.redo ? "undone" : "done"], tr), others = keepOthersText(tr, meant)
    if (!meta.redo) others.push(...keepMoved(tr, count, made))
    renameCopies(tr, [tr], state.doc)
    const now = tr.doc.textBetween(0, tr.doc.content.size, "\n", "\ufffc")
    kept = others.every(text => now.includes(text)) && !losesWords(tr, count, meant.meant)
  } catch { /* Take all of it back. */ }
  // An undo that cannot keep the text of others changes nothing.
  if (!kept) for (let step = tr.steps.length - 1; step >= 0; step--) tr.step(tr.steps[step].invert(tr.docs[step]))
  if (tr.steps.length === count) return
  // The next redo or undo takes the added steps back first. The other branch only needs to know where things are now.
  const { historyState } = meta, added = { steps: tr.steps.slice(count), docs: tr.docs.slice(count), mapping: { maps: tr.mapping.maps.slice(count) } }
  const [to, other] = meta.redo ? ["done", "undone"] as const : ["undone", "done"] as const
  historyState[to] = historyState[to].addTransform(added, undefined, { depth: Infinity }, true)
  historyState[other] = historyState[other].addMaps(added.mapping.maps)
}

/**
 * An undo removes the range that an edit inserted, also when another person wrote inside it since then. This puts
 * back what the undo was not made to remove: at its place, in its block, or as a new block. The result is these texts.
 */
function keepOthersText(tr: Transaction, { meant, missing }: { meant: Ranges[]; missing: string }): string[] {
  const others: string[] = []
  for (let step = tr.steps.length - 1; step >= 0; step--) {
    const doc = tr.docs[step]
    let lost: { from: number; to: number; whole: boolean }[] = []
    // Text that an undo takes away in one place to bring it back in another one must not get lost between the two.
    const removes = (meant[step] ?? []).flatMap(([from, to]) => leavesBetween(doc, from, to, [])).filter(([from, to]) => !missing.includes(doc.textBetween(from, to, "", "\ufffc")))
    let own = false
    tr.mapping.maps[step].forEach((from, to) => {
      if (to <= from) return
      lost.push(...piecesOf(doc, from, to, removes))
      own ||= removes.some(range => range[0] < to && range[1] > from)
    })
    if (!lost.length) continue
    for (const { from, to } of lost) for (const leaf of leavesBetween(doc, from, to, removes)) others.push(doc.textBetween(...leaf, "", "\ufffc"))
    // An undo of a move brings the block back as it was. When another person changed it, the block of now goes there.
    const words = (root: ProseMirrorNode, ranges: Ranges) => ranges.map(([from, to]) => root.textBetween(from, to, "", "\ufffc")).join("")
    tr.mapping.maps[step].forEach((from, to) => { if (to > from) for (const [id, { node, pos }] of wholeBlocks(doc, from, to)) {
      const end = pos + node.nodeSize, old = findBlock(tr.doc, id)
      const isSame = old?.node.eq(node)
      if (!lost.some(piece => piece.from >= pos && piece.to <= end) || !old || !isSame && words(doc, removes.filter(range => range[0] >= pos && range[1] <= end)) !== words(old.node, leavesBetween(old.node, 0, old.node.content.size, []))) continue
      if (!isSame) tr.replaceWith(old.pos, old.pos + old.node.nodeSize, node)
      lost = lost.filter(piece => piece.from < pos || piece.to > end)
    } })
    if (!lost.length) continue
    // The step was made to join two blocks, or to bring one back between two that are far from each other now. It would
    // only remove text of others. Take it back, and keep what it inserts.
    if (!own) {
      const undone = tr.steps[step], put = (undone as ReplaceStep).slice, removed = undone instanceof ReplaceStep ? doc.slice(undone.from, undone.to) : null
      if (removed && put.size && [put, removed].every(({ openStart, openEnd }) => !openStart && !openEnd)) {
        const at = tr.mapping.slice(step).map((undone as ReplaceStep).to, 1)
        if (!tr.maybeStep(new ReplaceStep(at, at, removed)).failed) continue
      }
      const back = undone.invert(doc).map(tr.mapping.slice(step + 1))
      if (back && !tr.maybeStep(back).failed) {
        const { slice } = undone as unknown as { slice?: Slice }
        if (slice?.size) {
          const at = tr.mapping.slice(step).map((undone as ReplaceStep).from, -1)
          if (tr.maybeStep(new ReplaceStep(at, at, slice)).failed) throw new RangeError("place")
        }
        continue
      }
    }
    // Pieces of one text stay together and in order.
    const ends = new Map<string, number>(), reached = new Map<string, number>()
    for (let { from, to, whole } of lost) {
      const $from = doc.resolve(from), id = blockAt(doc, from), block = whole || id === null ? null : findBlock(tr.doc, id)
      let at = tr.mapping.slice(step).map(from, 1)
      const inPlace = !whole && $from.parent.isTextblock && blockAt(tr.doc, at) === id && tr.doc.resolve(at).parent.isTextblock
      if (inPlace || block?.node.firstChild!.isTextblock && $from.parent.isTextblock) {
        if (!inPlace) {
          const body = block!.node.firstChild!, { size } = body.content
          // The undo brought an older copy of the block back, and it has all of this text.
          if (!ends.has(id!) && plain(body).includes(plain($from.parent))) continue
          const offset = Math.min($from.parentOffset, size), words = edges($from.parent), start = $from.start()
          // Letters without their word say nothing.
          while (!words.has(from - start)) from--
          while (!words.has(to - start)) to++
          if (from < (reached.get(id!) ?? 0)) continue
          reached.set(id!, to)
          at = ends.get(id!) ?? block!.pos + 2 + (edges(body).has(offset) ? offset : size)
          ends.set(id!, at + to - from)
        }
        tr.replace(at, at, doc.slice(from, to))
      } else {
        const list = conflictList(""), home = id === null ? null : findBlock(doc, id)
        // A piece of a table says nothing. The table as it was comes back beside the older one.
        if (home && !home.node.firstChild!.isTextblock) { if (ends.has(id!)) continue; ends.set(id!, 0) }
        list.add("unseen-removed", doc, from, whole ? [doc.nodeAt(from)!] : home && !home.node.firstChild!.isTextblock ? [home.node] : blocksBetween(doc, from, to, () => false))
        for (const conflict of list.list()) insertLost(tr, conflict)
      }
    }
  }
  return others
}

const addCount = (counts: Map<string, number>, key: string, by = 1) => counts.set(key, (counts.get(key) ?? 0) + by)

/** Is a word there less often than it should be after an undo? The undo may remove what it was made to remove, and words at the border of a change. */
function losesWords(tr: Transaction, count: number, meant: readonly Ranges[]): boolean {
  const now = blocksIn(tr.doc), gone = new Map<string, number>(), allowed = new Map<string, number>()
  eachBlock(tr.docs[0], block => {
    for (const [word, less] of movedWords(block, now)) addCount(gone, word, less)
  })
  for (let step = 0; step < count && gone.size; step++) {
    const doc = tr.docs[step], ranges: (readonly [number, number])[] = [...meant[step] ?? []], { pos: changed } = tr.steps[step] as unknown as { pos?: number }
    if (changed !== undefined) ranges.push([changed, changed + 1])
    tr.mapping.maps[step].forEach((from, to) => ranges.push([from, from], [to, to]))
    for (const [from, to] of ranges) doc.nodesBetween(Math.max(0, from - 1), Math.min(doc.content.size, to + 1), (node, pos) => {
      let text = ""
      if (node.isTextblock) {
        const line = plain(node)
        let start = Math.max(0, from - pos - 1), end = Math.min(line.length, to - pos - 1)
        while (start > 0 && LETTER.test(line[start - 1])) start--
        while (end < line.length && LETTER.test(line[end])) end++
        text = line.slice(start, end)
      } else if (node.isLeaf && from <= pos && to > pos) text = String(node.attrs.url ?? "")
      for (const word of wordsIn(text)) addCount(allowed, word)
      return !node.isTextblock
    })
  }
  const rest = [...gone].filter(([word, less]) => less > (allowed.get(word) ?? 0))
  if (!rest.length) return false
  const before = counter(tr.docs[0]), after = counter(tr.doc)
  return rest.some(([word]) => [false, true].every(exact => after(word, exact) < before(word, exact) - (allowed.get(word) ?? 0)))
}

/** Put back blocks that an undo removed and that this client only moved, when the other half of the move is gone. */
function keepMoved(tr: Transaction, count: number, made: ReadonlySet<string>): string[] {
  const others: string[] = []
  for (let step = 0; step < count; step++) {
    const doc = tr.docs[step]
    tr.mapping.maps[step].forEach((from, to) => { if (to > from) doc.nodesBetween(from, to, (node, pos) => {
      if (!isBlock(node) || pos < from || pos + node.nodeSize > to || made.has(idOf(node)) || findBlock(tr.doc, idOf(node))) return !node.isTextblock
      const list = conflictList("")
      list.add("unseen-removed", doc, pos, [node])
      for (const conflict of list.list()) insertLost(tr, conflict)
      for (const leaf of leavesBetween(node, 0, node.content.size, [])) others.push(node.textBetween(...leaf, "", "\ufffc"))
      return false
    }) })
  }
  return others
}

/** Text and images in a range, without the parts in `except`. A block that has none of these parts is one piece. */
function piecesOf(doc: ProseMirrorNode, from: number, to: number, except: Ranges): { from: number; to: number; whole: boolean }[] {
  const pieces: { from: number; to: number; whole: boolean }[] = []
  doc.nodesBetween(from, to, (node, pos) => {
    const end = pos + node.nodeSize
    if (isBlock(node) && pos >= from && end <= to && hasContent(node) && !except.some(range => range[0] < end && range[1] > pos)) {
      pieces.push({ from: pos, to: end, whole: true })
      return false
    }
    if (!node.isLeaf) return true
    for (const [start, stop] of leavesBetween(doc, Math.max(from, pos), Math.min(to, end), except)) pieces.push({ from: start, to: stop, whole: false })
    return false
  })
  return pieces
}

// ---------------------------------------------------------------------------------------------
// Rebase
// ---------------------------------------------------------------------------------------------

/** Ids of the blocks that a slice creates. Blocks that are open on the left only continue an existing block. */
function createdIds(content: Fragment, openStart: number, ids: string[] = []): string[] {
  content.forEach((node, _offset, i) => {
    const continues = i === 0 && openStart > 0
    if (!continues && isBlock(node)) ids.push(idOf(node))
    createdIds(node.content, continues ? openStart - 1 : 0, ids)
  })
  return ids
}

/** Ids that a step puts into the note: with new blocks, or as the new id of a block that is there. */
const stepIds = (step: Step) => {
  if (setsId(step)) return [String(step.value)]
  const { slice } = step as unknown as { slice?: Slice }
  return slice ? createdIds(slice.content, slice.openStart) : []
}
const setsId = (step: Step): step is AttrStep => step instanceof AttrStep && step.attr === "id"

function findBlock(doc: ProseMirrorNode, id: string): { node: ProseMirrorNode; pos: number } | null {
  let found: { node: ProseMirrorNode; pos: number } | null = null
  doc.descendants((node, pos) => {
    if (!found && isBlock(node) && node.attrs.id === id) found = { node, pos }
    return !found && !node.isTextblock
  })
  return found
}

function eachBlock(doc: ProseMirrorNode, visit: (node: ProseMirrorNode, pos: number) => void) {
  doc.descendants((node, pos) => { if (isBlock(node)) visit(node, pos); return !node.isTextblock })
}

function blockPlaces(doc: ProseMirrorNode, ids?: ReadonlySet<string>): { id: string; pos: number }[] {
  const places: { id: string; pos: number }[] = []
  eachBlock(doc, (node, pos) => { const id = idOf(node); if (!ids || ids.has(id)) places.push({ id, pos }) })
  return places
}

/** Do these steps leave a block id twice that was not there twice before? A note from elsewhere can start with one. */
function makesCopies(before: ProseMirrorNode, after: ProseMirrorNode, steps: readonly Step[]): boolean {
  const ids = new Set(steps.flatMap(stepIds)), count = (doc: ProseMirrorNode) => {
    const counts = new Map<string, number>()
    for (const { id } of blockPlaces(doc, ids)) addCount(counts, id)
    return counts
  }
  if (!ids.size) return false
  const old = count(before)
  return [...count(after)].some(([id, found]) => found > Math.max(1, old.get(id) ?? 0))
}

/**
 * An undo can put a block back that another person moved meanwhile. Then the note would have its id twice, so the
 * block that came back gets a new id. When it is equal to the moved one, it goes away again. A redo gives the old id
 * back first, because `keepOthersText` finds the words of others by it, so this runs after each undo and redo.
 */
function renameCopies(tr: Transaction, transactions: readonly Transaction[], before: ProseMirrorNode): boolean {
  // After a rebase, only the unsent edits can have made a copy: a step that took the block away again can be gone.
  const ids = new Set(transactions.flatMap(one => ((one.getMeta(syncKey) as { state: SyncState } | undefined)?.state.pending.map(({ step }) => step) ?? one.steps).flatMap(stepIds)))
  const places = ids.size ? blockPlaces(tr.doc, ids) : []
  if (places.length < 2 || new Set(places.map(({ id }) => id)).size === places.length) return false
  const kept = new Map<string, number>()
  for (const { id, pos } of blockPlaces(before, ids)) {
    let place: number | null = pos
    for (const { mapping } of transactions) if (place !== null) { const { pos: at, deletedAcross } = mapping.mapResult(place + 1); place = deletedAcross ? null : at - 1 }
    if (place !== null && !kept.has(id)) kept.set(id, place)
  }
  for (const { id, pos } of places) if (!kept.has(id)) kept.set(id, pos)
  const start = tr.steps.length
  for (const { id, pos } of places.reverse()) {
    if (kept.get(id) === pos) continue
    const node = tr.doc.nodeAt(pos)!, original = tr.doc.nodeAt(tr.mapping.slice(start).map(kept.get(id)!))
    if (original?.eq(node) && tr.doc.resolve(pos).parent.childCount > 1) tr.delete(pos, pos + node.nodeSize)
    else tr.setNodeAttribute(pos, "id", randomId())
  }
  return tr.steps.length > start
}

/** Topmost blocks that lie completely inside a range, by id. */
function wholeBlocks(doc: ProseMirrorNode, from: number, to: number): Map<string, { node: ProseMirrorNode; pos: number }> {
  const blocks = new Map<string, { node: ProseMirrorNode; pos: number }>()
  doc.nodesBetween(from, to, (node, pos) => {
    if (!isBlock(node) || pos < from || pos + node.nodeSize > to) return !node.isTextblock
    blocks.set(idOf(node), { node, pos })
    return false
  })
  return blocks
}

/** A removed block takes all its children with it. */
function removedIds(doc: ProseMirrorNode, map: StepMap, visit: (id: string) => void) {
  map.forEach((from, to) => {
    if (to > from) for (const { node } of wholeBlocks(doc, from, to).values()) for (const id of blocksIn(node).keys()) visit(id)
  })
}

/** The id of the innermost block around a position. */
function blockAt(doc: ProseMirrorNode, pos: number): string | null {
  const $pos = doc.resolve(Math.min(pos, doc.content.size))
  for (let depth = $pos.depth; depth > 0; depth--) if (isBlock($pos.node(depth))) return idOf($pos.node(depth))
  return null
}

/** A block, or a document, and all blocks below it by id. */
function blocksIn(root: ProseMirrorNode): Map<string, ProseMirrorNode> {
  const blocks = new Map(isBlock(root) ? [[idOf(root), root]] : [])
  eachBlock(root, node => blocks.set(idOf(node), node))
  return blocks
}

/** The content of a range as complete blocks, ready to insert elsewhere. A block that `isPresent` finds is left out. */
function blocksBetween(doc: ProseMirrorNode, from: number, to: number, isPresent: (block: ProseMirrorNode) => boolean): ProseMirrorNode[] {
  const blocks: ProseMirrorNode[] = [], { blockContainer, paragraph } = doc.type.schema.nodes
  doc.nodesBetween(from, to, (node, pos, parent) => {
    const whole = pos >= from && pos + node.nodeSize <= to, body = Boolean(parent && isBlock(parent) && parent.firstChild === node)
    if (isBlock(node)) {
      if (!whole || [...blocksIn(node).values()].some(isPresent)) return true
      blocks.push(node)
    } else if (body && isPresent(parent!)) return false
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
  let all = ""
  const found = new Map<string, StoredConflict>(), outlines = new Map<ProseMirrorNode, { id: string; pos: number }[]>()
  return {
    list: () => [...found.values()],
    /** The text and the addresses of all that is in the list. */
    text: () => all,
    add(reason: NoteSyncConflict["reason"], doc: ProseMirrorNode, pos: number, blocks: readonly ProseMirrorNode[]) {
      for (const block of blocks) all += `${allText(block)}\n`
      const blockId = blockAt(doc, pos), text = textOf(blocks), content = blocks.map(block => block.toJSON() as unknown)
      const known = blockId === null ? undefined : found.get(`${reason}/${blockId}`)
      if (known) {
        known.text = [known.text, text].filter(Boolean).join("\n")
        known.content.push(...content)
        return
      }
      let outline = outlines.get(doc)
      if (!outline) outlines.set(doc, outline = blockPlaces(doc))
      const before = outline.filter(block => block.pos < pos).slice(-64).map(block => block.id).reverse()
      const near = blockId === null ? before : [blockId, ...before.filter(id => id !== blockId)]
      found.set(`${reason}/${blockId ?? `:${found.size}`}`, { id: `${prefix}:${found.size}`, reason, text, content, blockId, near })
    },
  }
}

/**
 * During a long rebase ProseMirror retains a snapshot for every step. Share pages of 256 blocks
 * between snapshots: edits inside one block copy one page and its directory instead of the whole
 * array. The size of each page also indexes positions. Only a caller reading the full list (e.g.
 * a structural edit) needs a flat array. Neither the input nor any previous snapshot is mutated.
 * Fragment's constructor and findIndex exist at runtime but aren't in its public declaration.
 */
const PAGE = 256
type Page = Fragment & { findIndex(pos: number): { index: number; offset: number } }
class Pages extends (Fragment as unknown as new (nodes: ProseMirrorNode[], size: number) => Fragment) {
  constructor(readonly pages: Fragment[], size: number) {
    super([], size)
    let flat: ProseMirrorNode[] | undefined
    Object.defineProperty(this, "content", { get: () => flat ??= pages.flatMap(page => page.content) })
  }
  child(i: number) { return (this.pages[Math.floor(i / PAGE)] ?? Fragment.empty).child(i % PAGE) }
  replaceChild(i: number, node: ProseMirrorNode) {
    const page = Math.floor(i / PAGE), copy = this.pages.slice()
    copy[page] = copy[page].replaceChild(i % PAGE, node)
    return new Pages(copy, this.size + copy[page].size - this.pages[page].size)
  }
  findIndex(pos: number) {
    let page = 0, start = 0
    while (this.pages[page + 1] && start + this.pages[page].size < pos) start += this.pages[page++].size
    const { index, offset } = (this.pages[page] as Page).findIndex(pos - start)
    return { index: page * PAGE + index, offset: start + offset }
  }
}

/**
 * Undo the unsent edits, apply the received steps, and apply the unsent edits again at their new places.
 * Each repeated edit mirrors its undo step, so positions inside it survive and `history` keeps its undo.
 * No repeated edit is in a batch any more: the server got another one at that version, so it can never take the old one.
 */
function rebase(state: EditorState, own: SyncState, version: number, received: readonly Step[], joined = new Set<Entry>()): {
  tr: Transaction; base: ProseMirrorNode; pending: Entry[]; repairs: Repair[]; conflicts: StoredConflict[]; moves: Moves; shared: Shared
} {
  const { pending } = own, { tr } = state, local = state.doc, group = local.firstChild!
  if (local.childCount === 1 && group.childCount > 2_000 && !group.inlineContent && pending.length + received.length > 8) {
    const pages: Fragment[] = []
    for (let i = 0; i < group.childCount; i += PAGE) pages.push(Fragment.from(group.children.slice(i, i + PAGE)))
    tr.doc = local.copy(Fragment.from(group.copy(new Pages(pages, group.content.size))))
  }
  // `places` has one map for each entry, where `tr.mapping` has one for each part.
  const places = new Mapping(), originals: ProseMirrorNode[] = []
  let undone = 0
  const undoIndex: number[] = []
  for (let i = pending.length - 1; i >= 0; i--) {
    const entry = pending[i]
    if (joined.has(entry)) {
      // History counts one step for each of its items. Empty steps keep the count. The delete is the last one, because
      // `undoIndex` names that step as the mirror of the repeated edit.
      for (let extra = 1; extra < entry.count; extra++) tr.step(new ReplaceStep(0, 0, Slice.empty))
      tr.step(removeRun(entry))
    } else for (let part: Part | null = entry.parts; part; part = part.previous) tr.step(part.inverted)
    undone += entry.count
    undoIndex[i] = undone - 1
    places.appendMap(entry.step.getMap().invert())
    originals[i] = tr.doc
  }

  // A malformed step can either throw or return a failed StepResult. Check a joined run
  // without applying it: history will receive the individual parts instead.
  const fails = (step: Step, apply = true) => {
    try { return (apply ? tr.maybeStep(step) : step.apply(tr.doc)).failed } catch { return true }
  }
  let foreign: [number, number][] = []
  const receivedAt = tr.steps.length, moves: [number, number][] = [], shared: number[] = [], tookAway = new Set<string>(), leftPlace = new Set<string>()
  for (const step of received) {
    // Another person moved a block and edited it. As a plain move and an edit, the edits of the user can go with it.
    const last = tr.steps.length > receivedAt ? tr.steps.at(-1) : undefined, parts = moveAndEdit(last, tr.docs.at(-1), tr.doc, step)
    if (parts) moves.push([tr.steps.length - 1, tr.steps.length])
    for (const part of parts ?? [step]) {
      if (fails(part)) throw new NoteSyncError("invalid-batch", "A received edit does not fit this document. Load the note again from the server.")
      if (!pending.length) continue
      const map = part.getMap()
      places.appendMap(map)
      foreign = mapRanges(foreign, map)
      map.forEach((_from, _to, from, to) => { if (to > from) foreign = joinRange(foreign, from, to) })
    }
  }
  // Publish ordinary fragments. Only the intermediate snapshots in tr.docs need pages.
  tr.docs[0] = local
  const flat = (doc: ProseMirrorNode, group = doc.firstChild) => group?.content instanceof Pages
    ? doc.copy(doc.content.replaceChild(0, group.copy(Fragment.from(group.children)))) : doc
  const base = flat(tr.doc), servedAt = tr.steps.length
  if (!pending.length) {
    tr.doc = base
    keepSelection(tr, state, tr.mapping)
    return { tr, base, pending: [], repairs: [], conflicts: [], moves, shared }
  }
  const steps = pending.map(entry => entry.step)
  const others = tr.steps.slice(receivedAt).some((step, i) => isStructural(step, tr.docs[receivedAt + i])), mine = steps.some((step, i) => isStructural(step, originals[i]))
  const foreignIds = new Set(received.flatMap(stepIds))
  let foreignAt = tr.steps.length

  /**
   * Is this text only here because it moved, or because the user typed it? Another person can also write the same words
   * again, and those are new.
   */
  let notNew: string | undefined
  const isOld = (text: string) => (notNew ??= [...tr.mapping.maps.slice(receivedAt, servedAt).flatMap((map, i) => {
    const gone: string[] = []
    map.forEach((from, to) => { if (to > from) gone.push(tr.docs[receivedAt + i].textBetween(from, to, "\n", "\ufffc")) })
    return gone
  }), ...pending.map(({ step }) => (step as unknown as { slice?: Slice }).slice?.content).map(content => content?.textBetween(0, content.size, "\n", "\ufffc") ?? "")].join("\n")).includes(text)

  /** Text that the received steps inserted. It includes text that someone moved or joined to another block. */
  let foreignText: string | undefined, localText: string | undefined
  const textIsElsewhere = (id: string, { node, pos }: { node: ProseMirrorNode; pos: number }, map: Mapping, now: ProseMirrorNode) => {
    // Another person joined the block to the one before it.
    const { textContent, content: { size } } = node.firstChild!, from = map.map(pos + 2, 1), to = map.map(pos + 2 + size, -1)
    if (textContent && to > from && now.textBetween(from, to) === textContent) return true
    foreignText ??= received.map(step => {
      const { slice } = step as unknown as { slice?: Slice }
      return slice ? slice.content.textBetween(0, slice.content.size, "\n") : ""
    }).join("\n")
    // The other person moved the text as it was before the unsent edits.
    return [node, findBlock(originals[0], id)?.node].some(block => block?.textContent && foreignText!.includes(block.textContent))
  }

  const later = new Mapping(steps.map(step => step.getMap()))
  const kept: Entry[] = [], dropped: { index: number; reason: "target-removed" | "step-failed" }[] = []
  const swallowed: { doc: ProseMirrorNode; from: number; to: number }[] = [], moved = new Map<string, Repair & { now: ProseMirrorNode }>(), notRemoved = new Set<string>()
  /** Blocks that hold the text of another block, because the user joined them and the join was dropped. */
  const holdsOther = new Set<string>()
  const created = steps.map(stepIds), lastCreated = new Map(created.flatMap((ids, i) => ids.map((id): [string, number] => [id, i])))
  /** Blocks that the user replaced with other text. The text of another person does not fit into the new one. */
  const rewritten = new Set<string>(), strayed: Strayed[] = []
  /** Ids that can already be in the note. The new id of a split is not here, so a split does not search the note. */
  const seen = lastCreated.size ? blocksIn(own.base) : null
  const knownIds = new Set(seen?.size ? [...seen.keys(), ...foreignIds] : [])
  for (let i = 0; i < pending.length; i++) {
    const entry = pending[i], original = originals[i], now = tr.doc, map = places.slice(pending.length - i), originalMap = later.maps[i]
    const drop = (reason: "target-removed" | "step-failed") => {
      dropped.push({ index: i, reason })
      originalMap.forEach((from, to) => {
        if (to <= from) return
        for (const [id, block] of wholeBlocks(original, from, to)) if (reason === "step-failed" || textIsElsewhere(id, block, map, now)) notRemoved.add(id)
        const [start, end] = [from, to].map(pos => blockAt(original, pos))
        if (start && start !== end) holdsOther.add(start)
      })
    }
    let step = entry.step.map(map) ?? followMovedBlock(entry.step, original, now, foreignIds)
    if (!step) { drop("target-removed"); continue }
    // The two sides of an insert can move to different places. The mapped step then replaces all text between them.
    if (entry.run && step instanceof ReplaceStep && step.to > step.from) step = new ReplaceStep(step.from, step.from, step.slice)
    // The server moved the same block later, so its copy has this text already.
    if (entry.repair && isInsert(step)) {
      const { from, slice } = step
      if ([from, from - slice.size].some(at => slice.size && at >= 0 && at + slice.size <= now.content.size && now.slice(at, at + slice.size).eq(slice))) continue
    }
    // Two people moved one block: keep the move that the server has, not a second copy of the block. A move is a
    // delete and an insert, so when the delete could not run, the insert would also make a copy.
    const copies = created[i].some(id => notRemoved.has(id) || (holdsOther.has(id) && !moved.has(id)) || knownIds.has(id) && findBlock(now, id) && !findBlock(original, id))
    for (const id of created[i]) knownIds.add(id)
    if (copies) { drop("step-failed"); continue }
    // What this step takes with it. It counts only when the step runs.
    const taken: typeof swallowed = [], changed: (Repair & { now: ProseMirrorNode })[] = [], elsewhere: string[] = [], rewrites: string[] = []
    if (!entry.run) {
      const before: [number, number][] = [], after: [number, number][] = []
      originalMap.forEach((from, to) => { if (to > from) before.push([from, to]) })
      step.getMap().forEach((from, to) => { if (to > from) after.push([from, to]) })
      const known = new Map(before.flatMap(([from, to]) => [...wholeBlocks(original, from, to)]))
      const covered = new Set(after.flatMap(([from, to]) => [...wholeBlocks(now, from, to).keys()])), missing = [...known.keys()].filter(id => !covered.has(id))
      // A block that the delete no longer reaches stays in the note, so the delete did not work.
      if (missing.length) {
        if (blockPlaces(now, new Set(missing)).some(({ pos }) => !after.some(([from, to]) => pos >= from && pos < to))) { drop("step-failed"); continue }
        for (const id of missing) if (textIsElsewhere(id, known.get(id)!, map, now)) elsewhere.push(id)
      }
      // A join is empty now, because the first block is gone. The second one is still there, so the join did not work.
      if (!after.length && before.some(([from, to]) => { const end = blockAt(original, to); return end !== null && end !== blockAt(original, from) && findBlock(now, end) })) { drop("step-failed"); continue }
      if (after.length) {
        for (; foreignAt < tr.steps.length; foreignAt++) foreign = mapRanges(foreign, tr.mapping.maps[foreignAt])
        // The two ends of a delete can end up in different places, for example when a block moved away. Then the
        // range covers text that the user never selected, and the delete must not run.
        const back = map.invert()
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
            if (was && !was.node.eq(node)) {
              changed.push({ id, was: was.node, now: node })
              // The block stays in the note with the text of the user. Report a body that cannot be merged as a whole,
              // because a part of a word says nothing. The end of the rebase leaves out a body that was merged.
              const old = blocksIn(was.node), after = originals[i + 1] ?? local
              now.nodesBetween(pos, pos + node.nodeSize, (block, at) => {
                if (at < pos || !isBlock(block)) return !block.isTextblock
                const child = idOf(block), body = block.firstChild!, before = old.get(child)?.firstChild
                if (!before || body.eq(before) || (lastCreated.get(child) ?? -1) < i) return true
                const isRewrite = created[i].includes(child) && findBlock(after, child)?.node.firstChild!.textContent !== before.textContent
                if (isRewrite) rewrites.push(child)
                if (isRewrite || arrived.some(([from, to]) => from > at && to < at + 1 + body.nodeSize)) unseen = joinRange(unseen, at + 1, at + 1 + body.nodeSize)
                return true
              })
            }
            // A block that someone split off holds text that is not new, and so does one that the user had joined to
            // another. Report the block, not only the new part.
            if (!was && (foreignIds.has(id) || ![...known.values()].some(block => blocksIn(block.node).has(id)))) unseen = joinRange(unseen, pos, pos + node.nodeSize)
          }
        }
        // When another person moved the block, text that the user removed for good arrived again in it. That is not new.
        // A few letters can be a part of it by chance, and an image has no text to compare, so these are always reported.
        const selected = unseen.length ? before.map(([from, to]) => original.textBetween(from, to, "\n")).join("\n") : ""
        for (const [from, to] of unseen) {
          const text = now.textBetween(from, to, "\n", "\ufffc")
          const isKnown = !text.includes("\ufffc") && (text.length > 5 ? selected.includes(text) : text !== "" && selected.split("\n").includes(text)) && isOld(text)
          if (!isKnown || (localText ??= local.textBetween(0, local.content.size, "\n", "\ufffc")).includes(text)) taken.push({ doc: now, from, to })
        }
      }
    }

    const first = undoIndex[i], shift = entry.run ? StepMap.offset((step as ReplaceStep).from - entry.run.from) : null
    let next: Entry
    const single = entry.count === 1 || joined.has(entry)
    if (fails(step, single)) { drop("step-failed"); continue }
    swallowed.push(...taken)
    for (const repair of changed) moved.set(repair.id, repair)
    for (const id of elsewhere) notRemoved.add(id)
    for (const id of rewrites) rewritten.add(id)
    if (single) {
      mirror(tr, first)
      next = { ...entryOf(step, step.invert(now), entry.addToHistory), repair: entry.repair, tied: entry.tied }
    } else {
      const parts: Part[] = []
      for (let part: Part | null = entry.parts; part; part = part.previous) parts.push(part)
      let previous: Part | null = null
      for (let j = parts.length - 1, index = first; j >= 0; j--, index--) {
        const part = parts[j].step.map(shift!), at: ProseMirrorNode = tr.doc
        // The whole run fits but this part of it does not: start again with each run as one step.
        if (!part || fails(part)) return rebase(state, own, version, received, new Set(pending.filter(({ run, count }) => run && count > 1)))
        mirror(tr, index)
        previous = { step: part, inverted: part.invert(at), previous }
      }
      next = { ...entry, step, run: { from: (step as ReplaceStep).from, size: entry.run!.size }, parts: previous!, seq: null, json: undefined }
    }
    places.appendMap(step.getMap(), pending.length - 1 - i)
    kept.push(next)
    removedIds(original, originalMap, id => leftPlace.add(id))
    removedIds(now, step.getMap(), id => tookAway.add(id))
    // A step that also removes something is not only such an insert. Its undo brings that back. The block can also be one
    // that the user made, when the step that made it had no place any more and this insert is all that is left of it.
    if (entry.shared || isInsert(step) && created[i].some(id => (seen?.has(id) || leftPlace.has(id)) && !tookAway.has(id))) {
      next.shared = true
      shared.push(tr.steps.length - (single ? 1 : entry.count))
    }
    // Typed text, and text in a new block that the user typed into.
    const run = entry.run ?? (entry.step instanceof ReplaceStep && entry.step.slice.content.firstChild?.isInline ? { from: entry.step.from, size: entry.step.slice.size } : null)
    if (others && mine && run && step instanceof ReplaceStep) {
      const { from } = step, isMoved = blockAt(original, run.from) !== blockAt(now, from) || later.slice(i + 1).mapResult(run.from, 1).deleted, after = originals[i + 1] ?? local
      after.nodesBetween(run.from, run.from + run.size, (node, pos) => {
        if (!node.isTextblock) return true
        const start = Math.max(run.from, pos + 1), end = Math.min(run.from + run.size, pos + 1 + node.content.size)
        if (end > start && (isMoved || later.slice(i + 1).mapResult(start, 1).deleted)) strayed.push({ index: i, text: after.textBetween(start, end, "", "\ufffc"), from: start, to: from + start - run.from, next: tr.steps.length })
        return false
      })
    }
  }

  // Try the repairs here, so that text which they cannot put back is reported. A parent comes before a block that was
  // moved into it: the repair of the child changes the parent.
  const trial = new Transform(tr.doc), repairs: Repair[] = [], served = moved.size ? blocksIn(base) : undefined
  const removed = served ? [...(seen ?? blocksIn(own.base))].filter(([id]) => !served.has(id)) : []
  const applied = new Map<string, ProseMirrorNode[]>()
  const plan = ({ id, was, now }: Repair & { now: ProseMirrorNode }) => {
    const inside = blocksIn(now), old = blocksIn(was)
    let target = findBlock(trial.doc, id)
    if (!target) return
    // The user moved a block out of this one, so the edits in it belong to the other place.
    const own = blocksIn(target.node)
    for (const [child, block] of inside) if (child !== id && old.has(child) && !own.has(child) && !old.get(child)!.firstChild!.eq(block.firstChild!)) plan({ id: child, was: old.get(child)!, now: block })
    target = findBlock(trial.doc, id)!
    const { pos, node: mine } = target, held = blocksIn(mine), movedOut: ProseMirrorNode[] = []
    // Someone removed these blocks. One with unsent edits stays, because that person did not see them. But when its
    // text is in another block, that person only joined the two.
    const skip = new Set(removed.filter(([child, seen]) => {
      const block = held.get(child)
      // The user put it back with another edit, so the version of the server has it again.
      if (inside.has(child)) return false
      return !block || block.eq(seen) || block.textContent && now.textContent.includes(block.textContent)
    }).map(([child]) => child))
    trial.doc.descendants((node, at) => {
      if (at !== pos && isBlock(node)) { skip.add(idOf(node)); if (old.has(idOf(node))) movedOut.push(node.firstChild!) }
      return at !== pos && !node.isTextblock
    })
    const around = () => trial.doc.textBetween(0, pos, "\n") + "\n" + trial.doc.textBetween(pos + mine.nodeSize, trial.doc.content.size, "\n")
    const repair = { id, was: mine, now: mergeMoved(mine, was, now, skip, around, movedOut, applied, rewritten) }
    if (!repair.now.eq(mine) && repairMovedBlock(trial, repair)) repairs.push(repair)
  }
  for (const repair of [...moved.values()].sort((a, b) => b.was.nodeSize - a.was.nodeSize)) plan(repair)
  if (others && mine) {
    const found = { old: originals[0], served: base, local, tr, trial, receivedAt, servedAt, steps, originals, places, repairs, strayed }
    for (const cut of repeats(found)) { const repair = cut(); if (repairMovedBlock(trial, repair)) repairs.push(repair) }
  }
  const present = dropped.length || swallowed.length ? blocksIn(trial.doc) : undefined
  const isPresent = (block: ProseMirrorNode) => Boolean(applied.get(idOf(block))?.includes(block.firstChild!)) || Boolean(present!.get(idOf(block))?.firstChild!.eq(block.firstChild!))
  const conflicts = conflictList(`${own.clientId}:${version}`)
  const lost: { from: number; to: number; reason: "target-removed" | "step-failed" }[] = []
  /** Where a range of an earlier local document is now, also when a later edit moved its block. */
  const trace = (index: number, from: number, to: number): { from: number; to: number } | null => {
    for (let i = index; i < pending.length && to > from; i++) {
      const map = pending[i].step.getMap(), start = map.map(from, 1), end = map.map(to, -1)
      if (end > start) { from = start; to = end; continue }
      const before = originals[i], id = blockAt(before, from), text = before.textBetween(from, to, "\n", "\ufffc")
      while (i < pending.length && !(id !== null && created[i].includes(id))) i++
      const place = i < pending.length ? findBlock(originals[i + 1] ?? local, id!) : null
      if (!place) return null
      // An edit inside the moved block can be a part of the move, so look for the text. Without it, take the block.
      const body = place.node.firstChild!, at = body.isTextblock ? body.textBetween(0, body.content.size, "\n", "\ufffc").indexOf(text) : -1
      from = at < 0 ? place.pos + 1 : place.pos + 2 + at
      to = at < 0 ? place.pos + 1 + body.nodeSize : from + text.length
    }
    return to > from ? { from, to } : null
  }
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
      // The user removed a part of this again, or moved it: a move is a delete and an insert.
      const after = originals[index + 1] ?? local
      after.nodesBetween(start, end, (node, pos) => {
        const text = node.isTextblock
        if (!text && !(node.isLeaf && node.isBlock)) return true
        const from = text ? Math.max(start, pos + 1) : pos, to = text ? Math.min(end, pos + 1 + node.content.size) : pos + node.nodeSize
        const place = rest.map(to, -1) > rest.map(from, 1) ? null : trace(index + 1, from, to)
        if (place) lost.push({ ...place, reason })
        return false
      })
    })
    // Text that the user had removed again is not a loss. A lost format or delete has no text to show.
    if (!inserts || removes) conflicts.add(reason, local, rest.map(touched(step)?.[0] ?? 0), [])
  }
  lost.sort((a, b) => a.from - b.from)
  let reached = 0
  for (const { from, to, reason } of lost) {
    if (to <= reached) continue
    // A block that is still in the note, for example because the other person moved it too, is not lost.
    conflicts.add(reason, local, from, blocksBetween(local, Math.max(from, reached), to, isPresent))
    reached = to
  }
  for (const { doc, from, to } of swallowed) {
    const blocks = blocksBetween(doc, from, to, isPresent).filter(hasContent)
    if (blocks.length) conflicts.add("unseen-removed", doc, from, blocks)
  }

  if (repairs.length || dropped.length || others || mine) keepWords(own.base, base, local, trial.doc, conflicts, present)

  tr.doc = flat(tr.doc)
  keepSelection(tr, state, places)
  return { tr: tr.setMeta("rebased", undone), base, pending: kept, repairs, conflicts: conflicts.list(), moves, shared }
}

/** Each word of a text without the signs around it, and each emoji. */
const wordsIn = (text: string) => Array.from(words.segment(text), ({ segment }) => segment.match(/[\p{L}\p{N}\p{M}]+|\p{Extended_Pictographic}/gu) ?? []).flat()
/** The text of a note or a block. The address of an image or a file counts as its text. */
const allText = (doc: ProseMirrorNode) => doc.textBetween(0, doc.content.size, "\n", node => typeof node.attrs.url === "string" ? ` ${node.attrs.url} ` : "\ufffc")
type Counter = (word: string, exact?: boolean) => number
/** How often is a word in this text? Words without spaces between them, as in Chinese, can be cut in another way there. */
function countIn(text: string, word: string): number {
  const isAscii = !/[^\0-\x7f]/.test(word)
  let count = 0
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) if (!isAscii || !/[A-Za-z0-9]/.test(text.charAt(at - 1) + text.charAt(at + word.length))) count++
  return count
}
/** Few words are searched one by one. For more, a table is made once, so that a large delete does not read the note for each word. */
function counter(doc: ProseMirrorNode): Counter {
  const text = allText(doc)
  let table: Map<string, number> | undefined, joined: string | undefined, searches = 0
  return (word, exact = false) => {
    // Someone can have divided a block inside a word, so the text without borders between the blocks counts too.
    if (exact || searches++ < 64) return Math.max(countIn(text, word), countIn(joined ??= text.replaceAll("\n", ""), word))
    if (!table) { table = new Map(); for (const one of wordsIn(text)) addCount(table, one) }
    return table.get(word) ?? 0
  }
}
/** The words that a block has more often than the block with the same id in the other version. Most blocks have none. */
function movedWords(block: ProseMirrorNode, now: ReadonlyMap<string, ProseMirrorNode>): [string, number][] {
  const body = block.firstChild!, other = now.get(idOf(block))?.firstChild
  if (other?.eq(body)) return []
  const count = (node?: ProseMirrorNode | null) => {
    const counts = new Map<string, number>()
    if (node) for (const word of wordsIn(allText(block.copy(Fragment.from(node))))) addCount(counts, word)
    return counts
  }
  const there = count(other)
  return [...count(body)].map(([word, found]): [string, number] => [word, found - (there.get(word) ?? 0)]).filter(([, more]) => more > 0)
}

/**
 * The last check of a rebase, which does not trust the rules before it. It counts each word: what both sides have, plus
 * what each one added, minus what each one removed, must be in the note or in a conflict. A block with a word that is
 * there less often becomes a conflict. A word that is there more often is no loss.
 */
function keepWords(old: ProseMirrorNode, served: ProseMirrorNode, local: ProseMirrorNode, result: ProseMirrorNode, conflicts: ReturnType<typeof conflictList>, now = blocksIn(result)) {
  let versions: Map<string, ProseMirrorNode>[] | undefined
  /** Two people typed in one word, and the letters of both are there. */
  const hasBoth = (id: string) => {
    const [mine, was, theirs, body] = [...versions ??= [local, old, served].map(blocksIn), now].map(blocks => blocks.get(id)?.firstChild)
    return Boolean(mine && was && theirs && body && !body.eq(mine) && !body.eq(theirs) && body.eq(mergeBody(mine, was, theirs, diff)))
  }
  let all: Record<"old" | "served" | "local" | "result", Counter> | undefined, oldWords: string[] | undefined
  for (const doc of [local, served]) eachBlock(doc, (block, pos) => {
    const maybe = movedWords(block, now)
    if (!maybe.length) return
    const found = all ??= { old: counter(old), served: counter(served), local: counter(local), result: counter(result) }, reported = conflicts.text()
    const [here, there] = doc === local ? [found.local, found.served] : [found.served, found.local]
    const isMissing = (word: string, exact: boolean) => {
      const [before, mine, theirs] = [found.old, here, there].map(count => count(word, exact))
      // When both added it, they can have made the same change.
      return found.result(word, exact) + countIn(reported, word) < Math.min(mine + theirs - before, Math.max(mine, theirs))
    }
    const isThere = (word: string) => found.result(word) + countIn(reported, word) > 0, isNew = (part: string) => !found.old(part)
    const isLost = (word: string) => isMissing(word, false) && isMissing(word, true) && (found.old(word)
      // Someone divided the word, and both parts are there.
      ? !Array.from(word).some((_letter, i) => i > 0 && [word.slice(0, i), word.slice(i)].every(part => isNew(part) && isThere(part)))
      // A part of a word that this side divided: the whole word is there, or the other side removed it.
      : !(oldWords ??= allText(old).match(/[\p{L}\p{N}]+/gu) ?? []).some(whole => [[whole.startsWith(word), whole.slice(word.length)], [whole.endsWith(word), whole.slice(0, -word.length)]].some(([fits, rest]) => fits && isNew(rest as string) && here(rest as string)) && (isThere(whole) || !there(whole))))
    if (maybe.some(([word]) => isLost(word)) && !hasBoth(idOf(block))) conflicts.add(doc === local ? "target-removed" : "unseen-removed", doc, pos + 1, [withChildren(block, [])])
  })
}

/** The steps in place of `step`, when `last` deleted a block and `step` inserts it again: the block as it was, then what changed in it. */
function moveAndEdit(last: Step | undefined, before: ProseMirrorNode | undefined, doc: ProseMirrorNode, step: Step): Step[] | null {
  if (!(last instanceof ReplaceStep) || last.slice.size || !isInsert(step) || !step.slice.size) return null
  const slice = before!.slice(last.from, last.to), [was, now] = [slice, step.slice].map(({ content, openStart, openEnd }) => content.childCount === 1 && !openStart && !openEnd ? content.firstChild! : null)
  if (slice.eq(step.slice)) return [step]
  if (!was || !now || !isBlock(was) || !isBlock(now) || idOf(was) !== idOf(now)) return null
  const trial = new Transform(doc)
  if (trial.maybeStep(new ReplaceStep(step.from, step.from, slice)).failed) return null
  putBack(trial, step.from, was, now)
  return trial.doc.eq(step.apply(doc).doc!) ? trial.steps : null
}

/** Does a step split, join, add or remove blocks? */
const isStructural = (step: Step, before: ProseMirrorNode) => [step, step.invert(before)].some(one => {
  const { slice } = one as unknown as { slice?: Slice }
  return Boolean(slice && (slice.openStart || slice.openEnd || slice.content.firstChild?.isBlock))
})

const LETTER = /[\p{L}\p{N}]/u
/** Is this place between two words, and not inside one? */
const isEdge = (body: ProseMirrorNode, text: string, at: number) => !(LETTER.test(text.charAt(at - 1)) && LETTER.test(text.charAt(at))) || edges(body).has(at)

/**
 * Find a text in the first of these blocks that has it. A text of a few letters can be there by chance, so it counts
 * only when it is all that the block has.
 */
function findPiece(doc: ProseMirrorNode, piece: Piece, ids: readonly string[]): Piece {
  for (const id of ids) {
    const block = findBlock(doc, id), body = block?.node.firstChild
    if (!body?.isTextblock) continue
    const text = plain(body), places = id === piece.id ? [piece.offset] : []
    for (let at = text.indexOf(piece.text); at >= 0; at = text.indexOf(piece.text, at + 1)) places.push(at)
    const at = text === piece.text ? 0 : piece.text.length > 5 ? places.find(place => text.startsWith(piece.text, place) && isEdge(body, text, place) && isEdge(body, text, place + piece.text.length)) : undefined
    if (at !== undefined) return { ...piece, pos: block!.pos + 2 + at }
  }
  return piece
}

/**
 * Follow pieces of text through a step. An edit inside a piece cuts it in two. A move deletes a piece, and a later
 * step brings it back in the same block. Without `home` it can also come back in another block that the step makes.
 */
function follow(pieces: Piece[], step: Step, before: ProseMirrorNode, after: ProseMirrorNode, home = false): Piece[] {
  const map = step.getMap(), ids = stepIds(step)
  const again = (piece: Piece) => ids.length ? findPiece(after, piece, [piece.id!, ...home ? [] : ids].filter(id => ids.includes(id))) : piece
  return pieces.flatMap(piece => {
    const { pos, at, text } = piece
    if (pos === null) return [again(piece)]
    const end = pos + text.length, cuts = new Set([pos, end]), gone: [number, number][] = []
    map.forEach((from, to) => { for (const cut of [from, to]) if (cut > pos && cut < end) cuts.add(cut); gone.push([from, to]) })
    return [...cuts].sort((a, b) => a - b).slice(0, -1).map((from, i, all) => {
      const to = all[i + 1] ?? end, part = { ...piece, at: at + from - pos, text: text.slice(from - pos, to - pos), pos: map.map(from, 1) }
      if (!gone.some(range => range[0] <= from && range[1] >= to)) return part
      return again({ ...part, pos: null, id: blockAt(before, from), offset: from - before.resolve(from).start() })
    })
  })
}

/**
 * Two people moved one text to different places, for example with a join and a move, and the note has both copies.
 * This follows each such text of the last confirmed document on both ways, and removes one copy.
 */
function repeats({ old, served, local, tr, trial, receivedAt, servedAt, steps, originals, places, repairs, strayed }: {
  old: ProseMirrorNode; served: ProseMirrorNode; local: ProseMirrorNode; tr: Transaction; trial: Transform; receivedAt: number; servedAt: number
  steps: readonly Step[]; originals: readonly ProseMirrorNode[]; places: Mapping; repairs: readonly Repair[]; strayed: readonly Strayed[]
}): (() => Repair)[] {
  const mine = blocksIn(local), theirs = blocksIn(served), repaired = new Set(repairs.flatMap(({ was, now }) => [was, now].flatMap(block => block ? [...blocksIn(block).keys()] : [])))
  const cuts = new Map<string, [number, number][]>(), parts = new Map<string, [number, number][]>()
  /** The copies that stay, and those that go. A copy that stays is never removed for another text. */
  const stay: [number, number][] = [], go: [number, number][] = []
  const meets = (ranges: [number, number][], [from, to]: [number, number]) => ranges.some(([start, end]) => start < to && end > from)
  const lost = (blocks: Map<string, ProseMirrorNode>, id: string, body: ProseMirrorNode) => {
    const now = blocks.get(id)?.firstChild
    return !now || now !== body && diff(body, now).end > diff(body, now).start
  }
  /** The parts that are still there, each with its block and its place in it. */
  const placed = (pieces: Piece[], doc: ProseMirrorNode) => pieces.filter(({ pos }) => pos !== null).map(piece => ({ ...piece, id: blockAt(doc, piece.pos!), offset: piece.pos! - doc.resolve(piece.pos!).start() }))
  /**
   * A change next to equal letters can seem to be inside a text, and a moved text can come back in several steps. When
   * the whole text is there, it is one piece.
   */
  const joined = (pieces: Piece[], { at, text }: Pick<Piece, "at" | "text">, doc: ProseMirrorNode) => {
    const whole = pieces.length && (pieces.length > 1 || pieces[0].text !== text) ? findPiece(doc, { ...pieces[0], at, text, pos: null }, [pieces[0].id!]) : null
    return whole && whole.pos !== null ? [whole] : pieces
  }
  const through = (pieces: Piece[], from: number, to: number, home: boolean) => {
    for (let i = from; i < to; i++) pieces = follow(pieces, tr.steps[i], tr.docs[i], tr.docs[i + 1] ?? tr.doc, home)
    return pieces
  }
  /** The place in the final document. A repair writes a body again, so the text must be looked for there. */
  const last = (piece: Piece) => {
    const [found] = placed([piece], tr.doc)
    return found && !repaired.has(found.id!) ? trial.mapping.map(found.pos!, 1) : findPiece(trial.doc, { ...found ?? piece, pos: null }, [found?.id ?? piece.id!]).pos
  }
  /** The way of one text through the edits of the user from `i` on. */
  const locally = (pieces: Piece[], i: number) => {
    for (; i < steps.length; i++) pieces = follow(pieces, steps[i], originals[i], originals[i + 1] ?? local)
    // A block that the user moved can get its text back in several steps, one for each edit of others that arrived since then.
    return placed(pieces.map(piece => piece.pos === null ? findPiece(local, piece, [piece.id!]) : piece), local)
  }
  /** Did the user replace this block with a text that is not only its own? Then the text was copied into it, not moved. */
  const isCopy = (id: string | null) => id !== null && steps.some((step, i) => stepIds(step).includes(id)
    && ![undefined, findBlock(originals[i + 1] ?? local, id)?.node.firstChild!.textContent].includes(findBlock(originals[i], id)?.node.firstChild!.textContent))
  /** `theirs` are the same texts at step `from` of the transaction. `id` is the block that had them first. */
  const compare = (id: string | null, ours: Piece[], theirs: Piece[], from: number) => {
    for (const b of theirs) for (const a of ours) {
      const at = Math.max(a.at, b.at), size = Math.min(a.at + a.text.length, b.at + b.text.length) - at
      const [first, second] = [a, b].map(piece => ({ ...piece, at, text: piece.text.substr(at - piece.at, size), pos: piece.pos! + at - piece.at, offset: piece.offset + at - piece.at }))
      if (size <= 0 || !first.text.trim()) continue
      const { pos: start, deleted } = places.mapResult(first.pos, 1), end = places.mapResult(first.pos + size, -1)
      const left = last({ ...first, pos: deleted || end.deleted || end.pos - start !== size ? null : start })
      // A repair can also bring the block of the server back, although the user had moved its text on.
      for (const part of [...joined(through([second], from, tr.steps.length, true), second, tr.doc), ...repaired.has(b.id!) ? [{ ...second, pos: null }] : []]) {
        const right = last(part)
        if (left === null || right === null || Math.abs(left + part.at - at - right) < part.text.length) continue
        // The person who took the text out of its block wins over the one who left it there, and the server wins over the user.
        const size = part.text.length, own = left + part.at - at, [copy, other] = a.id !== id && b.id === id && !isCopy(a.id) ? [right, own] : [own, right], block = blockAt(trial.doc, copy)!
        const $copy = trial.doc.resolve(copy), text = plain($copy.parent), start = $copy.parentOffset
        if (meets(stay, [copy, copy + size]) || meets(go, [other, other + size]) || !isEdge($copy.parent, text, start) || !isEdge($copy.parent, text, start + size)) continue
        stay.push([other, other + size])
        go.push([copy, copy + size])
        cuts.set(block, joinRange(cuts.get(block) ?? [], start, start + size))
        parts.set(block, [...parts.get(block) ?? [], [start, start + size]])
      }
    }
  }
  eachBlock(old, (node, pos) => {
    const id = idOf(node), body = node.firstChild!
    if (!body.isTextblock || !body.content.size || !lost(mine, id, body) && !lost(theirs, id, body)) return
    const start: Piece[] = [{ at: 0, text: plain(body), pos: pos + 2, id, offset: 0 }]
    // Text that one of the two removed cannot be there twice.
    const there = joined(placed(through(start, receivedAt, servedAt, false), served), start[0], served)
    if (there.length) compare(id, joined(locally(start, 0), start[0], local), there, servedAt)
  })
  for (const { index, text, from, to, next } of strayed) {
    const start: Piece = { at: 0, text, pos: from, id: null, offset: 0 }
    compare(blockAt(originals[index + 1] ?? local, from), locally([start], index + 1), placed([{ ...start, pos: to }], tr.docs[next] ?? tr.doc), next)
  }
  // One of these blocks can be below another one, so each repair starts from the document after the one before it.
  return [...cuts].map(([id, ranges]) => () => {
    const { node, pos } = findBlock(trial.doc, id)!, body = node.firstChild!
    let { content } = body
    // The last check: a copy goes only when its text is somewhere else in the note. Twice is better than gone.
    const around = trial.doc.textBetween(0, pos + 1, "\n", "\ufffc") + "\n" + trial.doc.textBetween(pos + 1 + body.nodeSize, trial.doc.content.size, "\n", "\ufffc")
    for (const [from, to] of ranges.sort((a, b) => b[0] - a[0])) {
      const rest = content.cut(0, from).append(content.cut(to)), others = `${around}\n${plain(body.copy(rest))}`
      // Two texts side by side here can be at two places elsewhere.
      if (parts.get(id)!.every(([start, end]) => start < from || end > to || others.includes(plain(body).slice(start, end)))) content = rest
    }
    const isEmpty = !content.size && node.childCount === 1 && trial.doc.resolve(pos).parent.childCount > 1
    return { id, was: node, now: isEmpty ? null : node.copy(node.content.replaceChild(0, body.copy(content))) }
  })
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
function leavesBetween(doc: ProseMirrorNode, from: number, to: number, except: Ranges): [number, number][] {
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

function mapRanges(ranges: Ranges, map: StepMap): [number, number][] {
  return ranges.flatMap(([from, to]): [number, number][] => {
    const start = map.map(from, 1), end = map.map(to, -1)
    return end > start ? [[start, end]] : []
  })
}

/** Add a range, so that no two ranges overlap. */
function joinRange(ranges: Ranges, from: number, to: number): [number, number][] {
  const apart = (ranges as readonly [number, number][]).filter(([start, end]) => {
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
    const target = foreignIds.has(idOf(node)) ? findBlock(now, idOf(node)) : null
    return target?.node.eq(node) ? step.map(StepMap.offset(target.pos - $from.before(depth))) : null
  }
  return null
}

/**
 * Turn `was` at `pos` into `now` with a change for each place that differs. No change crosses a table cell or a block.
 */
function putBack(tr: Transform, pos: number, was: ProseMirrorNode, now: ProseMirrorNode) {
  if (was.eq(now)) return
  if (!was.sameMarkup(now)) { tr.replaceWith(pos, pos + was.nodeSize, now); return }
  if (was.isTextblock) {
    const { start, end, newEnd } = change(was, now)
    tr.replace(pos + 1 + start, pos + 1 + end, now.slice(start, newEnd))
    return
  }
  // Children that are equal at both ends stay. When the rest does not pair up, all of it is replaced.
  let first = 0, last = was.childCount, end = now.childCount
  while (first < last && first < end && was.child(first).eq(now.child(first))) first++
  while (last > first && end > first && was.child(last - 1).eq(now.child(end - 1))) { last--; end-- }
  const starts: number[] = [pos + 1]
  was.forEach((child, offset) => starts.push(pos + 1 + offset + child.nodeSize))
  if (last === end) while (last > first) putBack(tr, starts[--last], was.child(last), now.child(last))
  else tr.replaceWith(starts[first], starts[last], now.children.slice(first, end))
}

/** The blocks directly below a block, and the block with other ones. */
const childrenOf = (block: ProseMirrorNode) => block.childCount > 1 ? block.child(1).children : []
const withChildren = (block: ProseMirrorNode, children: readonly ProseMirrorNode[]) =>
  block.copy(Fragment.from(children.length ? [block.firstChild!, block.type.schema.nodes.blockGroup.create(null, children)] : [block.firstChild!]))

/** The part of `was` that differs in `now`, and its new end. */
function diff(was: ProseMirrorNode, now: ProseMirrorNode): { start: number; end: number; newEnd: number } {
  const start = was.content.findDiffStart(now.content), end = was.content.findDiffEnd(now.content)
  if (start === null || !end) return { start: 0, end: 0, newEnd: 0 }
  const overlap = Math.max(0, start - Math.min(end.a, end.b))
  return { start, end: end.a + overlap, newEnd: end.b + overlap }
}

/**
 * The change from `was` to `now`, never with a part of another word: an undo of the old word must leave the new one whole.
 * An insert or a delete next to equal letters can have several places: "red" before "red" is also "edr" after its "r".
 */
function change(was: ProseMirrorNode, now: ProseMirrorNode) {
  const { start, end, newEnd } = diff(was, now), isInsert = end === start
  if (isInsert || newEnd === start) {
    const [short, long] = isInsert ? [was, now] : [now, was], size = (isInsert ? newEnd : end) - start, text = plain(long), rest = plain(short)
    for (let at = start; at >= 0; at--) {
      if (isEdge(short, rest, at) && isEdge(long, text, at) && isEdge(long, text, at + size)) {
        if (short.content.cut(0, at).append(long.content.cut(at, at + size)).append(short.content.cut(at)).eq(long.content)) return { start: at, end: isInsert ? at : at + size, newEnd: isInsert ? at + size : at }
        break
      }
      if (text.charAt(at - 1) !== text.charAt(at + size - 1)) break
    }
  }
  return wordDiff(was, now)
}

const words = /* @__PURE__ */ new Intl.Segmenter("en", { granularity: "word" })
/** The text of a body with one character for each position, and the places between its words. */
const plain = (node: ProseMirrorNode) => node.textBetween(0, node.content.size, "", "\ufffc")
const edges = (node: ProseMirrorNode) => new Set([node.content.size, ...Array.from(words.segment(plain(node)), ({ index }) => index)])

/** As `diff`, for whole words: letters of two people in one word would make a word that nobody wrote. */
function wordDiff(was: ProseMirrorNode, now: ProseMirrorNode) {
  let { start, end, newEnd } = diff(was, now)
  const old = edges(was), fresh = edges(now)
  while (!old.has(start) || !fresh.has(start)) start--
  while (!old.has(end) || !fresh.has(newEnd)) { end++; newEnd++ }
  return { start, end, newEnd }
}

/** Text that two people changed: the change from `was` to `now` on top of `mine`, or `mine` when the two changes overlap. `find` gives a change. */
function mergeBody(mine: ProseMirrorNode, was: ProseMirrorNode, now: ProseMirrorNode, find = wordDiff): ProseMirrorNode {
  if (mine.eq(was)) return now
  if (now.eq(was) || ![mine, was, now].every(node => node.isTextblock)) return mine
  const theirs = find(was, now), own = find(was, mine)
  // Both people made the same change, for example they joined the same two blocks.
  if (theirs.start === own.start && theirs.end === own.end && now.content.cut(theirs.start, theirs.newEnd).eq(mine.content.cut(own.start, own.newEnd))) return was.sameMarkup(mine) ? now : mine
  const shift = own.end <= theirs.start ? own.newEnd - own.end : theirs.end <= own.start ? 0 : null
  if (shift === null) return mine
  const content = mine.content.cut(0, theirs.start + shift).append(now.content.cut(theirs.start, theirs.newEnd)).append(mine.content.cut(theirs.end + shift))
  const kind = was.sameMarkup(mine) ? now : mine
  return kind.type.validContent(content) ? kind.copy(content) : mine
}

/**
 * The user moved a block as `was`, the server had it as `now`, and it is `mine` after the later edits of the user.
 * The result has the edits of both. `skip` names blocks that are elsewhere in the note, or that someone removed.
 * `around` gives the text of the rest of the note, and `movedOut` the bodies there that `was` had inside.
 * `applied` gets, by block id, each body of `now` that the result has. `rewritten` names blocks that keep the text of the user.
 */
function mergeMoved(mine: ProseMirrorNode, was: ProseMirrorNode, now: ProseMirrorNode, skip: ReadonlySet<string>, around: () => string, movedOut: readonly ProseMirrorNode[], applied: Map<string, ProseMirrorNode[]>, rewritten: ReadonlySet<string>): ProseMirrorNode {
  const own = blocksIn(mine), old = blocksIn(was), theirs = blocksIn(now), placed = new Set<string>()
  const stays = (block: ProseMirrorNode) => {
    const id = idOf(block), before = old.get(id)
    // A block that `was` had and `mine` does not have was removed by the user after the move.
    return !placed.has(id) && (own.has(id) ? !(skip.has(id) && before?.eq(block)) : !before && !skip.has(id))
  }
  const bodyOf = (id: string) => rewritten.has(id) ? own.get(id)!.firstChild! : mergeBody(own.get(id)!.firstChild!, old.get(id)!.firstChild!, theirs.get(id)!.firstChild!)
  /** Did a block keep the text of the user, although another person changed it? */
  const kept = (id: string) => own.has(id) && old.has(id) && theirs.has(id) && !old.get(id)!.firstChild!.eq(theirs.get(id)!.firstChild!) && bodyOf(id).eq(own.get(id)!.firstChild!)
  const merge = (block: ProseMirrorNode): ProseMirrorNode => {
    const id = idOf(block), before = old.get(id), other = theirs.get(id), children: ProseMirrorNode[] = []
    placed.add(id)
    const add = (child: ProseMirrorNode, at = children.length) => { if (stays(child)) children.splice(at, 0, merge(own.get(idOf(child)) ?? child)) }
    const ids = (parent: ProseMirrorNode) => childrenOf(parent).map(idOf).join("\n")
    // The order of the server is right as long as the user did not change the list.
    if (before && other && ids(before) === ids(block)) {
      childrenOf(other).forEach(child => add(child))
      childrenOf(block).forEach((child, i) => { if (!theirs.has(idOf(child))) add(child, i) })
    } else {
      childrenOf(block).forEach(child => add(child))
      // A new block of another person. When it is a part of a text that the user changed, the user still has that text.
      if (other) childrenOf(other).forEach((child, i, all) => {
        const previous = i ? idOf(all[i - 1]) : id, at = children.findIndex(node => idOf(node) === previous)
        const { textContent } = child, isCopy = Boolean(textContent) && was.textContent.includes(textContent) && movedOut.some(body => body.textContent.includes(textContent))
        if (!own.has(idOf(child)) && !old.has(idOf(child)) && !kept(previous) && !isCopy) add(child, i && at < 0 ? children.length : at + 1)
      })
    }
    return withChildren(before && other ? block.copy(Fragment.from(bodyOf(id))) : block, children)
  }
  const merged = merge(mine), all = blocksIn(merged)
  // Another person moved text from one block to another, for example with a split or a join. When the text left its
  // block here and did not arrive in the other one, the version of the user stays. It also stays when two people
  // changed one list in ways that do not fit together.
  const complete = [...own].every(([id, block]) => {
    if (!all.has(id) && stays(block)) return false
    const before = block.firstChild!, after = all.get(id)?.firstChild
    if (after?.eq(before) || !before.isTextblock) return true
    const { start, end } = after ? diff(before, after) : { start: 0, end: before.content.size }, gone = before.textBetween(start, end, "\n")
    return !gone || !now.textContent.includes(gone) || merged.textContent.includes(gone) || around().includes(gone)
  })
  if (!complete) return mine
  // A second repair of a block can undo what the first one put there.
  for (const [id, block] of all) if (own.has(id) && !own.get(id)!.firstChild!.eq(block.firstChild!)) applied.delete(id)
  for (const [id, block] of theirs) if (all.has(id) && (!own.has(id) || old.has(id) && !kept(id))) applied.set(id, [...applied.get(id) ?? [], block.firstChild!])
  return merged
}

/** Put the edits of others back into a block that the user moved. False when the block is no longer what the move carried. */
function repairMovedBlock(tr: Transform, { id, was, now }: Repair): boolean {
  const target = findBlock(tr.doc, id)
  if (!target?.node.eq(was)) return false
  if (now) putBack(tr, target.pos, was, now)
  else tr.delete(target.pos, target.pos + was.nodeSize)
  return true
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

/** A copy that the host can change. The stored content shares its attributes with the document. */
const copyOf = ({ id, reason, text, content, blockId }: StoredConflict): NoteSyncConflict => ({ id, reason, text, content: structuredClone(content), blockId })

/**
 * One transaction that applies the batches after the current version and moves the unsent edits on top.
 * Dispatch it before the state changes. A batch of this client that was in flight becomes confirmed.
 */
export function receiveNoteBatches(state: EditorState, batches: readonly NoteSyncBatch[]): { transaction: Transaction; conflicts: NoteSyncConflict[] } {
  const { transaction, conflicts } = receiveBatches(state, batches)
  return { transaction, conflicts: conflicts.map(copyOf) }
}

function receiveBatches(state: EditorState, batches: readonly NoteSyncBatch[]): { transaction: Transaction; conflicts: StoredConflict[] } {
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
  // Keep the same grouping budget even when paged snapshots make repeating edits cheaper.
  const parts = own.pending.reduce((sum, entry) => sum + entry.count, 0)
  const heavy = parts * (state.doc.firstChild?.childCount ?? 0) > REBASE_COPIES ? own.pending.filter(entry => entry.run && entry.count > 1) : []
  const { tr, base, pending, repairs, conflicts, moves, shared } = rebase(state, own, version, received, new Set(heavy))
  const next: SyncState = { ...own, version, base, pending, bytes: pending.reduce((sum, entry) => sum + entry.bytes, 0) }
  return { transaction: tr.setMeta("addToHistory", false).setMeta(syncKey, { state: next, repairs, moves, shared }), conflicts }
}

/**
 * The next batch to push, or null. The answer stays the same until `receiveNoteBatches` confirms or moves it,
 * so a retry after a lost answer is safe. Later edits go into the batch after it. A new batch ends before `limit`
 * steps or `maxBytes` are passed, but it always has one step.
 */
export function nextNoteBatch(state: EditorState, limit = MAX_BATCH_STEPS, maxBytes = Infinity): NoteSyncBatch | null {
  const { clientId, version, seq, pending, base } = syncState(state)
  if (!pending.length) return null
  if (pending[0].seq === null) {
    let bytes = 0, end = pending.findIndex((entry, i) => {
      bytes += entry.bytes
      // A limit that is not a number must not stop the sync, so each comparison is false for it.
      return i > 0 && (i >= MAX_BATCH_STEPS || i >= limit || bytes > maxBytes)
    })
    // End where a change ends, if there is such a place.
    let border = end
    while (border > 0 && pending[border].tied) border--
    if (border > 0) end = border
    // A move can insert its copy before it deletes the block. The server refuses a batch that ends between the two.
    const steps = pending.slice(0, end < 0 ? 0 : end).map(entry => entry.step)
    while (end > 1 && makesCopies(base, steps.slice(0, end).reduce((doc, step) => step.apply(doc).doc!, base), steps)) end--
    for (const entry of end < 0 ? pending : pending.slice(0, end)) entry.seq = seq + 1
  }
  const sent = pending.filter(entry => entry.seq === pending[0].seq)
  return { clientId, seq: pending[0].seq!, version, steps: sent.map(entry => entry.step.toJSON() as unknown) }
}

/** The local edits that the server does not have, oldest first, each with the step that undoes it. A run of typing is one edit. */
export function unsentNoteSteps(state: EditorState): { step: Step; inverted: Step; addToHistory: boolean }[] {
  return syncState(state).pending.map(entry => ({ step: entry.step, inverted: entry.run ? removeRun(entry) : entry.parts.inverted, addToHistory: entry.addToHistory }))
}

/**
 * An in-memory server for tests, demos and one process. A real server must store the document, the batch and the
 * last `seq` of the client in one commit, and must check the permission of the caller before each call.
 * The log is never shortened here, so memory grows with the number of edits.
 */
export function createNoteAuthority(options: { doc: ProseMirrorNode; version?: number }): NoteSyncTransport & { readonly doc: ProseMirrorNode; readonly version: number } {
  const start = options.version ?? 0, log: (Omit<NoteSyncBatch, "steps"> & { json: string })[] = [], clients = new Map<string, number>()
  let { doc } = options
  const version = () => start + log.length
  const invalid = (message: string) => new NoteSyncError("invalid-batch", message)
  return {
    get doc() { return doc },
    get version() { return version() },
    async pull(since, signal) {
      signal?.throwIfAborted()
      return { version: version(), batches: log.slice(Math.max(0, since - start)).map(({ json, ...batch }) => ({ ...batch, steps: JSON.parse(json) as unknown[] })) }
    },
    async push(batch, signal) {
      signal?.throwIfAborted()
      if (!batch || typeof batch !== "object" || typeof batch.clientId !== "string" || !batch.clientId || !isCount(batch.seq) || !isCount(batch.version)
        || !Array.isArray(batch.steps) || !batch.steps.length || batch.steps.length > MAX_BATCH_STEPS) {
        throw invalid(`A batch needs a client id, a sequence number, a version and 1 to ${MAX_BATCH_STEPS} steps.`)
      }
      const { clientId, seq } = batch
      let json: string
      try { json = JSON.stringify(batch.steps) } catch { throw invalid("A step is not a JSON value.") }
      if (seq <= (clients.get(clientId) ?? -1)) {
        const stored = log.findLast(entry => entry.clientId === clientId && entry.seq === seq)
        if (!stored || stored.json !== json) throw invalid("Two editors use one client id. Give each editor its own id.")
        return { status: "accepted", version: version() }
      }
      if (batch.version !== version()) return { status: "behind", version: version() }
      const steps = parseSteps(doc.type.schema, JSON.parse(json) as unknown[])
      let next = doc, changed: [number, number][] = []
      for (const step of steps) {
        try { next = step.apply(next).doc! } catch { next = null! }
        if (!next) throw invalid("A step does not fit the document. Pull, rebase and send the batch again.")
        const map = step.getMap(), range = touched(step)
        changed = changed.map(([from, to]) => [map.map(from, -1), map.map(to, 1)])
        if (range) changed.push([map.map(range[0], -1), map.map(range[1], 1)])
      }
      if (makesCopies(doc, next, steps)) throw invalid("The batch puts one block id into the note twice. Give the new block its own id.")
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
      log.push({ clientId, seq, version: batch.version, json })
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
  /** Ids of the operations that a ledger plugin in the same state remembers. A record without it had none. */
  applied?: string[]
}
/** The ledger of `./engine`, or null. The two entries share this name and no code. */
const ledgerOf = (state: EditorState) => (state.plugins.find(plugin => (plugin.spec as { noteOperationLedger?: boolean }).noteOperationLedger)?.getState(state) ?? null) as { ids(): string[] } | null

const damaged = () => new NoteSyncError("storage-failed", "The saved copy of this note is damaged. Load the note from the server. Nothing was deleted.")

function parseHead(text: string): Head {
  let head: Head
  try { head = JSON.parse(text) as Head } catch { throw damaged() }
  if (head?.v !== 1 || ![head.clientId, head.session].every(isName) || ![head.version, head.base, head.pending, head.unsent, head.lastSeq, head.seq ?? 0].every(isCount) || !Array.isArray(head.trash)
    || !Array.isArray(head.conflicts) || !head.conflicts.every(entry => isName(entry?.id) && typeof entry.text === "string" && Array.isArray(entry.content) && Array.isArray(entry.near))
    || head.applied !== undefined && !(Array.isArray(head.applied) && head.applied.every(isName))) throw damaged()
  return head
}

/**
 * Read a saved note. Build the state from `doc` with `noteSyncPlugin(saved)`, then apply the `pending` steps in one
 * transaction and create the sync. Returns null when nothing is saved. A damaged record throws and stays in place.
 * `appliedOperations` has the ids of the operation ledger that was in the state. Give them to the new ledger.
 */
export async function loadNoteSync(storage: NoteSyncStorage, key: string, schema: Schema): Promise<{ clientId: string; version: number; doc: ProseMirrorNode; pending: Step[]; appliedOperations: string[] } | null> {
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
    if (pending.length !== head.unsent || !pending.every(([seq]) => isCount(seq ?? 0))) throw damaged()
    const steps = pending.map(([seq, json]) => {
      const step = Step.fromJSON(schema, json)
      end = step.apply(end).doc!
      loadedSteps.set(step, { seq, session: head.session, lastSeq: head.lastSeq })
      return step
    })
    end.check()
    // Without unsent edits the old id has no purpose, and a new one cannot repeat a number.
    return { clientId: steps.length ? head.clientId : randomId(), version: head.version, doc, pending: steps, appliedOperations: head.applied ?? [] }
  } catch { throw damaged() }
}

// ---------------------------------------------------------------------------------------------
// createNoteSync
// ---------------------------------------------------------------------------------------------

/** Insert lost content as new blocks after the nearest block that still exists. False when there is none. */
function insertLost(tr: Transaction, conflict: StoredConflict): boolean {
  const ends = new Map<string, number>(), used = new Set<string>()
  eachBlock(tr.doc, (node, pos) => ends.set(idOf(node), pos + node.nodeSize))
  const fresh = (node: ProseMirrorNode): ProseMirrorNode => {
    const content: ProseMirrorNode[] = []
    node.forEach(child => content.push(child.isText ? child : fresh(child)))
    const { id } = node.attrs, copy = isBlock(node) && (!id || ends.has(String(id)) || used.has(String(id)))
    if (id) used.add(String(id))
    const attrs = copy ? { ...node.attrs, id: randomId() } : node.attrs
    return node.type.create(attrs, content, node.marks)
  }
  try {
    const blocks = conflict.content.map(json => fresh(tr.doc.type.schema.nodeFromJSON(json)))
    if (!blocks.length) return false
    for (const block of blocks) block.check()
    const near = conflict.near.find(id => ends.has(id))
    tr.insert(near === undefined ? 1 : ends.get(near)!, blocks)
    return true
  } catch { return false }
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
  const { transport, storage, key = "open-note-editor" } = options, limits = { ...DEFAULT_LIMITS }
  const { noteSyncListeners: listeners, noteSyncMounted: mounted } = syncKey.get(options.view.state)?.spec as { noteSyncListeners: Listeners; noteSyncMounted: { view: NoteSyncView | null } } ?? {}
  // An editor can replace its view, for example when it becomes read-only. The state goes on in the new one.
  const live = () => (options.view as { isDestroyed?: boolean }).isDestroyed && mounted.view || options.view
  const current = () => syncState(live().state)
  // A limit that is missing, not a number, endless or below 1 keeps its default. It would switch the bound off, or stop an empty note.
  for (const name of Object.keys(limits) as (keyof NoteSyncLimits)[]) { const value = options.limits?.[name]; if (Number.isFinite(value) && value! >= 1) limits[name] = value! }
  const { session } = current()
  let online = true, closed = false, ended: Promise<void> | null = null
  let conflicts: readonly StoredConflict[] = []
  /** `stop` needs the host. `failure` passes: the loop tries again. */
  let stop: NoteSyncError | null = null, failure: NoteSyncError | null = null, storageError: NoteSyncError | null = null
  let news = 1, pulled = 0, serverVersion = 0, attempts = 0, hurry = false, cut = false
  let request: AbortController | null = null, saveTimer: ReturnType<typeof setTimeout> | undefined, composeTimer: ReturnType<typeof setTimeout> | undefined
  let waiting: (() => void)[] = []
  let wake = () => {}, woken = new Promise<void>(resolve => { wake = resolve })
  const poke = () => { wake(); woken = new Promise<void>(resolve => { wake = resolve }) }
  /** An error in a callback of the host must not look like a network error. */
  const tell = <T>(callback: ((value: T) => void) | undefined, value: T) => {
    try { callback?.(value) } catch (error) { queueMicrotask(() => { throw error }) }
  }

  /** A host that puts another note into the same editor must not mix the two notes. */
  const checkNote = () => {
    if (current().session !== session) throw stop = new NoteSyncError("version-gap", "The editor holds another note now. Close this sync, and mount one editor for each note.")
  }

  // --- Status ---

  const full = ({ pending, bytes }: SyncState) => pending.length >= limits.pendingSteps || bytes >= limits.pendingBytes
  const crowded = () => conflicts.length >= limits.conflicts
  const status = (): NoteSyncStatus => {
    const own = current(), { version, pending } = own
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

  let stored: Head | null = null, saved: { pending: readonly Entry[]; conflicts: readonly StoredConflict[]; ledger: unknown; complete: boolean } | null = null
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
    // Only names that this note can own. A damaged list must not delete the values of another note.
    trash = head?.trash.filter(name => typeof name === "string" && name.startsWith(`${key}/`) && /^(base|pending)\/\d+$/.test(name.slice(key.length + 1))) ?? []
    baseVersion = null
  }

  async function write() {
    if (!storage || stop?.code === "storage-failed") return
    try {
      checkNote()
      if (!opened) await open()
      const own = current(), seq = own.pending[0]?.seq ?? null, lost = conflicts, ledger = ledgerOf(live().state)
      if (saved?.pending === own.pending && saved.conflicts === lost && saved.ledger === ledger && stored!.version === own.version && stored!.seq === seq) { storageError = null; return }
      const number = (stored?.pending ?? 0) + 1, old = trash.slice(-1_000)
      let steps = since.filter(batch => batch.version >= (baseVersion ?? Infinity) && batch.version < own.version), base = stored?.base ?? 0
      const large = steps.reduce((sum, batch) => sum + batch.count + batch.steps.length / 5_000, 0) >= BASE_STEPS && Date.now() - baseTime >= BASE_INTERVAL_MS
      // Confirmed steps are in the same record as the unsent ones, so they have the same bound.
      const whole = baseVersion === null || steps.length !== own.version - baseVersion || large || steps.reduce((sum, batch) => sum + batch.steps.length, 0) > limits.pendingBytes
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
      const head: Head = { v: 1, clientId: own.clientId, session: own.session, version: own.version, base, pending: number, unsent: count, seq, lastSeq: own.seq, conflicts: [...lost], trash: old, ...(ledger?.ids().length ? { applied: ledger.ids() } : {}) }
      // When this write fails nobody knows which head is stored, so the next save reads it first.
      opened = false
      await storage.set(`${key}/head`, JSON.stringify(head))
      opened = true
      stored = head
      saved = { pending: own.pending, conflicts: lost, ledger, complete: count === own.pending.length }
      if (whole) { baseVersion = own.version; baseTime = Date.now(); since = since.filter(batch => batch.version >= own.version) }
      storageError = null
      trash = old
      // The save is complete here. A delete that fails is repeated after the next save.
      try { for (const name of old) if (name !== `${key}/base/${base}` && name !== `${key}/pending/${number}`) await storage.delete(name); trash = [] } catch { /* See `trash`. */ }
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

  /** Never touch the document while an input method composes text. False when the sync went offline or closed meanwhile. */
  const composed = async () => { while (live().composing && online && !closed) await woken; return online && !closed }

  function receive(batches: readonly NoteSyncBatch[]) {
    checkNote()
    const { version } = current(), { transaction, conflicts: found } = receiveBatches(live().state, batches)
    // A server can repeat a batch in one answer. Only its first copy counts, as in `receiveBatches`.
    let next = version
    const added = batches.filter(batch => batch.version === next && ++next)
    if (!added.length) return
    let thrown: { cause: unknown } | undefined
    try { live().dispatch(transaction) } catch (cause) { thrown = { cause } }
    if (current().version !== next) throw new NoteSyncError("invalid-batch", "The editor did not accept the received edits. Check the plugins that filter transactions.", thrown)
    // The editor took the edits, and then other code of the host failed.
    if (thrown) tell(() => { throw thrown.cause }, null)
    // A list that no save could use for this long is dropped. The next save then writes the whole document.
    if (since.length > 10 * BASE_STEPS) since = []
    if (storage) for (const batch of added) since.push({ version: batch.version, steps: JSON.stringify(batch.steps), count: batch.steps.length })
    if (found.length) conflicts = [...conflicts, ...found]
    for (const conflict of found) tell(options.onConflict, copyOf(conflict))
    saveSoon()
    report()
  }

  async function pull() {
    // Edits of an earlier session that nobody loaded must be found before this note changes.
    if (storage && !adopted) await save()
    if (storage && !adopted) throw stop ?? storageError
    const seen = news, { version } = current()
    const answer = await call(signal => transport.pull(version, signal))
    if (!isCount(answer?.version) || !Array.isArray(answer.batches) || !answer.batches.every(batch => isCount(batch?.version) && Array.isArray(batch.steps))) {
      throw new NoteSyncError("transport-failed", "The server sent an answer that is not a list of batches. Check the transport.")
    }
    if (answer.version < Math.max(serverVersion, version)) throw new NoteSyncError("transport-failed", `The server answered with version ${answer.version}, which is older than this note. It will be asked again.`)
    serverVersion = answer.version
    const batches = answer.batches.filter(batch => batch.version >= version)
    if (!batches.length && answer.version > version) throw new NoteSyncError("version-gap", `The server no longer has the edits after version ${version}. Load the note again. Unsent edits stay in the storage.`)
    for (let i = 0; i < batches.length && !crowded();) {
      const start = i
      for (let steps = 0; i < batches.length && (i === start || steps + batches[i].steps.length <= RECEIVE_STEPS); i++) steps += batches[i].steps.length
      if (!await composed()) return
      receive(batches.slice(start, i))
      // A long absence brings many edits. Let the page draw between two groups.
      if (i < batches.length) await new Promise(resolve => setTimeout(resolve))
    }
    if (current().version >= answer.version) pulled = seen
  }

  async function push() {
    const batch = nextNoteBatch(live().state, Math.min(limits.batchSteps, limits.pendingSteps), limits.pendingBytes)!
    if (storage) await save()
    if (!mayPush(batch)) throw stop ?? storageError
    const answer = await call(signal => transport.push(batch, signal))
    if (answer?.status !== "accepted" && answer?.status !== "behind" || !isCount(answer.version)) throw new NoteSyncError("transport-failed", "The server sent an answer that is not a push result. Check the transport.")
    serverVersion = Math.max(serverVersion, answer.version)
    if (answer.status === "accepted") {
      // Offline, the next pull confirms the batch.
      if (await composed()) receive([batch])
    } else if (answer.version <= batch.version) throw new NoteSyncError("transport-failed", `The server is at version ${answer.version} and refused an edit for version ${batch.version}. It will be asked again.`)
    if (serverVersion > current().version) news++
  }

  const settle = () => { for (const resolve of waiting.splice(0)) resolve() }

  async function run() {
    await null
    if (storage) await save()
    while (!closed) {
      if (!online || stop || crowded() || (pulled === news && !current().pending.length)) {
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

  const onEdit = (composed: boolean) => {
    // ProseMirror reads the composed text up to 20 ms after the end of a composition.
    if (composed) { if (!closed) { clearTimeout(composeTimer); composeTimer = setTimeout(poke, 30) }; return }
    if (current().pending !== saved?.pending) saveSoon()
    report()
    poke()
  }
  /** Ask the server again now. `stop` needs an action of the host, so only the calls that are one try it again. */
  const restart = (again = true) => {
    news++
    hurry = true
    if (again) stop = null
    poke()
  }
  listeners.add(onEdit)
  const loop = run()

  return {
    status,
    conflicts: () => conflicts.map(copyOf),
    resolve(id, action) {
      const conflict = conflicts.find(entry => entry.id === id)
      if (!conflict || closed) return false
      if (action === "restore") {
        const before = live().state, transaction = closeHistory(before.tr)
        if (live().composing || !insertLost(transaction, conflict)) return false
        // A listener of the editor can call `resolve` again before `dispatch` returns, so the conflict leaves the list first.
        const index = conflicts.indexOf(conflict)
        conflicts = conflicts.filter(entry => entry !== conflict)
        try { live().dispatch(transaction) } finally {
          if (live().state.doc === before.doc) conflicts = [...conflicts.slice(0, index), conflict, ...conflicts.slice(index)]
        }
        if (live().state.doc === before.doc) return false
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
    notify() { if (!closed) restart(false) },
    close() {
      return ended ??= (async () => {
        closed = true
        clearTimeout(composeTimer)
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
