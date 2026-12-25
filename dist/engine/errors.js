// src/engine/errors.ts
var NoteDocumentError = class extends Error {
  code;
  constructor(code, message, options) {
    super(message, options);
    this.name = "NoteDocumentError";
    this.code = code;
  }
};
var NoteOperationError = class extends Error {
  code;
  index;
  blockId;
  constructor(code, message, options) {
    super(message, options?.cause !== void 0 ? { cause: options.cause } : void 0);
    this.name = "NoteOperationError";
    this.code = code;
    this.index = options?.index ?? -1;
    this.blockId = options?.blockId ?? null;
  }
};
var NoteProposalError = class extends Error {
  code;
  constructor(code, message, options) {
    super(message, options);
    this.name = "NoteProposalError";
    this.code = code;
  }
};
function isPlainObject(value) {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function hasOnlyKeys(obj, allowed) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}
export {
  NoteDocumentError,
  NoteOperationError,
  NoteProposalError,
  hasOnlyKeys,
  isPlainObject
};
