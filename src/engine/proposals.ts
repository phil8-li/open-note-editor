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
import { checkChangedRanges, locateBlocks } from "../block-actions.ts"
import { decodeNoteBlock, extractBlockBodyText, type NoteBlock } from "./document.ts"
import { hasOnlyKeys, isPlainObject, NoteOperationError, NoteProposalError } from "./errors.ts"
import {
  applyNoteOperations,
  assignIdsAndCollect,
  findOperationLedgerState,
  hasOperationPrefixInDoc,
  hasUnpairedSurrogate,
  isGraphemeBoundary,
  isValidId,
  MAX_INSERTED_BLOCKS,
  MAX_OPERATION_CHARS,
  MAX_OPERATIONS,
  OPERATION_META_KEY,
  validateAuthor,
  validateOperationsStatic,
  type NoteAuthor,
  type NoteOperation,
  type NoteOperationMeta,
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

const SOURCE_KEYS = new Set(["id", "title", "url", "blockId"])
const PROPOSAL_KEYS = new Set(["version", "id", "author", "sources", "status", "hunks"])
const HUNK_KEYS = new Set(["id", "operation", "base", "needs", "open", "status"])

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

const includesChildren = (op: NoteOperation) => op.type === "replace" || op.type === "remove" || op.type === "move"
const placeAnchor = (p: NotePlace) => ("before" in p ? p.before : "after" in p ? p.after : "inside" in p ? p.inside : null)

function referencedIds(op: NoteOperation): { readIds: string[]; anchorIds: string[] } {
  if (op.type === "insert") { const a = placeAnchor(op.place); return { readIds: [], anchorIds: a ? [a] : [] } }
  if (op.type === "remove") return { readIds: Array.from(new Set(op.ids)), anchorIds: [] }
  if (op.type === "move") { const a = placeAnchor(op.place); return { readIds: Array.from(new Set(op.ids)), anchorIds: a ? [a] : [] } }
  return { readIds: [op.id], anchorIds: [] }
}

function validateSources(sources: readonly NoteSource[] | undefined): NoteSource[] {
  if (sources === undefined) return []
  if (!Array.isArray(sources)) throw new NoteProposalError("invalid-proposal", "Proposal sources must be an array.")
  return sources.map((s, i) => {
    if (!isPlainObject(s) || !hasOnlyKeys(s, SOURCE_KEYS) || !isValidId(s.id)
      || (s.title !== undefined && typeof s.title !== "string")
      || (s.url !== undefined && typeof s.url !== "string")
      || (s.blockId !== undefined && !isValidId(s.blockId))) {
      throw new NoteProposalError("invalid-proposal", `Invalid source at index ${i}.`)
    }
    return { id: s.id, ...(s.title !== undefined ? { title: s.title } : {}), ...(s.url !== undefined ? { url: s.url } : {}), ...(s.blockId !== undefined ? { blockId: s.blockId } : {}) }
  })
}

function validateProposal(proposal: unknown): NoteProposal {
  if (!isPlainObject(proposal) || !hasOnlyKeys(proposal, PROPOSAL_KEYS) || proposal.version !== 1 || !isValidId(proposal.id)
    || (proposal.status !== "streaming" && proposal.status !== "ready" && proposal.status !== "cancelled")
    || !Array.isArray(proposal.hunks)) {
    throw new NoteProposalError("invalid-proposal", "Invalid NoteProposal object.")
  }
  try { validateAuthor(proposal.author) } catch (cause) { throw new NoteProposalError("invalid-proposal", "Invalid proposal author.", { cause }) }
  validateSources(proposal.sources as NoteSource[])
  if (proposal.hunks.length > MAX_OPERATIONS) throw new NoteProposalError("too-large", `Proposal exceeds ${MAX_OPERATIONS} hunks.`)
  for (let i = 0; i < proposal.hunks.length; i++) {
    const h = proposal.hunks[i]
    if (!isPlainObject(h) || !hasOnlyKeys(h, HUNK_KEYS) || !isValidId(h.id) || !isPlainObject(h.base)
      || !Array.isArray(h.needs) || !h.needs.every(isValidId) || typeof h.open !== "boolean"
      || (h.status !== "pending" && h.status !== "accepted" && h.status !== "rejected")) {
      throw new NoteProposalError("invalid-proposal", `Invalid hunk at index ${i}.`)
    }
  }
  return proposal as NoteProposal
}

function checkLimits(hunks: readonly NoteHunk[], extra: readonly NoteOperation[] = []): void {
  const counters = { blocks: 0, chars: 0 }
  try {
    validateOperationsStatic(hunks.map(h => h.operation).concat(extra), counters)
  } catch (err) {
    if (err instanceof NoteOperationError && err.code === "too-large") throw new NoteProposalError("too-large", err.message, { cause: err })
    throw new NoteProposalError("invalid-proposal", err instanceof Error ? err.message : "Invalid operation.", { cause: err })
  }
  if (counters.blocks > MAX_INSERTED_BLOCKS || counters.chars > MAX_OPERATION_CHARS) {
    throw new NoteProposalError("too-large", "Proposal exceeds block or character limit.")
  }
}

function recordTouched(op: NoteOperation, hunkId: string, touchedBy: Map<string, string>): void {
  const mark = (blocks: readonly NoteBlock[]) => {
    for (const b of blocks) {
      if (isPlainObject(b) && typeof b.id === "string" && b.id) touchedBy.set(b.id, hunkId)
      if (isPlainObject(b) && Array.isArray(b.children)) mark(b.children)
    }
  }
  if (op.type === "insert") mark(op.blocks)
  else if (op.type === "replace") { touchedBy.set(op.id, hunkId); mark(op.blocks) }
  else if (op.type === "update" || op.type === "replaceText") touchedBy.set(op.id, hunkId)
  else for (const id of op.ids) touchedBy.set(id, hunkId)
}

export function createNoteProposal(input: { id: string; author: NoteAuthor; sources?: readonly NoteSource[] }): NoteProposal {
  if (!isPlainObject(input) || !isValidId(input.id)) throw new NoteProposalError("invalid-proposal", "Invalid proposal id.")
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
  const valid = validateProposal(proposal)
  if (valid.status !== "streaming") throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is ${valid.status}.`)
  if (!Array.isArray(operations)) throw new NoteProposalError("invalid-proposal", "Operations must be an array.")
  if (!operations.length) return valid
  checkLimits(valid.hunks, operations)

  let simState = EditorState.create({ schema: doc.type.schema, doc })
  const touchedBy = new Map<string, string>()
  const existingIds = new Set<string>()

  for (const h of valid.hunks) {
    existingIds.add(h.id)
    if (h.status === "rejected") continue
    const applied = applyNoteOperations(simState, [h.operation])
    if (applied.status === "applied") simState = simState.apply(applied.transaction)
    recordTouched(h.operation, h.id, touchedBy)
  }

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
      let blockSeq = 0
      const assign = () => `${valid.id}/${hunkId}/${blockSeq++}`
      const prep = assignIdsAndCollect(rawOp.blocks, assign, rawOp.type === "replace" ? rawOp.id : undefined)
      preparedOp = rawOp.type === "insert"
        ? { type: "insert", place: rawOp.place, blocks: prep.blocks }
        : { type: "replace", id: rawOp.id, blocks: prep.blocks }
    }

    const { readIds, anchorIds } = referencedIds(preparedOp)
    const allRefs = Array.from(new Set([...readIds, ...anchorIds]))
    const byId = new Map(allRefs.length ? locateBlocks(simState.doc, allRefs).map(m => [m.id, m]) : [])

    const base: Record<string, string> = {}
    const withChildren = includesChildren(preparedOp)
    for (const id of readIds) {
      const found = byId.get(id)
      if (!found) throw new NoteOperationError("block-missing", `Block '${id}' not found.`, { index: i, blockId: id })
      base[id] = fingerprint(found.node, withChildren)
    }
    for (const id of anchorIds) {
      if (!byId.has(id)) throw new NoteOperationError("block-missing", `Anchor '${id}' not found.`, { index: i, blockId: id })
      if (!(id in base)) base[id] = ""
    }

    const needs = Array.from(new Set(allRefs.map(id => touchedBy.get(id)).filter((v): v is string => Boolean(v))))
    const simResult = applyNoteOperations(simState, [preparedOp])
    if (simResult.status === "applied") simState = simState.apply(simResult.transaction)
    recordTouched(preparedOp, hunkId, touchedBy)

    nextHunks.push({ id: hunkId, operation: preparedOp, base, needs, open: openFlag, status: "pending" })
  }

  return { ...valid, hunks: nextHunks }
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
  const valid = validateProposal(proposal)
  if (valid.status !== "streaming") throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is ${valid.status}.`)
  if (typeof text !== "string") throw new NoteProposalError("invalid-proposal", "Streamed text must be a string.")
  const index = valid.hunks.findIndex(h => h.id === hunkId)
  if (index === -1) throw new NoteProposalError("hunk-missing", `Hunk '${hunkId}' not found.`)
  const hunk = valid.hunks[index]
  if (!hunk.open) throw new NoteProposalError("proposal-closed", `Hunk '${hunkId}' is closed.`)
  if (!text) return valid

  let nextOp: NoteOperation
  if (hunk.operation.type === "insert") {
    const blocks = hunk.operation.blocks.slice()
    blocks[blocks.length - 1] = appendTextToBlock(blocks[blocks.length - 1], text)
    nextOp = { ...hunk.operation, blocks }
  } else if (hunk.operation.type === "replaceText") {
    nextOp = { ...hunk.operation, text: hunk.operation.text + text }
  } else {
    throw new NoteProposalError("invalid-proposal", `Cannot stream text into '${hunk.operation.type}' hunk.`)
  }

  const nextHunks = valid.hunks.slice()
  nextHunks[index] = { ...hunk, operation: nextOp }
  checkLimits(nextHunks)
  return { ...valid, hunks: nextHunks }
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
  const valid = validateProposal(proposal)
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
  const withChildren = includesChildren(hunk.operation)
  let effectiveOp = hunk.operation

  for (const [blockId, expectedFp] of entries) {
    const found = byId.get(blockId)
    if (!found) return { ready: false, conflict: { hunkId: hunk.id, blockId, reason: "block-missing" } }
    if (!expectedFp || fingerprint(found.node, withChildren) === expectedFp) continue

    if (hunk.operation.type === "replaceText" && blockId === hunk.operation.id) {
      const body = found.node.firstChild
      if (body?.isTextblock && hunk.operation.expect.length > 0) {
        const text = extractBlockBodyText(body)
        const first = text.indexOf(hunk.operation.expect)
        const end = first + hunk.operation.expect.length
        if (first >= 0 && text.indexOf(hunk.operation.expect, first + 1) === -1 && isGraphemeBoundary(text, first) && isGraphemeBoundary(text, end)) {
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
  const known = new Set(proposal.hunks.map(h => h.id))
  const chosen = new Set<string>()
  for (const id of hunkIds) {
    if (!known.has(id)) throw new NoteProposalError("hunk-missing", `Hunk '${String(id)}' not found.`)
    chosen.add(id)
  }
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
  const valid = validateProposal(proposal)
  return simulateHunks(EditorState.create({ schema: doc.type.schema, doc }), valid, valid.hunks).conflicts
}

export function previewNoteProposal(
  state: EditorState,
  proposal: NoteProposal,
  hunkIds?: readonly string[],
): { doc: ProseMirrorNode; conflicts: NoteHunkConflict[] } {
  const valid = validateProposal(proposal)
  const targets = selectHunks(valid, hunkIds)
  if (valid.status === "cancelled" || !targets.length) return { doc: state.doc, conflicts: [] }
  return simulateHunks(state, valid, targets)
}

export function acceptNoteProposal(
  state: EditorState,
  proposal: NoteProposal,
  hunkIds?: readonly string[],
): { transaction: Transaction | null; proposal: NoteProposal; accepted: string[]; conflicts: NoteHunkConflict[] } {
  const valid = validateProposal(proposal)
  if (valid.status === "cancelled") throw new NoteProposalError("proposal-closed", "Cannot accept a cancelled proposal.")
  const targets = selectHunks(valid, hunkIds)
  for (const h of targets) {
    if (h.open) throw new NoteProposalError("proposal-closed", `Hunk '${h.id}' is open. Call finishNoteProposal first.`)
  }

  const ledger = findOperationLedgerState(state)
  const acceptedSet = new Set(valid.hunks.filter(h => h.status === "accepted" || ledger?.has(`${valid.id}/${h.id}`)).map(h => h.id))
  const tr = closeHistory(state.tr)
  const acceptedNow: string[] = []
  const alreadyDone = new Set<string>()
  const conflicts: NoteHunkConflict[] = []

  for (const hunk of targets) {
    if (hunk.status !== "pending") continue
    const opId = `${valid.id}/${hunk.id}`
    const insertsBlocks = hunk.operation.type === "insert" || hunk.operation.type === "replace"
    if (ledger?.has(opId) || (insertsBlocks && hasOperationPrefixInDoc(tr.doc, opId))) {
      alreadyDone.add(hunk.id)
      acceptedSet.add(hunk.id)
      continue
    }
    const ev = evaluateHunk(tr.doc, hunk, acceptedSet)
    if (!ev.ready) { conflicts.push(ev.conflict); continue }
    try {
      const applied = applyNoteOperations(EditorState.create({ schema: state.schema, doc: tr.doc }), [ev.operation])
      if (applied.status === "applied") {
        for (const step of applied.transaction.steps) tr.step(step)
      }
      acceptedNow.push(hunk.id)
      acceptedSet.add(hunk.id)
    } catch (err) {
      conflicts.push(errorToConflict(err, hunk.id))
    }
  }

  const markDone = new Set([...acceptedNow, ...alreadyDone])
  const nextProposal: NoteProposal = markDone.size
    ? { ...valid, hunks: valid.hunks.map(h => (markDone.has(h.id) ? { ...h, status: "accepted" as const } : h)) }
    : valid

  if (!acceptedNow.length || !tr.docChanged) {
    return { transaction: null, proposal: nextProposal, accepted: acceptedNow, conflicts }
  }

  checkChangedRanges(tr)
  const opIds = acceptedNow.map(id => `${valid.id}/${id}`)
  tr.setMeta(OPERATION_META_KEY, {
    operationId: opIds[0],
    ...(opIds.length > 1 ? { operationIds: opIds } : {}),
    author: valid.author,
  } satisfies NoteOperationMeta)

  return { transaction: tr, proposal: nextProposal, accepted: acceptedNow, conflicts }
}

export function rejectNoteProposal(proposal: NoteProposal, hunkIds?: readonly string[]): NoteProposal {
  const valid = validateProposal(proposal)
  const rejectSet = new Set(selectHunks(valid, hunkIds).filter(h => h.status === "pending").map(h => h.id))
  if (!rejectSet.size) return valid
  return { ...valid, hunks: valid.hunks.map(h => (rejectSet.has(h.id) ? { ...h, status: "rejected" as const } : h)) }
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
