"use client"

import { FormattingToolbarExtension } from "@blocknote/core/extensions"
import { useBlockNoteEditor, useEditorDOMElement, useExtensionState } from "@blocknote/react"
import { useEffect, useState, type ReactNode } from "react"
import { getEditorSurfaceStore } from "./editor-surface-state.ts"
import { isComposingKey } from "./editor-ui.ts"
import { lazyComponent } from "./lazy-component.tsx"
import { canComment, COMPACT_TOOLBAR_QUERY, isCommentShortcut } from "./selection-commands.ts"

export type SelectionToolbarProps = {
  /** Called synchronously with the editor's text selection still in place. */
  onComment?: () => void
  /** Host controls, moved into More on narrow desktop panes. */
  toolbarItems?: ReactNode
  /** Use the visible part of this pane for the selection bar's layout and position. */
  boundary?: HTMLElement | null
}

const SelectionBar = /* @__PURE__ */ lazyComponent<SelectionToolbarProps>(() =>
  import("./selection-toolbar.tsx").then(m => m.NoteFormattingToolbarController))

/** Mount inside NoteEditorSurface with formattingToolbar={false} to use the selection bar. */
export function NoteFormattingToolbarController(props: SelectionToolbarProps) {
  const { onComment } = props
  const editor = useBlockNoteEditor()
  const dom = useEditorDOMElement()
  const show = useExtensionState(FormattingToolbarExtension)
  const [activated, setActivated] = useState(false)

  useEffect(() => {
    if (show) setActivated(true)
    if (!dom || show || activated) return
    dom.addEventListener("pointerdown", SelectionBar.preload, { once: true, passive: true })
    return () => dom.removeEventListener("pointerdown", SelectionBar.preload)
  }, [activated, dom, show])

  useEffect(() => {
    if (!dom) return
    const keyDown = (event: KeyboardEvent) => {
      if (isComposingKey(event, editor.prosemirrorView) || event.defaultPrevented) return
      if (event.key === "F10" && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        const store = getEditorSurfaceStore(editor)
        if (!store.getState().selectionOpen) return
        event.preventDefault()
        event.stopPropagation()
        store.requestToolbarFocus()
      } else if (onComment && isCommentShortcut(event) && !matchMedia(COMPACT_TOOLBAR_QUERY).matches
        && canComment(editor.prosemirrorState)) {
        event.preventDefault()
        event.stopPropagation()
        onComment()
      }
    }
    dom.addEventListener("keydown", keyDown, true)
    return () => dom.removeEventListener("keydown", keyDown, true)
  }, [dom, editor, onComment])

  return activated || show ? <SelectionBar {...props} /> : null
}
