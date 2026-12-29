import { type NoteCommentDraft, type NoteCommentOptions, type NoteCommentPerson, type NoteCommentRange, type NoteCommentThread } from "./comment-model.ts";
export declare const noteCommentLabels: {
    comment: string;
    reply: string;
    deletedAccount: string;
    send: string;
    close: string;
    more: string;
    resolve: string;
    resolved: string;
    reopen: string;
    delete: string;
    copyText: string;
    copied: string;
    showMore: string;
    mentions: string;
    assistantHint: string;
    working: string;
    sending: string;
    stop: string;
    failed: string;
    stopped: string;
    idle: string;
    askAgain: string;
    retry: string;
    replace: string;
    copy: string;
    error: string;
    changed: string;
    detached: string;
    draft: string;
    discard: string;
    relativeTime(date: Date): string;
};
export type NoteCommentLabels = typeof noteCommentLabels;
export type NoteCommentCardProps = NoteCommentOptions & {
    thread: NoteCommentThread;
    status: "attached" | "changed" | "detached";
    active?: boolean;
    /** The card is collecting the first comment on a selection. */
    composing?: boolean;
    onActivate?: () => void;
    onCreated?: (threadId: string) => void;
    onClose?: () => void;
    onDiscard?: () => void;
    /** Read the mapped selection again just before creating the thread. */
    getRange?: () => NoteCommentRange | null;
    labels?: Partial<NoteCommentLabels>;
};
/** Controlled new comment field for a host page or sheet. */
export declare function NoteCommentComposer({ labels, ...props }: {
    mentions: readonly NoteCommentPerson[];
    draft: NoteCommentDraft;
    change: (next: NoteCommentDraft) => void;
    send: () => void;
    pending: boolean;
    labels?: Partial<NoteCommentLabels>;
}): import("react").JSX.Element;
export declare function NoteCommentCard(props: NoteCommentCardProps): import("react").JSX.Element;
