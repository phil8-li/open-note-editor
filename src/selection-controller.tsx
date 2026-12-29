"use client"

import { FormattingToolbarExtension, ShowSelectionExtension } from "@blocknote/core/extensions"
import { useBlockNoteEditor, useEditorDOMElement, useExtensionState } from "@blocknote/react"
import { useCallback, useEffect, useState, type ReactNode } from "react"
import { getEditorSurfaceStore } from "./editor-surface-state.ts"
import { lazyComponent } from "./lazy-component.tsx"
import { canComment, COMPACT_TOOLBAR_QUERY, isCommentShortcut } from "./selection-commands.ts"

export type SelectionToolbarProps = {
  /** Called synchronously with the editor's text selection still in place. */
  onComment?: () => void
  /** Host controls, moved into More on narrow desktop windows. */
  toolbarItems?: ReactNode
}

const SelectionBar = /* @__PURE__ */ lazyComponent<SelectionToolbarProps>(() =>
  import("./selection-toolbar.tsx").then(m => m.NoteFormattingToolbarController))

/** Mount inside NoteEditorSurface with formattingToolbar={false} to use the selection bar. */
export function NoteFormattingToolbarController({ onComment, toolbarItems }: SelectionToolbarProps) {
  const editor = useBlockNoteEditor()
  const dom = useEditorDOMElement()
  const show = useExtensionState(FormattingToolbarExtension)
  const [activated, setActivated] = useState(false)
  const [commenting, setCommenting] = useState(false)
  const comment = useCallback(() => {
    setCommenting(true)
    onComment?.()
  }, [onComment])

  // Hosts may focus their composer synchronously or after mounting it in a portal.
  // Only take over once focus leaves the editor and its bar.
  useEffect(() => {
    if (!dom || !commenting) return
    const doc = dom.ownerDocument
    const selection = editor.getExtension(ShowSelectionExtension)
    const toolbar = editor.getExtension(FormattingToolbarExtension)!.store
    let stopHiding: (() => void) | undefined
    const hide = () => { if (toolbar.state) toolbar.setState(false) }
    const sync = () => {
      const active = doc.activeElement
      if (dom.contains(active) || active?.closest(".one-selection-bar-wrap")) {
        if (stopHiding) setCommenting(false)
      } else if (!stopHiding) {
        hide()
        stopHiding = toolbar.subscribe(hide)
        dom.classList.add("one-comment-selection")
        selection?.showSelection(true, "oneComment")
      }
    }
    sync()
    doc.addEventListener("focusin", sync)
    const cancelPending = editor.onSelectionChange(() => { if (!stopHiding) setCommenting(false) })
    return () => {
      cancelPending()
      doc.removeEventListener("focusin", sync)
      if (stopHiding) {
        stopHiding()
        dom.classList.remove("one-comment-selection")
        selection?.showSelection(false, "oneComment")
      }
    }
  }, [commenting, dom, editor])

  useEffect(() => {
    if (show) setActivated(true)
    if (!dom || show || activated) return
    dom.addEventListener("pointerdown", SelectionBar.preload, { once: true, passive: true })
    return () => dom.removeEventListener("pointerdown", SelectionBar.preload)
  }, [activated, dom, show])

  useEffect(() => {
    if (!dom) return
    const keyDown = (event: KeyboardEvent) => {
      if (event.isComposing || editor.prosemirrorView.composing || event.defaultPrevented) return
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
        comment()
      }
    }
    dom.addEventListener("keydown", keyDown, true)
    return () => dom.removeEventListener("keydown", keyDown, true)
  }, [comment, dom, editor, onComment])

  return activated || show ? <SelectionBar onComment={onComment && comment} toolbarItems={toolbarItems} /> : null
}
