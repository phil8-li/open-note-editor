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
 * - follows the mapping of the whole transaction: through a rebase that undoes and repeats unsent text, and into the
 *   other block when someone divides the line or joins it to another one
 * - when the position itself was deleted, looks for the block by its ID, one step after the other
 * - adjusts `offset` for edits inside the same block according to `side` (-1 left, 1 right)
 * - latches `valid: false` permanently once the anchored block is removed.
 */
export function mapNoteAnchor(anchor: NoteAnchor, transaction: Transaction): NoteAnchor {
  if (!anchor.valid) return anchor
  if (!transaction.docChanged) return anchor

  const [start] = locateBlocks(transaction.before, [anchor.blockId])
  if (start) {
    const size = start.node.firstChild?.content.size ?? 0
    const place = transaction.mapping.mapResult(start.pos + 2 + Math.max(0, Math.min(size, anchor.offset)), anchor.side)
    const moved = place.deletedAcross ? null : createNoteAnchor(transaction.doc, place.pos, anchor.side)
    if (moved) return moved
  }

  const afterMatches = locateBlocks(transaction.doc, [anchor.blockId])
  if (!afterMatches.length) {
    return { ...anchor, valid: false }
  }
  const finalBodySize = afterMatches[0].node.firstChild ? afterMatches[0].node.firstChild.content.size : 0

  const beforeMatches = locateBlocks(transaction.before, [anchor.blockId])
  if (!beforeMatches.length) {
    return {
      blockId: anchor.blockId,
      offset: Math.max(0, Math.min(finalBodySize, anchor.offset)),
      side: anchor.side,
      valid: true,
    }
  }

  let blockPos = beforeMatches[0].pos
  let bodySize = beforeMatches[0].node.firstChild ? beforeMatches[0].node.firstChild.content.size : 0
  let offset = Math.max(0, Math.min(bodySize, anchor.offset))

  const kept = transaction.mapping.mapResult(blockPos + 1, 1)
  if (!kept.deleted && transaction.doc.nodeAt(kept.pos - 1)?.attrs.id === anchor.blockId) {
    offset = transaction.mapping.map(blockPos + 2 + offset, anchor.side) - (kept.pos + 1)
    return { ...anchor, offset: Math.max(0, Math.min(transaction.doc.nodeAt(kept.pos)?.content.size ?? 0, offset)) }
  }

  const stepCount = transaction.steps.length
  for (let i = 0; i < stepCount; i++) {
    const stepMap = transaction.mapping.maps[i]
    const nextDoc = i + 1 < stepCount ? transaction.docs[i + 1] : transaction.doc
    if (blockPos >= 0) {
      const containerRes = stepMap.mapResult(blockPos + 1, 1)
      if (!containerRes.deleted) {
        const mappedAbs = stepMap.map(blockPos + 2 + offset, anchor.side)
        let nextBlockPos = containerRes.pos - 1
        let nextNode = nextBlockPos >= 0 && nextBlockPos <= nextDoc.content.size ? nextDoc.nodeAt(nextBlockPos) : null
        if (!nextNode || nextNode.attrs?.id !== anchor.blockId) {
          const found = locateBlocks(nextDoc, [anchor.blockId])[0]
          if (!found) { blockPos = -1; continue }
          nextBlockPos = found.pos
          nextNode = found.node
        }
        bodySize = nextNode.firstChild ? nextNode.firstChild.content.size : 0
        offset = Math.max(0, Math.min(bodySize, mappedAbs - (nextBlockPos + 2)))
        blockPos = nextBlockPos
        continue
      }
      const relocated = locateBlocks(nextDoc, [anchor.blockId])[0]
      if (relocated) {
        blockPos = relocated.pos
        bodySize = relocated.node.firstChild ? relocated.node.firstChild.content.size : 0
        offset = Math.max(0, Math.min(bodySize, offset))
      } else {
        blockPos = -1
      }
    } else {
      const relocated = locateBlocks(nextDoc, [anchor.blockId])[0]
      if (relocated) {
        blockPos = relocated.pos
        bodySize = relocated.node.firstChild ? relocated.node.firstChild.content.size : 0
        offset = Math.max(0, Math.min(bodySize, offset))
      }
    }
  }

  return {
    blockId: anchor.blockId,
    offset: Math.max(0, Math.min(finalBodySize, offset)),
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
