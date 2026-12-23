import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import type { Transaction } from "@tiptap/pm/state"
import { locateBlocks } from "../block-actions.ts"

export type NoteAnchor = {
  blockId: string
  offset: number
  side: -1 | 1
  valid: boolean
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
    const node = $pos.node(d)
    if (node.type.name === "blockContainer") {
      if (targetNode === null || node.firstChild?.type.name === "table") {
        targetPos = $pos.before(d)
        targetNode = node
      }
      if (node.firstChild?.type.name === "table") break
    }
  }
  if (!targetNode || targetPos < 0) return null
  const blockId = typeof targetNode.attrs?.id === "string" ? targetNode.attrs.id : ""
  if (!blockId) return null
  return { blockPos: targetPos, node: targetNode, blockId }
}

export function createNoteAnchor(doc: ProseMirrorNode, pos: number, side: -1 | 1 = 1): NoteAnchor | null {
  const found = findEnclosingBlockContainer(doc, pos)
  if (!found) return null
  const body = found.node.firstChild
  const maxOffset = body ? body.content.size : 0
  const offset = Math.max(0, Math.min(maxOffset, pos - (found.blockPos + 2)))
  return {
    blockId: found.blockId,
    offset,
    side: side === -1 ? -1 : 1,
    valid: true,
  }
}

/**
 * Maps a `NoteAnchor` through any ProseMirror transaction:
 * - tracks the block by ID across remote insertions/deletions/moves
 * - adjusts `offset` for edits inside the same block according to `side` (-1 left, 1 right)
 * - latches `valid: false` permanently once the anchored block is removed.
 */
export function mapNoteAnchor(anchor: NoteAnchor, transaction: Transaction): NoteAnchor {
  if (!anchor.valid) return anchor
  if (!transaction.docChanged) return anchor

  const afterMatches = locateBlocks(transaction.doc, [anchor.blockId])
  if (!afterMatches.length) {
    return { ...anchor, valid: false }
  }
  const after = afterMatches[0]
  const afterBodySize = after.node.firstChild ? after.node.firstChild.content.size : 0

  const beforeMatches = locateBlocks(transaction.before, [anchor.blockId])
  if (!beforeMatches.length) {
    return {
      blockId: anchor.blockId,
      offset: Math.max(0, Math.min(afterBodySize, anchor.offset)),
      side: anchor.side,
      valid: true,
    }
  }

  const before = beforeMatches[0]
  const beforeBodySize = before.node.firstChild ? before.node.firstChild.content.size : 0
  const clampedBeforeOffset = Math.max(0, Math.min(beforeBodySize, anchor.offset))
  const oldAbsPos = before.pos + 2 + clampedBeforeOffset

  // Check if the block moved (its container position no longer maps cleanly to `after.pos`).
  const mappedContainer = transaction.mapping.mapResult(before.pos + 1, 1)
  if (mappedContainer.deleted) {
    // Either the block was replaced in place or deleted+re-inserted; if it was replaced in place
    // with the same ID, clamp offset safely inside the surviving body.
    return {
      blockId: anchor.blockId,
      offset: Math.max(0, Math.min(afterBodySize, anchor.offset)),
      side: anchor.side,
      valid: true,
    }
  }

  const mappedAbs = transaction.mapping.map(oldAbsPos, anchor.side)
  const newBodyStart = after.pos + 2
  const nextOffset = Math.max(0, Math.min(afterBodySize, mappedAbs - newBodyStart))

  return {
    blockId: anchor.blockId,
    offset: nextOffset,
    side: anchor.side,
    valid: true,
  }
}

export function resolveNoteAnchor(doc: ProseMirrorNode, anchor: NoteAnchor): number | null {
  if (!anchor.valid) return null
  const matches = locateBlocks(doc, [anchor.blockId])
  if (!matches.length) return null
  const found = matches[0]
  const body = found.node.firstChild
  if (!body || body.type.spec.content === "") {
    return found.pos + 1
  }
  const offset = Math.max(0, Math.min(body.content.size, anchor.offset))
  return found.pos + 2 + offset
}
