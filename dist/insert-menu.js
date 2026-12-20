"use client";
import { jsx as _jsx } from "react/jsx-runtime";
/**
 * Insert (slash) menu. SEAM owned by pkg:menus (one-design/SPEC.md §2). Foundation stub:
 * BlockNote's default slash menu, mounted explicitly so the package can pass `getItems`,
 * a custom `suggestionMenuComponent` and `floatingTransition("menu")`.
 */
import { SuggestionMenuController } from "@blocknote/react";
/** Mounted inside `NoteEditorSurface` (which is rendered with `slashMenu={false}`). */
export function NoteSlashMenuController() {
    return _jsx(SuggestionMenuController, { triggerCharacter: "/", shouldOpen: state => !state.selection.$from.parent.type.isInGroup("tableContent") });
}
