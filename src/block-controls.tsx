"use client"

/**
 * Side menu (+ and grip) and drag & drop feedback. SEAM owned by pkg:block-handles
 * (one-design/SPEC.md §4). Foundation stub: BlockNote's default side menu, with the grip opening
 * `BlockActionsMenu` (pkg:block-menu).
 */
import type { DropCursorOptions } from "@blocknote/core/extensions"
import { SideMenu, SideMenuController, TableHandlesController } from "@blocknote/react"
import { BlockActionsMenu } from "./block-menu.tsx"

/** Drop indicator options passed to `useCreateNoteEditor`. Stub: BlockNote's default. */
export const NOTE_DROP_CURSOR: DropCursorOptions | undefined = undefined

function NoteSideMenu() {
  return <SideMenu dragHandleMenu={BlockActionsMenu} />
}

/** Mounted inside `NoteEditorSurface` (which is rendered with `sideMenu={false}`). */
export function NoteSideMenuController() {
  return <SideMenuController sideMenu={NoteSideMenu} />
}

/** Mounted inside `NoteEditorSurface` (which is rendered with `tableHandles={false}`). Stub: defaults. */
export function NoteTableHandlesController() {
  return <TableHandlesController />
}
