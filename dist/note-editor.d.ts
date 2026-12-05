import { type Block, type PartialBlock } from "@blocknote/core";
import { type NoteFormatSource } from "./auto-format.ts";
import type { DictationProvider } from "./voice.ts";
export type NoteEditorSnapshot = {
    blocks: Block[];
    /** Portable interchange. Native blocks retain the full editing structure. */
    markdown: string;
};
export type NoteEditorProps = ({
    initialBlocks?: PartialBlock[];
    initialMarkdown?: never;
} | {
    initialBlocks?: never;
    initialMarkdown?: string;
}) & {
    noteId: string;
    label?: string;
    editable?: boolean;
    theme?: "light" | "dark";
    onChange?: (snapshot: NoteEditorSnapshot) => void;
    requestFormat?: (sources: NoteFormatSource[], signal: AbortSignal) => Promise<unknown>;
    dictation?: DictationProvider;
};
export declare function NoteEditor(props: NoteEditorProps): import("react").JSX.Element;
