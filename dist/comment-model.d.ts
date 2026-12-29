import type { ReactNode } from "react";
import type { Node } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { type NoteAnchor } from "./engine/anchors.ts";
type Point = Pick<NoteAnchor, "blockId" | "offset">;
export type NoteCommentRange = {
    start: Point;
    end: Point;
    quote: string;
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
export type NoteCommentOptions = {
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
    applySuggestion?(threadId: string, entry: NoteCommentEntry): Result;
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
export declare function commentRange(doc: Node, from: number, to: number): NoteCommentRange | null;
export type LocatedComment = {
    status: "attached" | "changed" | "detached";
    from: number;
    to: number;
    range: NoteCommentRange | null;
};
export declare function commentLookup(doc: Node): ({ blockId, offset }: Point) => number | undefined;
export declare function locateComment(doc: Node, range: NoteCommentRange | null, lookup?: ({ blockId, offset }: Point) => number | undefined): LocatedComment;
export declare function mapComment(old: LocatedComment, tr: Transaction, lookup?: ({ blockId, offset }: Point) => number | undefined): LocatedComment;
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
