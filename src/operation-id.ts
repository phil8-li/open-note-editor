/** Transaction meta of a commit that has an operation id: `{ operationId, author? }`. */
export const OPERATION_META_KEY = "openNoteEditorOperation"

/**
 * True when `blockId` was made by the operation `operationId`: `${operationId}/${n}` for a top-level block and
 * `${operationId}/n${n}` for a block below one. `note-7/take-1/0` belongs to `note-7/take-1`, not to `note-7`.
 */
export function isOperationBlockId(blockId: unknown, operationId: string): blockId is string {
  return typeof blockId === "string" && blockId.startsWith(`${operationId}/`) &&
    /^n?\d+$/u.test(blockId.slice(operationId.length + 1))
}
