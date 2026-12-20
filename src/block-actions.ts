/**
 * Pure helpers for the Block Actions menu and keyboard model (one-design/SPEC.md §2, §7).
 * Kept React- and DOM-free so every eligibility, targeting, cloning and undo-boundary rule
 * can be unit-tested directly against ProseMirror documents.
 */
import {
  BlockNoteSchema,
  defaultBlockSpecs,
  type BlockNoteEditor,
} from "@blocknote/core"
import { closeHistory } from "@tiptap/pm/history"
import { Fragment, type Node as ProseMirrorNode, type ResolvedPos } from "@tiptap/pm/model"
import { EditorState, NodeSelection, Selection, TextSelection, type Transaction } from "@tiptap/pm/state"
import {
  TableMap,
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  cellAround,
  deleteColumn,
  deleteRow,
  mergeCells,
  splitCell,
} from "@tiptap/pm/tables"
import { formatShortcut, isApplePlatform, NOTE_BLOCK_TYPES, type NoteBlockType } from "./editor-ui.ts"
import type { TextJustifyMode } from "./fast-justify.ts"
import type { FormatOpportunity } from "./format-detector.ts"

export type BlockLike = {
  id: string
  type: string
  props?: Record<string, unknown>
  children?: readonly BlockLike[]
}

export type BlockAlignmentChoice = "justify" | "left" | "center" | "right"

export type AlignmentMenuState = Record<BlockAlignmentChoice, boolean>

const TURN_INTO_COMPATIBLE_TYPES = new Set([
  "paragraph",
  "heading",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "quote",
  "toggleListItem",
  "codeBlock",
])

/** The 10 catalog entries rendered in the 5×2 Turn-into icon grid, in canonical catalog order. */
export const TURN_INTO_BLOCK_TYPES: readonly NoteBlockType[] = NOTE_BLOCK_TYPES.filter(entry => entry.turnInto)

export function defaultBlockId(): string {
  const random = globalThis.crypto
  if (random && typeof random.randomUUID === "function") return random.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/**
 * When the editor selection spans multiple blocks that include `anchorBlock`, all of them are
 * acted on together; otherwise the action applies to `anchorBlock` alone.
 */
export function resolveTargetBlocks<T extends BlockLike>(
  anchorBlock: T,
  selectionBlocks?: readonly T[] | null,
): T[] {
  if (selectionBlocks && selectionBlocks.length > 1 && selectionBlocks.some(block => block.id === anchorBlock.id)) {
    return [...selectionBlocks]
  }
  return [anchorBlock]
}

export function isTurnIntoMatch(entry: NoteBlockType, block: BlockLike): boolean {
  if (entry.block.type !== block.type) return false
  if (entry.block.type === "heading") {
    return block.props?.level === entry.block.props?.level && !block.props?.isToggleable
  }
  return true
}

export function canTurnIntoBlock(block: BlockLike): boolean {
  return TURN_INTO_COMPATIBLE_TYPES.has(block.type)
}

export function canTurnIntoBlocks(blocks: readonly BlockLike[]): boolean {
  return blocks.length > 0 && blocks.every(canTurnIntoBlock)
}

export function turnIntoUpdateFor(entry: NoteBlockType): { type: string; props?: Record<string, unknown> } {
  if (entry.block.type === "heading") {
    return {
      type: "heading",
      props: { ...(entry.block.props ?? {}), isToggleable: false },
    }
  }
  return {
    type: entry.block.type,
    ...(entry.block.props ? { props: { ...entry.block.props } } : {}),
  }
}

export function hasAlignmentProp(block: BlockLike): boolean {
  return Boolean(block.props && "textAlignment" in block.props)
}

export function anyBlockHasAlignment(blocks: readonly BlockLike[]): boolean {
  return blocks.some(hasAlignmentProp)
}

let cachedNoteBlockSchema: ReturnType<typeof BlockNoteSchema.create> | undefined

/**
 * Shared BlockNote schema extending aligned block specs with `textAlignOverride` (`default: false`)
 * so explicit "Left" alignment persists distinctly from inheriting the note default (`textJustify`)
 * across document serialization, HTML export, and ProseMirror Undo/Redo history.
 */
export function getNoteBlockSchema() {
  if (cachedNoteBlockSchema) return cachedNoteBlockSchema
  const blockSpecs: Record<string, any> = {} // eslint-disable-line @typescript-eslint/no-explicit-any
  for (const [key, spec] of Object.entries(defaultBlockSpecs)) {
    const raw = spec as any // eslint-disable-line @typescript-eslint/no-explicit-any
    if ("textAlignment" in (raw.config?.propSchema ?? {})) {
      blockSpecs[key] = {
        ...raw,
        config: {
          ...raw.config,
          propSchema: {
            ...raw.config.propSchema,
            textAlignOverride: { default: false as const },
          },
        },
      }
    } else {
      blockSpecs[key] = raw
    }
  }
  cachedNoteBlockSchema = BlockNoteSchema.create({ blockSpecs: blockSpecs as any }) // eslint-disable-line @typescript-eslint/no-explicit-any
  return cachedNoteBlockSchema
}

function isExplicitLeftAligned(block: BlockLike, doc?: ProseMirrorNode): boolean {
  if (block.props?.textAlignOverride === true) return true
  if (doc) {
    const found = findBlockInDoc(doc, block.id)
    if (found?.node.firstChild?.attrs?.textAlignOverride === true) return true
  }
  return false
}

/**
 * Alignment active flags for the Align submenu. "Justify (note default)" is pressed when the
 * block stores `textAlignment === "left"` without `textAlignOverride` while the note-level
 * justification mode is active. An explicit "Left" sets `textAlignOverride: true`.
 */
export function resolveAlignmentState(
  blocks: readonly BlockLike[],
  noteTextJustify: TextJustifyMode,
  doc?: ProseMirrorNode,
): AlignmentMenuState | null {
  const aligned = blocks.filter(hasAlignmentProp)
  if (!aligned.length) return null

  const effectiveOf = (block: BlockLike): BlockAlignmentChoice => {
    const align = String(block.props?.textAlignment ?? "left")
    if (align === "center") return "center"
    if (align === "right") return "right"
    if (align === "justify") return "justify"
    if (noteTextJustify === "left" || isExplicitLeftAligned(block, doc)) return "left"
    return "justify"
  }

  const first = effectiveOf(aligned[0])
  const uniform = aligned.every(block => effectiveOf(block) === first)
  if (!uniform) {
    return { justify: false, left: false, center: false, right: false }
  }
  return {
    justify: first === "justify",
    left: first === "left",
    center: first === "center",
    right: first === "right",
  }
}

/**
 * Updates `textAlignment` and `textAlignOverride` on every resolved target block in one atomic
 * `closeHistory` transaction so explicit "Left" vs "Justify (note default)" is undoable in one step.
 */
export function createBlockAlignmentTransaction(
  state: EditorState,
  targetBlockIds: readonly string[],
  choice: BlockAlignmentChoice,
  noteTextJustify: TextJustifyMode,
): Transaction | null {
  const uniqueIds = Array.from(new Set(targetBlockIds.filter(Boolean)))
  if (!uniqueIds.length) return null
  const located = uniqueIds.map(id => findBlockInDoc(state.doc, id))
  if (located.some(item => !item)) return null

  const nextAlignment = choice === "justify" ? "left" : choice
  const nextOverride = choice === "left" && noteTextJustify !== "left"
  const tr = closeHistory(state.tr)
  let changed = false

  for (const item of located as LocatedBlock[]) {
    const body = item.node.firstChild
    if (!body || !("textAlignment" in body.attrs)) continue
    const nextAttrs: Record<string, unknown> = {
      ...body.attrs,
      textAlignment: nextAlignment,
      ...("textAlignOverride" in body.attrs ? { textAlignOverride: nextOverride } : {}),
    }
    if (
      body.attrs.textAlignment !== nextAttrs.textAlignment
      || body.attrs.textAlignOverride !== nextAttrs.textAlignOverride
    ) {
      tr.setNodeMarkup(item.pos + 1, undefined, nextAttrs)
      changed = true
    }
  }
  return changed ? tr : null
}

/**
 * Shared Turn-into execution helper used by both the Selection bar and the Block actions menu.
 * Revalidates that all target IDs still exist in `state.doc` and remain compatible before editing.
 */
export function executeTurnIntoBlocks(
  editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  targetBlockIds: readonly string[],
  update: { type: string; props?: Record<string, unknown> },
): boolean {
  if (!editor.isEditable) return false
  const uniqueIds = Array.from(new Set(targetBlockIds.filter(Boolean)))
  if (!uniqueIds.length) return false

  const blocks = uniqueIds.map(id => {
    try { return editor.getBlock(id) } catch { return undefined }
  })
  if (blocks.some(b => !b)) return false
  const resolved = blocks as BlockLike[]
  if (!canTurnIntoBlocks(resolved)) return false

  let mutated = false
  editor.transact(tr => {
    closeHistory(tr)
    for (const block of resolved) {
      const current = editor.getBlock(block.id)
      if (!current || !canTurnIntoBlock(current)) continue
      editor.updateBlock(current, update as any) // eslint-disable-line @typescript-eslint/no-explicit-any
      mutated = true
    }
  })
  if (mutated) {
    try {
      const view = editor.prosemirrorView
      view.dispatch(closeHistory(view.state.tr))
    } catch {
      // Ignore if editor unmounted.
    }
  }
  return mutated
}

export function findBlockOpportunity(
  opportunities: readonly FormatOpportunity[],
  targetBlockIds: readonly string[],
): FormatOpportunity | null {
  if (!opportunities.length || !targetBlockIds.length) return null
  const targets = new Set(targetBlockIds)
  let best: FormatOpportunity | null = null
  for (const opportunity of opportunities) {
    if (!opportunity.blockIds.some(id => targets.has(id))) continue
    if (!best || opportunity.priority > best.priority) best = opportunity
  }
  return best
}

export function formatDeleteLabel(count: number): string {
  return count > 1 ? `Delete ${count} blocks` : "Delete"
}

export function formatTurnIntoTooltip(
  entry: NoteBlockType,
  apple = isApplePlatform(),
): { title: string; hint?: string; label: string } {
  const hint = entry.shortcut ? formatShortcut(entry.shortcut, apple) : entry.markdown
  return {
    title: entry.title,
    ...(hint ? { hint } : {}),
    label: hint ? `${entry.title} (${hint})` : entry.title,
  }
}

// ---------------------------------------------------------------------------------------------
// ProseMirror block lookups, cloning, nesting, moving and check toggling
// ---------------------------------------------------------------------------------------------

export type LocatedBlock = {
  id: string
  node: ProseMirrorNode
  pos: number
  $pos: ResolvedPos
}

function isBlockNode(node: ProseMirrorNode): boolean {
  return node.type.name === "blockContainer" || node.type.isInGroup("bnBlock")
}

export function findBlockInDoc(doc: ProseMirrorNode, blockId: string): LocatedBlock | null {
  if (!blockId) return null
  let found: LocatedBlock | null = null
  doc.descendants((node, pos) => {
    if (found) return false
    if (isBlockNode(node) && node.attrs.id === blockId) {
      found = { id: blockId, node, pos, $pos: doc.resolve(pos) }
      return false
    }
    return true
  })
  return found
}

function locateTargetsTopMost(doc: ProseMirrorNode, targetBlockIds: readonly string[]): LocatedBlock[] {
  const wanted = new Set(targetBlockIds)
  if (!wanted.size) return []
  const matches: LocatedBlock[] = []
  doc.descendants((node, pos) => {
    if (isBlockNode(node) && typeof node.attrs.id === "string" && wanted.has(node.attrs.id)) {
      matches.push({ id: node.attrs.id, node, pos, $pos: doc.resolve(pos) })
      // Stop descending so nested children of a selected parent are not duplicated/counted separately.
      return false
    }
    return true
  })
  return matches
}

/** Deep-clones a ProseMirror `blockContainer` (or `bnBlock`) node, assigning fresh IDs at every level. */
export function clonePmBlockWithFreshIds(
  node: ProseMirrorNode,
  newId: () => string = defaultBlockId,
): ProseMirrorNode {
  const cloneContent = (fragment: Fragment): Fragment => {
    const children: ProseMirrorNode[] = []
    fragment.forEach(child => {
      if (child.isText) {
        children.push(child)
      } else if (isBlockNode(child)) {
        children.push(clonePmBlockWithFreshIds(child, newId))
      } else {
        children.push(child.copy(cloneContent(child.content)))
      }
    })
    return Fragment.from(children)
  }
  const attrs = isBlockNode(node) ? { ...node.attrs, id: newId() } : node.attrs
  return node.type.create(attrs, cloneContent(node.content), node.marks)
}

/** Recursively clones a BlockNote `Block`/`PartialBlock` tree, replacing every block `id` with a fresh ID. */
export function clonePartialBlockWithFreshIds<
  T extends { id?: string; children?: readonly T[] },
>(block: T, newId: () => string = defaultBlockId): T {
  return {
    ...block,
    id: newId(),
    ...(Array.isArray(block.children)
      ? { children: block.children.map(child => clonePartialBlockWithFreshIds(child, newId)) }
      : {}),
  }
}

function selectionAtBlockEnd(doc: ProseMirrorNode, blockPos: number, blockNode: ProseMirrorNode): Selection {
  const body = blockNode.firstChild
  if (!body) return Selection.near(doc.resolve(blockPos + 1))
  if (body.type.spec.content === "") {
    return NodeSelection.create(doc, blockPos + 1)
  }
  if (body.isTextblock) {
    // blockContainer(1) + body(1) + body.content.size = end inside body.
    return TextSelection.create(doc, blockPos + 1 + body.nodeSize - 1)
  }
  // Tables or other compound bodies: place cursor at the end inside the body.
  return TextSelection.near(doc.resolve(blockPos + 1 + body.nodeSize - 1), -1)
}

/**
 * Duplicates the target block(s) immediately after the last target block in one atomic
 * `closeHistory` transaction, giving every duplicated block and nested child a fresh ID.
 */
export function createDuplicateBlocksTransaction(
  state: EditorState,
  targetBlockIds: readonly string[],
  newId: () => string = defaultBlockId,
): { transaction: Transaction; duplicatedIds: string[] } | null {
  const matches = locateTargetsTopMost(state.doc, targetBlockIds)
  if (!matches.length) return null

  const clones = matches.map(match => clonePmBlockWithFreshIds(match.node, newId))
  const lastMatch = matches[matches.length - 1]
  const insertPos = lastMatch.pos + lastMatch.node.nodeSize

  const tr = closeHistory(state.tr).insert(insertPos, clones)
  tr.doc.check()

  let lastClonePos = insertPos
  for (let i = 0; i < clones.length - 1; i++) {
    lastClonePos += clones[i].nodeSize
  }
  const lastClone = clones[clones.length - 1]
  tr.setSelection(selectionAtBlockEnd(tr.doc, lastClonePos, lastClone))

  return {
    transaction: tr,
    duplicatedIds: clones.map(clone => String(clone.attrs.id)),
  }
}

export function canNestBlocksInDoc(doc: ProseMirrorNode, targetBlockIds: readonly string[]): boolean {
  const matches = locateTargetsTopMost(doc, targetBlockIds)
  if (!matches.length) return false
  const first = matches[0]
  const last = matches[matches.length - 1]
  const $from = doc.resolve(first.pos + 1)
  const $to = doc.resolve(last.pos + last.node.nodeSize - 1)
  const range = $from.blockRange(
    $to,
    node => node.childCount > 0 && (node.type.name === "blockGroup" || node.type.name === "column"),
  )
  if (!range || range.startIndex === 0) return false
  const nodeBefore = range.parent.child(range.startIndex - 1)
  return nodeBefore.type.name === "blockContainer"
}

export function canUnnestBlocksInDoc(doc: ProseMirrorNode, targetBlockIds: readonly string[]): boolean {
  const matches = locateTargetsTopMost(doc, targetBlockIds)
  if (!matches.length) return false
  const first = matches[0]
  const last = matches[matches.length - 1]
  const $from = doc.resolve(first.pos + 1)
  const $to = doc.resolve(last.pos + last.node.nodeSize - 1)
  const range = $from.blockRange(
    $to,
    node => node.childCount > 0 && (node.type.name === "blockGroup" || node.type.name === "column"),
  )
  if (!range || range.depth < 1) return false
  return range.$from.node(range.depth - 1).type.name === "blockContainer"
}

function parentBlockOf(located: LocatedBlock): LocatedBlock | null {
  const { $pos } = located
  if ($pos.depth <= 1) return null
  for (let d = $pos.depth - 1; d >= 1; d--) {
    const ancestor = $pos.node(d)
    if (isBlockNode(ancestor) && typeof ancestor.attrs.id === "string") {
      return {
        id: ancestor.attrs.id,
        node: ancestor,
        pos: $pos.before(d),
        $pos: $pos.doc.resolve($pos.before(d)),
      }
    }
  }
  return null
}

function canPlaceAbove(doc: ProseMirrorNode, block: LocatedBlock): boolean {
  const prev = block.$pos.nodeBefore
  const parent = parentBlockOf(block)
  if (!prev) {
    if (!parent) return false
    const grandParent = parentBlockOf(parent)
    if (!grandParent || grandParent.node.type.name !== "columnList") return true
    return canPlaceAbove(doc, parent)
  }
  if (parent && parent.node.type.name === "columnList") {
    return canPlaceAbove(doc, isBlockNode(prev)
      ? { id: String(prev.attrs.id ?? ""), node: prev, pos: block.pos - prev.nodeSize, $pos: doc.resolve(block.pos - prev.nodeSize) }
      : parent)
  }
  return true
}

function canPlaceBelow(doc: ProseMirrorNode, block: LocatedBlock): boolean {
  const afterPos = block.pos + block.node.nodeSize
  const next = doc.resolve(afterPos).nodeAfter
  const parent = parentBlockOf(block)
  if (!next) {
    if (!parent) return false
    const grandParent = parentBlockOf(parent)
    if (!grandParent || grandParent.node.type.name !== "columnList") return true
    return canPlaceBelow(doc, parent)
  }
  if (parent && parent.node.type.name === "columnList") {
    return canPlaceBelow(doc, isBlockNode(next)
      ? { id: String(next.attrs.id ?? ""), node: next, pos: afterPos, $pos: doc.resolve(afterPos) }
      : parent)
  }
  return true
}

export function canMoveBlocksUpInDoc(doc: ProseMirrorNode, targetBlockIds: readonly string[]): boolean {
  const matches = locateTargetsTopMost(doc, targetBlockIds)
  if (!matches.length) return false
  return canPlaceAbove(doc, matches[0])
}

export function canMoveBlocksDownInDoc(doc: ProseMirrorNode, targetBlockIds: readonly string[]): boolean {
  const matches = locateTargetsTopMost(doc, targetBlockIds)
  if (!matches.length) return false
  return canPlaceBelow(doc, matches[matches.length - 1])
}

/**
 * Toggles `checked` on every `checkListItem` in `targetBlockIds` within a single transaction,
 * preserving the current selection. Returns null if none of the targets is a `checkListItem`.
 */
export function toggleCheckItemsTransaction(
  state: EditorState,
  targetBlockIds: readonly string[],
): Transaction | null {
  const targets = new Set(targetBlockIds)
  if (!targets.size) return null

  const tr = state.tr
  let changed = false
  state.doc.descendants((node, pos) => {
    if (node.type.name !== "blockContainer") return true
    const id = typeof node.attrs.id === "string" ? node.attrs.id : ""
    if (!targets.has(id)) return true
    const body = node.firstChild
    if (body?.type.name === "checkListItem") {
      tr.setNodeAttribute(pos + 1, "checked", !body.attrs.checked)
      changed = true
    }
    return false
  })
  return changed ? tr : null
}

/**
 * Picks a surviving block ID to receive the caret after deleting `targetBlockIds`.
 */
export function findDeletionFallbackBlockId(
  doc: ProseMirrorNode,
  targetBlockIds: readonly string[],
): string | null {
  const matches = locateTargetsTopMost(doc, targetBlockIds)
  if (!matches.length) return null
  const deleted = new Set(targetBlockIds)

  const last = matches[matches.length - 1]
  const nextSibling = doc.resolve(last.pos + last.node.nodeSize).nodeAfter
  if (nextSibling && isBlockNode(nextSibling) && typeof nextSibling.attrs.id === "string" && !deleted.has(nextSibling.attrs.id)) {
    return nextSibling.attrs.id
  }

  const first = matches[0]
  const prevSibling = first.$pos.nodeBefore
  if (prevSibling && isBlockNode(prevSibling) && typeof prevSibling.attrs.id === "string" && !deleted.has(prevSibling.attrs.id)) {
    return prevSibling.attrs.id
  }

  const parent = parentBlockOf(first)
  if (parent && !deleted.has(parent.id)) return parent.id

  let fallback: string | null = null
  doc.descendants(node => {
    if (fallback) return false
    if (isBlockNode(node)) {
      const id = typeof node.attrs.id === "string" ? node.attrs.id : ""
      if (deleted.has(id)) return false
      if (id) {
        fallback = id
        return false
      }
    }
    return true
  })
  return fallback
}

export type SafeDeleteBlocksResult = {
  transaction: Transaction
  deletedCount: number
  replacedDocument: boolean
  fallbackBlockId: string | null
}

/**
 * Validates every requested block ID against `state.doc`, removes the resolved blocks safely in
 * one `closeHistory` transaction (never wiping the document when IDs are stale or unknown), and
 * places the caret inside a surviving fallback block (or a fresh paragraph only if every top-level
 * block in the document was covered by `targetBlockIds`).
 */
export function createDeleteBlocksTransaction(
  state: EditorState,
  targetBlockIds: readonly string[],
  newId: () => string = defaultBlockId,
): SafeDeleteBlocksResult | null {
  const uniqueIds = Array.from(new Set(targetBlockIds.filter(Boolean)))
  if (!uniqueIds.length) return null

  const { doc, schema } = state
  // Abort safely if any requested target disappeared or changed identity before execution.
  for (const id of uniqueIds) {
    if (!findBlockInDoc(doc, id)) return null
  }

  const matches = locateTargetsTopMost(doc, uniqueIds)
  if (!matches.length) return null

  const rootGroup = doc.firstChild
  if (!rootGroup || rootGroup.type.name !== "blockGroup") return null

  const matchSet = new Set(matches.map(m => m.id))
  const topLevelIds: string[] = []
  rootGroup.forEach(child => {
    if (isBlockNode(child) && typeof child.attrs.id === "string") {
      topLevelIds.push(child.attrs.id)
    }
  })

  if (topLevelIds.length > 0 && topLevelIds.every(id => matchSet.has(id))) {
    const freshId = newId()
    const freshContainer = schema.nodes.blockContainer.createChecked(
      { id: freshId },
      schema.nodes.paragraph.createChecked(),
    )
    const tr = closeHistory(state.tr).replaceWith(1, 1 + rootGroup.content.size, freshContainer)
    tr.doc.check()
    tr.setSelection(TextSelection.create(tr.doc, 3))
    return {
      transaction: tr,
      deletedCount: matches.length,
      replacedDocument: true,
      fallbackBlockId: freshId,
    }
  }

  const fallbackBlockId = findDeletionFallbackBlockId(doc, matches.map(m => m.id))

  // Group matched children by their enclosing blockGroup so emptying a nested blockGroup deletes
  // the nested group itself (maintaining schema constraint `blockGroup -> blockContainer+`).
  const byGroupPos = new Map<number, { groupDepth: number; groupNode: ProseMirrorNode; items: LocatedBlock[] }>()
  for (const match of matches) {
    const groupDepth = match.$pos.depth
    const groupPos = groupDepth === 0 ? 0 : match.$pos.before(groupDepth)
    const groupNode = match.$pos.node(groupDepth)
    let bucket = byGroupPos.get(groupPos)
    if (!bucket) {
      bucket = { groupDepth, groupNode, items: [] }
      byGroupPos.set(groupPos, bucket)
    }
    bucket.items.push(match)
  }

  const ranges: { from: number; to: number }[] = []
  for (const [groupPos, { groupDepth, groupNode, items }] of byGroupPos) {
    if (groupDepth > 1 && groupNode.type.name === "blockGroup" && items.length === groupNode.childCount) {
      ranges.push({ from: groupPos, to: groupPos + groupNode.nodeSize })
    } else {
      for (const item of items) {
        ranges.push({ from: item.pos, to: item.pos + item.node.nodeSize })
      }
    }
  }
  ranges.sort((a, b) => b.from - a.from)

  const tr = closeHistory(state.tr)
  for (const range of ranges) {
    tr.delete(range.from, range.to)
  }
  tr.doc.check()

  let resolvedFallback = fallbackBlockId ? findBlockInDoc(tr.doc, fallbackBlockId) : null
  if (!resolvedFallback) {
    const firstSurviving = tr.doc.firstChild?.firstChild
    if (firstSurviving && isBlockNode(firstSurviving) && typeof firstSurviving.attrs.id === "string") {
      resolvedFallback = findBlockInDoc(tr.doc, firstSurviving.attrs.id)
    }
  }
  if (resolvedFallback) {
    tr.setSelection(selectionAtBlockEnd(tr.doc, resolvedFallback.pos, resolvedFallback.node))
  }

  return {
    transaction: tr,
    deletedCount: matches.length,
    replacedDocument: false,
    fallbackBlockId: resolvedFallback?.id ?? null,
  }
}

export type BlockMenuCapabilities = {
  exists: boolean
  canTurnInto: boolean
  canNest: boolean
  canUnnest: boolean
  canMoveUp: boolean
  canMoveDown: boolean
}

/** Single-pass eligibility summary for the Block actions menu. */
export function computeBlockMenuCapabilities(
  doc: ProseMirrorNode,
  targetBlockIds: readonly string[],
): BlockMenuCapabilities {
  const matches = locateTargetsTopMost(doc, targetBlockIds)
  if (!matches.length) {
    return {
      exists: false,
      canTurnInto: false,
      canNest: false,
      canUnnest: false,
      canMoveUp: false,
      canMoveDown: false,
    }
  }
  const canTurnInto = matches.every(m => Boolean(m.node.firstChild && TURN_INTO_COMPATIBLE_TYPES.has(m.node.firstChild.type.name)))
  const first = matches[0]
  const last = matches[matches.length - 1]
  const $from = doc.resolve(first.pos + 1)
  const $to = doc.resolve(last.pos + last.node.nodeSize - 1)
  const range = $from.blockRange(
    $to,
    node => node.childCount > 0 && (node.type.name === "blockGroup" || node.type.name === "column"),
  )
  const canNest = Boolean(range && range.startIndex > 0 && range.parent.child(range.startIndex - 1).type.name === "blockContainer")
  const canUnnest = Boolean(range && range.depth >= 1 && range.$from.node(range.depth - 1).type.name === "blockContainer")

  return {
    exists: true,
    canTurnInto,
    canNest,
    canUnnest,
    canMoveUp: canPlaceAbove(doc, first),
    canMoveDown: canPlaceBelow(doc, last),
  }
}

/**
 * Enforces editability before dispatching any mutation transaction through the editor view.
 * Prevents read-only mutation bypasses even when UI surfaces dispatch raw ProseMirror commands.
 */
export function dispatchEditableTransaction(
  editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  tr: Transaction | null | undefined,
): boolean {
  if (!editor.isEditable || !tr) return false
  editor.prosemirrorView.dispatch(tr)
  return true
}

function enclosingBlockId($pos: ResolvedPos): string | null {
  for (let d = $pos.depth; d >= 0; d--) {
    const node = $pos.node(d)
    if (node.type.name === "blockContainer" && typeof node.attrs?.id === "string" && node.attrs.id) {
      return node.attrs.id
    }
  }
  return null
}

export function columnLetters(colIndex: number): string {
  let n = colIndex + 1
  let out = ""
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out || "A"
}

export type TableMenuContext = {
  tableBlockId: string
  hasActiveCell: boolean
  activeCellPos: number | null
  rowIndex: number | null
  colIndex: number | null
  selectedRowCount: number | null
  selectedColCount: number | null
  rowCount: number
  colCount: number
  targetLabel: string
  canAddRowAbove: boolean
  canAddRowBelow: boolean
  canDeleteRow: boolean
  canAddColLeft: boolean
  canAddColRight: boolean
  canDeleteCol: boolean
  canMergeCells: boolean
  canSplitCell: boolean
}

export type TableMenuAction =
  | "add-row-above"
  | "add-row-below"
  | "delete-row"
  | "add-col-left"
  | "add-col-right"
  | "delete-col"
  | "merge-cells"
  | "split-cell"

function resolveTableBlockTarget(doc: ProseMirrorNode, tableBlockId: string): {
  blockPos: number
  blockNode: ProseMirrorNode
  tablePos: number
  tableNode: ProseMirrorNode
} | null {
  const located = findBlockInDoc(doc, tableBlockId)
  if (!located) return null
  const tableNode = located.node.firstChild
  if (!tableNode || tableNode.type.name !== "table") return null
  return {
    blockPos: located.pos,
    blockNode: located.node,
    tablePos: located.pos + 1,
    tableNode,
  }
}

/**
 * Resolves table row/column/cell actions scoped strictly to `tableBlockId` (or the enclosing
 * selected table when omitted). When the selection lies outside `tableBlockId` (e.g. another
 * table or a paragraph), only genuinely table-wide boundary adds are offered; destructive or
 * cell-specific actions remain disabled until a cell in that table is active.
 */
export function resolveTableTargetContext(state: EditorState, tableBlockId?: string): TableMenuContext | null {
  try {
    const $cell = cellAround(state.selection.$from)
    const activeTableId = $cell ? enclosingBlockId($cell) : null
    const resolvedId = tableBlockId ?? activeTableId
    if (!resolvedId) return null

    const target = resolveTableBlockTarget(state.doc, resolvedId)
    if (!target) return null
    const map = TableMap.get(target.tableNode)
    if (map.width <= 0 || map.height <= 0) return null

    if ($cell && activeTableId === resolvedId) {
      const tableStart = $cell.start(-1)
      const rect = map.findCell($cell.pos - tableStart)
      const sel = state.selection as Selection & { $anchorCell?: ResolvedPos; $headCell?: ResolvedPos }
      let top = rect.top
      let bottom = rect.bottom
      let left = rect.left
      let right = rect.right
      if (
        sel.$anchorCell
        && sel.$headCell
        && enclosingBlockId(sel.$anchorCell) === resolvedId
        && enclosingBlockId(sel.$headCell) === resolvedId
      ) {
        const a = map.findCell(sel.$anchorCell.pos - tableStart)
        const h = map.findCell(sel.$headCell.pos - tableStart)
        top = Math.min(a.top, h.top)
        bottom = Math.max(a.bottom, h.bottom)
        left = Math.min(a.left, h.left)
        right = Math.max(a.right, h.right)
      }
      const rowIndex = top
      const colIndex = left
      const selectedRowCount = Math.max(1, bottom - top)
      const selectedColCount = Math.max(1, right - left)
      const rowRange = selectedRowCount > 1 ? `Rows ${top + 1}–${bottom}` : `Row ${rowIndex + 1}`
      const colRange = selectedColCount > 1
        ? `Cols ${columnLetters(left)}–${columnLetters(right - 1)}`
        : `Col ${columnLetters(colIndex)}`
      return {
        tableBlockId: resolvedId,
        hasActiveCell: true,
        activeCellPos: $cell.pos,
        rowIndex,
        colIndex,
        selectedRowCount,
        selectedColCount,
        rowCount: map.height,
        colCount: map.width,
        targetLabel: `${rowRange} · ${colRange}`,
        canAddRowAbove: addRowBefore(state),
        canAddRowBelow: addRowAfter(state),
        canDeleteRow: map.height > selectedRowCount && deleteRow(state),
        canAddColLeft: addColumnBefore(state),
        canAddColRight: addColumnAfter(state),
        canDeleteCol: map.width > selectedColCount && deleteColumn(state),
        canMergeCells: mergeCells(state),
        canSplitCell: splitCell(state),
      }
    }

    return {
      tableBlockId: resolvedId,
      hasActiveCell: false,
      activeCellPos: null,
      rowIndex: null,
      colIndex: null,
      selectedRowCount: null,
      selectedColCount: null,
      rowCount: map.height,
      colCount: map.width,
      targetLabel: `Whole table (${map.height}×${map.width})`,
      canAddRowAbove: true,
      canAddRowBelow: true,
      canDeleteRow: false,
      canAddColLeft: true,
      canAddColRight: true,
      canDeleteCol: false,
      canMergeCells: false,
      canSplitCell: false,
    }
  } catch {
    return null
  }
}

/** Returns available row/column/cell actions for the enclosing table, or for `tableBlockId` when given. */
export function getTableMenuContext(state: EditorState, tableBlockId?: string): TableMenuContext | null {
  return resolveTableTargetContext(state, tableBlockId)
}

const TABLE_COMMAND_MAP: Record<TableMenuAction, (state: EditorState, dispatch?: (tr: Transaction) => void) => boolean> = {
  "add-row-above": addRowBefore,
  "add-row-below": addRowAfter,
  "delete-row": deleteRow,
  "add-col-left": addColumnBefore,
  "add-col-right": addColumnAfter,
  "delete-col": deleteColumn,
  "merge-cells": mergeCells,
  "split-cell": splitCell,
}

function isTableActionAllowed(ctx: TableMenuContext, action: TableMenuAction): boolean {
  switch (action) {
    case "add-row-above": return ctx.canAddRowAbove
    case "add-row-below": return ctx.canAddRowBelow
    case "delete-row": return ctx.canDeleteRow
    case "add-col-left": return ctx.canAddColLeft
    case "add-col-right": return ctx.canAddColRight
    case "delete-col": return ctx.canDeleteCol
    case "merge-cells": return ctx.canMergeCells
    case "split-cell": return ctx.canSplitCell
  }
}

export function executeTableMenuAction(
  editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  action: TableMenuAction,
  options?: { tableBlockId?: string; expectedCellPos?: number | null },
): boolean {
  if (!editor.isEditable) return false
  const state = editor.prosemirrorState
  const cmd = TABLE_COMMAND_MAP[action]
  const ctx = resolveTableTargetContext(state, options?.tableBlockId)
  if (!ctx || !isTableActionAllowed(ctx, action)) return false

  if (options?.tableBlockId && ctx.tableBlockId !== options.tableBlockId) return false

  if (ctx.hasActiveCell) {
    if (options?.expectedCellPos != null && ctx.activeCellPos !== options.expectedCellPos) return false
    const $cell = cellAround(state.selection.$from)
    if (!$cell || enclosingBlockId($cell) !== ctx.tableBlockId) return false
    return editor.exec((s, dispatch) => cmd(s, dispatch))
  }

  // Table-wide boundary addition when caret sits outside this table: run the table command in a
  // synthetic EditorState selecting the table's boundary cell, validate all step ranges stay inside
  // `ctx.tableBlockId`, and replay those steps atomically while mapping the real user selection.
  if (
    action !== "add-row-above"
    && action !== "add-row-below"
    && action !== "add-col-left"
    && action !== "add-col-right"
  ) {
    return false
  }
  const target = resolveTableBlockTarget(state.doc, ctx.tableBlockId)
  if (!target) return false
  const map = TableMap.get(target.tableNode)
  const targetRow = action === "add-row-below" ? map.height - 1 : 0
  const targetCol = action === "add-col-right" ? map.width - 1 : 0
  const cellRel = map.positionAt(targetRow, targetCol, target.tableNode)
  const tableContentStart = target.tablePos + 1
  const $boundaryPos = state.doc.resolve(Math.min(state.doc.content.size, tableContentStart + cellRel + 1))
  if (enclosingBlockId($boundaryPos) !== ctx.tableBlockId) return false

  const synthetic = EditorState.create({
    schema: state.schema,
    doc: state.doc,
    selection: TextSelection.near($boundaryPos),
  })
  let capturedTr: Transaction | null = null
  const ran = cmd(synthetic, tr => { capturedTr = tr })
  if (!ran || !capturedTr) return false
  const steps = (capturedTr as Transaction).steps
  if (!steps.length) return false

  const tableMin = target.tablePos
  let tableMax = target.tablePos + target.tableNode.nodeSize
  for (const step of steps) {
    const raw = step as unknown as { from?: number; to?: number }
    if (typeof raw.from === "number" && (raw.from < tableMin || raw.from > tableMax)) return false
    if (typeof raw.to === "number" && (raw.to < tableMin || raw.to > tableMax)) return false
    tableMax = step.getMap().map(tableMax)
  }

  return editor.exec((liveState, dispatch) => {
    if (!editor.isEditable || !dispatch) return false
    const liveTr = closeHistory(liveState.tr)
    for (const step of steps) {
      liveTr.step(step)
    }
    try {
      liveTr.setSelection(liveState.selection.map(liveTr.doc, liveTr.mapping))
    } catch {
      // Keep mapped selection fallback if needed.
    }
    dispatch(liveTr)
    return true
  })
}
