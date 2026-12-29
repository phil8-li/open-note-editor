import { nodeToBlock } from "@blocknote/core"
import { closeHistory } from "@tiptap/pm/history"
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model"
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state"
import {
  formatNoteBlockPartialSelection, formatNoteBlockSegments, noteFormatSources, noteSelectionFormatSources, readNoteFormatPlan,
  readNoteFormatSources, type NoteSelectionFormatSources,
} from "./auto-format.ts"
import { defaultBlockId, locateBlocks } from "./block-actions.ts"
import { decodeNoteBlock } from "./engine/document.ts"
import {
  applyApprovedNoteProposal, createNoteProposal, extendNoteProposal, finishNoteProposal, type NoteHunkOutcome,
} from "./engine/proposals.ts"
import {
  createNoteFormatTransaction, createScopedNoteFormatTransaction, createSelectionNoteFormatTransaction, type SelectionRange,
} from "./transactions.ts"

/** The whole note, some blocks, or a selection. */
export type NoteFormatTarget = { blockIds?: readonly string[]; range?: SelectionRange }

export type ApprovedNoteFormat = {
  transaction: Transaction
  sourceBlockIds: string[]
  resultBlockIds: string[]
  /** The planned blocks that are not in the transaction: `changed`, `duplicate` or `deleted`. */
  left: NoteHunkOutcome[]
}

function blockIdsIn(node: ProseMirrorNode, ids = new Set<string>()): Set<string> {
  if (node.attrs.id) ids.add(node.attrs.id)
  node.descendants(child => { if (child.attrs.id) ids.add(child.attrs.id); return !child.isTextblock })
  return ids
}

/** The note with only the top-level blocks that have an id for which `keep` is true. */
function onlyBlocks(doc: ProseMirrorNode, keep: (id: string) => boolean): ProseMirrorNode {
  const group = doc.firstChild!
  return doc.copy(Fragment.from(group.copy(Fragment.from(group.children.filter(block => [...blockIdsIn(block)].some(keep))))))
}

/**
 * A format plan for the note `read` as one transaction on the note of now, or null when it changes nothing.
 * When the note changed meanwhile, the engine decides for each block if the plan still counts. A moved block is
 * formatted in its new place. Throws when the plan is invalid or when no block is left for it.
 */
export function createApprovedNoteFormat(
  state: EditorState,
  read: ProseMirrorNode,
  input: unknown,
  { blockIds, range }: NoteFormatTarget = {},
): ApprovedNoteFormat | null {
  if (state.doc.eq(read)) {
    const direct = range ? createSelectionNoteFormatTransaction(state, read, range, input)
      : blockIds ? createScopedNoteFormatTransaction(state, read, blockIds, input)
        : { transaction: createNoteFormatTransaction(state, read, input), sourceBlockIds: [], resultBlockIds: [] }
    return direct?.transaction ? { ...direct, transaction: direct.transaction, left: [] } : null
  }

  const target: NoteSelectionFormatSources = range
    ? noteSelectionFormatSources(read, range.from, range.to)
    : { sources: noteFormatSources(read, blockIds && { blockIds }), isPartialBlock: false }
  if (!target.sources.length) return null
  // The plan is checked as a whole. Without the blocks that changed, a level 3 heading could miss its level 2.
  const plan = readNoteFormatPlan(input, readNoteFormatSources(target.sources))
  const readNodes = new Map(locateBlocks(read, plan.blocks.map(block => block.id)).map(({ id, node }) => [id, node]))
  const edits = plan.blocks.flatMap(({ id, segments }) => {
    const node = readNodes.get(id)!, body = node.firstChild!, [first] = segments
    const part = target.isPartialBlock ? { relStart: target.relStart!, relEnd: target.relEnd! } : target.partialBlocks?.[id]
    if (!part) {
      const nodes = formatNoteBlockSegments(state.schema, node, segments, defaultBlockId)
      return nodes.length === 1 && nodes[0].eq(node) ? [] : [{ id, node, nodes, last: nodes.length - 1 }]
    }
    // A selected part that keeps its type needs no blocks of its own.
    if (segments.length === 1 && !first.headingBefore && first.kind === body.type.name && (first.level ?? body.attrs.level) === body.attrs.level) return []
    const { nodes, lastFormattedIndex } = formatNoteBlockPartialSelection(state.schema, node, part.relStart, part.relEnd, segments, defaultBlockId)
    return [{ id, node, nodes, last: lastFormattedIndex }]
  })
  if (!edits.length) return null

  // One hunk for each block. The engine decides, but the nodes below come from the note itself: block JSON has no comment marks.
  // It reads only the planned blocks, their other copies, and blocks that are new. A hunk costs one walk through the note.
  const planned = new Set(edits.flatMap(edit => [...blockIdsIn(edit.node)])), known = blockIdsIn(read)
  const before = onlyBlocks(read, id => planned.has(id)), after = onlyBlocks(state.doc, id => planned.has(id) || !known.has(id))
  const proposal = extendNoteProposal(createNoteProposal({ id: defaultBlockId(), author: { kind: "agent", id: "format" } }), before, edits.map(edit => ({
    type: "replace" as const,
    id: edit.id,
    blocks: edit.nodes.map(node => decodeNoteBlock(nodeToBlock(node, read as any))), // eslint-disable-line @typescript-eslint/no-explicit-any
  })))
  const { outcomes } = applyApprovedNoteProposal(EditorState.create({ doc: after }), before, finishNoteProposal(proposal))
  const now = new Map(locateBlocks(state.doc, edits.map(edit => edit.id)).map(found => [found.id, found]))
  const left: NoteHunkOutcome[] = []
  const ready = edits.flatMap((edit, index) => {
    const outcome = outcomes[index], found = now.get(edit.id)
    if (outcome.outcome === "applied" || outcome.outcome === "moved") {
      if (found?.node.eq(edit.node)) return [{ ...edit, from: found.pos, to: found.pos + found.node.nodeSize }]
      // Only a mark of the whole block differs.
      outcome.outcome = "changed"
    }
    left.push(outcome)
    return []
  })
  const caret = ready.at(-1)
  if (!caret) throw new Error("The note changed. Request a new format.")

  // Neighbours go into one step: each step copies the list of all blocks.
  const runs: { from: number; to: number; nodes: ProseMirrorNode[] }[] = []
  for (const { from, to, nodes } of ready.toSorted((a, b) => a.from - b.from)) {
    for (const node of nodes) node.check()
    const run = runs.at(-1)
    if (run?.to !== from) runs.push({ from, to, nodes: [...nodes] })
    else { run.to = to; run.nodes.push(...nodes) }
  }
  const transaction = closeHistory(state.tr)
  for (const { from, to, nodes } of runs.reverse()) transaction.replaceWith(from, to, nodes)
  const size = (nodes: readonly ProseMirrorNode[]) => nodes.reduce((sum, node) => sum + node.nodeSize, 0)
  const end = ready.reduce((pos, { from, to, nodes }) => from < caret.from ? pos + size(nodes) - (to - from) : pos, caret.from) + size(caret.nodes.slice(0, caret.last + 1)) - 1
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(end), -1))
  return {
    transaction,
    sourceBlockIds: ready.map(edit => edit.id),
    resultBlockIds: ready.flatMap(edit => edit.nodes.map(node => String(node.attrs.id))),
    left,
  }
}

/** What to tell the person about the blocks that a format left out. */
export function leftBlocksMessage(left: readonly NoteHunkOutcome[]): string {
  const count = (outcome: NoteHunkOutcome["outcome"], one: string, many: string) => {
    const n = left.filter(item => item.outcome === outcome).length
    return n ? ` ${n} ${n === 1 ? one : many}` : ""
  }
  return "Note formatted."
    + count("changed", "block changed while formatting and was left as it is.", "blocks changed while formatting and were left as they are.")
    + count("duplicate", "block has a copy and was left as it is.", "blocks have a copy and were left as they are.")
    + count("deleted", "block was deleted before the format.", "blocks were deleted before the format.")
}
