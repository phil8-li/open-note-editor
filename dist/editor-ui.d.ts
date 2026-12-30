/**
 * Shared, React-free helpers for every editing surface (one-design/SPEC.md §2, §6, §7):
 * one shortcut formatter, one block-type catalog, one motion vocabulary. Surfaces import these
 * instead of re-deriving labels, orders or durations, so the slash menu, Turn into, the block menu
 * and tooltips always agree.
 */
import type { FloatingUIOptions } from "@blocknote/react";
export declare function isComposingKey(event: KeyboardEvent, view?: {
    composing: boolean;
}): boolean;
export declare function isApplePlatform(): boolean;
/**
 * The one human-readable shortcut label. Apple: "⌘⌥1", "⌘⇧↑", "⌘B". Elsewhere: "Ctrl+Alt+1".
 * Never uppercase words; single letters are shown as capitals. Pass `apple` to force a platform.
 */
export declare function formatShortcut(chord: string, apple?: boolean): string;
/** The matching `aria-keyshortcuts` value ("Meta+Alt+1" / "Control+Alt+1"). */
export declare function ariaKeyshortcuts(chord: string, apple?: boolean): string;
export type NoteBlockTypeId = "paragraph" | "heading1" | "heading2" | "heading3" | "bulletListItem" | "numberedListItem" | "checkListItem" | "quote" | "codeBlock" | "divider" | "table" | "toggleListItem" | "image" | "video" | "audio" | "file";
export type NoteBlockTypeGroup = "text" | "structure" | "media";
export type NoteBlockType = {
    id: NoteBlockTypeId;
    /** Sentence-case label shown in every menu. */
    title: string;
    /** BlockNote block `type` and the props that distinguish this entry (e.g. heading level). */
    block: {
        type: string;
        props?: Record<string, unknown>;
    };
    group: NoteBlockTypeGroup;
    /** Extra search terms (the title always matches). */
    aliases: readonly string[];
    /** Markdown trigger typed at the start of a line, shown as the primary hint. */
    markdown?: string;
    /** ProseMirror chord, rendered with formatShortcut(). */
    shortcut?: string;
    /** Offered by Turn into (selection bar) and the Block menu grid. */
    turnInto: boolean;
};
/**
 * Featured order. Rare types (H4–H6, toggle headings, emoji) are not listed here but stay
 * reachable by searching the Insert menu, which merges BlockNote's full default list after these.
 */
export declare const NOTE_BLOCK_TYPES: readonly NoteBlockType[];
/** The catalog entry that describes a block (heading level aware), if any. */
export declare function blockTypeOf(block: {
    type: string;
    props?: Record<string, unknown>;
}): NoteBlockType | undefined;
/** Case-insensitive match on title and aliases (prefix match per word), for menus that filter. */
export declare function matchesBlockType(entry: NoteBlockType, query: string): boolean;
export declare const AI_LABELS: {
    readonly note: "Format note";
    readonly noteBusy: "Formatting note…";
    readonly noteTooltip: "Format with AI";
    readonly selection: "Format";
    readonly selectionLong: "Format selection";
    readonly selectionBusy: "Formatting selection…";
    readonly selectionUnavailable: "Nothing to format";
    readonly insert: "Format note with AI";
    readonly voiceAuto: "Format after dictation";
};
export declare const NOTE_SHORTCUTS: {
    readonly formatNote: "Mod-Shift-Enter";
    readonly formatSelection: "Mod-Shift-f";
    readonly blockMenu: "Mod-/";
    readonly moveUp: "Mod-Shift-ArrowUp";
    readonly moveDown: "Mod-Shift-ArrowDown";
    readonly duplicate: "Mod-d";
    readonly toggleCheck: "Mod-Enter";
    readonly link: "Mod-k";
    readonly comment: "Mod-Alt-m";
    readonly undo: "Mod-z";
};
export declare const NOTE_ICON_SIZE = 16;
/** Intentional compact icon size for dense inline chevrons and badges (16px stays standard for all controls). */
export declare const NOTE_ICON_COMPACT = 14;
/** Intentional micro icon size for table handle grips, extend `+` buttons, and inline submenu carets. */
export declare const NOTE_ICON_MICRO = 12;
export declare const NOTE_ICON_STROKE = 1.75;
export interface AiCommandState {
    visible: boolean;
    enabled: boolean;
    busy: boolean;
}
/** Canonical AI command availability shared by discovery, execution, tooltips, and busy indicators. */
export declare function getAiCommandState(params: {
    actions?: {
        ai?: boolean;
        editable?: boolean;
        busy?: boolean;
    } | null;
    eligible?: boolean;
}): AiCommandState;
/** Millisecond mirrors of the `--one-dur-*` tokens in editor.css. Keep in sync. */
export declare const MOTION: {
    readonly instant: 0;
    readonly press: 90;
    readonly hover: 120;
    readonly in: 120;
    readonly out: 80;
    readonly exit: 150;
    readonly reveal: 220;
    readonly resize: 280;
    readonly reducedFade: 120;
    readonly easeReveal: "cubic-bezier(.22, 1, .36, 1)";
    readonly easeExit: "cubic-bezier(.4, 0, 1, 1)";
    readonly easeStandard: "cubic-bezier(.2, 0, 0, 1)";
};
export type FloatingMotionKind = "affordance" | "toolbar" | "menu";
/**
 * `useTransitionStylesProps` for BlockNote controllers. Affordances (side menu, AI suggestion,
 * table handles) fade 120ms in / 80ms out; toolbars add a .98 scale (dropped under reduced
 * motion); menus open instantly and fade out over 150ms (--one-dur-exit, capped at 120ms
 * under reduced motion). Closing clones never take the pointer.
 */
export declare function floatingTransition(kind: FloatingMotionKind, reduced?: boolean): NonNullable<FloatingUIOptions["useTransitionStylesProps"]>;
