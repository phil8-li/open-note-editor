// src/engine/index.ts
import {
  createBlockAlignmentTransaction,
  createDeleteBlocksTransaction,
  createDuplicateBlocksTransaction,
  getNoteBlockSchema
} from "../block-actions.js";
import {
  NoteDocumentError,
  NoteOperationError,
  NoteProposalError
} from "./errors.js";
import {
  findNoteText,
  migrateNote,
  NOTE_FORMAT,
  NOTE_SCHEMA_VERSION,
  noteBlocks,
  openNote
} from "./document.js";
import { noteToMarkdown } from "./markdown.js";
import {
  applyNoteOperations,
  createNoteOperationLedger,
  appliedNoteOperations,
  noteOperationLedgerRecord
} from "./operations.js";
import {
  acceptNoteProposal,
  appendNoteProposalText,
  applyApprovedNoteProposal,
  checkNoteProposal,
  createNoteFormatProposal,
  createNoteProposal,
  extendNoteProposal,
  finishNoteProposal,
  previewNoteProposal,
  rejectNoteProposal
} from "./proposals.js";
import {
  createNoteAnchor,
  mapNoteAnchor,
  resolveNoteAnchor
} from "./anchors.js";
import {
  createNoteSession
} from "./session.js";
import {
  bindNoteProvenance,
  readNoteProvenance,
  relocateNoteHunk,
  reviewNoteProposal
} from "./provenance.js";
export {
  NOTE_FORMAT,
  NOTE_SCHEMA_VERSION,
  NoteDocumentError,
  NoteOperationError,
  NoteProposalError,
  acceptNoteProposal,
  appendNoteProposalText,
  appliedNoteOperations,
  applyApprovedNoteProposal,
  applyNoteOperations,
  bindNoteProvenance,
  checkNoteProposal,
  createBlockAlignmentTransaction,
  createDeleteBlocksTransaction,
  createDuplicateBlocksTransaction,
  createNoteAnchor,
  createNoteFormatProposal,
  createNoteOperationLedger,
  createNoteProposal,
  createNoteSession,
  extendNoteProposal,
  findNoteText,
  finishNoteProposal,
  getNoteBlockSchema,
  mapNoteAnchor,
  migrateNote,
  noteBlocks,
  noteOperationLedgerRecord,
  noteToMarkdown,
  openNote,
  previewNoteProposal,
  readNoteProvenance,
  rejectNoteProposal,
  relocateNoteHunk,
  resolveNoteAnchor,
  reviewNoteProposal
};
