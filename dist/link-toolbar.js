"use client";
import { jsx as _jsx } from "react/jsx-runtime";
/**
 * Link toolbar (hover/edit link) and the Mod+K link field. SEAM owned by pkg:menus
 * (one-design/SPEC.md §2). Foundation stub: BlockNote's default link toolbar.
 */
import { LinkToolbarController } from "@blocknote/react";
/** Mounted inside `NoteEditorSurface` (which is rendered with `linkToolbar={false}`). */
export function NoteLinkToolbarController() {
    return _jsx(LinkToolbarController, {});
}
