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
import { NoteOperationError, NoteProposalError } from "./errors.ts"
import {
  applyNoteOperations,
  findOperationLedgerState,
  hasOperationPrefixInDoc,
  hasUnpairedSurrogate,
  isGraphemeBoundary,
  isValidId,
  MAX_ID_LENGTH,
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

export type NoteSource = {
  id: string
  title?: string
  url?: string
  blockId?: string
}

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key in obj) {
    if (!allowed.has(key)) return false
  }
  return true
}

/** 53-bit deterministic hash (cyrb53) formatted in base-36 for compact JSON fingerprints. */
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
  const combined = 4294967296 * (2097151 & h2) + (h1 >>> 0)
  return combined.toString(36)
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map(item => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  const parts: string[] = []
  for (const key of keys) {
    if (obj[key] === undefined) continue
    parts.push(`${JSON.stringify(key)}:${canonicalJson(obj[key])}`)
  }
  return `{${parts.join(",")}}`
}

function blockCanonicalData(node: ProseMirrorNode, includeChildren: boolean, includeId: boolean): unknown {
  const body = node.firstChild
  const bodyData = body
    ? { type: body.type.name, attrs: body.attrs, content: body.content.toJSON() ?? null }
    : null
  const out: Record<string, unknown> = { body: bodyData }
  if (includeId) out.id = node.attrs.id ?? ""
  if (includeChildren && node.childCount > 1) {
    const children: unknown[] = []
    for (let i = 1; i < node.childCount; i++) {
      const child = node.child(i)
      if (child.type.name === "blockGroup") {
        child.forEach(grandChild => {
          children.push(blockCanonicalData(grandChild, true, true))
        })
      }
    }
    if (children.length > 0) out.children = children
  }
  return out
}

function fingerprintBlockNode(node: ProseMirrorNode, includeChildren: boolean): string {
  return hash53(canonicalJson(blockCanonicalData(node, includeChildren, false)))
}

function includesChildrenForOp(op: NoteOperation): boolean {
  return op.type === "replace" || op.type === "remove" || op.type === "move"
}

function placeAnchorId(place: NotePlace): string | null {
  if ("before" in place) return place.before
  if ("after" in place) return place.after
  if ("inside" in place) return place.inside
  return null
}

function referencedIdsOfOp(op: NoteOperation): { readIds: string[]; anchorIds: string[] } {
  switch (op.type) {
    case "insert": {
      const anchor = placeAnchorId(op.place)
      return { readIds: [], anchorIds: anchor ? [anchor] : [] }
    }
    case "replace":
    case "update":
    case "replaceText":
      return { readIds: [op.id], anchorIds: [] }
    case "remove":
      return { readIds: Array.from(new Set(op.ids)), anchorIds: [] }
    case "move": {
      const anchor = placeAnchorId(op.place)
      return { readIds: Array.from(new Set(op.ids)), anchorIds: anchor ? [anchor] : [] }
    }
  }
}

function validateSources(sources: readonly NoteSource[] | undefined): NoteSource[] {
  if (sources === undefined) return []
  if (!Array.isArray(sources)) {
    throw new NoteProposalError("invalid-proposal", "Proposal sources must be an array.")
  }
  return sources.map((src, i) => {
    if (!isPlainObject(src) || !hasOnlyKeys(src, SOURCE_KEYS) || !isValidId(src.id)) {
      throw new NoteProposalError("invalid-proposal", `Invalid proposal source at index ${i}. Provide a valid id and only id, title, url, or blockId.`)
    }
    if (src.title !== undefined && typeof src.title !== "string") {
      throw new NoteProposalError("invalid-proposal", `Source title at index ${i} must be a string.`)
    }
    if (src.url !== undefined && typeof src.url !== "string") {
      throw new NoteProposalError("invalid-proposal", `Source url at index ${i} must be a string.`)
    }
    if (src.blockId !== undefined && !isValidId(src.blockId)) {
      throw new NoteProposalError("invalid-proposal", `Source blockId at index ${i} must be a valid block id.`)
    }
    return {
      id: src.id,
      ...(src.title !== undefined ? { title: src.title } : {}),
      ...(src.url !== undefined ? { url: src.url } : {}),
      ...(src.blockId !== undefined ? { blockId: src.blockId } : {}),
    }
  })
}

function validateProposalObject(proposal: unknown): NoteProposal {
  if (!isPlainObject(proposal) || !hasOnlyKeys(proposal, PROPOSAL_KEYS)) {
    throw new NoteProposalError("invalid-proposal", "Expected a valid NoteProposal object.")
  }
  if (proposal.version !== 1) {
    throw new NoteProposalError("invalid-proposal", "Unsupported proposal version. Expected version 1.")
  }
  if (!isValidId(proposal.id)) {
    throw new NoteProposalError("invalid-proposal", `Proposal id must be a non-empty string up to ${MAX_ID_LENGTH} characters.`)
  }
  try {
    validateAuthor(proposal.author)
  } catch (cause) {
    throw new NoteProposalError("invalid-proposal", "Proposal author is invalid. Provide kind ('person' | 'agent') and id.", { cause })
  }
  validateSources(proposal.sources as NoteSource[])
  if (proposal.status !== "streaming" && proposal.status !== "ready" && proposal.status !== "cancelled") {
    throw new NoteProposalError("invalid-proposal", "Proposal status must be 'streaming', 'ready', or 'cancelled'.")
  }
  if (!Array.isArray(proposal.hunks)) {
    throw new NoteProposalError("invalid-proposal", "Proposal hunks must be an array.")
  }
  if (proposal.hunks.length > MAX_OPERATIONS) {
    throw new NoteProposalError("too-large", `Proposal exceeds maximum hunk count (${MAX_OPERATIONS}).`)
  }
  for (let i = 0; i < proposal.hunks.length; i++) {
    const hunk = proposal.hunks[i]
    if (
      !isPlainObject(hunk)
      || !hasOnlyKeys(hunk, HUNK_KEYS)
      || !isValidId(hunk.id)
      || !isPlainObject(hunk.base)
      || !Array.isArray(hunk.needs)
      || !hunk.needs.every(isValidId)
      || typeof hunk.open !== "boolean"
      || (hunk.status !== "pending" && hunk.status !== "accepted" && hunk.status !== "rejected")
    ) {
      throw new NoteProposalError("invalid-proposal", `Invalid hunk at index ${i} in proposal.`)
    }
  }
  return proposal as NoteProposal
}

function measureProposalTotals(hunks: readonly NoteHunk[], extraOps: readonly NoteOperation[] = []): { ops: number; blocks: number; chars: number } {
  const counters = { blocks: 0, chars: 0 }
  const ops = hunks.map(h => h.operation).concat(extraOps)
  try {
    validateOperationsStatic(ops, counters)
  } catch (err) {
    if (err instanceof NoteOperationError && err.code === "too-large") {
      throw new NoteProposalError("too-large", err.message, { cause: err })
    }
    throw new NoteProposalError("invalid-proposal", err instanceof Error ? err.message : "Invalid operation in proposal.", { cause: err })
  }
  return { ops: ops.length, blocks: counters.blocks, chars: counters.chars }
}

function assignDeterministicBlockIds(
  blocks: readonly NoteBlock[],
  prefix: string,
  firstFallbackId?: string,
): { blocks: NoteBlock[]; topIds: string[]; allIds: string[] } {
  let seq = 0
  const topIds: string[] = []
  const allIds: string[] = []
  const walk = (list: readonly unknown[], isTop: boolean): NoteBlock[] =>
    list.map((raw, idx) => {
      if (!isPlainObject(raw)) {
        const assigned = `${prefix}/${seq++}`
        allIds.push(assigned)
        if (isTop) topIds.push(assigned)
        return raw as NoteBlock
      }
      let id: string
      if (typeof raw.id === "string" && raw.id.length > 0) {
        id = raw.id
      } else if (isTop && idx === 0 && firstFallbackId) {
        id = firstFallbackId
      } else {
        id = `${prefix}/${seq++}`
      }
      allIds.push(id)
      if (isTop) topIds.push(id)
      const nextChildren = Array.isArray(raw.children) && raw.children.length > 0
        ? walk(raw.children, false)
        : raw.children
      return {
        ...(raw as NoteBlock),
        id,
        ...(nextChildren !== undefined ? { children: nextChildren as NoteBlock[] } : {}),
      } as NoteBlock
    })
  const prepared = walk(blocks, true)
  return { blocks: prepared, topIds, allIds }
}

function recordTouchedIds(op: NoteOperation, hunkId: string, touchedBy: Map<string, string>): void {
  const markBlocks = (blocks: readonly NoteBlock[]) => {
    for (const b of blocks) {
      if (isPlainObject(b) && typeof b.id === "string" && b.id) {
        touchedBy.set(b.id, hunkId)
      }
      if (isPlainObject(b) && Array.isArray(b.children)) markBlocks(b.children)
    }
  }
  switch (op.type) {
    case "insert":
      markBlocks(op.blocks)
      break
    case "replace":
      touchedBy.set(op.id, hunkId)
      markBlocks(op.blocks)
      break
    case "update":
    case "replaceText":
      touchedBy.set(op.id, hunkId)
      break
    case "remove":
    case "move":
      for (const id of op.ids) touchedBy.set(id, hunkId)
      break
  }
}

export function createNoteProposal(input: {
  id: string
  author: NoteAuthor
  sources?: readonly NoteSource[]
}): NoteProposal {
  if (!isPlainObject(input) || !isValidId(input.id)) {
    throw new NoteProposalError("invalid-proposal", `Proposal id must be a non-empty string up to ${MAX_ID_LENGTH} characters.`)
  }
  let author: NoteAuthor
  try {
    author = validateAuthor(input.author)
  } catch (cause) {
    throw new NoteProposalError("invalid-proposal", "Proposal author must have kind ('person' | 'agent') and a valid id.", { cause })
  }
  const sources = validateSources(input.sources)
  return {
    version: 1,
    id: input.id,
    author: { kind: author.kind, id: author.id, ...(author.name !== undefined ? { name: author.name } : {}) },
    sources,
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
  const valid = validateProposalObject(proposal)
  if (valid.status !== "streaming") {
    throw new NoteProposalError("proposal-closed", `Cannot extend proposal '${valid.id}' because its status is '${valid.status}'.`)
  }
  if (!Array.isArray(operations)) {
    throw new NoteProposalError("invalid-proposal", "Operations passed to extendNoteProposal must be an array.")
  }
  if (operations.length === 0) return valid

  measureProposalTotals(valid.hunks, operations)

  // Replay earlier non-rejected hunks onto `doc` to build the simulated post-earlier-hunks state.
  let simState = EditorState.create({ schema: doc.type.schema, doc })
  const touchedBy = new Map<string, string>()
  const existingHunkIds = new Set<string>()

  for (const hunk of valid.hunks) {
    existingHunkIds.add(hunk.id)
    if (hunk.status === "rejected") continue
    const applied = applyNoteOperations(simState, [hunk.operation])
    if (applied.status === "applied") {
      simState = simState.apply(applied.transaction)
    }
    recordTouchedIds(hunk.operation, hunk.id, touchedBy)
  }

  const nextHunks: NoteHunk[] = [...valid.hunks]
  let seq = valid.hunks.length
  const openFlag = Boolean(options?.open)

  for (let i = 0; i < operations.length; i++) {
    let hunkId = `h${++seq}`
    while (existingHunkIds.has(hunkId)) hunkId = `h${++seq}`
    existingHunkIds.add(hunkId)

    const rawOp = operations[i]
    let preparedOp: NoteOperation = rawOp
    if (rawOp.type === "insert") {
      const assigned = assignDeterministicBlockIds(rawOp.blocks, `${valid.id}/${hunkId}`)
      preparedOp = { type: "insert", place: rawOp.place, blocks: assigned.blocks }
    } else if (rawOp.type === "replace") {
      const assigned = assignDeterministicBlockIds(rawOp.blocks, `${valid.id}/${hunkId}`, rawOp.id)
      preparedOp = { type: "replace", id: rawOp.id, blocks: assigned.blocks }
    }

    const { readIds, anchorIds } = referencedIdsOfOp(preparedOp)
    const allReferenced = Array.from(new Set([...readIds, ...anchorIds]))
    const located = allReferenced.length ? locateBlocks(simState.doc, allReferenced) : []
    const byId = new Map(located.map(m => [m.id, m]))

    const base: Record<string, string> = {}
    const includeChildren = includesChildrenForOp(preparedOp)
    for (const id of readIds) {
      const found = byId.get(id)
      if (!found) {
        throw new NoteOperationError("block-missing", `Block '${id}' does not exist when extending proposal.`, { index: i, blockId: id })
      }
      base[id] = fingerprintBlockNode(found.node, includeChildren)
    }
    for (const id of anchorIds) {
      if (!byId.has(id)) {
        throw new NoteOperationError("block-missing", `Anchor block '${id}' does not exist when extending proposal.`, { index: i, blockId: id })
      }
      if (!(id in base)) base[id] = ""
    }

    const needsSet = new Set<string>()
    for (const id of allReferenced) {
      const prevHunkId = touchedBy.get(id)
      if (prevHunkId) needsSet.add(prevHunkId)
    }

    // Validate and advance simulated document state.
    const simResult = applyNoteOperations(simState, [preparedOp])
    if (simResult.status === "applied") {
      simState = simState.apply(simResult.transaction)
    }
    recordTouchedIds(preparedOp, hunkId, touchedBy)

    nextHunks.push({
      id: hunkId,
      operation: preparedOp,
      base,
      needs: Array.from(needsSet),
      open: openFlag,
      status: "pending",
    })
  }

  return {
    ...valid,
    hunks: nextHunks,
  }
}

function appendTextToBlock(block: NoteBlock, chunk: string): NoteBlock {
  if (!isPlainObject(block)) return block
  if (block.content === undefined) {
    return { ...block, content: chunk }
  }
  if (typeof block.content === "string") {
    return { ...block, content: block.content + chunk }
  }
  if (Array.isArray(block.content)) {
    const copy = block.content.slice()
    const last = copy[copy.length - 1]
    if (typeof last === "string") {
      copy[copy.length - 1] = last + chunk
    } else if (isPlainObject(last) && last.type === "text" && typeof last.text === "string") {
      copy[copy.length - 1] = { ...last, text: last.text + chunk }
    } else {
      copy.push({ type: "text", text: chunk, styles: {} })
    }
    return { ...block, content: copy }
  }
  throw new NoteProposalError("invalid-proposal", "Cannot append streamed text to a block with non-text content.")
}

export function appendNoteProposalText(proposal: NoteProposal, hunkId: string, text: string): NoteProposal {
  const valid = validateProposalObject(proposal)
  if (valid.status !== "streaming") {
    throw new NoteProposalError("proposal-closed", `Cannot append text because proposal '${valid.id}' is '${valid.status}'.`)
  }
  if (typeof text !== "string") {
    throw new NoteProposalError("invalid-proposal", "Appended proposal text must be a string.")
  }
  const index = valid.hunks.findIndex(h => h.id === hunkId)
  if (index === -1) {
    throw new NoteProposalError("hunk-missing", `Hunk '${hunkId}' does not exist in proposal '${valid.id}'.`)
  }
  const hunk = valid.hunks[index]
  if (!hunk.open) {
    throw new NoteProposalError("proposal-closed", `Hunk '${hunkId}' is already closed and cannot accept more text.`)
  }
  if (text.length === 0) return valid

  let nextOp: NoteOperation
  if (hunk.operation.type === "insert") {
    const blocks = hunk.operation.blocks.slice()
    blocks[blocks.length - 1] = appendTextToBlock(blocks[blocks.length - 1], text)
    nextOp = { ...hunk.operation, blocks }
  } else if (hunk.operation.type === "replaceText") {
    nextOp = { ...hunk.operation, text: hunk.operation.text + text }
  } else {
    throw new NoteProposalError("invalid-proposal", `Cannot append text to '${hunk.operation.type}' hunk '${hunkId}'. Only insert and replaceText hunks stream text.`)
  }

  const nextHunks = valid.hunks.slice()
  nextHunks[index] = { ...hunk, operation: nextOp }

  // Enforce character budget across the proposal.
  const totals = measureProposalTotals(nextHunks)
  if (totals.chars > MAX_OPERATION_CHARS || totals.blocks > MAX_INSERTED_BLOCKS) {
    throw new NoteProposalError("too-large", `Proposal exceeds size budget (${MAX_OPERATION_CHARS} chars / ${MAX_INSERTED_BLOCKS} blocks).`)
  }

  return { ...valid, hunks: nextHunks }
}

function assertCleanStringsInBlocks(blocks: readonly unknown[], hunkId: string): void {
  for (const raw of blocks) {
    if (!isPlainObject(raw)) continue
    if (typeof raw.content === "string" && hasUnpairedSurrogate(raw.content)) {
      throw new NoteProposalError("invalid-proposal", `Hunk '${hunkId}' ended with an incomplete UTF-16 surrogate sequence. Complete the stream before finishing.`)
    }
    if (Array.isArray(raw.content)) {
      for (const item of raw.content) {
        if (typeof item === "string" && hasUnpairedSurrogate(item)) {
          throw new NoteProposalError("invalid-proposal", `Hunk '${hunkId}' ended with an incomplete UTF-16 surrogate sequence.`)
        }
        if (isPlainObject(item) && typeof item.text === "string" && hasUnpairedSurrogate(item.text)) {
          throw new NoteProposalError("invalid-proposal", `Hunk '${hunkId}' ended with an incomplete UTF-16 surrogate sequence.`)
        }
      }
    }
    if (Array.isArray(raw.children)) assertCleanStringsInBlocks(raw.children, hunkId)
  }
}

export function finishNoteProposal(
  proposal: NoteProposal,
  status: "ready" | "cancelled" = "ready",
): NoteProposal {
  const valid = validateProposalObject(proposal)
  if (status !== "ready" && status !== "cancelled") {
    throw new NoteProposalError("invalid-proposal", "finishNoteProposal status must be 'ready' or 'cancelled'.")
  }
  if (valid.status === "cancelled" && status === "ready") {
    throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is already cancelled and cannot become ready.`)
  }
  if (status === "ready") {
    for (const hunk of valid.hunks) {
      if (hunk.operation.type === "replaceText" && hasUnpairedSurrogate(hunk.operation.text)) {
        throw new NoteProposalError("invalid-proposal", `Hunk '${hunk.id}' ended with an incomplete UTF-16 surrogate sequence.`)
      }
      if (hunk.operation.type === "insert" || hunk.operation.type === "replace") {
        assertCleanStringsInBlocks(hunk.operation.blocks, hunk.id)
      }
    }
  }
  return {
    ...valid,
    status,
    hunks: valid.hunks.map(h => (h.open ? { ...h, open: false } : h)),
  }
}

function evaluateHunkAgainstDoc(
  doc: ProseMirrorNode,
  hunk: NoteHunk,
  acceptedIds: ReadonlySet<string>,
): { ready: true; operation: NoteOperation } | { ready: false; conflict: NoteHunkConflict } {
  for (const needed of hunk.needs) {
    if (!acceptedIds.has(needed)) {
      return {
        ready: false,
        conflict: { hunkId: hunk.id, blockId: null, reason: "needs-hunk" },
      }
    }
  }

  const baseEntries = Object.entries(hunk.base)
  if (baseEntries.length === 0) {
    return { ready: true, operation: hunk.operation }
  }

  const located = locateBlocks(doc, baseEntries.map(([id]) => id))
  const byId = new Map(located.map(m => [m.id, m]))
  const includeChildren = includesChildrenForOp(hunk.operation)
  let effectiveOp = hunk.operation

  for (const [blockId, expectedFp] of baseEntries) {
    const found = byId.get(blockId)
    if (!found) {
      return {
        ready: false,
        conflict: { hunkId: hunk.id, blockId, reason: "block-missing" },
      }
    }
    if (expectedFp === "") continue

    const currentFp = fingerprintBlockNode(found.node, includeChildren)
    if (currentFp === expectedFp) continue

    if (hunk.operation.type === "replaceText" && blockId === hunk.operation.id) {
      const body = found.node.firstChild
      if (body && body.isTextblock && hunk.operation.expect.length > 0) {
        const currentText = extractBlockBodyText(body)
        const firstIdx = currentText.indexOf(hunk.operation.expect)
        const secondIdx = firstIdx >= 0 ? currentText.indexOf(hunk.operation.expect, firstIdx + 1) : -1
        const endIdx = firstIdx + hunk.operation.expect.length
        if (
          firstIdx >= 0
          && secondIdx === -1
          && isGraphemeBoundary(currentText, firstIdx)
          && isGraphemeBoundary(currentText, endIdx)
        ) {
          effectiveOp = { ...hunk.operation, from: firstIdx, to: endIdx }
          continue
        }
      }
      return {
        ready: false,
        conflict: { hunkId: hunk.id, blockId, reason: "text-changed" },
      }
    }

    return {
      ready: false,
      conflict: { hunkId: hunk.id, blockId, reason: "block-changed" },
    }
  }

  return { ready: true, operation: effectiveOp }
}

function selectTargetHunks(proposal: NoteProposal, hunkIds?: readonly string[]): NoteHunk[] {
  if (hunkIds === undefined) {
    return proposal.hunks.filter(h => h.status === "pending")
  }
  if (!Array.isArray(hunkIds)) {
    throw new NoteProposalError("invalid-proposal", "hunkIds must be an array of hunk IDs.")
  }
  const byId = new Map(proposal.hunks.map(h => [h.id, h]))
  const chosen = new Set<string>()
  for (const id of hunkIds) {
    if (!byId.has(id)) {
      throw new NoteProposalError("hunk-missing", `Hunk '${String(id)}' does not exist in proposal '${proposal.id}'.`)
    }
    chosen.add(id)
  }
  return proposal.hunks.filter(h => chosen.has(h.id))
}

export function checkNoteProposal(doc: ProseMirrorNode, proposal: NoteProposal): NoteHunkConflict[] {
  const valid = validateProposalObject(proposal)
  const acceptedSet = new Set<string>()
  for (const h of valid.hunks) {
    if (h.status === "accepted") acceptedSet.add(h.id)
  }

  let workingState = EditorState.create({ schema: doc.type.schema, doc })
  const conflicts: NoteHunkConflict[] = []

  for (const hunk of valid.hunks) {
    if (hunk.status !== "pending") continue
    const evaluated = evaluateHunkAgainstDoc(workingState.doc, hunk, acceptedSet)
    if (!evaluated.ready) {
      conflicts.push(evaluated.conflict)
      continue
    }
    try {
      const applied = applyNoteOperations(workingState, [evaluated.operation])
      if (applied.status === "applied") {
        workingState = workingState.apply(applied.transaction)
      }
      acceptedSet.add(hunk.id)
    } catch (err) {
      const blockId = err instanceof NoteOperationError ? err.blockId : null
      const reason: NoteHunkConflict["reason"] =
        err instanceof NoteOperationError && err.code === "block-missing"
          ? "block-missing"
          : err instanceof NoteOperationError && err.code === "text-changed"
            ? "text-changed"
            : "block-changed"
      conflicts.push({ hunkId: hunk.id, blockId, reason })
    }
  }

  return conflicts
}

export function previewNoteProposal(
  state: EditorState,
  proposal: NoteProposal,
  hunkIds?: readonly string[],
): { doc: ProseMirrorNode; conflicts: NoteHunkConflict[] } {
  const valid = validateProposalObject(proposal)
  const targets = selectTargetHunks(valid, hunkIds)
  if (valid.status === "cancelled" || targets.length === 0) {
    return { doc: state.doc, conflicts: [] }
  }

  const acceptedSet = new Set<string>()
  for (const h of valid.hunks) {
    if (h.status === "accepted") acceptedSet.add(h.id)
  }

  let workingState = EditorState.create({ schema: state.schema, doc: state.doc })
  const conflicts: NoteHunkConflict[] = []

  for (const hunk of targets) {
    if (hunk.status !== "pending") continue
    const evaluated = evaluateHunkAgainstDoc(workingState.doc, hunk, acceptedSet)
    if (!evaluated.ready) {
      conflicts.push(evaluated.conflict)
      continue
    }
    try {
      const applied = applyNoteOperations(workingState, [evaluated.operation])
      if (applied.status === "applied") {
        workingState = workingState.apply(applied.transaction)
      }
      acceptedSet.add(hunk.id)
    } catch (err) {
      const blockId = err instanceof NoteOperationError ? err.blockId : null
      const reason: NoteHunkConflict["reason"] =
        err instanceof NoteOperationError && err.code === "block-missing"
          ? "block-missing"
          : err instanceof NoteOperationError && err.code === "text-changed"
            ? "text-changed"
            : "block-changed"
      conflicts.push({ hunkId: hunk.id, blockId, reason })
    }
  }

  return { doc: workingState.doc, conflicts }
}

export function acceptNoteProposal(
  state: EditorState,
  proposal: NoteProposal,
  hunkIds?: readonly string[],
): {
  transaction: Transaction | null
  proposal: NoteProposal
  accepted: string[]
  conflicts: NoteHunkConflict[]
} {
  const valid = validateProposalObject(proposal)
  if (valid.status === "cancelled") {
    throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is cancelled and cannot be accepted.`)
  }

  const targets = selectTargetHunks(valid, hunkIds)
  for (const hunk of targets) {
    if (hunk.open) {
      throw new NoteProposalError("proposal-closed", `Hunk '${hunk.id}' is still open. Call finishNoteProposal before accepting.`)
    }
  }

  const ledger = findOperationLedgerState(state)
  const acceptedSet = new Set<string>()
  for (const h of valid.hunks) {
    if (h.status === "accepted") acceptedSet.add(h.id)
    else if (ledger?.has(`${valid.id}/${h.id}`)) acceptedSet.add(h.id)
  }

  const tr = closeHistory(state.tr)
  const acceptedNow: string[] = []
  const alreadyAppliedInState = new Set<string>()
  const conflicts: NoteHunkConflict[] = []

  for (const hunk of targets) {
    if (hunk.status !== "pending") continue
    const opId = `${valid.id}/${hunk.id}`
    if (ledger?.has(opId) || hasOperationPrefixInDoc(tr.doc, opId)) {
      alreadyAppliedInState.add(hunk.id)
      acceptedSet.add(hunk.id)
      continue
    }

    const evaluated = evaluateHunkAgainstDoc(tr.doc, hunk, acceptedSet)
    if (!evaluated.ready) {
      conflicts.push(evaluated.conflict)
      continue
    }

    try {
      const tempState = EditorState.create({ schema: state.schema, doc: tr.doc })
      const applied = applyNoteOperations(tempState, [evaluated.operation])
      if (applied.status === "applied") {
        for (const step of applied.transaction.steps) {
          tr.step(step)
        }
      }
      acceptedNow.push(hunk.id)
      acceptedSet.add(hunk.id)
    } catch (err) {
      const blockId = err instanceof NoteOperationError ? err.blockId : null
      const reason: NoteHunkConflict["reason"] =
        err instanceof NoteOperationError && err.code === "block-missing"
          ? "block-missing"
          : err instanceof NoteOperationError && err.code === "text-changed"
            ? "text-changed"
            : "block-changed"
      conflicts.push({ hunkId: hunk.id, blockId, reason })
    }
  }

  const newlyAcceptedSet = new Set([...acceptedNow, ...alreadyAppliedInState])
  const nextProposal: NoteProposal = newlyAcceptedSet.size > 0
    ? {
        ...valid,
        hunks: valid.hunks.map(h => (newlyAcceptedSet.has(h.id) ? { ...h, status: "accepted" as const } : h)),
      }
    : valid

  if (acceptedNow.length === 0 || !tr.docChanged) {
    return {
      transaction: null,
      proposal: nextProposal,
      accepted: acceptedNow,
      conflicts,
    }
  }

  checkChangedRanges(tr)
  const opIds = acceptedNow.map(id => `${valid.id}/${id}`)
  const meta: NoteOperationMeta = {
    operationId: opIds[0],
    ...(opIds.length > 1 ? { operationIds: opIds } : {}),
    author: valid.author,
  }
  tr.setMeta(OPERATION_META_KEY, meta)

  return {
    transaction: tr,
    proposal: nextProposal,
    accepted: acceptedNow,
    conflicts,
  }
}

export function rejectNoteProposal(proposal: NoteProposal, hunkIds?: readonly string[]): NoteProposal {
  const valid = validateProposalObject(proposal)
  const targets = selectTargetHunks(valid, hunkIds)
  const rejectSet = new Set(targets.filter(h => h.status === "pending").map(h => h.id))
  if (rejectSet.size === 0) return valid
  return {
    ...valid,
    hunks: valid.hunks.map(h => (rejectSet.has(h.id) ? { ...h, status: "rejected" as const } : h)),
  }
}

export function createNoteFormatProposal(
  doc: ProseMirrorNode,
  plan: unknown,
  input: { id: string; author: NoteAuthor },
): NoteProposal {
  const baseProposal = createNoteProposal(input)
  let checked
  try {
    const sources = readNoteFormatSources(noteFormatSources(doc))
    checked = readNoteFormatPlan(plan, sources)
  } catch (cause) {
    throw new NoteProposalError(
      "invalid-proposal",
      cause instanceof Error ? cause.message : "The format plan could not be validated.",
      { cause },
    )
  }

  const located = locateBlocks(doc, checked.blocks.map(b => b.id))
  const byId = new Map(located.map(m => [m.id, m.node]))
  const ops: NoteOperation[] = []
  let seq = 0

  for (const entry of checked.blocks) {
    const node = byId.get(entry.id)
    if (!node) continue
    const replacementNodes = formatNoteBlockSegments(
      doc.type.schema,
      node,
      entry.segments,
      () => `${baseProposal.id}/fmt/${++seq}`,
    )
    if (replacementNodes.length === 1 && replacementNodes[0].eq(node)) {
      continue
    }
    const replacementBlocks = replacementNodes.map(rNode =>
      decodeNoteBlock(nodeToBlock(rNode, doc as any)), // eslint-disable-line @typescript-eslint/no-explicit-any
    )
    ops.push({ type: "replace", id: entry.id, blocks: replacementBlocks })
  }

  const extended = ops.length > 0 ? extendNoteProposal(baseProposal, doc, ops) : baseProposal
  return finishNoteProposal(extended, "ready")
}
