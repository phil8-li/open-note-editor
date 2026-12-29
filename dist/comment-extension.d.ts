import { Plugin, type SelectionBookmark } from "@tiptap/pm/state";
import { DecorationSet, type EditorView } from "@tiptap/pm/view";
import { type LocatedComment, type NoteCommentRange, type NoteCommentThread } from "./comment-model.ts";
type Tracked = LocatedComment & {
    source: NoteCommentRange | null;
    resolved: boolean;
};
type Creation = LocatedComment & {
    id: number;
};
type Snapshot = {
    anchors: Map<string, Tracked>;
    active: string | null;
    draft: Creation | null;
    bookmark?: SelectionBookmark;
    decorations: DecorationSet;
};
/** One controller per editor. Pass its extension at mount and call start() from a selection action. */
export declare function createNoteComments(): {
    extension: import("@blocknote/core").ExtensionFactoryInstance<{
        readonly key: "one-comments";
        readonly prosemirrorPlugins: readonly [Plugin<Snapshot>];
    }>;
    start: () => boolean;
    activate: (id: string) => boolean;
    close: () => boolean;
    getSnapshot: () => Snapshot | null | undefined;
    subscribe(listener: () => void): () => void;
    readonly view: EditorView | null;
    disconnect(): void;
    connect(threads: readonly NoteCommentThread[], allowed: boolean, focusDraft?: () => boolean): () => void;
};
export type NoteCommentsController = ReturnType<typeof createNoteComments>;
export {};
