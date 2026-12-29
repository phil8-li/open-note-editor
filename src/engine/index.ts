export {
  createBlockAlignmentTransaction,
  createDeleteBlocksTransaction,
  createDuplicateBlocksTransaction,
  getNoteBlockSchema,
} from "../block-actions.ts"

export {
  NoteDocumentError,
  NoteOperationError,
  NoteProposalError,
  type NoteDocumentErrorCode,
  type NoteOperationErrorCode,
  type NoteProposalErrorCode,
} from "./errors.ts"

export {
  findNoteText,
  migrateNote,
  NOTE_FORMAT,
  NOTE_SCHEMA_VERSION,
  noteBlocks,
  openNote,
  type NoteBlock,
  type NoteFile,
  type NoteMigration,
  type NoteOpenReport,
} from "./document.ts"

export { noteToMarkdown } from "./markdown.ts"

export {
  applyNoteOperations,
  createNoteOperationLedger,
  appliedNoteOperations,
  noteOperationLedgerRecord,
  type NoteAuthor,
  type NoteOperation,
  type NoteOperationLedgerRecord,
  type NoteOperationOptions,
  type NoteOperationRefusal,
  type NoteOperationResult,
  type NotePlace,
  type NoteStrictOperationResult,
  type NoteStrictScope,
} from "./operations.ts"

export {
  acceptNoteProposal,
  appendNoteProposalText,
  applyApprovedNoteProposal,
  checkNoteProposal,
  createNoteFormatProposal,
  createNoteProposal,
  extendNoteProposal,
  finishNoteProposal,
  previewNoteProposal,
  rejectNoteProposal,
  type NoteHunk,
  type NoteHunkConflict,
  type NoteHunkOutcome,
  type NoteProposal,
  type NoteSource,
} from "./proposals.ts"

export {
  createNoteAnchor,
  mapNoteAnchor,
  resolveNoteAnchor,
  type NoteAnchor,
} from "./anchors.ts"

export {
  createNoteSession,
  type NoteSession,
  type NoteStrictSession,
} from "./session.ts"

export {
  bindNoteProvenance,
  readNoteProvenance,
  relocateNoteHunk,
  reviewNoteProposal,
  type NoteHunkReview,
  type NoteHunkSource,
  type NoteProvenance,
  type NoteRelocation,
  type NoteRelocationTarget,
  type NoteSourcePlace,
  type NoteSourceVersion,
} from "./provenance.ts"
