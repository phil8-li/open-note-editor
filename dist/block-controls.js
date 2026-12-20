"use client";
import { jsx as _jsx } from "react/jsx-runtime";
import { SideMenu, SideMenuController, TableHandlesController } from "@blocknote/react";
import { BlockActionsMenu } from "./block-menu.js";
/** Drop indicator options passed to `useCreateNoteEditor`. Stub: BlockNote's default. */
export const NOTE_DROP_CURSOR = undefined;
function NoteSideMenu() {
    return _jsx(SideMenu, { dragHandleMenu: BlockActionsMenu });
}
/** Mounted inside `NoteEditorSurface` (which is rendered with `sideMenu={false}`). */
export function NoteSideMenuController() {
    return _jsx(SideMenuController, { sideMenu: NoteSideMenu });
}
/** Mounted inside `NoteEditorSurface` (which is rendered with `tableHandles={false}`). Stub: defaults. */
export function NoteTableHandlesController() {
    return _jsx(TableHandlesController, {});
}
