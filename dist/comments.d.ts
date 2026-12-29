import { type NoteCommentLabels } from "./comment-card.tsx";
import type { NoteCommentsController } from "./comment-extension.ts";
import { type NoteCommentThread, type NoteCommentOptions } from "./comment-model.ts";
export { createNoteComments, type NoteCommentsController } from "./comment-extension.ts";
export { NoteCommentCard, noteCommentLabels, type NoteCommentCardProps, type NoteCommentLabels } from "./comment-card.tsx";
export { commentParts, layoutCommentCards } from "./comment-model.ts";
export type { NoteCommentDraft, NoteCommentEntry, NoteCommentOptions, NoteCommentPerson, NoteCommentRange, NoteCommentThread } from "./comment-model.ts";
export type NoteCommentsProps = NoteCommentOptions & {
    controller: NoteCommentsController;
    threads: readonly NoteCommentThread[];
    margin?: HTMLElement | null;
    labels?: Partial<NoteCommentLabels>;
};
/** Mount outside the editable DOM. A margin narrower than 340px switches to one fixed popover. */
export declare function NoteComments({ controller, threads, margin, ...options }: NoteCommentsProps): import("react").JSX.Element | null;
