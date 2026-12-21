import type { BlockNoteEditor } from "@blocknote/core";
import type { NoteEditorSnapshot } from "./note-editor.tsx";
import type { VoiceNoteRecord } from "./voice.ts";
/** Capture the immutable revision now; serialize only if the host asks for Markdown. */
export declare function noteSnapshot(editor: Pick<BlockNoteEditor<any, any, any>, "document" | "prosemirrorState" | "blocksToMarkdownLossy">, voiceRecords?: VoiceNoteRecord[]): NoteEditorSnapshot;
