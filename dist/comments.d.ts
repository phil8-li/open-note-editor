import { type NoteCommentLabels } from "./comment-card.tsx";
import type { NoteCommentsController } from "./comment-extension.ts";
import { type NoteCommentThread, type NoteCommentOptions } from "./comment-model.ts";
export { createNoteComments, type NoteCommentsController } from "./comment-extension.ts";
export { NoteCommentCard, NoteCommentComposer, noteCommentLabels, type NoteCommentCardProps, type NoteCommentLabels } from "./comment-card.tsx";
export { commentParts, commentRange, layoutCommentCards } from "./comment-model.ts";
export type { NoteCommentDraftStore, NoteCommentDraft, NoteCommentEntry, NoteCommentOptions, NoteCommentPerson, NoteCommentRange, NoteCommentThread } from "./comment-model.ts";
export type NoteCommentsProps = NoteCommentOptions & {
    controller: NoteCommentsController;
    threads: readonly NoteCommentThread[];
    margin?: HTMLElement | null;
    /** Change when loading another saved document to retry unlocated ranges. */
    revision?: string;
    labels?: Partial<NoteCommentLabels>;
};
/** Mount outside the editable DOM. A margin narrower than 340px switches to one fixed popover. */
export declare function NoteComments({ controller, threads, margin, revision, drafts, ...options }: NoteCommentsProps): import("react").JSX.Element | null;
