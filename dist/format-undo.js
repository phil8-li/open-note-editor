// src/format-undo.ts
function isFormatUndoEligible(postFormatDoc, currentDoc) {
  if (!postFormatDoc || !currentDoc) return false;
  return currentDoc.eq(postFormatDoc);
}
function reconcileFormatUndoDoc(postFormatDoc, currentDoc) {
  if (!postFormatDoc) return { postFormatDoc: null, invalidated: false };
  if (isFormatUndoEligible(postFormatDoc, currentDoc)) {
    return { postFormatDoc, invalidated: false };
  }
  return { postFormatDoc: null, invalidated: true };
}
export {
  isFormatUndoEligible,
  reconcileFormatUndoDoc
};
