import { nodeToBlock } from "@blocknote/core"
import { closeHistory } from "@tiptap/pm/history"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { EditorState, type Transaction } from "@tiptap/pm/state"
import {
  formatNoteBlockSegments,
  noteFormatSources,
  readNoteFormatPlan,
  readNoteFormatSources,
} from "../auto-format.ts"
import { checkChangedRanges, locateBlocks, type LocatedBlockPosition } from "../block-actions.ts"
import { decodeNoteBlock, extractBlockBodyText, type NoteBlock } from "./document.ts"
import { hasOnlyKeys, isPlainObject, NoteOperationError, NoteProposalError } from "./errors.ts"
import {
  applyNoteOperations,
  assignIdsAndCollect,
  findOperationLedgerState,
  hasOperationBlocks,
  hasUnpairedSurrogate,
  isGraphemeBoundary,
  isValidId,
  textPlace,
  MAX_INSERTED_BLOCKS,
  MAX_OPERATION_CHARS,
  MAX_OPERATIONS,
  measureJsonChars,
  OPERATION_META_KEY,
  validateAuthor,
  validateOperationsStatic,
  type NoteAuthor,
  type NoteOperation,
  type NoteOperationMeta,
  type NoteOperationRefusal,
  type NotePlace,
} from "./operations.ts"

export type NoteSource = { id: string; title?: string; url?: string; blockId?: string }

export type NoteHunk = {
  id: string
  operation: NoteOperation
  base: Record<string, string>
  needs: string[]
  open: boolean
  status: "pending" | "accepted" | "rejected"
}

export type NoteProposal = {
  version: 1
  id: string
  author: NoteAuthor
  sources: NoteSource[]
  status: "streaming" | "ready" | "cancelled"
  hunks: NoteHunk[]
}

export type NoteHunkConflict = {
  hunkId: string
  blockId: string | null
  reason: "block-missing" | "block-changed" | "text-changed" | "needs-hunk"
}

/**
 * What happened to one approved hunk. `applied` and `moved` are in the transaction, the others are not.
 * `blockId` names the block that decided it.
 */
export type NoteHunkOutcome = {
  hunkId: string
  blockId: string | null
  outcome: "applied" | "moved" | "changed" | "duplicate" | "deleted"
}

const MAX_PROPOSAL_ID_LENGTH = 160
const MAX_PROPOSAL_SOURCES = 1_000

const SOURCE_KEYS = new Set(["id", "title", "url", "blockId"])
const PROPOSAL_KEYS = new Set(["version", "id", "author", "sources", "status", "hunks"])
const HUNK_KEYS = new Set(["id", "operation", "base", "needs", "open", "status"])

type SimCacheEntry = {
  doc: ProseMirrorNode
  simState: EditorState
  touchedBy: Map<string, string>
  subtreeTouchedBy: Map<string, Set<string>>
  existingIds: Set<string>
  hunkCount: number
  counters: { blocks: number; chars: number }
  consumed: boolean
  /** Text that arrived for open hunks after `simState`. The next extend adds it. */
  tails: Map<string, string>
}

const proposalSimCache = new WeakMap<NoteProposal, SimCacheEntry>()
/** The document that a streaming proposal read first. A block that a person changed after that must become a conflict. */
const proposalRead = new WeakMap<NoteProposal, ProseMirrorNode>()

function keepRead(from: NoteProposal, to: NoteProposal): NoteProposal {
  const read = proposalRead.get(from)
  if (read && to.status === "streaming") proposalRead.set(to, read)
  return to
}

function isValidProposalId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_PROPOSAL_ID_LENGTH
}

function hash53(input: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(v => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`
  const obj = value as Record<string, unknown>
  const parts: string[] = []
  for (const key of Object.keys(obj).sort()) {
    if (obj[key] !== undefined) parts.push(`${JSON.stringify(key)}:${canonicalJson(obj[key])}`)
  }
  return `{${parts.join(",")}}`
}

function blockCanonicalData(node: ProseMirrorNode, includeChildren: boolean, includeId: boolean): unknown {
  const body = node.firstChild
  const out: Record<string, unknown> = {
    body: body ? { type: body.type.name, attrs: body.attrs, content: body.content.toJSON() ?? null } : null,
  }
  if (includeId) out.id = node.attrs.id ?? ""
  if (includeChildren && node.childCount > 1) {
    const children: unknown[] = []
    for (let i = 1; i < node.childCount; i++) {
      const g = node.child(i)
      if (g.type.name === "blockGroup") g.forEach(c => children.push(blockCanonicalData(c, true, true)))
    }
    if (children.length) out.children = children
  }
  return out
}

function fingerprint(node: ProseMirrorNode, includeChildren: boolean): string {
  return hash53(canonicalJson(blockCanonicalData(node, includeChildren, false)))
}

/** The fingerprint of what an operation reads in a block. For a table cell: the cell, and the labels that say which cell it is. */
function readFingerprint(op: NoteOperation, block: ProseMirrorNode): string {
  if (op.type !== "replaceText" || !op.cell) return fingerprint(block, includesChildren(op))
  const place = textPlace(block, op.cell)
  if (!place) return ""
  const [r, c] = op.cell, table = block.firstChild!, row = table.child(r)
  const labels = [table.childCount, row.childCount, c ? row.firstChild!.textContent : "", r ? table.firstChild!.maybeChild(c)?.textContent ?? "" : ""]
  return `${hash53(canonicalJson(place.body.toJSON()))}.${hash53(JSON.stringify(labels))}`
}

const cellKey = (id: string, cell: readonly number[] | string) => `${id}\n${cell}`
const includesChildren = (op: NoteOperation) => op.type === "replace" || op.type === "remove" || op.type === "move"
const placeAnchor = (p: NotePlace) => ("before" in p ? p.before : "after" in p ? p.after : "inside" in p ? p.inside : null)

function referencedIds(op: NoteOperation): { readIds: string[]; anchorIds: string[] } {
  if (op.type === "insert") { const a = placeAnchor(op.place); return { readIds: [], anchorIds: a ? [a] : [] } }
  if (op.type === "remove") return { readIds: Array.from(new Set(op.ids)), anchorIds: [] }
  if (op.type === "move") { const a = placeAnchor(op.place); return { readIds: Array.from(new Set(op.ids)), anchorIds: a ? [a] : [] } }
  return { readIds: [op.id], anchorIds: [] }
}

function validateSources(sources: readonly NoteSource[] | undefined, counters?: { chars: number }): NoteSource[] {
  if (sources === undefined) return []
  if (!Array.isArray(sources)) throw new NoteProposalError("invalid-proposal", "Proposal sources must be an array.")
  if (sources.length > MAX_PROPOSAL_SOURCES) {
    throw new NoteProposalError("too-large", `Proposal exceeds ${MAX_PROPOSAL_SOURCES} sources.`)
  }
  const out = sources.map((s, i) => {
    if (!isPlainObject(s) || !hasOnlyKeys(s, SOURCE_KEYS) || !isValidId(s.id)
      || (s.title !== undefined && typeof s.title !== "string")
      || (s.url !== undefined && typeof s.url !== "string")
      || (s.blockId !== undefined && !isValidId(s.blockId))) {
      throw new NoteProposalError("invalid-proposal", `Invalid source at index ${i}.`)
    }
    return { id: s.id, ...(s.title !== undefined ? { title: s.title } : {}), ...(s.url !== undefined ? { url: s.url } : {}), ...(s.blockId !== undefined ? { blockId: s.blockId } : {}) }
  })
  const c = counters ?? { chars: 0 }
  measureJsonChars(out, c)
  if (c.chars > MAX_OPERATION_CHARS) {
    throw new NoteProposalError("too-large", `Proposal exceeds character limit (${MAX_OPERATION_CHARS}).`)
  }
  return out
}

function validateOpsAsProposal(ops: readonly NoteOperation[], counters: { blocks: number; chars: number }): void {
  try {
    validateOperationsStatic(ops, counters)
  } catch (err) {
    if (err instanceof NoteOperationError && err.code === "too-large") {
      throw new NoteProposalError("too-large", err.message, { cause: err })
    }
    throw new NoteProposalError("invalid-proposal", err instanceof Error ? err.message : "Invalid operation.", { cause: err })
  }
  if (counters.blocks > MAX_INSERTED_BLOCKS || counters.chars > MAX_OPERATION_CHARS) {
    throw new NoteProposalError("too-large", "Proposal exceeds block or character limit.")
  }
}

export function validateProposal(proposal: unknown, skipCachedOps = false): { proposal: NoteProposal; counters: { blocks: number; chars: number } } {
  if (!isPlainObject(proposal) || !hasOnlyKeys(proposal, PROPOSAL_KEYS) || proposal.version !== 1 || !isValidProposalId(proposal.id)
    || (proposal.status !== "streaming" && proposal.status !== "ready" && proposal.status !== "cancelled")
    || !Array.isArray(proposal.hunks)) {
    throw new NoteProposalError("invalid-proposal", "Invalid NoteProposal object.")
  }
  try { validateAuthor(proposal.author) } catch (cause) { throw new NoteProposalError("invalid-proposal", "Invalid proposal author.", { cause }) }
  const counters = { blocks: 0, chars: 0 }
  validateSources(proposal.sources as NoteSource[], counters)
  if (proposal.hunks.length > MAX_OPERATIONS) throw new NoteProposalError("too-large", `Proposal exceeds ${MAX_OPERATIONS} hunks.`)

  if (!skipCachedOps) {
    const ops: NoteOperation[] = new Array(proposal.hunks.length)
    for (let i = 0; i < proposal.hunks.length; i++) {
      const h = proposal.hunks[i]
      if (!isPlainObject(h) || !hasOnlyKeys(h, HUNK_KEYS) || !isValidId(h.id) || !isPlainObject(h.base)
        || !Object.values(h.base).every(v => typeof v === "string")
        || !Array.isArray(h.needs) || !h.needs.every(isValidId) || typeof h.open !== "boolean"
        || (h.status !== "pending" && h.status !== "accepted" && h.status !== "rejected")) {
        throw new NoteProposalError("invalid-proposal", `Invalid hunk at index ${i}.`)
      }
      ops[i] = h.operation as NoteOperation
    }
    validateOpsAsProposal(ops, counters)
  }
  return { proposal: proposal as NoteProposal, counters }
}

function addSubtreeTouch(map: Map<string, Set<string>>, ancestorId: string, hunkId: string): void {
  if (!ancestorId) return
  let set = map.get(ancestorId)
  if (!set) { set = new Set(); map.set(ancestorId, set) }
  set.add(hunkId)
}

function markAncestors(matches: readonly LocatedBlockPosition[], hunkId: string, subtreeTouchedBy: Map<string, Set<string>>, includeSelf = false): void {
  for (const m of matches) {
    if (includeSelf && m.id) addSubtreeTouch(subtreeTouchedBy, m.id, hunkId)
    let parent = m.parentBlock
    while (parent) {
      if (parent.id) addSubtreeTouch(subtreeTouchedBy, parent.id, hunkId)
      parent = parent.parentBlock
    }
  }
}

function collectBlockIds(blocks: readonly NoteBlock[], out: string[]): void {
  for (const b of blocks) {
    if (isPlainObject(b) && typeof b.id === "string" && b.id) out.push(b.id)
    if (isPlainObject(b) && Array.isArray(b.children)) collectBlockIds(b.children, out)
  }
}

function recordTouched(
  op: NoteOperation,
  hunkId: string,
  markTouch: (key: string) => void,
  subtreeTouchedBy: Map<string, Set<string>>,
  beforeMatches: readonly LocatedBlockPosition[],
  docAfter?: ProseMirrorNode,
): void {
  const mark = (blocks: readonly NoteBlock[]) => {
    const ids: string[] = []
    collectBlockIds(blocks, ids)
    for (const id of ids) markTouch(id)
  }
  if (op.type === "insert") {
    mark(op.blocks)
    const anchor = placeAnchor(op.place)
    if (anchor) {
      const targetMatches = beforeMatches.filter(m => m.id === anchor)
      markAncestors(targetMatches, hunkId, subtreeTouchedBy, "inside" in op.place)
    }
  } else if (op.type === "replace") {
    markTouch(op.id)
    mark(op.blocks)
    markAncestors(beforeMatches, hunkId, subtreeTouchedBy, false)
  } else if (op.type === "update" || op.type === "replaceText") {
    if (op.type === "replaceText" && op.cell) {
      markTouch(cellKey(op.id, op.cell))
      addSubtreeTouch(subtreeTouchedBy, cellKey(op.id, ""), hunkId)
    } else markTouch(op.id)
    markAncestors(beforeMatches, hunkId, subtreeTouchedBy, false)
  } else if (op.type === "remove") {
    for (const id of op.ids) markTouch(id)
    markAncestors(beforeMatches, hunkId, subtreeTouchedBy, false)
  } else {
    for (const id of op.ids) markTouch(id)
    markAncestors(beforeMatches, hunkId, subtreeTouchedBy, false)
    const anchor = placeAnchor(op.place)
    if (anchor && docAfter) {
      const destMatches = locateBlocks(docAfter, [anchor])
      markAncestors(destMatches, hunkId, subtreeTouchedBy, "inside" in op.place)
    }
  }
}

function collectNeeds(
  op: NoteOperation,
  getDirect: (key: string) => Iterable<string>,
  subtreeTouchedBy: Map<string, Set<string>>,
): string[] {
  const { readIds, anchorIds } = referencedIds(op)
  const needsSet = new Set<string>()
  for (const id of new Set([...readIds, ...anchorIds])) {
    for (const dep of getDirect(id)) needsSet.add(dep)
  }
  if (op.type === "replaceText" && op.cell) {
    const [r, c] = op.cell
    for (const cell of [[r, c], [r, 0], [0, c]]) {
      for (const dep of getDirect(cellKey(op.id, cell))) needsSet.add(dep)
    }
  } else {
    for (const id of readIds) {
      for (const dep of subtreeTouchedBy.get(cellKey(id, "")) ?? []) needsSet.add(dep)
    }
  }
  if (includesChildren(op)) {
    for (const id of readIds) {
      for (const dep of subtreeTouchedBy.get(id) ?? []) needsSet.add(dep)
    }
  }
  return Array.from(needsSet)
}

/** Internal helper for `relocateNoteHunk` (not exported from `./engine`). Finds earlier accepted hunks whose blocks/cells/ancestors are referenced by `op`. */
export function acceptedNeedsForOperation(
  doc: ProseMirrorNode,
  earlierHunks: readonly NoteHunk[],
  op: NoteOperation,
): string[] {
  const touchedBy = new Map<string, Set<string>>()
  const subtreeTouchedBy = new Map<string, Set<string>>()
  for (const h of earlierHunks) {
    if (h.status !== "accepted") continue
    const { readIds, anchorIds } = referencedIds(h.operation)
    const createdIds: string[] = []
    if (h.operation.type === "insert" || h.operation.type === "replace") collectBlockIds(h.operation.blocks, createdIds)
    const matches = locateBlocks(doc, [...readIds, ...anchorIds, ...createdIds])
    recordTouched(h.operation, h.id, key => addSubtreeTouch(touchedBy, key, h.id), subtreeTouchedBy, matches, doc)
    if (h.operation.type === "insert" && createdIds.length) {
      const createdSet = new Set(createdIds)
      markAncestors(matches.filter(m => createdSet.has(m.id)), h.id, subtreeTouchedBy, false)
    }
  }
  return collectNeeds(op, key => touchedBy.get(key) ?? [], subtreeTouchedBy)
}

export function createNoteProposal(input: { id: string; author: NoteAuthor; sources?: readonly NoteSource[] }): NoteProposal {
  if (!isPlainObject(input) || !isValidProposalId(input.id)) {
    throw new NoteProposalError("invalid-proposal", `Invalid proposal id: use 1..${MAX_PROPOSAL_ID_LENGTH} characters.`)
  }
  let author: NoteAuthor
  try { author = validateAuthor(input.author) } catch (cause) { throw new NoteProposalError("invalid-proposal", "Invalid proposal author.", { cause }) }
  return {
    version: 1,
    id: input.id,
    author: { kind: author.kind, id: author.id, ...(author.name !== undefined ? { name: author.name } : {}) },
    sources: validateSources(input.sources),
    status: "streaming",
    hunks: [],
  }
}

export function extendNoteProposal(
  proposal: NoteProposal,
  doc: ProseMirrorNode,
  operations: readonly NoteOperation[],
  options?: { open?: boolean },
): NoteProposal {
  const cached = isPlainObject(proposal) ? proposalSimCache.get(proposal as NoteProposal) : undefined
  const canReuseCache = Boolean(
    cached
    && !cached.consumed
    && cached.doc === doc
    && Array.isArray((proposal as NoteProposal).hunks)
    && (proposal as NoteProposal).hunks.length === cached.hunkCount,
  )

  const { proposal: valid, counters: baseCounters } = validateProposal(proposal, canReuseCache)
  if (valid.status !== "streaming") throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is ${valid.status}.`)
  if (!Array.isArray(operations)) throw new NoteProposalError("invalid-proposal", "Operations must be an array.")
  if (!operations.length) return valid
  if (valid.hunks.length + operations.length > MAX_OPERATIONS) {
    throw new NoteProposalError("too-large", `Proposal exceeds ${MAX_OPERATIONS} hunks.`)
  }

  const counters = canReuseCache ? { blocks: cached!.counters.blocks, chars: cached!.counters.chars } : baseCounters
  validateOpsAsProposal(operations, counters)

  let simState: EditorState
  let touchedBy: Map<string, string>
  let subtreeTouchedBy: Map<string, Set<string>>
  let existingIds: Set<string>
  const read = proposalRead.get(valid) ?? doc

  const caughtUp = canReuseCache ? addTails(cached!, valid) : null
  if (caughtUp) {
    cached!.consumed = true
    simState = caughtUp
    touchedBy = cached!.touchedBy
    subtreeTouchedBy = cached!.subtreeTouchedBy
    existingIds = cached!.existingIds
  } else {
    simState = EditorState.create({ schema: doc.type.schema, doc })
    touchedBy = new Map<string, string>()
    subtreeTouchedBy = new Map<string, Set<string>>()
    existingIds = new Set<string>()

    for (const h of valid.hunks) {
      existingIds.add(h.id)
      // Skip rejected and already-accepted hunks (accepted hunks are already present in `doc`).
      if (h.status !== "pending") continue
      const { readIds, anchorIds } = referencedIds(h.operation)
      const beforeMatches = locateBlocks(simState.doc, [...readIds, ...anchorIds])
      try {
        const applied = applyNoteOperations(simState, [h.operation])
        if (applied.status === "applied") simState = simState.apply(applied.transaction)
        recordTouched(h.operation, h.id, key => touchedBy.set(key, h.id), subtreeTouchedBy, beforeMatches, simState.doc)
      } catch {
        // Pending hunk no longer applies to the live document (user edited or removed its block);
        // skip it here so new hunks for untouched blocks can still stream in.
      }
    }
  }

  // The person or another device changed the note since the proposal began.
  const changedByHunks = new Set(doc === read ? [] : valid.hunks.filter(h => h.status === "accepted").flatMap(h => referencedIds(h.operation).readIds))
  const nextHunks = [...valid.hunks]
  let seq = valid.hunks.length
  const openFlag = Boolean(options?.open)

  for (let i = 0; i < operations.length; i++) {
    let hunkId = `h${++seq}`
    while (existingIds.has(hunkId)) hunkId = `h${++seq}`
    existingIds.add(hunkId)

    const rawOp = operations[i]
    let preparedOp = rawOp
    if (rawOp.type === "insert" || rawOp.type === "replace") {
      let nestedSeq = 0
      const prep = assignIdsAndCollect(
        rawOp.blocks,
        idx => `${valid.id}/${hunkId}/${idx}`,
        () => `${valid.id}/${hunkId}/n${nestedSeq++}`,
        rawOp.type === "replace" ? rawOp.id : undefined,
      )
      preparedOp = rawOp.type === "insert"
        ? { type: "insert", place: rawOp.place, blocks: prep.blocks }
        : { type: "replace", id: rawOp.id, blocks: prep.blocks }
    }

    const { readIds, anchorIds } = referencedIds(preparedOp)
    const locatedMatches = locateBlocks(simState.doc, [...readIds, ...anchorIds])
    const byId = new Map(locatedMatches.map(m => [m.id, m]))

    const base: Record<string, string> = {}
    const withChildren = includesChildren(preparedOp)
    for (const id of readIds) {
      const found = byId.get(id)
      if (!found) throw new NoteOperationError("block-missing", `Block '${id}' not found.`, { index: i, blockId: id })
      const first = doc === read || changedByHunks.has(id) || touchedBy.has(id) || subtreeTouchedBy.has(id) || subtreeTouchedBy.has(cellKey(id, "")) ? undefined : locateBlocks(read, [id])[0]
      base[id] = readFingerprint(preparedOp, (first ?? found).node)
    }
    for (const id of anchorIds) {
      if (!byId.has(id)) throw new NoteOperationError("block-missing", `Anchor '${id}' not found.`, { index: i, blockId: id })
      if (!(id in base)) base[id] = ""
    }

    const needs = collectNeeds(preparedOp, key => { const dep = touchedBy.get(key); return dep ? [dep] : [] }, subtreeTouchedBy)

    const simResult = applyNoteOperations(simState, [preparedOp])
    if (simResult.status === "applied") simState = simState.apply(simResult.transaction)
    recordTouched(preparedOp, hunkId, key => touchedBy.set(key, hunkId), subtreeTouchedBy, locatedMatches, simState.doc)

    nextHunks.push({ id: hunkId, operation: preparedOp, base, needs, open: openFlag, status: "pending" })
  }

  const nextProposal: NoteProposal = { ...valid, hunks: nextHunks }
  proposalSimCache.set(nextProposal, {
    doc,
    simState,
    touchedBy,
    subtreeTouchedBy,
    existingIds,
    hunkCount: nextHunks.length,
    counters,
    consumed: false,
    tails: new Map(),
  })
  proposalRead.set(nextProposal, read)
  return nextProposal
}

/** The simulated note with the text that open hunks got meanwhile, or null when all hunks must be applied again. */
function addTails({ simState, tails, touchedBy }: SimCacheEntry, proposal: NoteProposal): EditorState | null {
  try {
    for (const [hunkId, text] of tails) {
      const { operation: op } = proposal.hunks.find(h => h.id === hunkId)!
      let next: NoteOperation
      if (op.type === "insert") next = { type: "replace", id: op.blocks.at(-1)!.id!, blocks: [op.blocks.at(-1)!] }
      else if (op.type === "replaceText") { const at = op.from + op.text.length - text.length; next = { ...op, from: at, to: at, expect: "", text } }
      else return null
      if (touchedBy.get(op.type === "replaceText" && op.cell ? cellKey(op.id, op.cell) : next.id) !== hunkId) return null
      const applied = applyNoteOperations(simState, [next])
      if (applied.status === "applied") simState = simState.apply(applied.transaction)
    }
    return simState
  } catch {
    // For example half of an emoji. The hunks are applied again as they are now.
    return null
  }
}

function appendTextToBlock(block: NoteBlock, chunk: string): NoteBlock {
  if (!isPlainObject(block)) return block
  if (block.content === undefined) return { ...block, content: chunk }
  if (typeof block.content === "string") return { ...block, content: block.content + chunk }
  if (Array.isArray(block.content)) {
    const copy = block.content.slice()
    const last = copy[copy.length - 1]
    if (typeof last === "string") copy[copy.length - 1] = last + chunk
    else if (isPlainObject(last) && last.type === "text" && typeof last.text === "string") copy[copy.length - 1] = { ...last, text: last.text + chunk }
    else copy.push({ type: "text", text: chunk, styles: {} })
    return { ...block, content: copy }
  }
  throw new NoteProposalError("invalid-proposal", "Cannot stream text into non-text block.")
}

export function appendNoteProposalText(proposal: NoteProposal, hunkId: string, text: string): NoteProposal {
  const { proposal: valid, counters } = validateProposal(proposal)
  if (valid.status !== "streaming") throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is ${valid.status}.`)
  if (typeof text !== "string") throw new NoteProposalError("invalid-proposal", "Streamed text must be a string.")
  const index = valid.hunks.findIndex(h => h.id === hunkId)
  if (index === -1) throw new NoteProposalError("hunk-missing", `Hunk '${hunkId}' not found.`)
  const hunk = valid.hunks[index]
  if (!hunk.open) throw new NoteProposalError("proposal-closed", `Hunk '${hunkId}' is closed.`)
  if (!text) return valid
  if (counters.chars + text.length > MAX_OPERATION_CHARS) {
    throw new NoteProposalError("too-large", `Character limit (${MAX_OPERATION_CHARS}) exceeded.`)
  }

  let nextOp: NoteOperation
  const grown = { chars: text.length }
  if (hunk.operation.type === "insert") {
    const blocks = hunk.operation.blocks.slice(), last = blocks[blocks.length - 1], before = { chars: 0 }
    blocks[blocks.length - 1] = appendTextToBlock(last, text)
    measureJsonChars(last, before)
    grown.chars = -before.chars
    measureJsonChars(blocks[blocks.length - 1], grown)
    nextOp = { ...hunk.operation, blocks }
  } else if (hunk.operation.type === "replaceText") {
    nextOp = { ...hunk.operation, text: hunk.operation.text + text }
  } else {
    throw new NoteProposalError("invalid-proposal", `Cannot stream text into '${hunk.operation.type}' hunk.`)
  }

  const nextHunks = valid.hunks.slice()
  nextHunks[index] = { ...hunk, operation: nextOp }
  const nextProposal = keepRead(valid, { ...valid, hunks: nextHunks }), cached = proposalSimCache.get(valid)
  if (cached && !cached.consumed) {
    cached.consumed = true
    const { blocks, chars } = cached.counters
    proposalSimCache.set(nextProposal, { ...cached, consumed: false, counters: { blocks, chars: chars + grown.chars }, tails: new Map(cached.tails).set(hunkId, (cached.tails.get(hunkId) ?? "") + text) })
  }
  return nextProposal
}

function assertCleanSurrogates(blocks: readonly unknown[], hunkId: string): void {
  for (const raw of blocks) {
    if (!isPlainObject(raw)) continue
    if (typeof raw.content === "string" && hasUnpairedSurrogate(raw.content)) {
      throw new NoteProposalError("invalid-proposal", `Hunk '${hunkId}' has an incomplete UTF-16 surrogate.`)
    }
    if (Array.isArray(raw.content)) {
      for (const item of raw.content) {
        const str = typeof item === "string" ? item : isPlainObject(item) && typeof item.text === "string" ? item.text : ""
        if (str && hasUnpairedSurrogate(str)) throw new NoteProposalError("invalid-proposal", `Hunk '${hunkId}' has an incomplete UTF-16 surrogate.`)
      }
    }
    if (Array.isArray(raw.children)) assertCleanSurrogates(raw.children, hunkId)
  }
}

export function finishNoteProposal(proposal: NoteProposal, status: "ready" | "cancelled" = "ready"): NoteProposal {
  const { proposal: valid } = validateProposal(proposal)
  if (status !== "ready" && status !== "cancelled") throw new NoteProposalError("invalid-proposal", "Status must be 'ready' or 'cancelled'.")
  if (valid.status === "cancelled" && status === "ready") throw new NoteProposalError("proposal-closed", "Cancelled proposal cannot become ready.")
  if (status === "ready") {
    for (const h of valid.hunks) {
      if (h.operation.type === "replaceText" && hasUnpairedSurrogate(h.operation.text)) {
        throw new NoteProposalError("invalid-proposal", `Hunk '${h.id}' has an incomplete UTF-16 surrogate.`)
      }
      if (h.operation.type === "insert" || h.operation.type === "replace") assertCleanSurrogates(h.operation.blocks, h.id)
    }
  }
  return { ...valid, status, hunks: valid.hunks.map(h => (h.open ? { ...h, open: false } : h)) }
}

function alreadyContainsReplacement(text: string, first: number, expect: string, replacement: string): boolean {
  if (!replacement || replacement === expect) return false
  let pos = replacement.indexOf(expect)
  while (pos !== -1) {
    const start = first - pos
    if (start >= 0 && text.slice(start, start + replacement.length) === replacement) return true
    pos = replacement.indexOf(expect, pos + 1)
  }
  return false
}

function evaluateHunk(
  doc: ProseMirrorNode,
  hunk: NoteHunk,
  acceptedIds: ReadonlySet<string>,
): { ready: true; operation: NoteOperation } | { ready: false; conflict: NoteHunkConflict } {
  for (const needed of hunk.needs) {
    if (!acceptedIds.has(needed)) return { ready: false, conflict: { hunkId: hunk.id, blockId: null, reason: "needs-hunk" } }
  }
  const entries = Object.entries(hunk.base)
  if (!entries.length) return { ready: true, operation: hunk.operation }

  const byId = new Map(locateBlocks(doc, entries.map(([id]) => id)).map(m => [m.id, m]))
  let effectiveOp = hunk.operation

  for (const [blockId, expectedFp] of entries) {
    const found = byId.get(blockId)
    if (!found) return { ready: false, conflict: { hunkId: hunk.id, blockId, reason: "block-missing" } }
    const now = expectedFp && readFingerprint(hunk.operation, found.node)
    if (now === expectedFp) continue

    if (hunk.operation.type === "replaceText" && blockId === hunk.operation.id) {
      const body = textPlace(found.node, hunk.operation.cell)?.body
      // With other labels or another number of rows, the text can be in the wrong row.
      const isSameCell = !hunk.operation.cell || now.split(".")[1] === expectedFp.split(".")[1]
      if (body && isSameCell && hunk.operation.expect.length > 0) {
        const text = extractBlockBodyText(body)
        const first = text.indexOf(hunk.operation.expect)
        const end = first + hunk.operation.expect.length
        if (
          first >= 0
          && text.indexOf(hunk.operation.expect, first + 1) === -1
          && isGraphemeBoundary(text, first)
          && isGraphemeBoundary(text, end)
          && !alreadyContainsReplacement(text, first, hunk.operation.expect, hunk.operation.text)
        ) {
          effectiveOp = { ...hunk.operation, from: first, to: end }
          continue
        }
      }
      return { ready: false, conflict: { hunkId: hunk.id, blockId, reason: "text-changed" } }
    }
    return { ready: false, conflict: { hunkId: hunk.id, blockId, reason: "block-changed" } }
  }
  return { ready: true, operation: effectiveOp }
}

function errorToConflict(err: unknown, hunkId: string): NoteHunkConflict {
  const blockId = err instanceof NoteOperationError ? err.blockId : null
  const reason: NoteHunkConflict["reason"] =
    err instanceof NoteOperationError && err.code === "block-missing" ? "block-missing"
      : err instanceof NoteOperationError && err.code === "text-changed" ? "text-changed"
        : "block-changed"
  return { hunkId, blockId, reason }
}

function selectHunks(proposal: NoteProposal, hunkIds?: readonly string[]): NoteHunk[] {
  if (hunkIds === undefined) return proposal.hunks.filter(h => h.status === "pending")
  if (!Array.isArray(hunkIds)) throw new NoteProposalError("invalid-proposal", "hunkIds must be an array.")
  const chosen = new Set(hunkIds), unknown = new Set(hunkIds)
  for (const h of proposal.hunks) unknown.delete(h.id)
  for (const id of unknown) throw new NoteProposalError("hunk-missing", `Hunk '${String(id)}' not found.`)
  return proposal.hunks.filter(h => chosen.has(h.id))
}

function simulateHunks(
  state: EditorState,
  proposal: NoteProposal,
  targets: readonly NoteHunk[],
): { doc: ProseMirrorNode; conflicts: NoteHunkConflict[] } {
  const accepted = new Set(proposal.hunks.filter(h => h.status === "accepted").map(h => h.id))
  let working = EditorState.create({ schema: state.schema, doc: state.doc })
  const conflicts: NoteHunkConflict[] = []
  for (const hunk of targets) {
    if (hunk.status !== "pending") continue
    const ev = evaluateHunk(working.doc, hunk, accepted)
    if (!ev.ready) { conflicts.push(ev.conflict); continue }
    try {
      const res = applyNoteOperations(working, [ev.operation])
      if (res.status === "applied") working = working.apply(res.transaction)
      accepted.add(hunk.id)
    } catch (err) {
      conflicts.push(errorToConflict(err, hunk.id))
    }
  }
  return { doc: working.doc, conflicts }
}

export function checkNoteProposal(doc: ProseMirrorNode, proposal: NoteProposal): NoteHunkConflict[] {
  const { proposal: valid } = validateProposal(proposal)
  return simulateHunks(EditorState.create({ schema: doc.type.schema, doc }), valid, valid.hunks).conflicts
}

export function previewNoteProposal(
  state: EditorState,
  proposal: NoteProposal,
  hunkIds?: readonly string[],
): { doc: ProseMirrorNode; conflicts: NoteHunkConflict[] } {
  const { proposal: valid } = validateProposal(proposal)
  const targets = selectHunks(valid, hunkIds)
  if (valid.status === "cancelled" || !targets.length) return { doc: state.doc, conflicts: [] }
  return simulateHunks(state, valid, targets)
}

/**
 * Accepts the chosen ready hunks as one undo step.
 * Hosts that want post-undo duplicate protection across restarts should install `createNoteOperationLedger()`.
 */
export function acceptNoteProposal(
  state: EditorState,
  proposal: NoteProposal,
  hunkIds?: readonly string[],
): {
  transaction: Transaction | null
  proposal: NoteProposal
  accepted: string[]
  conflicts: NoteHunkConflict[]
  /** Strict ledgers only. A refused hunk stays pending and cannot satisfy another hunk's needs. */
  refused?: ({ hunkId: string } & NoteOperationRefusal)[]
} {
  const { proposal: valid } = validateProposal(proposal)
  if (valid.status === "cancelled") throw new NoteProposalError("proposal-closed", "Cannot accept a cancelled proposal.")
  const targets = selectHunks(valid, hunkIds)
  for (const h of targets) {
    if (h.open) throw new NoteProposalError("proposal-closed", `Hunk '${h.id}' is open. Call finishNoteProposal first.`)
  }

  const ledger = findOperationLedgerState(state)
  const refused: ({ hunkId: string } & NoteOperationRefusal)[] = []
  const digests: Record<string, string> = {}
  const acceptedSet = new Set<string>()
  if (ledger?.judge) {
    // Never trust `h.status === "accepted"` blindly on a strict ledger: verify every prerequisite and its chain against local proof.
    const byId = new Map<string, NoteHunk>()
    for (const h of valid.hunks) {
      if (byId.has(h.id)) throw new NoteProposalError("invalid-proposal", "Hunk ids must be unique.")
      byId.set(h.id, h)
    }
    const verified = new Map<string, boolean>()
    const visiting = new Set<string>()
    const isVerified = (id: string): boolean => {
      const cached = verified.get(id)
      if (cached !== undefined) return cached
      if (visiting.has(id)) return false
      const h = byId.get(id)
      if (!h) return false
      const opId = `${valid.id}/${h.id}`
      if (!ledger.has(opId)) { verified.set(id, false); return false }
      visiting.add(id)
      const ok = h.needs.every(isVerified) && ledger.judge!(opId, [h.operation], state.doc).status === "duplicate"
      visiting.delete(id)
      verified.set(id, ok)
      return ok
    }
    for (const h of valid.hunks) {
      if (isVerified(h.id)) acceptedSet.add(h.id)
    }
  } else {
    for (const h of valid.hunks) {
      if (h.status === "accepted" || ledger?.has(`${valid.id}/${h.id}`)) acceptedSet.add(h.id)
    }
  }
  const tr = closeHistory(state.tr).setTime(0)
  const acceptedNow: string[] = []
  const alreadyDone = new Set<string>()
  const conflicts: NoteHunkConflict[] = []

  for (const hunk of targets) {
    const opId = `${valid.id}/${hunk.id}`
    if (hunk.status === "accepted") {
      if (ledger?.judge) {
        const verdict = ledger.judge(opId, [hunk.operation], tr.doc)
        if (verdict.status === "conflict" || verdict.status === "unknown") refused.push({ hunkId: hunk.id, ...verdict })
      }
      continue
    }
    if (hunk.status !== "pending") continue
    const insertsBlocks = hunk.operation.type === "insert" || hunk.operation.type === "replace"
    if (ledger?.judge && hunk.needs.some(dep => !acceptedSet.has(dep))) {
      conflicts.push({ hunkId: hunk.id, blockId: null, reason: "needs-hunk" })
      continue
    }
    // Judge the saved operation, not a range shifted to account for another person's edit.
    const verdict = ledger?.judge?.(opId, [hunk.operation], tr.doc)
    if (verdict?.status === "conflict" || verdict?.status === "unknown") {
      refused.push({ hunkId: hunk.id, ...verdict })
      continue
    }
    if (verdict ? verdict.status === "duplicate" : ledger?.has(opId) || (insertsBlocks && hasOperationBlocks(tr.doc, opId))) {
      alreadyDone.add(hunk.id)
      acceptedSet.add(hunk.id)
      continue
    }
    const cleanHunk = verdict?.status === "new" ? { ...hunk, operation: verdict.operations[0] } : hunk
    const ev = evaluateHunk(tr.doc, cleanHunk, acceptedSet)
    if (!ev.ready) { conflicts.push(ev.conflict); continue }
    try {
      const applied = applyNoteOperations(EditorState.create({ schema: state.schema, doc: tr.doc }), [ev.operation])
      if (applied.status === "applied") {
        for (const step of applied.transaction.steps) tr.step(step)
      }
      if (verdict?.status === "new") digests[opId] = verdict.digest
      acceptedNow.push(hunk.id)
      acceptedSet.add(hunk.id)
    } catch (err) {
      conflicts.push(errorToConflict(err, hunk.id))
    }
  }

  const markDone = new Set([...acceptedNow, ...alreadyDone])
  const nextProposal: NoteProposal = markDone.size
    ? keepRead(valid, { ...valid, hunks: valid.hunks.map(h => (markDone.has(h.id) ? { ...h, status: "accepted" as const } : h)) })
    : valid

  const result = { proposal: nextProposal, accepted: acceptedNow, conflicts, ...(ledger?.judge ? { refused } : {}) }
  if (!acceptedNow.length || !tr.docChanged) return { transaction: null, ...result }

  checkChangedRanges(tr)
  const opIds = acceptedNow.map(id => `${valid.id}/${id}`)
  tr.setMeta(OPERATION_META_KEY, {
    operationId: opIds[0],
    ...(opIds.length > 1 ? { operationIds: opIds } : {}),
    ...(ledger?.judge ? { digests } : {}),
    author: valid.author,
  } satisfies NoteOperationMeta)

  return { transaction: tr, ...result }
}

type PlacedBlock = { id: string; node: ProseMirrorNode; parent: string; at: number; twice?: boolean; before?: PlacedBlock; stays?: boolean }

function placeBlocks(node: ProseMirrorNode, parent = "", out = new Map<string, PlacedBlock>()): Map<string, PlacedBlock> {
  node.forEach(child => {
    const { id } = child.attrs, seen = out.get(id)
    if (seen) seen.twice = true
    else if (id) out.set(id, { id, node: child, parent, at: out.size })
    if (!child.isTextblock) placeBlocks(child, id || parent, out)
  })
  return out
}

/**
 * Applies hunks that a person approved while reading `read`, in one undo step, and says for each hunk what happened.
 * A hunk still counts when its block has the same id, type, text and formatting, also in a new place. A copy is never changed.
 */
export function applyApprovedNoteProposal(
  state: EditorState,
  read: ProseMirrorNode,
  proposal: NoteProposal,
  hunkIds?: readonly string[],
): ReturnType<typeof acceptNoteProposal> & { outcomes: NoteHunkOutcome[] } {
  const { proposal: valid } = validateProposal(proposal)
  const was = placeBlocks(read), is = placeBlocks(state.doc), ledger = findOperationLedgerState(state)

  // A block stays when its parent is the same and it is in the longest run of siblings that keep their order.
  const runs = new Map<string, PlacedBlock[]>()
  for (const { id, parent } of was.values()) {
    const now = is.get(id)
    if (now?.parent !== parent) continue
    const run = runs.get(parent) ?? []
    let from = 0, to = run.length
    while (from < to) {
      const mid = (from + to) >> 1
      if (run[mid].at < now.at) from = mid + 1
      else to = mid
    }
    now.before = run[from - 1]
    run[from] = now
    runs.set(parent, run)
  }
  for (const run of runs.values()) for (let block = run.at(-1); block; block = block.before) block.stays = true

  const stopped = new Map<string, NoteHunkOutcome>()
  const targets = selectHunks(valid, hunkIds).filter(h => h.status !== "rejected")
  for (const { id: hunkId, status, operation, base, needs } of targets) {
    if (status === "accepted" || ledger?.has(`${valid.id}/${hunkId}`)) continue
    for (const blockId in base) {
      const now = is.get(blockId)
      let twice = now?.twice
      // `replace` writes the nested blocks again. An id that is also somewhere else does not say which one is meant.
      if (includesChildren(operation)) now?.node.descendants(node => { twice ||= is.get(node.attrs.id)?.twice })
      if (twice) stopped.set(hunkId, { hunkId, blockId, outcome: "duplicate" })
      // `acceptNoteProposal` finds a text again in an edited paragraph. Here the person approved another paragraph.
      else if (now && base[blockId] && !needs.length && base[blockId] !== readFingerprint(operation, now.node)) {
        stopped.set(hunkId, { hunkId, blockId, outcome: "changed" })
      }
    }
  }

  const result = acceptNoteProposal(state, valid, targets.map(h => h.id).filter(id => !stopped.has(id)))
  const copies = new Set(Array.from(is.values(), ({ id, node }) => was.has(id) ? "" : fingerprint(node, false)))
  return {
    ...result,
    outcomes: targets.map(({ id: hunkId, base }) => {
      const conflict = result.conflicts.find(c => c.hunkId === hunkId), ids = Object.keys(base)
      const moved = ids.find(id => was.has(id) && !is.get(id)?.stays)
      const blockId = conflict ? conflict.blockId : moved ?? ids[0] ?? null, old = was.get(blockId!)
      return stopped.get(hunkId) ?? {
        hunkId,
        blockId,
        outcome: conflict
          ? conflict.reason !== "block-missing" ? "changed" : old && copies.has(fingerprint(old.node, false)) ? "duplicate" : "deleted"
          : !result.accepted.includes(hunkId) ? "duplicate" : moved ? "moved" : "applied",
      }
    }),
  }
}

export function rejectNoteProposal(proposal: NoteProposal, hunkIds?: readonly string[]): NoteProposal {
  const { proposal: valid } = validateProposal(proposal)
  const rejectSet = new Set(selectHunks(valid, hunkIds).filter(h => h.status === "pending").map(h => h.id))
  if (!rejectSet.size) return valid
  return keepRead(valid, { ...valid, hunks: valid.hunks.map(h => (rejectSet.has(h.id) ? { ...h, status: "rejected" as const } : h)) })
}

export function createNoteFormatProposal(
  doc: ProseMirrorNode,
  plan: unknown,
  input: { id: string; author: NoteAuthor },
): NoteProposal {
  const base = createNoteProposal(input)
  let checked
  try {
    checked = readNoteFormatPlan(plan, readNoteFormatSources(noteFormatSources(doc)))
  } catch (cause) {
    throw new NoteProposalError("invalid-proposal", cause instanceof Error ? cause.message : "Invalid format plan.", { cause })
  }

  const byId = new Map(locateBlocks(doc, checked.blocks.map(b => b.id)).map(m => [m.id, m.node]))
  const ops: NoteOperation[] = []
  let seq = 0
  for (const entry of checked.blocks) {
    const node = byId.get(entry.id)
    if (!node) continue
    const nextNodes = formatNoteBlockSegments(doc.type.schema, node, entry.segments, () => `${base.id}/fmt/${++seq}`)
    if (nextNodes.length === 1 && nextNodes[0].eq(node)) continue
    ops.push({
      type: "replace",
      id: entry.id,
      blocks: nextNodes.map(n => decodeNoteBlock(nodeToBlock(n, doc as any))), // eslint-disable-line @typescript-eslint/no-explicit-any
    })
  }
  return finishNoteProposal(ops.length ? extendNoteProposal(base, doc, ops) : base, "ready")
}
