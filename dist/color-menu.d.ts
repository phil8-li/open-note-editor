export declare const NOTE_COLORS: readonly ["default", "gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"];
export type NoteColor = typeof NOTE_COLORS[number];
export type ColorScope = {
    kind: "selection";
} | {
    kind: "block";
    blockIds: readonly string[];
};
/** Computes the next flat cell index (0..19) for roving arrow-key navigation (default 2×10, or 4×5 on coarse screens). */
export declare function moveSwatchFocus(index: number, key: string, cols?: number, rtl?: boolean): number | null;
export declare function ColorSwatchGrid({ scope, autoFocus, onLayout, onDone, }: {
    scope: ColorScope;
    autoFocus?: boolean;
    onLayout?: () => void;
    onDone?: (options?: {
        restoreTrigger?: boolean;
    }) => void;
}): import("react").JSX.Element;
