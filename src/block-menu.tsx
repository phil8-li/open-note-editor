"use client"

/**
 * Block actions menu, opened by clicking the side-menu grip (and, later, Mod+/ from the caret).
 * SEAM owned by pkg:block-menu (one-design/SPEC.md §2). Foundation stub: BlockNote's default items.
 * Must render inside BlockNote's `Components.Generic.Menu.Dropdown` so it inherits the shared menu
 * styling owned by pkg:menus.
 */
import { DragHandleMenu } from "@blocknote/react"
import type { ReactNode } from "react"

export function BlockActionsMenu(props: { children?: ReactNode }) {
  return <DragHandleMenu {...props} />
}

/**
 * Always-mounted host for keyboard-opened block actions (Mod+/ from the caret, Enter on a selected
 * block), rendered inside `NoteEditorSurface`. Stub: renders nothing.
 */
export function NoteBlockMenuHost() {
  return null
}
