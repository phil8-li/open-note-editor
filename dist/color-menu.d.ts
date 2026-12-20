export declare const NOTE_COLORS: readonly ["default", "gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"];
export type NoteColor = typeof NOTE_COLORS[number];
export type ColorScope = {
    kind: "selection";
} | {
    kind: "block";
    blockIds: readonly string[];
};
/** Computes the next flat cell index (0..19) for 2×10 roving arrow-key navigation, or null if unhandled. */
export declare function moveSwatchFocus(index: number, key: string): number | null;
export declare function ColorSwatchGrid({ scope, onDone }: {
    scope: ColorScope;
    onDone?: () => void;
}): import("react").JSX.Element;
