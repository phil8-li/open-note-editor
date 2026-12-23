import type { BlockNoteEditor } from "@blocknote/core";
import type { NoteEditorSnapshot } from "./note-editor.tsx";
import type { VoiceNoteRecord } from "./voice.ts";
/** Capture the immutable revision now; decode blocks and serialize Markdown only on demand. */
export declare function noteSnapshot(editor: Pick<BlockNoteEditor<any, any, any>, "document" | "prosemirrorState" | "blocksToMarkdownLossy">, // eslint-disable-line @typescript-eslint/no-explicit-any
voiceRecords?: VoiceNoteRecord[]): NoteEditorSnapshot;
