// src/operation-id.ts
var OPERATION_META_KEY = "openNoteEditorOperation";
function isOperationBlockId(blockId, operationId) {
  return typeof blockId === "string" && blockId.startsWith(`${operationId}/`) && /^n?\d+$/u.test(blockId.slice(operationId.length + 1));
}
export {
  OPERATION_META_KEY,
  isOperationBlockId
};
