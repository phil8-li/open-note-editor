"use client";
import { jsx as _jsx } from "react/jsx-runtime";
/**
 * One colour control for both scopes (one-design/SPEC.md §2): a 2×10 swatch grid (row 1 text
 * colour, row 2 highlight; first cell of each row is "none"). Applies to the selection when
 * opened from the selection bar and to whole blocks when opened from the Block menu.
 * SEAM owned by pkg:menus (layout, roving focus, styling). Foundation: working, minimally styled.
 */
import { useBlockNoteEditor } from "@blocknote/react";
export const NOTE_COLORS = ["default", "gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"];
const label = (color) => color === "default" ? "None" : color[0].toUpperCase() + color.slice(1);
export function ColorSwatchGrid({ scope, onDone }) {
    const editor = useBlockNoteEditor(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const apply = (kind, color) => {
        if (scope.kind === "selection") {
            if (color === "default")
                editor.removeStyles({ [kind]: color });
            else
                editor.addStyles({ [kind]: color });
        }
        else {
            for (const id of scope.blockIds) {
                const block = editor.getBlock(id);
                if (block && kind in (block.props ?? {}))
                    editor.updateBlock(block, { props: { [kind]: color } });
            }
        }
        onDone?.();
        setTimeout(() => editor.focus());
    };
    return _jsx("div", { className: "one-swatches", role: "group", "aria-label": "Colour", children: ["textColor", "backgroundColor"].map(kind => _jsx("div", { className: "one-swatch-row", role: "group", "aria-label": kind === "textColor" ? "Text colour" : "Highlight", children: NOTE_COLORS.map(color => _jsx("button", { type: "button", className: "one-swatch", "aria-label": `${kind === "textColor" ? "Text" : "Highlight"}: ${label(color)}`, ...(kind === "textColor" ? { "data-text-color": color } : { "data-background-color": color }), onClick: () => apply(kind, color), children: "A" }, color)) }, kind)) });
}
