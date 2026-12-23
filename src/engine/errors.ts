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
