import { closeHistory } from "@tiptap/pm/history"
import type { Node as ProseMirrorNode, NodeType, Schema } from "@tiptap/pm/model"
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
import type { VoiceFormattedBlock } from "./voice.ts"

export type ScopedNoteFormatResult = {
  transaction: Transaction
  sourceBlockIds: string[]
  resultBlockIds: string[]
}

export type SelectionRange = { from: number; to: number }

export function createNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, input: unknown, newId = defaultBlockId) {
  if (!state.doc.eq(snapshot)) throw new Error("The note changed. Request a new format.")
  const plan = readNoteFormatPlan(input, readNoteFormatSources(noteFormatSources(snapshot)))
  const result = formatNoteDocument(snapshot, plan, newId)
  result.check()
  if (result.eq(snapshot)) return null
  const transaction = closeHistory(state.tr).replaceWith(0, snapshot.content.size, result.content)
  const anchor = Math.min(state.selection.from, transaction.doc.content.size)
  return transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor)))
}

function findTopLevelBlockEnd(doc: ProseMirrorNode, blockId: string): number | null {
  const group = doc.firstChild
  if (!group) return null
  let foundEnd: number | null = null
  group.forEach((child, offset) => {
    if (child.type.name === "blockContainer" && String(child.attrs.id) === blockId) {
      foundEnd = 1 + offset + child.nodeSize - 1
    }
  })
  return foundEnd
}

/**
 * Format ONLY the targeted top-level `blockIds` in one atomic `closeHistory`
 * transaction, leaving every untouched sibling block (including images, tables,
 * codeBlocks, comments, and unrelated paragraphs) untouched in ProseMirror.
 */
export function createScopedNoteFormatTransaction(
  state: EditorState,
  snapshot: ProseMirrorNode,
  blockIds: readonly string[],
  input: unknown,
  newId: () => string = defaultBlockId,
): ScopedNoteFormatResult | null {
  if (!state.doc.eq(snapshot)) throw new Error("The note changed. Request a new format.")
  const group = snapshot.firstChild
  if (group?.type !== snapshot.type.schema.nodes.blockGroup) {
    throw new Error("Expected a block note document.")
  }
  const sources = readNoteFormatSources(noteFormatSources(snapshot, { blockIds }))
  const plan = readNoteFormatPlan(input, sources)
  const changes = new Map(plan.blocks.map(block => [block.id, block.segments]))

  type ReplacementRun = {
    from: number
    to: number
    originalNodes: ProseMirrorNode[]
    replacementNodes: ProseMirrorNode[]
  }

  const runs: ReplacementRun[] = []
  const sourceBlockIds: string[] = []
  const resultBlockIds: string[] = []
  let activeRun: ReplacementRun | null = null

  group.forEach((child, offset) => {
    const pos = 1 + offset
    const end = pos + child.nodeSize
    const id = child.type.name === "blockContainer" && typeof child.attrs.id === "string" ? child.attrs.id : ""
    const segments = id ? changes.get(id) : undefined
    if (!segments) {
      activeRun = null
      return
    }
    const formatted = formatNoteBlockSegments(snapshot.type.schema, child, segments, newId)
    sourceBlockIds.push(id)
    for (const node of formatted) resultBlockIds.push(String(node.attrs.id))
    if (activeRun && activeRun.to === pos) {
      activeRun.to = end
      activeRun.originalNodes.push(child)
      activeRun.replacementNodes.push(...formatted)
    } else {
      activeRun = {
        from: pos,
        to: end,
        originalNodes: [child],
        replacementNodes: formatted,
      }
      runs.push(activeRun)
    }
  })

  if (!runs.length) return null

  const changedRuns = runs.filter(run =>
    run.originalNodes.length !== run.replacementNodes.length ||
    run.replacementNodes.some((node, index) => !node.eq(run.originalNodes[index])),
  )
  if (!changedRuns.length) return null

  const transaction = closeHistory(state.tr)
  for (const run of [...changedRuns].reverse()) {
    transaction.replaceWith(run.from, run.to, run.replacementNodes)
  }
  transaction.doc.check()
  if (transaction.doc.eq(snapshot)) return null

  const lastId = resultBlockIds[resultBlockIds.length - 1]
  const lastEnd = lastId ? findTopLevelBlockEnd(transaction.doc, lastId) : null
  const anchor = Math.min(lastEnd ?? state.selection.from, transaction.doc.content.size)
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor), -1))

  return { transaction, sourceBlockIds, resultBlockIds }
}

/**
 * Format an active ProseMirror selection — supporting multi-block, whole-block,
 * and partial intra-block selections — in one atomic `closeHistory` Undo step.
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

  if (!state.doc.eq(snapshot)) throw new Error("The note changed. Request a new format.")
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
    const segmentsById = new Map(plan.blocks.map(block => [block.id, block.segments]))
    const edits: {
      from: number
      to: number
      original: ProseMirrorNode
      replacement: ProseMirrorNode[]
      lastFormattedId: string
    }[] = []
    snapshot.descendants((node, pos) => {
      if (node.type.name !== "blockContainer") return true
      const id = typeof node.attrs.id === "string" ? node.attrs.id : ""
      const segments = id ? segmentsById.get(id) : undefined
      if (!segments) return true
      const pBounds = selection.partialBlocks![id]
      if (pBounds) {
        const body = node.firstChild!
        if (
          segments.length === 1
          && !segments[0].headingBefore
          && segments[0].kind === body.type.name
          && (segments[0].kind !== "heading" || segments[0].level === body.attrs.level)
        ) {
          return false
        }
        const { nodes, lastFormattedIndex } = formatNoteBlockPartialSelection(
          snapshot.type.schema,
          node,
          pBounds.relStart,
          pBounds.relEnd,
          segments,
          newId,
        )
        const lastFormattedNode = nodes[lastFormattedIndex] ?? nodes[nodes.length - 1]
        edits.push({
          from: pos,
          to: pos + node.nodeSize,
          original: node,
          replacement: nodes,
          lastFormattedId: String(lastFormattedNode?.attrs.id ?? id),
        })
      } else {
        const nodes = formatNoteBlockSegments(snapshot.type.schema, node, segments, newId)
        edits.push({
          from: pos,
          to: pos + node.nodeSize,
          original: node,
          replacement: nodes,
          lastFormattedId: String(nodes[nodes.length - 1]?.attrs.id ?? id),
        })
      }
      return false
    })
    const changed = edits.filter(e =>
      e.replacement.length !== 1 || !e.replacement[0].eq(e.original),
    )
    if (!changed.length) return null

    const transaction = closeHistory(state.tr)
    for (const edit of [...changed].sort((a, b) => b.from - a.from)) {
      transaction.replaceWith(edit.from, edit.to, edit.replacement)
    }
    transaction.doc.check()
    if (transaction.doc.eq(snapshot)) return null

    const resultBlockIds = edits.flatMap(e => e.replacement.map(n => String(n.attrs.id)))
    const lastId = edits[edits.length - 1]?.lastFormattedId
    const lastEnd = lastId ? findTopLevelBlockEnd(transaction.doc, lastId) : null
    const anchor = Math.min(lastEnd ?? state.selection.from, transaction.doc.content.size)
    transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor), -1))
    return {
      transaction,
      sourceBlockIds: selection.sources.map(s => s.id),
      resultBlockIds,
    }
  }

  const plan = readNoteFormatPlan(input, readNoteFormatSources(selection.sources))
  const group = snapshot.firstChild
  if (group?.type !== snapshot.type.schema.nodes.blockGroup) {
    throw new Error("Expected a block note document.")
  }

  let blockPos = -1
  let blockNode: ProseMirrorNode | null = null
  group.forEach((child, offset) => {
    if (child.type.name === "blockContainer" && String(child.attrs.id) === selection.blockId) {
      blockPos = 1 + offset
      blockNode = child
    }
  })
  if (!blockNode || blockPos < 0) return null

  const targetBlock: ProseMirrorNode = blockNode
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
    snapshot.type.schema,
    targetBlock,
    selection.relStart!,
    selection.relEnd!,
    segments,
    newId,
  )
  if (nodes.length === 1 && nodes[0].eq(targetBlock)) return null

  const transaction = closeHistory(state.tr).replaceWith(blockPos, blockPos + targetBlock.nodeSize, nodes)
  transaction.doc.check()
  if (transaction.doc.eq(snapshot)) return null

  const endOfLastFormatted = blockPos + totalSize(nodes.slice(0, lastFormattedIndex + 1)) - 1
  const anchor = Math.min(endOfLastFormatted, transaction.doc.content.size)
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor), -1))

  return {
    transaction,
    sourceBlockIds: [selection.blockId!],
    resultBlockIds: nodes.map(node => String(node.attrs.id)),
  }
}

/** Append a confirmed transcript as literal paragraphs in one history event. */
export function createNoteTranscriptTransaction(state: EditorState, text: string, newId = () => crypto.randomUUID()) {
  const transcript = text.trim()
  if (!transcript) return null
  const { schema, doc } = state
  const group = doc.firstChild
  if (group?.type !== schema.nodes.blockGroup) throw new Error("Expected a block note document.")
  const blocks = transcript.split(/\r?\n/u).map(line =>
    schema.nodes.blockContainer.createChecked({ id: newId() },
      schema.nodes.paragraph.createChecked(null, line ? schema.text(line) : undefined)))
  const transaction = closeHistory(state.tr).insert(group.nodeSize - 1, blocks)
  return transaction.setSelection(TextSelection.near(transaction.doc.resolve(group.nodeSize + blocks.reduce((size, block) => size + block.nodeSize, 0) - 1), -1))
}

// --- Voice blocks -------------------------------------------------------------

export type VoiceBlocksTransaction = { transaction: Transaction; insertedBlockIds: string[] }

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
 */
export function createVoiceBlocksTransaction(state: EditorState, blocks: readonly VoiceFormattedBlock[], newId: () => string = defaultBlockId): VoiceBlocksTransaction | null {
  const { schema, doc } = state
  const group = doc.firstChild
  if (group?.type !== schema.nodes.blockGroup) throw new Error("Expected a block note document.")
  const nodes = voiceNodes(schema, blocks, newId)
  if (!nodes.length) return null
  const end = group.nodeSize - 1
  const from = isEmptyParagraph(group.lastChild) ? end - group.lastChild!.nodeSize : end
  const transaction = closeHistory(state.tr).replaceWith(from, end, nodes)
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(from + totalSize(nodes) - 1), -1))
  return { transaction, insertedBlockIds: nodes.map(node => String(node.attrs.id)) }
}

/** `createVoiceBlocksTransaction` under the name used by earlier drafts of the voice API. */
export const createStructuredVoiceBlocksTransaction = createVoiceBlocksTransaction

/**
 * Insert voice blocks near `anchorPos` (captured when Voice Mode opened/started):
 * - When `anchorPos` sits inside an empty paragraph block, replaces that block in place.
 * - When `anchorPos` sits inside a non-empty block (or inside a table), inserts immediately after
 *   the enclosing block at root level.
 * - When no valid `anchorPos` is present, falls back to `createVoiceBlocksTransaction`.
 */
export function createVoiceInsertAtAnchorTransaction(
  state: EditorState,
  blocks: readonly VoiceFormattedBlock[],
  anchorPos?: number | null,
  newId: () => string = defaultBlockId,
): VoiceBlocksTransaction | null {
  if (anchorPos === null || anchorPos === undefined || anchorPos < 0 || anchorPos > state.doc.content.size) {
    return createVoiceBlocksTransaction(state, blocks, newId)
  }
  const { schema, doc } = state
  const group = doc.firstChild
  if (group?.type !== schema.nodes.blockGroup) return createVoiceBlocksTransaction(state, blocks, newId)

  const nodes = voiceNodes(schema, blocks, newId)
  if (!nodes.length) return null

  const $pos = doc.resolve(anchorPos)
  // Find the top-level or deepest enclosing blockContainer (table insertion lands outside table container).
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
  if (!targetNode || targetPos < 0) {
    return createVoiceBlocksTransaction(state, blocks, newId)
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
  const transaction = closeHistory(state.tr).replaceWith(from, to, nodes)
  const endPos = Math.min(from + totalSize(nodes) - 1, transaction.doc.content.size)
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(endPos), -1))
  return { transaction, insertedBlockIds: nodes.map(node => String(node.attrs.id)) }
}

/**
 * Swap previously inserted voice blocks (by BlockNote ID) for `replacement` in
 * one history event: Revert to raw (a string becomes literal paragraphs) and
 * Restore formatted (voice blocks). The replacement lands where the first
 * surviving block is. Blocks the user nested under a voice block are kept and
 * follow the replacement. Returns null when none of the IDs remain.
 */
export function createVoiceReplaceBlocksTransaction(
  state: EditorState,
  blockIds: readonly string[],
  replacement: readonly VoiceFormattedBlock[] | string,
  newId: () => string = defaultBlockId,
): VoiceBlocksTransaction | null {
  const { schema, doc } = state
  const container = schema.nodes.blockContainer
  const ids = new Set(blockIds ?? [])
  if (!container || !ids.size) return null
  const matches: { pos: number; node: ProseMirrorNode }[] = []
  doc.descendants((node, pos) => {
    if (node.type !== container) return true
    if (ids.has(String(node.attrs.id))) {
      matches.push({ pos, node })
      return false
    }
    return true
  })
  if (!matches.length) return null
  const nodes = voiceNodes(schema, replacement, newId)
  if (!nodes.length) return null
  const kept: ProseMirrorNode[] = []
  const keepChildren = (node: ProseMirrorNode) => {
    const nested = node.childCount > 1 ? node.child(1) : null
    nested?.forEach(child => {
      if (child.type === container && ids.has(String(child.attrs.id))) keepChildren(child)
      else kept.push(child)
    })
  }
  matches.forEach(match => keepChildren(match.node))
  const transaction = closeHistory(state.tr)
  const at = matches[0].pos
  transaction.insert(at, [...nodes, ...kept])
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
  return { transaction, insertedBlockIds: nodes.map(node => String(node.attrs.id)) }
}
