import { type BlockNoteEditor, type BlockNoteEditorOptions, type Block, type PartialBlock } from "@blocknote/core";
import type { SelectionToolbarProps } from "./selection-controller.tsx";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { type Ref } from "react";
import { type NoteFormatSource } from "./auto-format.ts";
import { type ApprovedNoteFormat } from "./approved-format.ts";
import { type TextJustifyMode } from "./fast-justify.ts";
import { type FormatOpportunityReason } from "./format-detector.ts";
import { type FormatTransitionOrigin, type FormatTransitionStyleInput, type SiriWaveHandoff, type WavesHandoff } from "./format-transition.ts";
import type { LocalVoiceProviderOptions } from "./local-voice-provider.ts";
import type { VoiceSampleOptions } from "./use-voice-note.ts";
import type { DictationProvider, VoiceFormatter, VoiceLanguageMode, VoiceNoteRecord, VoiceProvider } from "./voice.ts";
import type { VoiceSample } from "./voice-mode.tsx";
export type NoteEditorSnapshot = {
    blocks: Block[];
    /** Portable interchange. Native blocks retain the full editing structure. */
    markdown: string;
    /** Verbatim voice transcripts saved with the note. Present when voice mode is on or records exist. */
    voiceRecords?: VoiceNoteRecord[];
};
/** Options for the built-in local voice provider (`npm run voice:server`). */
export type NoteEditorVoiceOptions = LocalVoiceProviderOptions & {
    defaultAutoFormat?: boolean;
    defaultLanguage?: VoiceLanguageMode;
    initialRecords?: readonly VoiceNoteRecord[];
};
/** Imperative voice controls for hosts and demos: samples, uploaded clips, and the note view. */
export type NoteEditorVoiceHandle = {
    open: () => void;
    startRecording: () => void;
    loadSample: (text: string, options?: VoiceSampleOptions) => void;
    /** Transcribes recorded or uploaded audio with the local server, then reviews it like a recording. */
    transcribeClip: (audio: Blob, name?: string) => Promise<boolean>;
    showView: (view: "formatted" | "raw") => void;
};
/** A press handoff from `startSiriWaveAnticipation().release()` (a `WavesHandoff` has the same shape). */
export type NoteEditorFormatHandoff = SiriWaveHandoff | WavesHandoff;
/** Imperative formatting controls for hosts and demos: trigger format, replay transition, undo. */
export type NoteEditorFormatHandle = {
    format: (options?: {
        origin?: FormatTransitionOrigin;
        pressure?: number;
        handoff?: NoteEditorFormatHandoff;
        style?: FormatTransitionStyleInput;
    }) => Promise<boolean>;
    replayLastTransition: (options?: {
        style?: FormatTransitionStyleInput;
        origin?: FormatTransitionOrigin;
        pressure?: number;
        handoff?: NoteEditorFormatHandoff;
    }) => boolean;
    undoFormat: () => boolean;
    readonly canReplay: boolean;
};
/**
 * Tells `requestFormat` what is being formatted. Hosts that ignore it keep working: the sources
 * alone always describe the text, and the editor validates every plan against them.
 */
export type NoteFormatRequestContext = {
    /** "note": Format with AI. "block": a floating pill. "selection": the selection toolbar or Mod+Shift+F. */
    scope: "note" | "block" | "selection";
    /** Why the floating pill suggested the block ("ordinal-steps", "parallel-list", ...). Block scope only. */
    reason?: FormatOpportunityReason;
    /** Heading (or short label line) right before the first source block, for list or step intent. */
    precedingHeading?: string;
    /** True when the selection covers only part of one block: the single source is that fragment. */
    partial?: boolean;
    /** Block IDs whose sent source text is a partial selection fragment (e.g. partial multi-block selection). */
    partialBlockIds?: readonly string[];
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
    /** Per-block results after a format commit or when every planned edit was skipped. */
    onFormatOutcomes?: (outcomes: Readonly<ApprovedNoteFormat["outcomes"]>) => void;
    /**
     * Proposes a structure for the sources. Also powers the floating block pills and the selection
     * toolbar's Auto-format button, which send only the targeted block or selected text.
     */
    requestFormat?: (sources: NoteFormatSource[], signal: AbortSignal, context?: NoteFormatRequestContext) => Promise<unknown>;
    /** Active auto-format & voice transformation transition. Default "siri-wave"; legacy "siri" and "waves" run "siri-wave". */
    formatTransition?: FormatTransitionStyleInput;
    /** Paragraph justification treatment. Default "fast-justify". */
    textJustify?: TextJustifyMode;
    /** "inline" (default) applies directly on the note canvas with Undo toast; "dialog" opens FormatReview modal first. */
    formatReviewMode?: "inline" | "dialog";
    /** Imperative formatting controls for hosts and demos (format, replay last transition, undo). */
    formatHandleRef?: Ref<NoteEditorFormatHandle | null>;
    /** Called when a cached format transition becomes available or clears for replay. */
    onCanReplayChange?: (canReplay: boolean) => void;
    /** Speech capture. Alone it adds plain dictation; with voice mode on it is the fallback when the local server is offline. */
    dictation?: DictationProvider;
    /** Turns on voice mode: `true`, options for the local server provider, or any `VoiceProvider`. */
    voice?: boolean | VoiceProvider | NoteEditorVoiceOptions;
    /** A capture provider for voice mode. Same as passing a provider to `voice`. */
    voiceCapture?: VoiceProvider;
    /** Replaces the provider's transcript formatter. */
    formatVoice?: VoiceFormatter;
    /** Local voice server for capture and formatting. Default http://127.0.0.1:8765. */
    voiceServerUrl?: string;
    /** One-click sample transcripts in the empty voice panel. */
    voiceSamples?: readonly VoiceSample[];
    initialVoiceRecords?: readonly VoiceNoteRecord[];
    /** Called when a voice record is saved or changes (insert, Revert to raw, Restore formatted). */
    onVoiceRecordSave?: (record: VoiceNoteRecord, records: VoiceNoteRecord[]) => void;
    /** Play the active format transition over voice blocks as they land in the note. Default true. */
    voiceLanding?: boolean;
    voiceHandleRef?: Ref<NoteEditorVoiceHandle | null>;
    /** The live BlockNote editor, for host chrome such as a mobile keyboard formatting accessory. */
    editorRef?: Ref<BlockNoteEditor<any, any, any> | null>;
    /** Optional collaborative undo/history adapter (for example Yjs yUndoPlugin) overriding local ProseMirror history. */
    collabHistory?: {
        isolateBefore?: (tr: Transaction) => Transaction;
        isolateAfter?: (view: EditorView) => void;
        undo?: (state: EditorState, dispatch: (tr: Transaction) => void) => boolean;
    };
    /**
     * "auto" (default): above 2,000 top-level blocks or 2,000 rows in one table, keep only the blocks or rows
     * near the viewport and selection in the page. "off": render everything. The document is complete in both modes.
     * Read when the editor mounts.
     */
    windowing?: "auto" | "off";
    /**
     * BlockNote extensions of the host, added after the extensions of this package. An extension that owns the
     * content (for example a collaboration binding) must be used without `initialBlocks` and `initialMarkdown`.
     * Read when the editor mounts.
     */
    extensions?: BlockNoteEditorOptions<any, any, any>["extensions"];
    /**
     * Stores a file that the person pastes, drops or picks, and returns its address, or an update for its block.
     * Without it the editor takes no files, and says so. Give it at mount; a later function replaces it.
     */
    uploadFile?: (file: File, blockId?: string) => Promise<string | Record<string, any>>;
} & Omit<SelectionToolbarProps, "boundary">;
export declare function NoteEditor(props: NoteEditorProps): import("react").JSX.Element;
