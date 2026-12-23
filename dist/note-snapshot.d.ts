import { type BlockNoteEditor } from "@blocknote/core";
import type { Node } from "@tiptap/pm/model";
import type { NoteEditorSnapshot } from "./note-editor.tsx";
import type { VoiceNoteRecord } from "./voice.ts";
/** Capture the immutable revision now; decode blocks and serialize Markdown only on demand. */
export declare function noteSnapshot(editor: Pick<BlockNoteEditor<any, any, any>, "document" | "prosemirrorState" | "blocksToMarkdownLossy">, // eslint-disable-line @typescript-eslint/no-explicit-any
voiceRecords?: VoiceNoteRecord[]): NoteEditorSnapshot;
/**
 * The last top-level blocks with about `characters` of text, for a reader that needs only the end of the note.
 * It never reads the rest, so a note with 100,000 blocks costs the same as a short one. Unknown blocks are left out.
 */
export declare function lastNoteBlocks(doc: Node, characters: number): any[];
