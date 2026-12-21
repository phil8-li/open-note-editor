"use client"

import { FormattingToolbarExtension, SuggestionMenu } from "@blocknote/core/extensions"
import { useBlockNoteEditor, useEditorDOMElement, useExtension, useExtensionState } from "@blocknote/react"
import { useEffect, useState } from "react"
import { useEditorSurfaceState } from "./editor-surface-state.ts"
import { createNoteKeyboardExtension } from "./keyboard.ts"
import { lazyComponent } from "./lazy-component.tsx"

export { NoteLinkToolbarController } from "./link-controller.tsx"

const BlockHost = /* @__PURE__ */ lazyComponent(() => import("./block-menu.tsx").then(m => m.BlockMenuPopover))
const SelectionBar = /* @__PURE__ */ lazyComponent(() => import("./selection-toolbar.tsx").then(m => m.NoteFormattingToolbarController))
const SlashMenu = /* @__PURE__ */ lazyComponent(() => import("./insert-menu.tsx").then(m => m.NoteSlashMenuController))

export const preloadBlockMenu = BlockHost.preload
export const preloadSlashMenu = SlashMenu.preload

// After first use retain the controller: it owns exit motion, focus restoration and surface cleanup.
function useActivated(open: boolean) {
  const [activated, setActivated] = useState(open)
  useEffect(() => { if (open) setActivated(true) }, [open])
  return activated || open
}

export function NoteBlockMenuHost() {
  const editor = useBlockNoteEditor()
  const { blockMenu } = useEditorSurfaceState(editor)
  const selectedBlockId = useExtensionState(createNoteKeyboardExtension, {
    selector: state => state?.selectedBlockId ?? null,
  })
  const activated = useActivated(blockMenu.open)
  return <>
    <div className="one-sr-only" aria-live="polite">
      {selectedBlockId ? "Block selected. Press Enter for actions, Backspace or Delete to remove, or Escape again to exit the editor." : ""}
    </div>
    {activated && <BlockHost />}
  </>
}

export function NoteFormattingToolbarController() {
  const dom = useEditorDOMElement()
  const show = useExtensionState(FormattingToolbarExtension)
  const activated = useActivated(Boolean(show))
  useEffect(() => {
    if (!dom || activated) return
    // Begin the load while the user is still dragging the selection.
    dom.addEventListener("pointerdown", SelectionBar.preload, { once: true, passive: true })
    return () => dom.removeEventListener("pointerdown", SelectionBar.preload)
  }, [activated, dom])
  return activated ? <SelectionBar /> : null
}

export function NoteSlashMenuController() {
  const dom = useEditorDOMElement()
  const suggestionMenu = useExtension(SuggestionMenu)
  const show = useExtensionState(SuggestionMenu, {
    selector: state => state?.triggerCharacter === "/" && state.show,
  })
  const activated = useActivated(Boolean(show))
  useEffect(() => {
    // BlockNote registers triggers in a map keyed by character; register before the first keystroke.
    suggestionMenu.addSuggestionMenu({
      triggerCharacter: "/",
      shouldOpen: state => !state.selection.$from.parent.type.isInGroup("tableContent"),
    })
    return () => suggestionMenu.removeSuggestionMenu("/")
  }, [suggestionMenu])
  useEffect(() => {
    if (!dom || activated) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/") return
      if (event.metaKey || event.ctrlKey) preloadBlockMenu()
      else preloadSlashMenu()
    }
    dom.addEventListener("keydown", onKeyDown, true)
    return () => dom.removeEventListener("keydown", onKeyDown, true)
  }, [activated, dom])
  return activated ? <SlashMenu /> : null
}
