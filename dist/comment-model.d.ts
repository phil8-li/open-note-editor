import type { ReactNode } from "react";
import type { Node } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import type { NoteAnchor } from "./engine/anchors.ts";
type Point = Pick<NoteAnchor, "blockId" | "offset">;
/** Versioned storage beside the note. Offsets are in UTF-16 units, end exclusive. */
export type NoteCommentRange = {
    version: 1;
    start: Point;
    end: Point;
    quote: string;
    fingerprint: string;
    detached?: true;
};
export type NoteCommentPerson = {
    id: string;
    name: string;
    kind: "person" | "assistant";
    avatar?: ReactNode;
};
export type NoteCommentDraft = {
    body: string;
    mentions?: {
        start: number;
        end: number;
        id: string;
    }[];
};
export type NoteCommentEntry = NoteCommentDraft & {
    id: string;
    author: NoteCommentPerson | null;
    canDelete?: boolean;
    createdAt: string;
    state?: "sending" | "working" | "failed" | "stopped" | "idle";
    reason?: string;
    suggestion?: {
        text: string;
    };
};
export type NoteCommentThread = {
    id: string;
    range: NoteCommentRange | null;
    resolved: boolean;
    comments: NoteCommentEntry[];
};
type Result = void | Promise<void>;
export type StoredDraft = NoteCommentDraft & {
    range?: NoteCommentRange;
};
export type NoteCommentDraftStore = {
    get(id: string): StoredDraft | undefined;
    set(id: string, value: StoredDraft | undefined): void;
};
export type NoteCommentOptions = {
    drafts?: NoteCommentDraftStore;
    mentions: readonly NoteCommentPerson[];
    capabilities: {
        comment?: boolean;
        resolve?: boolean;
        delete?: boolean;
        applySuggestion?: boolean;
    };
    create(range: NoteCommentRange, draft: NoteCommentDraft): void | string | Promise<void | string>;
    reply(threadId: string, draft: NoteCommentDraft): Result;
    resolve?(threadId: string): Result;
    reopen?(threadId: string): Result;
    delete?(entry: NoteCommentEntry): Result;
    retry?(entry: NoteCommentEntry): Result;
    stop?(entry: NoteCommentEntry): Result;
    applySuggestion?(threadId: string, entry: NoteCommentEntry): void | boolean | Promise<void | boolean>;
};
/** Split plain text into literal and mentioned runs. Offsets are UTF-16, end exclusive. */
export declare function commentParts({ body, mentions }: NoteCommentDraft): {
    text: string;
    id?: string;
}[];
export declare function editCommentDraft(draft: NoteCommentDraft, body: string, selection?: [number, number], inputType?: string): NoteCommentDraft;
export declare function insertCommentMention(draft: NoteCommentDraft, start: number, end: number, person: NoteCommentPerson): {
    body: string;
    mentions: {
        start: number;
        end: number;
        id: string;
    }[];
};
type Block = {
    node: Node;
    pos: number;
};
/** Capture a quote and the SHA-256 fingerprint of its endpoint text. */
export declare function commentRange(doc: Node, from: number, to: number): NoteCommentRange | null;
type Endpoint = Point & {
    content: Node["content"];
    removed?: true;
};
export type LocatedComment = {
    status: "attached" | "changed" | "detached";
    from: number;
    to: number;
    range: NoteCommentRange | null;
    remembered?: [Endpoint, Endpoint];
    /** Live block ids when a split or join has changed an endpoint. */
    moved?: [string, string];
};
export declare function commentLookup(doc: Node): (id: string) => Block | null | undefined;
export declare const equalRange: (a: NoteCommentRange | null, b: NoteCommentRange | null) => boolean;
export declare function locateComment(doc: Node, range: NoteCommentRange | null, lookup?: (id: string) => Block | null | undefined): LocatedComment;
export declare function commentChanges(tr: Transaction): {
    from: number;
    to: number;
    identities: Set<string>;
    edited: Map<string, Node>;
    history: boolean;
    replaced: boolean;
    collaborativeUndo: boolean;
    before: (id: string) => Block | null | undefined;
    delta: number;
    lookup: (id: string) => Block | null | undefined;
};
export declare function mapComment(old: LocatedComment, tr: Transaction, change?: {
    from: number;
    to: number;
    identities: Set<string>;
    edited: Map<string, Node>;
    history: boolean;
    replaced: boolean;
    collaborativeUndo: boolean;
    before: (id: string) => Block | null | undefined;
    delta: number;
    lookup: (id: string) => Block | null | undefined;
}): LocatedComment;
export declare function innermostComment(spans: Map<string, {
    from: number;
    to: number;
}>, pos: number): string | null;
/** Place cards around the active line, shifting overflowing predecessors below it. */
export declare function layoutCommentCards(cards: {
    id: string;
    top: number;
    height: number;
}[], active: string | null): Map<string, number>;
export declare function commentPopover(line: {
    left: number;
    top: number;
    bottom: number;
}, width: number, height: number, vw: number, vh: number): {
    left: number;
    top: number;
};
export {};
