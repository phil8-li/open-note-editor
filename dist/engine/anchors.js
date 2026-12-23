// src/engine/anchors.ts
import { locateBlocks } from "../block-actions.js";
function findEnclosingBlockContainer(doc, pos) {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  let targetPos = -1;
  let targetNode = null;
  for (let d = $pos.depth; d >= 1; d--) {
    const node = $pos.node(d);
    if (node.type.name === "blockContainer") {
      if (targetNode === null || node.firstChild?.type.name === "table") {
        targetPos = $pos.before(d);
        targetNode = node;
      }
      if (node.firstChild?.type.name === "table") break;
    }
  }
  if (!targetNode || targetPos < 0) return null;
  const blockId = typeof targetNode.attrs?.id === "string" ? targetNode.attrs.id : "";
  if (!blockId) return null;
  return { blockPos: targetPos, node: targetNode, blockId };
}
function createNoteAnchor(doc, pos, side = 1) {
  const found = findEnclosingBlockContainer(doc, pos);
  if (!found) return null;
  const body = found.node.firstChild;
  const maxOffset = body ? body.content.size : 0;
  const offset = Math.max(0, Math.min(maxOffset, pos - (found.blockPos + 2)));
  return {
    blockId: found.blockId,
    offset,
    side: side === -1 ? -1 : 1,
    valid: true
  };
}
function mapNoteAnchor(anchor, transaction) {
  if (!anchor.valid) return anchor;
  if (!transaction.docChanged) return anchor;
  const afterMatches = locateBlocks(transaction.doc, [anchor.blockId]);
  if (!afterMatches.length) {
    return { ...anchor, valid: false };
  }
  const after = afterMatches[0];
  const afterBodySize = after.node.firstChild ? after.node.firstChild.content.size : 0;
  const beforeMatches = locateBlocks(transaction.before, [anchor.blockId]);
  if (!beforeMatches.length) {
    return {
      blockId: anchor.blockId,
      offset: Math.max(0, Math.min(afterBodySize, anchor.offset)),
      side: anchor.side,
      valid: true
    };
  }
  const before = beforeMatches[0];
  const beforeBodySize = before.node.firstChild ? before.node.firstChild.content.size : 0;
  const clampedBeforeOffset = Math.max(0, Math.min(beforeBodySize, anchor.offset));
  const oldAbsPos = before.pos + 2 + clampedBeforeOffset;
  const mappedContainer = transaction.mapping.mapResult(before.pos + 1, 1);
  if (mappedContainer.deleted) {
    return {
      blockId: anchor.blockId,
      offset: Math.max(0, Math.min(afterBodySize, anchor.offset)),
      side: anchor.side,
      valid: true
    };
  }
  const mappedAbs = transaction.mapping.map(oldAbsPos, anchor.side);
  const newBodyStart = after.pos + 2;
  const nextOffset = Math.max(0, Math.min(afterBodySize, mappedAbs - newBodyStart));
  return {
    blockId: anchor.blockId,
    offset: nextOffset,
    side: anchor.side,
    valid: true
  };
}
function resolveNoteAnchor(doc, anchor) {
  if (!anchor.valid) return null;
  const matches = locateBlocks(doc, [anchor.blockId]);
  if (!matches.length) return null;
  const found = matches[0];
  const body = found.node.firstChild;
  if (!body || body.type.spec.content === "") {
    return found.pos + 1;
  }
  const offset = Math.max(0, Math.min(body.content.size, anchor.offset));
  return found.pos + 2 + offset;
}
export {
  createNoteAnchor,
  mapNoteAnchor,
  resolveNoteAnchor
};
