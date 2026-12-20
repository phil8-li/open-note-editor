export declare const NOTE_COLORS: readonly ["default", "gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"];
export type NoteColor = typeof NOTE_COLORS[number];
export type ColorScope = {
    kind: "selection";
} | {
    kind: "block";
    blockIds: readonly string[];
};
export declare function ColorSwatchGrid({ scope, onDone }: {
    scope: ColorScope;
    onDone?: () => void;
}): import("react").JSX.Element;
