import type { NoteFormatPlan, NoteFormatSource } from "./auto-format.ts";
/** A sparse preview. Pass all eligible sources so an unselected paragraph can
 * provide context. Only the returned IDs are candidates for approval. */
export declare function localHeadingPlan(sources: readonly NoteFormatSource[], selected?: ReadonlySet<string> | null): NoteFormatPlan;
