import { type RefObject, type SVGProps } from "react";
import { type FormatTransitionStyleInput } from "./format-transition.ts";
import { type TextJustifyMode } from "./fast-justify.ts";
import type { UseVoiceNoteController } from "./use-voice-note.ts";
import type { VoiceDetectedLanguage, VoiceFormattedBlock, VoiceNoteRecord } from "./voice.ts";
export type MicrophoneIconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & {
    size?: number | string;
    absoluteStrokeWidth?: boolean;
};
/**
 * Open Icon Library ships `svg/microphone.svg` but no React export, so this wraps the same
 * 24x24 Lucide geometry with the library's stroke rules, so it matches its neighbors.
 */
export declare function MicrophoneIcon({ size, strokeWidth, absoluteStrokeWidth, ...props }: MicrophoneIconProps): import("react").JSX.Element;
export type VoiceSample = {
    id: string;
    /** Button label, e.g. "EN + 中文 mixed". */
    label: string;
    /** Verbatim ASR-style transcript, fillers and missing punctuation included. */
    text: string;
};
/** "EN + 中文", "English" or "中文" for the detected languages. */
export declare function formatVoiceLanguages(languages: readonly VoiceDetectedLanguage[] | undefined): "" | "中文" | "English" | "EN + 中文";
/** m:ss for an elapsed or recorded duration. */
export declare function formatVoiceClock(ms: number): string;
/** The model name without its organization and quantization suffix. */
export declare function shortVoiceModel(model: string | undefined): string;
/** Structured voice blocks in the note's own typography. Checklist boxes stay interactive. */
export declare function VoiceFormattedPreview({ blocks, docRef, hidden, split, checks, onCheck, linked, onLink, id, labelledBy, textJustify, }: {
    blocks: readonly VoiceFormattedBlock[];
    docRef?: RefObject<HTMLDivElement | null>;
    hidden?: boolean;
    split?: boolean;
    checks?: Readonly<Record<string, boolean>>;
    onCheck?: (blockId: string, checked: boolean) => void;
    linked?: number | null;
    onLink?: (index: number | null) => void;
    id?: string;
    labelledBy?: string;
    textJustify?: TextJustifyMode;
}): import("react").JSX.Element;
export type VoiceModeNotice = {
    tone: "error" | "info";
    message: string;
};
export type VoiceModeProps = {
    controller: UseVoiceNoteController;
    /** Focus goes back here after Discard, Escape on an empty panel, or close. */
    returnFocusRef?: RefObject<HTMLElement | null>;
    /** One-click transcripts shown in the empty panel, for demos and quiet rooms. */
    samples?: readonly VoiceSample[];
    sampleMode?: "stream" | "instant";
    /** Name of an audio clip the host is transcribing, shown as progress. */
    pendingClip?: string | null;
    notice?: VoiceModeNotice | null;
    announce?: (message: string, priority?: "polite" | "assertive") => void;
    /** Checklist boxes ticked in the preview, keyed by block ID, so the host can insert them ticked. */
    onCheckedChange?: (checks: Readonly<Record<string, boolean>>) => void;
    /** Active format transition style ("siri-wave" | "gemini" | "blueprint"). Default "siri-wave"; legacy "siri" and "waves" run "siri-wave". */
    formatTransition?: FormatTransitionStyleInput;
    /** Paragraph justification treatment for the formatted preview. Default "fast-justify". */
    textJustify?: TextJustifyMode;
    /** Explicit theme override for transition palettes. */
    theme?: "light" | "dark";
    id?: string;
    label?: string;
};
/**
 * Voice Mode: capture with a live meter, verbatim raw transcript, local formatting, Formatted /
 * Raw / Split review with the active format transition, and commit into the note. State comes
 * from `useVoiceNote`; the host owns insertion through the hook's callbacks.
 */
export declare function VoiceMode({ controller: voice, returnFocusRef, samples, sampleMode, pendingClip, notice, announce, onCheckedChange, formatTransition, textJustify, theme, id, label, }: VoiceModeProps): import("react").JSX.Element;
export type VoiceTranscriptViewProps = {
    records: readonly VoiceNoteRecord[];
    editable?: boolean;
    /** Whether any of the given block IDs is still in the note. */
    hasBlocks?: (blockIds: readonly string[]) => boolean;
    onCopy?: (record: VoiceNoteRecord) => void;
    onToggleMode?: (record: VoiceNoteRecord) => void;
    onReopen?: (record: VoiceNoteRecord) => void;
    onDelete?: (record: VoiceNoteRecord) => void;
    id?: string;
};
/** Every verbatim raw transcript saved with the note, with copy, compare and swap actions. */
export declare function VoiceTranscriptView({ records, editable, hasBlocks, onCopy, onToggleMode, onReopen, onDelete, id }: VoiceTranscriptViewProps): import("react").JSX.Element;
/** Formatted | Raw transcript switch for a note that has saved voice transcripts. */
export declare function NoteViewSwitch({ view, count, onChange, controls }: {
    view: "formatted" | "raw";
    count: number;
    onChange: (view: "formatted" | "raw") => void;
    controls?: string;
}): import("react").JSX.Element;
/** A short-lived message with one action. Waits at least 6 s, pauses on hover, focus and hidden tabs. */
export declare function VoiceUndoToast({ message, actionLabel, open, onAction, onDismiss, durationMs }: {
    message: string;
    actionLabel?: string;
    open?: boolean;
    onAction: () => void;
    onDismiss: () => void;
    durationMs?: number;
}): import("react").JSX.Element;
