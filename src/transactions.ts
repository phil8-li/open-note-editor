import { closeHistory } from "@tiptap/pm/history"
import type { Fragment, Node as ProseMirrorNode, NodeType, Schema } from "@tiptap/pm/model"
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state"
import {
  formatNoteBlockPartialSelection,
  formatNoteBlockSegments,
  formatNoteDocument,
  noteFormatSources,
  noteSelectionFormatSources,
  readNoteFormatPlan,
  readNoteFormatSources,
} from "./auto-format.ts"
import { isOperationBlockId, OPERATION_META_KEY } from "./operation-id.ts"
import type { VoiceFormattedBlock } from "./voice.ts"

export { OPERATION_META_KEY }

export type ScopedNoteFormatResult = {
  transaction: Transaction
  sourceBlockIds: string[]
  resultBlockIds: string[]
}

export type SelectionRange = { from: number; to: number }

export const VOICE_HISTORY_META_KEY = "openNoteEditorVoice"

export type VoiceInsertionAnchor = {
  /** ID of the BlockNote `blockContainer` around the place. A split can change it. Empty until a new block gets its ID. */
  blockId: string
  /** Offset inside the block's body content at capture time. */
  relativeOffset: number
  /** Last known ProseMirror position inside the block, mapped across transactions. */
  pos: number
  /** False once the anchored block has been removed from the document. */
  valid: boolean
}

export type VoiceAnchorResolution =
  | { status: "resolved"; blockId: string; blockPos: number; node: ProseMirrorNode; pos: number }
  | { status: "stale"; blockId: string }
  | { status: "none" }

/** Thrown when committing a voice draft whose captured insertion block was deleted/invalidated. */
export class VoiceAnchorStaleError extends Error {
  readonly code = "anchor-stale" as const
  readonly blockId: string
  constructor(
    blockId: string,
    message = "The original insertion block was deleted. Select a new place in the note and try again.",
  ) {
    super(message)
    this.name = "VoiceAnchorStaleError"
    this.blockId = blockId
  }
}

function findEnclosingBlockContainer(
  doc: ProseMirrorNode,
  pos: number,
): { blockPos: number; node: ProseMirrorNode; blockId: string } | null {
  if (pos < 0 || pos > doc.content.size) return null
  const $pos = doc.resolve(pos)
  let targetPos = -1
  let targetNode: ProseMirrorNode | null = null
  for (let d = $pos.depth; d >= 1; d--) {
    const n = $pos.node(d)
    if (n.type.name === "blockContainer") {
      if (targetNode === null || n.firstChild?.type.name === "table") {
        targetPos = $pos.before(d)
        targetNode = n
      }
      if (n.firstChild?.type.name === "table") break
    }
  }
  if (!targetNode || targetPos < 0) return null
  const blockId = typeof targetNode.attrs?.id === "string" ? targetNode.attrs.id : ""
  return { blockPos: targetPos, node: targetNode, blockId }
}

function findBlockContainerById(
  doc: ProseMirrorNode,
  blockId: string,
  hintPos?: number,
): { blockPos: number; node: ProseMirrorNode } | null {
  if (hintPos !== undefined && hintPos >= 0 && hintPos <= doc.content.size) {
    const hinted = findEnclosingBlockContainer(doc, hintPos)
    if (hinted && (!blockId || hinted.blockId === blockId)) {
      return { blockPos: hinted.blockPos, node: hinted.node }
    }
  }
  if (!blockId) return null
  let found: { blockPos: number; node: ProseMirrorNode } | null = null
  doc.descendants((node, pos) => {
    if (found) return false
    if (node.type.name === "blockContainer" && String(node.attrs?.id ?? "") === blockId) {
      found = { blockPos: pos, node }
      return false
    }
    return true
  })
  return found
}

/** Capture a stable block-ID + relative-offset anchor for later voice insertion. */
export function captureVoiceInsertionAnchor(state: EditorState): VoiceInsertionAnchor | null {
  const found = findEnclosingBlockContainer(state.doc, state.selection.$from.pos)
  if (!found?.blockId) return null
  const relativeOffset = Math.max(0, state.selection.$from.pos - (found.blockPos + 2))
  return {
    blockId: found.blockId,
    relativeOffset,
    pos: state.selection.$from.pos,
    valid: true,
  }
}

/** Where `offset` in `before` is in `after`, and how much of `before` is still there at both ends. */
function followOffset(before: Fragment, after: Fragment, offset: number): { offset: number; same: number } {
  const start = before.findDiffStart(after)
  if (start === null) return { offset, same: before.size }
  const { a, b } = before.findDiffEnd(after)!
  // With repeated letters both ends can claim the same text.
  const overlap = Math.max(0, start - Math.min(a, b)), end = a + overlap
  return { offset: offset <= start ? offset : offset < end ? b + overlap : offset + after.size - before.size, same: start + before.size - end }
}

/** True for a binding that writes the whole note again for each remote change. */
function rewritesNote(tr: Transaction): boolean {
  let whole = false
  tr.mapping.maps.forEach((map, i) => map.forEach((from, to) => { if (from === 0 && to === tr.docs[i].content.size) whole = true }))
  return whole
}

/**
 * Map a captured `VoiceInsertionAnchor` through any local or remote ProseMirror transaction.
 * The place stays between the same words: a split can take it into the new block, and a moved block takes it along.
 * When the block was deleted, `valid` is false for ever. A new block with the same ID does not bring it back, also not
 * in the same transaction: only an equal body proves a move.
 */
export function mapVoiceInsertionAnchor(
  anchor: VoiceInsertionAnchor | null,
  tr: Transaction,
): VoiceInsertionAnchor | null {
  if (!anchor?.valid || !tr.docChanged) return anchor
  const old = findBlockContainerById(tr.before, anchor.blockId, anchor.pos), body = old?.node.firstChild
  if (!old || !body) return { ...anchor, valid: false }
  const offset = Math.min(anchor.relativeOffset, body.content.size)
  const place = tr.mapping.mapResult(old.blockPos + 2 + offset, 1)
  const found = place.deletedAcross ? null : findEnclosingBlockContainer(tr.doc, place.pos)
  if (found) {
    const { blockId, blockPos } = found
    return { blockId, relativeOffset: Math.max(0, place.pos - blockPos - 2), pos: place.pos, valid: true }
  }

  // The text around the place is gone. The block itself can still be there, or be in another place.
  const inside = tr.mapping.mapResult(old.blockPos + 1, -1)
  const kept = inside.deleted ? null : findEnclosingBlockContainer(tr.doc, inside.pos)
  const now = kept ?? findBlockContainerById(tr.doc, anchor.blockId), nextBody = now?.node.firstChild
  const next = nextBody && followOffset(body.content, nextBody.content, offset)
  if (!next || !(kept || nextBody.eq(body) || (rewritesNote(tr) && next.same > 0 && next.same * 2 >= body.content.size))) {
    return { ...anchor, pos: place.pos, valid: false }
  }
  return {
    blockId: kept?.blockId ?? anchor.blockId,
    relativeOffset: next.offset,
    pos: now.blockPos + 2 + next.offset,
    valid: true,
  }
}

/** Resolve a stable `VoiceInsertionAnchor` against `doc`, distinguishing valid vs deleted/stale. */
export function resolveVoiceInsertionAnchor(
  doc: ProseMirrorNode,
  anchor: VoiceInsertionAnchor | null | undefined,
): VoiceAnchorResolution {
  if (!anchor) return { status: "none" }
  if (!anchor.valid) return { status: "stale", blockId: anchor.blockId }
  const located = findBlockContainerById(doc, anchor.blockId, anchor.pos)
  if (!located) return { status: "stale", blockId: anchor.blockId }
  const body = located.node.firstChild
  const maxRel = body ? body.content.size : 0
  const pos = Math.min(located.blockPos + 2 + Math.min(anchor.relativeOffset, maxRel), located.blockPos + located.node.nodeSize - 1)
  return { status: "resolved", blockId: anchor.blockId, blockPos: located.blockPos, node: located.node, pos }
}

export type CollabHistoryViewLike = {
  readonly state: EditorState
  dispatch: (tr: Transaction) => void
}

export type CollabHistoryHooks<V extends CollabHistoryViewLike = CollabHistoryViewLike> = {
  isolateBefore?: (tr: Transaction) => Transaction
  isolateAfter?: (view: V) => void
  undo?: (state: EditorState, dispatch: (tr: Transaction) => void) => boolean
}

export type CollabDispatchResult = {
  applied: boolean
  docAfter: ProseMirrorNode
}

/** Best-effort post-dispatch undo boundary; never throws after a document mutation has already landed. */
export function finalizeCollabHistoryBoundary<V extends CollabHistoryViewLike>(
  view: V,
  collab?: CollabHistoryHooks<V>,
): void {
  try {
    if (collab?.isolateAfter) collab.isolateAfter(view)
    else view.dispatch(closeHistory(view.state.tr))
  } catch {
    // Best-effort undo boundary once the document mutation has already been committed.
  }
}

/**
 * Dispatch a document-mutating transaction with collaborative undo boundary isolation.
 * - Verifies `view.state.doc` actually changed so filtered transactions return `applied: false`.
 * - Isolates post-dispatch boundary errors (`isolateAfter` / `closeHistory`) once the edit has
 *   already landed so callers never treat a committed mutation as failed and retry-duplicate it.
 */
export function dispatchWithCollabIsolation<V extends CollabHistoryViewLike>(
  view: V,
  transaction: Transaction,
  collab?: CollabHistoryHooks<V>,
): CollabDispatchResult {
  const docBefore = view.state.doc
  const tx = collab?.isolateBefore ? collab.isolateBefore(transaction) : transaction
  view.dispatch(tx)
  const docAfter = view.state.doc
  if (docAfter === docBefore) {
    return { applied: false, docAfter }
  }
  finalizeCollabHistoryBoundary(view, collab)
  return { applied: true, docAfter }
}

/**
 * Filter `blockIds` to the `blockContainer` IDs actually present in `doc`.
 * Checks around `hintPos` first so normal voice insertions stay O(inserted blocks) on 10k-block docs.
 */
export function findAppliedBlockIds(
  doc: ProseMirrorNode,
  blockIds: readonly string[],
  hintPos?: number,
): string[] {
  if (!blockIds.length) return []
  const wanted = new Set(blockIds.filter(Boolean))
  if (!wanted.size) return []
  const found = new Set<string>()

  if (hintPos !== undefined && hintPos >= 0 && hintPos <= doc.content.size) {
    const $pos = doc.resolve(hintPos)
    for (let d = $pos.depth; d >= 1; d--) {
      const parent = $pos.node(d)
      if (parent.type.name === "blockGroup") {
        const idx = Math.min($pos.index(d), Math.max(0, parent.childCount - 1))
        const span = Math.max(wanted.size + 4, 8)
        const start = Math.max(0, idx - span)
        const end = Math.min(parent.childCount - 1, idx + span)
        for (let i = start; i <= end; i++) {
          const child = parent.child(i)
          if (child.type.name === "blockContainer") {
            const id = String(child.attrs?.id ?? "")
            if (wanted.has(id)) found.add(id)
          }
        }
        break
      }
    }
  }

  if (found.size < wanted.size) {
    doc.descendants(node => {
      if (found.size >= wanted.size) return false
      if (node.type.name === "blockContainer") {
        const id = String(node.attrs?.id ?? "")
        if (wanted.has(id)) found.add(id)
      }
      return true
    })
  }
  return blockIds.filter(id => found.has(id))
}

function applyMinimalBlockGroupDiff(
  transaction: Transaction,
  snapshot: ProseMirrorNode,
  result: ProseMirrorNode,
): void {
  const oldGroup = snapshot.firstChild
  const newGroup = result.firstChild
  if (!oldGroup || !newGroup || oldGroup.type !== newGroup.type || !oldGroup.sameMarkup(newGroup)) {
    transaction.replaceWith(0, snapshot.content.size, result.content)
    return
  }

  const oldCount = oldGroup.childCount
  const newCount = newGroup.childCount
  let prefix = 0
  while (prefix < oldCount && prefix < newCount && oldGroup.child(prefix).eq(newGroup.child(prefix))) {
    prefix++
  }
  let oldEnd = oldCount
  let newEnd = newCount
  while (oldEnd > prefix && newEnd > prefix && oldGroup.child(oldEnd - 1).eq(newGroup.child(newEnd - 1))) {
    oldEnd--
    newEnd--
  }

  const oldOffsets: number[] = new Array(oldCount + 1)
  let pos = 1
  for (let i = 0; i < oldCount; i++) {
    oldOffsets[i] = pos
    pos += oldGroup.child(i).nodeSize
  }
  oldOffsets[oldCount] = pos

  const newIndexById = new Map<string, number>()
  for (let j = prefix; j < newEnd; j++) {
    const child = newGroup.child(j)
    const id = child.type.name === "blockContainer" && typeof child.attrs.id === "string" ? child.attrs.id : ""
    if (id && !newIndexById.has(id)) newIndexById.set(id, j)
  }

  const anchors: { oldIdx: number; newIdx: number }[] = []
  let lastNew = prefix - 1
  for (let i = prefix; i < oldEnd; i++) {
    const oldChild = oldGroup.child(i)
    const id = oldChild.type.name === "blockContainer" && typeof oldChild.attrs.id === "string" ? oldChild.attrs.id : ""
    if (!id) continue
    const j = newIndexById.get(id)
    if (j !== undefined && j > lastNew && oldChild.eq(newGroup.child(j))) {
      anchors.push({ oldIdx: i, newIdx: j })
      lastNew = j
    }
  }
  anchors.push({ oldIdx: oldEnd, newIdx: newEnd })

  const runs: { from: number; to: number; nodes: ProseMirrorNode[] }[] = []
  let curOld = prefix
  let curNew = prefix
  for (const anchor of anchors) {
    if (curOld < anchor.oldIdx || curNew < anchor.newIdx) {
      const nodes: ProseMirrorNode[] = []
      for (let j = curNew; j < anchor.newIdx; j++) nodes.push(newGroup.child(j))
      runs.push({ from: oldOffsets[curOld], to: oldOffsets[anchor.oldIdx], nodes })
    }
    curOld = anchor.oldIdx + 1
    curNew = anchor.newIdx + 1
  }

  for (let r = runs.length - 1; r >= 0; r--) {
    const run = runs[r]
    transaction.replaceWith(run.from, run.to, run.nodes)
  }
}

const STALE_FORMAT_MESSAGE = "The note changed. Request a new format."

function findBlockContainersByIds(
  doc: ProseMirrorNode,
  ids: ReadonlySet<string>,
): Map<string, { pos: number; node: ProseMirrorNode }> {
  const found = new Map<string, { pos: number; node: ProseMirrorNode }>()
  if (!ids.size) return found
  const group = doc.firstChild
  if (group?.type.name === "blockGroup") {
    let offset = 1
    for (let i = 0; i < group.childCount; i++) {
      const child = group.child(i)
      if (child.type.name === "blockContainer") {
        const id = typeof child.attrs.id === "string" ? child.attrs.id : ""
        if (id && ids.has(id) && !found.has(id)) {
          found.set(id, { pos: offset, node: child })
          if (found.size === ids.size) return found
        }
      }
      offset += child.nodeSize
    }
  }
  if (found.size < ids.size) {
    doc.descendants((node, pos) => {
      if (found.size >= ids.size) return false
      if (node.type.name === "blockContainer") {
        const id = typeof node.attrs.id === "string" ? node.attrs.id : ""
        if (id && ids.has(id) && !found.has(id)) {
          found.set(id, { pos, node })
          if (found.size === ids.size) return false
        }
      }
      return true
    })
  }
  return found
}

export function createNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, input: unknown, newId = defaultBlockId) {
  if (!state.doc.eq(snapshot)) throw new Error(STALE_FORMAT_MESSAGE)
  const plan = readNoteFormatPlan(input, readNoteFormatSources(noteFormatSources(snapshot)))
  const result = formatNoteDocument(snapshot, plan, newId)
  result.check()
  if (result.eq(snapshot)) return null
  const transaction = closeHistory(state.tr)
  applyMinimalBlockGroupDiff(transaction, snapshot, result)
  const anchor = Math.min(state.selection.from, transaction.doc.content.size)
  return transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor)))
}

/**
 * Format ONLY the targeted `blockIds` in one atomic `closeHistory` transaction,
 * leaving every untouched sibling block (including images, tables, codeBlocks,
 * comments, and unrelated paragraphs) untouched in ProseMirror.
 *
 * Accepts a `state.doc` that differs from `snapshot` when every target block is
 * still present and unchanged (`current.eq(original)`), preserving concurrent
 * edits in other blocks. Also formats targeted blocks that are nested inside
 * other containers (such as quotes or list items) while leaving their parents intact.
 */
export function createScopedNoteFormatTransaction(
  state: EditorState,
  snapshot: ProseMirrorNode,
  blockIds: readonly string[],
  input: unknown,
  newId: () => string = defaultBlockId,
): ScopedNoteFormatResult | null {
  const snapshotGroup = snapshot.firstChild
  const currentGroup = state.doc.firstChild
  if (
    snapshotGroup?.type !== snapshot.type.schema.nodes.blockGroup
    || currentGroup?.type !== state.doc.type.schema.nodes.blockGroup
  ) {
    throw new Error("Expected a block note document.")
  }
  const sources = readNoteFormatSources(noteFormatSources(snapshot, { blockIds }))
  const plan = readNoteFormatPlan(input, sources)
  const targetIds = new Set(plan.blocks.map(block => block.id))

  const sameDoc = state.doc === snapshot
  const snapshotTargets = findBlockContainersByIds(snapshot, targetIds)
  const currentTargets = sameDoc ? snapshotTargets : findBlockContainersByIds(state.doc, targetIds)

  type TargetReplacement = {
    from: number
    to: number
    replacementNodes: ProseMirrorNode[]
    changed: boolean
  }

  const targets: TargetReplacement[] = []
  const sourceBlockIds: string[] = []
  const resultBlockIds: string[] = []

  for (const block of plan.blocks) {
    const originalEntry = snapshotTargets.get(block.id)
    if (!originalEntry) continue
    const currentEntry = currentTargets.get(block.id)
    if (!currentEntry || !currentEntry.node.eq(originalEntry.node)) {
      throw new Error(STALE_FORMAT_MESSAGE)
    }
    const formatted = formatNoteBlockSegments(state.schema, originalEntry.node, block.segments, newId)
    const changed = formatted.length !== 1 || !formatted[0].eq(originalEntry.node)
    sourceBlockIds.push(block.id)
    for (const node of formatted) resultBlockIds.push(String(node.attrs.id))
    targets.push({
      from: currentEntry.pos,
      to: currentEntry.pos + currentEntry.node.nodeSize,
      replacementNodes: formatted,
      changed,
    })
  }

  if (!targets.length) return null

  const ordered = [...targets].sort((a, b) => a.from - b.from)
  type ReplacementRun = {
    from: number
    to: number
    replacementNodes: ProseMirrorNode[]
    changed: boolean
  }
  const runs: ReplacementRun[] = []
  let activeRun: ReplacementRun | null = null
  for (const target of ordered) {
    if (activeRun && activeRun.to === target.from) {
      activeRun.to = target.to
      activeRun.replacementNodes.push(...target.replacementNodes)
      activeRun.changed = activeRun.changed || target.changed
    } else {
      activeRun = {
        from: target.from,
        to: target.to,
        replacementNodes: [...target.replacementNodes],
        changed: target.changed,
      }
      runs.push(activeRun)
    }
  }

  const changedRuns = runs.filter(run => run.changed)
  if (!changedRuns.length) return null

  for (const run of changedRuns) {
    for (const node of run.replacementNodes) node.check()
  }

  const transaction = closeHistory(state.tr)
  for (let i = changedRuns.length - 1; i >= 0; i--) {
    const run = changedRuns[i]
    transaction.replaceWith(run.from, run.to, run.replacementNodes)
  }

  const lastTarget = targets[targets.length - 1]
  let shift = 0
  for (const target of ordered) {
    if (target.to <= lastTarget.from) {
      if (target.changed) shift += totalSize(target.replacementNodes) - (target.to - target.from)
    } else {
      break
    }
  }
  const lastEnd = lastTarget.from + shift + totalSize(lastTarget.replacementNodes) - 1
  const anchor = Math.min(lastEnd, transaction.doc.content.size)
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor), -1))

  return { transaction, sourceBlockIds, resultBlockIds }
}

/**
 * Format an active ProseMirror selection — supporting multi-block, whole-block,
 * and partial intra-block selections — in one atomic `closeHistory` Undo step.
 *
 * Accepts a `state.doc` that differs from `snapshot` when every target block is
 * still present and unchanged (`current.eq(original)`). Also formats targeted
 * blocks nested inside other containers (such as quotes or list items).
 */
export function createSelectionNoteFormatTransaction(
  state: EditorState,
  snapshot: ProseMirrorNode,
  from: number,
  to: number,
  input: unknown,
  newId?: () => string,
): ScopedNoteFormatResult | null
export function createSelectionNoteFormatTransaction(
  state: EditorState,
  snapshot: ProseMirrorNode,
  range: SelectionRange,
  input: unknown,
  newId?: () => string,
): ScopedNoteFormatResult | null
export function createSelectionNoteFormatTransaction(
  state: EditorState,
  snapshot: ProseMirrorNode,
  fromOrRange: number | SelectionRange,
  toOrInput: unknown,
  inputOrNewId?: unknown,
  maybeNewId?: () => string,
): ScopedNoteFormatResult | null {
  const from = typeof fromOrRange === "number" ? fromOrRange : fromOrRange.from
  const to = typeof fromOrRange === "number" ? (toOrInput as number) : fromOrRange.to
  const input = typeof fromOrRange === "number" ? inputOrNewId : toOrInput
  const newId =
    typeof fromOrRange === "number"
      ? (maybeNewId ?? defaultBlockId)
      : ((inputOrNewId as (() => string) | undefined) ?? defaultBlockId)

  const selection = noteSelectionFormatSources(snapshot, from, to)
  if (!selection.sources.length) return null

  if (!selection.isPartialBlock && !selection.partialBlocks) {
    return createScopedNoteFormatTransaction(
      state,
      snapshot,
      selection.sources.map(source => source.id),
      input,
      newId,
    )
  }

  if (!selection.isPartialBlock && selection.partialBlocks) {
    const plan = readNoteFormatPlan(input, readNoteFormatSources(selection.sources))
    const targetIds = new Set(plan.blocks.map(block => block.id))
    const sameDoc = state.doc === snapshot
    const snapshotTargets = findBlockContainersByIds(snapshot, targetIds)
    const currentTargets = sameDoc ? snapshotTargets : findBlockContainersByIds(state.doc, targetIds)

    const edits: {
      from: number
      to: number
      original: ProseMirrorNode
      replacement: ProseMirrorNode[]
      lastFormattedIndex: number
      changed: boolean
    }[] = []

    for (const block of plan.blocks) {
      const originalEntry = snapshotTargets.get(block.id)
      if (!originalEntry) continue
      const currentEntry = currentTargets.get(block.id)
      if (!currentEntry || !currentEntry.node.eq(originalEntry.node)) {
        throw new Error(STALE_FORMAT_MESSAGE)
      }
      const node = originalEntry.node
      const pBounds = selection.partialBlocks[block.id]
      if (pBounds) {
        const body = node.firstChild!
        if (
          block.segments.length === 1
          && !block.segments[0].headingBefore
          && block.segments[0].kind === body.type.name
          && (block.segments[0].kind !== "heading" || block.segments[0].level === body.attrs.level)
        ) {
          continue
        }
        const { nodes, lastFormattedIndex } = formatNoteBlockPartialSelection(
          state.schema,
          node,
          pBounds.relStart,
          pBounds.relEnd,
          block.segments,
          newId,
        )
        const changed = nodes.length !== 1 || !nodes[0].eq(node)
        edits.push({
          from: currentEntry.pos,
          to: currentEntry.pos + currentEntry.node.nodeSize,
          original: currentEntry.node,
          replacement: nodes,
          lastFormattedIndex,
          changed,
        })
      } else {
        const nodes = formatNoteBlockSegments(state.schema, node, block.segments, newId)
        const changed = nodes.length !== 1 || !nodes[0].eq(node)
        edits.push({
          from: currentEntry.pos,
          to: currentEntry.pos + currentEntry.node.nodeSize,
          original: currentEntry.node,
          replacement: nodes,
          lastFormattedIndex: nodes.length - 1,
          changed,
        })
      }
    }

    const changed = edits.filter(e => e.changed)
    if (!changed.length) return null

    for (const edit of changed) {
      for (const node of edit.replacement) node.check()
    }

    const orderedChanged = [...changed].sort((a, b) => a.from - b.from)
    const transaction = closeHistory(state.tr)
    for (let i = orderedChanged.length - 1; i >= 0; i--) {
      const edit = orderedChanged[i]
      transaction.replaceWith(edit.from, edit.to, edit.replacement)
    }

    const resultBlockIds = edits.flatMap(e => e.replacement.map(n => String(n.attrs.id)))
    const lastEdit = edits[edits.length - 1]
    let shift = 0
    for (const edit of orderedChanged) {
      if (edit.to <= lastEdit.from) {
        shift += totalSize(edit.replacement) - (edit.to - edit.from)
      } else {
        break
      }
    }
    const lastEnd = lastEdit.from + shift + totalSize(lastEdit.replacement.slice(0, lastEdit.lastFormattedIndex + 1)) - 1
    const anchor = Math.min(lastEnd, transaction.doc.content.size)
    transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor), -1))
    return {
      transaction,
      sourceBlockIds: selection.sources.map(s => s.id),
      resultBlockIds,
    }
  }

  const plan = readNoteFormatPlan(input, readNoteFormatSources(selection.sources))
  const snapshotGroup = snapshot.firstChild
  const currentGroup = state.doc.firstChild
  if (
    snapshotGroup?.type !== snapshot.type.schema.nodes.blockGroup
    || currentGroup?.type !== state.doc.type.schema.nodes.blockGroup
  ) {
    throw new Error("Expected a block note document.")
  }

  const blockId = selection.blockId!
  const targetIds = new Set([blockId])
  const sameDoc = state.doc === snapshot
  const originalEntry = findBlockContainersByIds(snapshot, targetIds).get(blockId)
  if (!originalEntry) return null
  const currentEntry = sameDoc ? originalEntry : findBlockContainersByIds(state.doc, targetIds).get(blockId)
  if (!currentEntry || !currentEntry.node.eq(originalEntry.node)) {
    throw new Error(STALE_FORMAT_MESSAGE)
  }

  const targetBlock = originalEntry.node
  const body = targetBlock.firstChild!
  const segments = plan.blocks[0].segments
  if (
    segments.length === 1 &&
    !segments[0].headingBefore &&
    segments[0].kind === body.type.name &&
    (segments[0].kind !== "heading" || segments[0].level === body.attrs.level)
  ) {
    return null
  }

  const { nodes, lastFormattedIndex } = formatNoteBlockPartialSelection(
    state.schema,
    targetBlock,
    selection.relStart!,
    selection.relEnd!,
    segments,
    newId,
  )
  if (nodes.length === 1 && nodes[0].eq(targetBlock)) return null

  for (const node of nodes) node.check()

  const blockPos = currentEntry.pos
  const transaction = closeHistory(state.tr).replaceWith(blockPos, blockPos + currentEntry.node.nodeSize, nodes)

  const endOfLastFormatted = blockPos + totalSize(nodes.slice(0, lastFormattedIndex + 1)) - 1
  const anchor = Math.min(endOfLastFormatted, transaction.doc.content.size)
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor), -1))

  return {
    transaction,
    sourceBlockIds: [blockId],
    resultBlockIds: nodes.map(node => String(node.attrs.id)),
  }
}


export type NoteCommitOptions = { operationId?: string }

type OperationLedgerSpec = { noteOperationLedger?: boolean }
type OperationLedgerState = { has?: (id: string) => boolean }

function normalizeOperationId(options?: NoteCommitOptions): string | undefined {
  return typeof options?.operationId === "string" && options.operationId.length > 0
    ? options.operationId
    : undefined
}

function ledgerHasOperation(state: EditorState, operationId: string): boolean {
  const plugin = state.plugins.find(p => Boolean((p.spec as OperationLedgerSpec | undefined)?.noteOperationLedger))
  if (!plugin) return false
  const pluginState = plugin.getState(state) as OperationLedgerState | undefined
  return typeof pluginState?.has === "function" && Boolean(pluginState.has(operationId))
}

function findOperationBlockIds(doc: ProseMirrorNode, operationId: string): string[] {
  const ids: string[] = []
  doc.descendants(node => {
    if (node.type.name === "blockContainer" && isOperationBlockId(node.attrs.id, operationId)) ids.push(node.attrs.id)
    return true
  })
  return ids
}

function checkDuplicateOperation(state: EditorState, operationId: string): { duplicate: boolean; existingIds: string[] } {
  const existingIds = findOperationBlockIds(state.doc, operationId)
  return { duplicate: existingIds.length > 0 || ledgerHasOperation(state, operationId), existingIds }
}

function blockIdGenerator(operationId: string | undefined, newId: () => string): () => string {
  if (!operationId) return newId
  let index = 0
  return () => `${operationId}/${index++}`
}

/**
 * Append a confirmed transcript as literal paragraphs in one history event.
 *
 * When `options.operationId` is given, inserted top-level block `n` gets id
 * `${operationId}/${n}`, the transaction carries `openNoteEditorOperation` meta,
 * and retries return `null` if the operation is already in the ledger or document.
 * Without a ledger plugin (`spec.noteOperationLedger`), a retry after the user
 * deleted or undid every inserted block inserts again.
 */
export function createNoteTranscriptTransaction(
  state: EditorState,
  text: string,
  newId: () => string = () => crypto.randomUUID(),
  options?: NoteCommitOptions,
) {
  const transcript = text.trim()
  if (!transcript) return null
  const { schema, doc } = state
  const group = doc.firstChild
  if (group?.type !== schema.nodes.blockGroup) throw new Error("Expected a block note document.")
  const operationId = normalizeOperationId(options)
  if (operationId && checkDuplicateOperation(state, operationId).duplicate) return null
  const nextId = blockIdGenerator(operationId, newId)
  const blocks = transcript.split(/\r?\n/u).map(line =>
    schema.nodes.blockContainer.createChecked({ id: nextId() },
      schema.nodes.paragraph.createChecked(null, line ? schema.text(line) : undefined)))
  const transaction = closeHistory(state.tr)
    .setMeta(VOICE_HISTORY_META_KEY, { kind: "transcript" })
  if (operationId) transaction.setMeta(OPERATION_META_KEY, { operationId })
  transaction.insert(group.nodeSize - 1, blocks)
  return transaction.setSelection(TextSelection.near(transaction.doc.resolve(group.nodeSize + blocks.reduce((size, block) => size + block.nodeSize, 0) - 1), -1))
}

// --- Voice blocks -------------------------------------------------------------

export type VoiceBlocksTransaction = {
  transaction: Transaction
  insertedBlockIds: string[]
  duplicate?: true
  replaced?: { blockId: string; text: string }[]
  keptBlockIds?: string[]
}

function defaultBlockId() {
  const random = globalThis.crypto
  if (random && typeof random.randomUUID === "function") return random.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/** Only pass attributes the host schema declares, so custom schemas never reject a block. */
function attrsFor(type: NodeType, wanted: Record<string, unknown>) {
  const declared = type.spec.attrs ?? {}
  const entries = Object.entries(wanted).filter(([name]) => name in declared)
  return entries.length ? Object.fromEntries(entries) : null
}

function inlineContent(schema: Schema, text: string) {
  const lines = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu, "").split(/\r?\n/u)
  const hardBreak = schema.nodes.hardBreak
  if (!hardBreak) {
    const flat = lines.join(" ").trim()
    return flat ? [schema.text(flat)] : []
  }
  const content: ProseMirrorNode[] = []
  lines.forEach((line, index) => {
    if (index > 0) content.push(hardBreak.create())
    if (line) content.push(schema.text(line))
  })
  return content
}

function cleanVoiceText(schema: Schema, text: string): string {
  const lines = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu, "").split(/\r?\n/u)
  if (!schema.nodes.hardBreak) return lines.join(" ").trim()
  return lines.join("\n")
}

function expectedVoiceTexts(schema: Schema, expected: readonly VoiceFormattedBlock[] | string): string[] {
  if (typeof expected === "string") {
    return expected
      .split(/\r?\n/u)
      .map(line => line.trim())
      .filter(Boolean)
      .map(text => cleanVoiceText(schema, text))
  }
  return (expected ?? [])
    .filter(block => block && typeof block.text === "string" && block.text.trim())
    .map(block => cleanVoiceText(schema, block.text))
}

function extractBlockContentInfo(node: ProseMirrorNode): { text: string; hasMarks: boolean; hasForeignInline: boolean } {
  const body = node.firstChild
  if (!body) return { text: "", hasMarks: false, hasForeignInline: false }
  let text = ""
  let hasMarks = body.marks.length > 0
  let hasForeignInline = false
  body.content.forEach(inline => {
    if (inline.marks.length > 0) hasMarks = true
    if (inline.isText) text += inline.text
    else if (inline.type.name === "hardBreak") text += "\n"
    else {
      hasForeignInline = true
      if (inline.textContent) text += inline.textContent
    }
  })
  return { text, hasMarks, hasForeignInline }
}

/**
 * Native BlockNote body for one voice block. A host schema without
 * `checkListItem` gets a bullet, and one without a list or quote type gets a
 * paragraph, so the words always land. BlockNote 0.54 quotes take no
 * alignment attribute, which `attrsFor` respects.
 */
function voiceBlockNode(schema: Schema, block: VoiceFormattedBlock, id: string) {
  const { nodes } = schema
  const pick = (...names: string[]) => names.map(name => nodes[name]).find(Boolean) ?? nodes.paragraph
  let type: NodeType
  let wanted: Record<string, unknown> = {}
  switch (block.type) {
    case "heading":
      type = pick("heading")
      if (type === nodes.heading) wanted = { level: block.level === 3 ? 3 : 2, isToggleable: false }
      break
    case "checkListItem":
      type = pick("checkListItem", "bulletListItem")
      if (type === nodes.checkListItem) wanted = { checked: Boolean(block.checked) }
      break
    case "numberedListItem": type = pick("numberedListItem"); break
    case "bulletListItem": type = pick("bulletListItem"); break
    case "quote": type = pick("quote"); break
    default: type = nodes.paragraph
  }
  const body = type.createChecked(attrsFor(type, wanted), inlineContent(schema, block.text))
  return nodes.blockContainer.createChecked({ id }, body)
}

function voiceNodes(schema: Schema, replacement: readonly VoiceFormattedBlock[] | string, newId: () => string) {
  if (typeof replacement === "string") {
    return replacement.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
      .map(text => voiceBlockNode(schema, { id: "", type: "paragraph", text }, newId()))
  }
  return (replacement ?? []).filter(block => block && typeof block.text === "string" && block.text.trim())
    .map(block => voiceBlockNode(schema, block, newId()))
}

function isEmptyParagraph(node: ProseMirrorNode | null | undefined) {
  return Boolean(node && node.type.name === "blockContainer" && node.childCount === 1 &&
    node.firstChild?.type.name === "paragraph" && node.firstChild.content.size === 0)
}

const totalSize = (nodes: readonly ProseMirrorNode[]) => nodes.reduce((size, node) => size + node.nodeSize, 0)

/**
 * Insert formatted voice blocks as native BlockNote blocks in one history
 * event. A trailing empty paragraph (the empty note's placeholder, or the
 * trailing block BlockNote keeps after content) is replaced; otherwise the
 * blocks are appended. The selection moves to the end of the last new block.
 * The new BlockNote IDs are returned so the voice record can find them later.
 *
 * When `options.operationId` is given, inserted top-level block `n` gets id
 * `${operationId}/${n}` (overriding `newId`), the transaction carries
 * `openNoteEditorOperation` meta, and retries return an empty transaction with
 * `duplicate: true`. Without a ledger plugin (`spec.noteOperationLedger`), a
 * retry after the user deleted or undid every inserted block inserts again.
 */
export function createVoiceBlocksTransaction(
  state: EditorState,
  blocks: readonly VoiceFormattedBlock[],
  newId: () => string = defaultBlockId,
  options?: NoteCommitOptions,
): VoiceBlocksTransaction | null {
  const { schema, doc } = state
  const group = doc.firstChild
  if (group?.type !== schema.nodes.blockGroup) throw new Error("Expected a block note document.")
  const operationId = normalizeOperationId(options)
  if (operationId) {
    const { duplicate, existingIds } = checkDuplicateOperation(state, operationId)
    if (duplicate) return { transaction: state.tr, insertedBlockIds: existingIds, duplicate: true }
  }
  const nodes = voiceNodes(schema, blocks, blockIdGenerator(operationId, newId))
  if (!nodes.length) return null
  const end = group.nodeSize - 1
  const from = isEmptyParagraph(group.lastChild) ? end - group.lastChild!.nodeSize : end
  const transaction = closeHistory(state.tr)
    .setMeta(VOICE_HISTORY_META_KEY, { kind: "insert" })
  if (operationId) transaction.setMeta(OPERATION_META_KEY, { operationId })
  transaction.replaceWith(from, end, nodes)
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(from + totalSize(nodes) - 1), -1))
  return { transaction, insertedBlockIds: nodes.map(node => String(node.attrs.id)) }
}

/** `createVoiceBlocksTransaction` under the name used by earlier drafts of the voice API. */
export const createStructuredVoiceBlocksTransaction = createVoiceBlocksTransaction

/**
 * Insert voice blocks near `anchor` (captured when Voice Mode opened/started):
 * - When `options.operationId` is given, checks for a duplicate before the stale-anchor check
 *   so a retry never fails because the anchor was deleted after the first commit landed.
 *   Without a ledger plugin (`spec.noteOperationLedger`), a retry after the user deleted or
 *   undid every inserted block inserts again.
 * - When `anchor` is a `VoiceInsertionAnchor`, resolves by stable `blockId` across concurrent edits
 *   and throws `VoiceAnchorStaleError` if that block was deleted (preserving the draft for re-anchoring).
 * - When `anchor` is a numeric position inside an empty paragraph block, replaces that block in place.
 * - When inside a non-empty block (or table), inserts immediately after the enclosing block at root level.
 * - When `anchor` is `null` or `undefined`, falls back to `createVoiceBlocksTransaction`.
 */
export function createVoiceInsertAtAnchorTransaction(
  state: EditorState,
  blocks: readonly VoiceFormattedBlock[],
  anchorPos?: number | null | VoiceInsertionAnchor,
  newId: () => string = defaultBlockId,
  options?: NoteCommitOptions,
): VoiceBlocksTransaction | null {
  const { schema, doc } = state
  const group = doc.firstChild
  if (group?.type !== schema.nodes.blockGroup) return createVoiceBlocksTransaction(state, blocks, newId, options)

  const operationId = normalizeOperationId(options)
  if (operationId) {
    const { duplicate, existingIds } = checkDuplicateOperation(state, operationId)
    if (duplicate) return { transaction: state.tr, insertedBlockIds: existingIds, duplicate: true }
  }

  const nodes = voiceNodes(schema, blocks, blockIdGenerator(operationId, newId))
  if (!nodes.length) return null

  let targetPos = -1
  let targetNode: ProseMirrorNode | null = null
  let anchorBlockId: string | undefined

  if (anchorPos && typeof anchorPos === "object") {
    const resolved = resolveVoiceInsertionAnchor(doc, anchorPos)
    if (resolved.status === "stale") {
      throw new VoiceAnchorStaleError(resolved.blockId)
    }
    if (resolved.status === "resolved") {
      targetPos = resolved.blockPos
      targetNode = resolved.node
      anchorBlockId = resolved.blockId
    }
  } else {
    if (anchorPos === null || anchorPos === undefined || anchorPos < 0 || anchorPos > doc.content.size) {
      return createVoiceBlocksTransaction(state, blocks, newId, options)
    }
    const $pos = doc.resolve(anchorPos)
    // Find the top-level or deepest enclosing blockContainer (table insertion lands outside table container).
    for (let d = $pos.depth; d >= 1; d--) {
      const n = $pos.node(d)
      if (n.type.name === "blockContainer") {
        if (targetNode === null || n.firstChild?.type.name === "table") {
          targetPos = $pos.before(d)
          targetNode = n
        }
        if (n.firstChild?.type.name === "table") break
      }
    }
  }

  if (!targetNode || targetPos < 0) {
    return createVoiceBlocksTransaction(state, blocks, newId, options)
  }

  let from: number
  let to: number
  if (isEmptyParagraph(targetNode)) {
    from = targetPos
    to = targetPos + targetNode.nodeSize
  } else {
    from = targetPos + targetNode.nodeSize
    to = from
  }
  const transaction = closeHistory(state.tr)
    .setMeta(VOICE_HISTORY_META_KEY, { kind: "insert", ...(anchorBlockId ? { anchorBlockId } : {}) })
  if (operationId) transaction.setMeta(OPERATION_META_KEY, { operationId })
  transaction.replaceWith(from, to, nodes)
  const endPos = Math.min(from + totalSize(nodes) - 1, transaction.doc.content.size)
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(endPos), -1))
  return { transaction, insertedBlockIds: nodes.map(node => String(node.attrs.id)) }
}

/**
 * Swap previously inserted voice blocks (by BlockNote ID) for `replacement` in
 * one history event: Revert to raw (a string becomes literal paragraphs) and
 * Restore formatted (voice blocks). Always reports `replaced`: the id and full
 * text of each removed block.
 *
 * When `options.expected` is supplied, each matched block is compared against
 * the inserted text after the same text cleaning as the insert:
 * - Edit detection rule: a block counts as edited when its plain text differs
 *   from the expected text, when it carries any inline or body marks (inserted
 *   voice blocks have no marks), or when it contains non-text inline atoms.
 *   Changes only to block type, checklist checked state, nested children, or
 *   added sibling blocks do not count as edits of that block's text.
 * - Edited blocks stay in place and are listed in `keptBlockIds`. Unedited
 *   blocks are removed. When any block is kept, the replacement is inserted
 *   immediately after the last kept block; when all blocks are kept, the
 *   transaction is a pure insert.
 * - Blocks the user nested under a removed voice block are kept and follow the
 *   replacement. Returns null when none of the IDs remain.
 * - When `options.operationId` is given, duplicate deliveries return an empty
 *   transaction with `duplicate: true`. Without a ledger plugin
 *   (`spec.noteOperationLedger`), a retry after deleting or undoing every
 *   inserted block applies again.
 */
export function createVoiceReplaceBlocksTransaction(
  state: EditorState,
  blockIds: readonly string[],
  replacement: readonly VoiceFormattedBlock[] | string,
  newId: () => string = defaultBlockId,
  options?: NoteCommitOptions & { expected?: readonly VoiceFormattedBlock[] | string },
): VoiceBlocksTransaction | null {
  const { schema, doc } = state
  const container = schema.nodes.blockContainer
  if (!container) return null
  const operationId = normalizeOperationId(options)
  if (operationId) {
    const { duplicate, existingIds } = checkDuplicateOperation(state, operationId)
    if (duplicate) {
      return { transaction: state.tr, insertedBlockIds: existingIds, duplicate: true, replaced: [], keptBlockIds: [] }
    }
  }
  const ids = new Set(blockIds ?? [])
  if (!ids.size) return null
  const expectedTexts = options?.expected !== undefined ? expectedVoiceTexts(schema, options.expected) : null
  const matches: { pos: number; node: ProseMirrorNode }[] = []
  doc.descendants((node, pos) => {
    if (node.type !== container) return true
    if (ids.has(String(node.attrs.id))) {
      matches.push({ pos, node })
      if (expectedTexts === null) return false
    }
    return true
  })
  if (!matches.length) return null
  const nodes = voiceNodes(schema, replacement, blockIdGenerator(operationId, newId))
  if (!nodes.length) return null

  const transaction = closeHistory(state.tr).setMeta(VOICE_HISTORY_META_KEY, { kind: "replace" })
  if (operationId) transaction.setMeta(OPERATION_META_KEY, { operationId })

  if (expectedTexts === null) {
    const replaced: { blockId: string; text: string }[] = []
    const nestedKept: ProseMirrorNode[] = []
    const keepChildren = (node: ProseMirrorNode) => {
      const nested = node.childCount > 1 ? node.child(1) : null
      nested?.forEach(child => {
        if (child.type === container && ids.has(String(child.attrs.id))) {
          replaced.push({ blockId: String(child.attrs.id), text: extractBlockContentInfo(child).text })
          keepChildren(child)
        } else {
          nestedKept.push(child)
        }
      })
    }
    for (const match of matches) {
      replaced.push({ blockId: String(match.node.attrs.id), text: extractBlockContentInfo(match.node).text })
      keepChildren(match.node)
    }
    const at = matches[0].pos
    transaction.insert(at, [...nodes, ...nestedKept])
    for (const match of [...matches].reverse()) {
      const from = transaction.mapping.map(match.pos)
      const to = transaction.mapping.map(match.pos + match.node.nodeSize)
      const $from = transaction.doc.resolve(from)
      // A nested group may not be empty: remove the group with its last block.
      if ($from.depth > 1 && $from.parent.childCount === 1) transaction.delete($from.before(), $from.after())
      else transaction.delete(from, to)
    }
    const end = at + totalSize(nodes)
    transaction.setSelection(TextSelection.near(transaction.doc.resolve(Math.min(end - 1, transaction.doc.content.size)), -1))
    return {
      transaction,
      insertedBlockIds: nodes.map(node => String(node.attrs.id)),
      replaced,
      keptBlockIds: [],
    }
  }

  const removedPos = new Set<number>()
  const textByPos = new Map<number, string>()

  if (blockIds.length === expectedTexts.length) {
    const expectedById = new Map<string, string>()
    for (let i = 0; i < blockIds.length; i++) {
      if (!expectedById.has(blockIds[i])) expectedById.set(blockIds[i], expectedTexts[i])
    }
    for (const match of matches) {
      const id = String(match.node.attrs.id)
      const info = extractBlockContentInfo(match.node)
      textByPos.set(match.pos, info.text)
      const expectedText = expectedById.get(id)
      const unedited = expectedText !== undefined && !info.hasMarks && !info.hasForeignInline && info.text === expectedText
      if (unedited) removedPos.add(match.pos)
    }
  } else {
    const byId = new Map<string, { pos: number; node: ProseMirrorNode }[]>()
    for (const match of matches) {
      const id = String(match.node.attrs.id)
      const bucket = byId.get(id)
      if (bucket) bucket.push(match)
      else byId.set(id, [match])
    }
    const ordered: { pos: number; node: ProseMirrorNode }[] = []
    const seenPos = new Set<number>()
    for (const id of blockIds) {
      const bucket = byId.get(id)
      if (!bucket) continue
      for (const match of bucket) {
        if (seenPos.has(match.pos)) continue
        seenPos.add(match.pos)
        ordered.push(match)
      }
    }
    let cursor = 0
    for (const match of ordered) {
      const info = extractBlockContentInfo(match.node)
      textByPos.set(match.pos, info.text)
      let matchedIndex = -1
      if (!info.hasMarks && !info.hasForeignInline) {
        for (let j = cursor; j < expectedTexts.length; j++) {
          if (info.text === expectedTexts[j]) {
            matchedIndex = j
            break
          }
        }
      }
      if (matchedIndex >= 0) {
        cursor = matchedIndex + 1
        removedPos.add(match.pos)
      }
    }
  }

  const toRemove: { pos: number; node: ProseMirrorNode; text: string }[] = []
  const keptMatches: { pos: number; node: ProseMirrorNode }[] = []
  for (const match of matches) {
    if (removedPos.has(match.pos)) toRemove.push({ ...match, text: textByPos.get(match.pos) ?? "" })
    else keptMatches.push(match)
  }

  const removeBottomUp = () => {
    for (const match of [...toRemove].reverse()) {
      const from = transaction.mapping.map(match.pos, 1)
      const current = transaction.doc.nodeAt(from)
      if (!current || current.type !== container) continue
      const lifted: ProseMirrorNode[] = []
      if (current.childCount > 1) {
        current.child(1).forEach(child => lifted.push(child))
      }
      if (lifted.length > 0) {
        transaction.replaceWith(from, from + current.nodeSize, lifted)
      } else {
        const $from = transaction.doc.resolve(from)
        // A nested group may not be empty: remove the group with its last block.
        if ($from.depth > 1 && $from.parent.childCount === 1) transaction.delete($from.before(), $from.after())
        else transaction.delete(from, from + current.nodeSize)
      }
    }
  }

  if (keptMatches.length > 0) {
    removeBottomUp()
    const lastKeptId = String(keptMatches[keptMatches.length - 1].node.attrs.id)
    let insertPos = -1
    transaction.doc.descendants((node, pos) => {
      if (node.type === container && String(node.attrs.id) === lastKeptId) {
        insertPos = pos + node.nodeSize
      }
      return true
    })
    if (insertPos < 0) insertPos = transaction.doc.firstChild!.nodeSize - 1
    transaction.insert(insertPos, nodes)
    const endPos = Math.min(insertPos + totalSize(nodes) - 1, transaction.doc.content.size)
    transaction.setSelection(TextSelection.near(transaction.doc.resolve(endPos), -1))
  } else {
    const insertPos = matches[0].pos
    transaction.insert(insertPos, nodes)
    const stepIndexAfterInsert = transaction.steps.length
    const nodesEndBeforeDeletes = insertPos + totalSize(nodes) - 1
    removeBottomUp()
    const mappedEnd = transaction.mapping.slice(stepIndexAfterInsert).map(nodesEndBeforeDeletes, -1)
    transaction.setSelection(TextSelection.near(transaction.doc.resolve(Math.min(mappedEnd, transaction.doc.content.size)), -1))
  }

  return {
    transaction,
    insertedBlockIds: nodes.map(node => String(node.attrs.id)),
    replaced: toRemove.map(match => ({ blockId: String(match.node.attrs.id), text: match.text })),
    keptBlockIds: keptMatches.map(match => String(match.node.attrs.id)),
  }
}
