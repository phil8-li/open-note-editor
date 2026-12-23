import type { NoteBlock } from "./document.ts";
/**
 * Serializes `NoteBlock[]` to CommonMark/GFM Markdown without requiring a browser DOM.
 */
export declare function noteToMarkdown(blocks: readonly NoteBlock[]): string;
