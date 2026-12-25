import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type NotePlace } from "./operations.ts";
import { type NoteHunk, type NoteHunkConflict, type NoteProposal } from "./proposals.ts";
/** Where in a source document a hunk draws from. `quote` holds source text, so handle it like the source. */
export type NoteSourcePlace = {
    blockId?: string;
    cell?: [number, number];
    from?: number;
    to?: number;
    quote?: string;
};
/** One companion link between a proposal hunk and the source version behind it. */
export type NoteHunkSource = {
    hunkId: string;
    sourceId: string;
    sourceVersion: string;
    place?: NoteSourcePlace;
};
/** Companion per-hunk provenance kept beside a `NoteProposal` without changing the proposal JSON. */
export type NoteProvenance = {
    version: 1;
    proposalId: string;
    entries: NoteHunkSource[];
};
/** Current version of one source passed into `reviewNoteProposal`. */
export type NoteSourceVersion = {
    id: string;
    version: string;
};
/** Read-only review row for one hunk: source status, backing entries, dependency drivers, and document conflict. */
export type NoteHunkReview = {
    hunkId: string;
    hunk: NoteHunk["status"];
    /** Precedence: `source-changed` > `unknown` > `dependency-affected` > `valid`. Never guesses missing proof. */
    source: "valid" | "source-changed" | "dependency-affected" | "unknown";
    changedSources: string[];
    missingSources: string[];
    /** Needed hunks, directly or transitively, whose own source changed or is unknown. */
    through: string[];
    /** Owned copies of the provenance entries linked to this hunk. */
    entries: NoteHunkSource[];
    conflict: NoteHunkConflict | null;
};
/** Explicit place for `relocateNoteHunk`: a `NotePlace` for `insert`/`move`, or a text range for `replaceText`. */
export type NoteRelocationTarget = NotePlace | {
    id: string;
    cell?: [number, number];
    from: number;
    to: number;
};
/** Result of `relocateNoteHunk`. Refusals return a typed reason and leave the proposal unchanged. */
export type NoteRelocation = {
    status: "relocated";
    hunkId: string;
    proposal: NoteProposal;
    needs: string[];
} | {
    status: "refused";
    hunkId: string;
    reason: "proposal-open" | "hunk-closed" | "not-relocatable" | "block-missing" | "text-changed" | "invalid-place";
};
/** Validates stored provenance JSON against its proposal and returns an owned copy. Never puts quote text in errors. */
export declare function readNoteProvenance(proposal: NoteProposal, json: unknown): NoteProvenance;
/** Binds proposal hunks to the source versions behind them in a companion JSON record. Hunks without entries stay `unknown`. */
export declare function bindNoteProvenance(proposal: NoteProposal, entries: readonly NoteHunkSource[]): NoteProvenance;
/**
 * Reviews every hunk against the current document and current source versions without mutating any input.
 * Missing provenance or missing sources stay `unknown`, never guessed.
 */
export declare function reviewNoteProposal(doc: ProseMirrorNode, proposal: NoteProposal, provenance: NoteProvenance | null, sources: readonly NoteSourceVersion[]): NoteHunkReview[];
/**
 * Relocates one pending hunk of a ready proposal to an explicit place chosen by the caller.
 * Keeps the hunk id, list order, and derived block ids so downstream `needs` stay valid.
 * Refuses `replace`, `update`, and `remove` rather than overwriting user edits silently.
 */
export declare function relocateNoteHunk(doc: ProseMirrorNode, proposal: NoteProposal, hunkId: string, place: NoteRelocationTarget): NoteRelocation;
