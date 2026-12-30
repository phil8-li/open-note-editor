import type { Node } from "@tiptap/pm/model";
import { Plugin, type SelectionBookmark } from "@tiptap/pm/state";
import { DecorationSet, type EditorView } from "@tiptap/pm/view";
import { type NoteCommentDraftStore, type LocatedComment, type NoteCommentRange, type NoteCommentThread } from "./comment-model.ts";
type Tracked = LocatedComment & {
    resolved: boolean;
    stored: NoteCommentRange | null;
};
type Creation = LocatedComment & {
    id: number;
    backward?: boolean;
};
type Snapshot = {
    anchors: Map<string, Tracked>;
    active: string | null;
    draft: Creation | null;
    parked: Creation | null;
    ui: object;
    edited?: Set<string>;
    bookmark?: SelectionBookmark;
    decorations: DecorationSet;
};
/** Install one controller per editor and call savedRanges(doc) with each snapshot. */
export declare function createNoteComments(): {
    extension: import("@blocknote/core").ExtensionFactoryInstance<{
        readonly key: "one-comments";
        readonly prosemirrorPlugins: readonly [Plugin<Snapshot>];
    }>;
    start: () => boolean;
    activate: (id: string) => boolean;
    close: () => boolean;
    discard: (id: number) => void;
    drafts: NoteCommentDraftStore;
    draftRange: () => NoteCommentRange | null;
    savedRanges: (doc: Node) => {
        id: string;
        range: NoteCommentRange;
    }[];
    resumeDraft: () => boolean;
    getSnapshot: () => Snapshot | null | undefined;
    subscribe(listener: () => void): () => void;
    readonly view: EditorView | null;
    disconnect(): void;
    connect(threads: readonly NoteCommentThread[], allowed: boolean, focusDraft?: () => boolean, savedRevision?: string, draftStore?: NoteCommentDraftStore): () => void;
};
export type NoteCommentsController = ReturnType<typeof createNoteComments>;
export {};
