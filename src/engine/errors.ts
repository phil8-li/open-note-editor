export type NoteDocumentErrorCode =
  | "invalid-note"
  | "migration-missing"
  | "migration-failed"

export type NoteOperationErrorCode =
  | "invalid-operation"
  | "block-missing"
  | "text-changed"
  | "grapheme-split"
  | "too-large"
  | "schema-rejected"

export type NoteProposalErrorCode =
  | "invalid-proposal"
  | "proposal-closed"
  | "hunk-missing"
  | "too-large"

export class NoteDocumentError extends Error {
  readonly code: NoteDocumentErrorCode

  constructor(code: NoteDocumentErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = "NoteDocumentError"
    this.code = code
  }
}

export class NoteOperationError extends Error {
  readonly code: NoteOperationErrorCode
  readonly index: number
  readonly blockId: string | null

  constructor(
    code: NoteOperationErrorCode,
    message: string,
    options?: { index?: number; blockId?: string | null; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = "NoteOperationError"
    this.code = code
    this.index = options?.index ?? -1
    this.blockId = options?.blockId ?? null
  }
}

export class NoteProposalError extends Error {
  readonly code: NoteProposalErrorCode

  constructor(code: NoteProposalErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = "NoteProposalError"
    this.code = code
  }
}

/** Internal shared guards (not exported from `./engine`). */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function hasOnlyKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false
  }
  return true
}
