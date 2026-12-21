/**
 * Content & reading options: placeholders, read-only semantics, narrow-width justification.
 */
import type { BlockNoteEditor } from "@blocknote/core"
import type { EditorState } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { useLayoutEffect } from "react"
import { FAST_JUSTIFY_PLUGIN_KEY, setFastJustifyMode, type TextJustifyMode } from "./fast-justify.ts"

/**
 * Shared narrow-column justification policy (SPEC §3): under 34em column width, Fast-justify
 * falls back to ragged left alignment; explicit "native-justify" and "left" remain unchanged.
 */
export function effectiveJustification(
  requestedMode: TextJustifyMode,
  contentWidthPx: number,
  fontSizePx: number,
): TextJustifyMode {
  if (requestedMode !== "fast-justify") return requestedMode
  if (contentWidthPx > 0 && fontSizePx > 0 && contentWidthPx < 34 * fontSizePx) {
    return "left"
  }
  return requestedMode
}

export function effectiveJustificationForElement(
  root: HTMLElement | null | undefined,
  requestedMode: TextJustifyMode,
  measuredWidth?: number,
): TextJustifyMode {
  if (!root || requestedMode !== "fast-justify") return requestedMode
  const win = root.ownerDocument?.defaultView
  if (!win || typeof win.getComputedStyle !== "function") return requestedMode
  const style = win.getComputedStyle(root)
  const width = (measuredWidth ?? root.getBoundingClientRect().width)
    - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
    - (parseFloat(style.borderLeftWidth) || 0) - (parseFloat(style.borderRightWidth) || 0)
  const fontSize = parseFloat(style.fontSize || "16") || 16
  return effectiveJustification(requestedMode, width, fontSize)
}

export type NoteContentOptionsInput = { label: string; editable: boolean }

// The root blockGroup opens at position 0, so its first block starts at 1.
// Let ProseMirror own the marker so synchronous transition clones inherit it.
function documentStart({ doc }: EditorState) {
  const first = doc.firstChild?.firstChild
  if (!first) return DecorationSet.empty
  return DecorationSet.create(doc, [
    Decoration.node(1, 1 + first.nodeSize, { "data-one-document-start": "" }),
  ])
}

/** Spread into `useCreateNoteEditor(...)` (creation-time options only). */
export function noteContentOptions({ label, editable }: NoteContentOptionsInput) {
  return {
    animations: false, // Don't install BlockNote's previous-block layout decorations.
    _tiptapOptions: { editorProps: { decorations: documentStart } },
    domAttributes: { editor: { "aria-label": label + " body", role: editable ? "textbox" : "document" } },
    placeholders: {
      emptyDocument: "Title, or just start writing",
      default: "Write, or press / for blocks",
      heading: "Heading",
      bulletListItem: "List",
      numberedListItem: "List",
      toggleListItem: "List",
      checkListItem: "To-do",
      quote: "Quote",
    },
  }
}

const checkItem = '[data-content-type="checkListItem"]'

function setAttribute(element: Element, name: string, value: string | null) {
  if (element.getAttribute(name) === value) return
  if (value === null) element.removeAttribute(name)
  else element.setAttribute(name, value)
}

function observeSemantics(root: HTMLElement, editable: boolean) {
  const popup = root.getAttribute("aria-haspopup")
  const autocomplete = root.getAttribute("aria-autocomplete")
  const syncRoot = () => {
    setAttribute(root, "role", editable ? "textbox" : "document")
    setAttribute(root, "aria-readonly", editable ? null : "true")
    if (!editable) {
      setAttribute(root, "aria-haspopup", null)
      setAttribute(root, "aria-autocomplete", null)
    }
  }

  const syncCheck = (item: Element) => {
    const input = item.querySelector<HTMLInputElement>('input[type="checkbox"]')
    if (!input) return
    const text = item.querySelector(".bn-inline-content")?.textContent?.trim()
    setAttribute(input, "aria-label", text || "To-do")
    setAttribute(input, "aria-disabled", editable ? null : "true")
    if (input.disabled !== !editable) input.disabled = !editable
  }

  // Node views can be replaced without a document change. Only revisit affected items.
  const observer = new MutationObserver(records => {
    const items = new Set<Element>()
    for (const record of records) {
      if (record.target === root) syncRoot()
      const target = record.target instanceof Element ? record.target : record.target.parentElement
      const item = target?.closest(checkItem)
      if (item) items.add(item)
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue
        if (node.matches(checkItem)) items.add(node)
        node.querySelectorAll(checkItem).forEach(child => items.add(child))
      }
    }
    items.forEach(syncCheck)
  })
  syncRoot()
  root.querySelectorAll(checkItem).forEach(syncCheck)
  observer.observe(root, {
    subtree: true, childList: true, characterData: true,
    attributeFilter: ["role", "aria-readonly", "aria-haspopup", "aria-autocomplete", "disabled"],
  })
  return () => {
    observer.disconnect()
    if (!editable) {
      setAttribute(root, "role", "textbox")
      setAttribute(root, "aria-readonly", null)
      setAttribute(root, "aria-haspopup", popup)
      setAttribute(root, "aria-autocomplete", autocomplete)
    }
  }
}

/** Bind to the live view, not the inert copies used by format and landing transitions. */
export function useContentSemantics(
  editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  { editable, textJustify }: { editable: boolean; textJustify: TextJustifyMode },
): void {
  useLayoutEffect(() => {
    let release: (() => void) | undefined
    const detach = () => {
      release?.()
      release = undefined
    }
    const attach = () => {
      detach()
      const root = editor.domElement
      if (!root) return
      const stopSemantics = observeSemantics(root, editable)
      let frame = 0

      const applyWidth = () => {
        frame = 0
        if (!root.isConnected || editor.domElement !== root) return
        const view = editor.prosemirrorView
        if (!view || view.isDestroyed || view.composing || view.dom !== root) return
        const rect = root.getBoundingClientRect()
        if (rect.width <= 0) return
        const mode = effectiveJustificationForElement(root, textJustify, rect.width)
        const state = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)
        if (state && state.mode !== mode) setFastJustifyMode(view, mode)
      }
      // EditorSession applies the requested mode in a later layout effect.
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(applyWidth)
      }
      const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule)
      resize?.observe(root)
      root.addEventListener("compositionend", schedule)
      schedule()
      release = () => {
        stopSemantics()
        resize?.disconnect()
        root.removeEventListener("compositionend", schedule)
        cancelAnimationFrame(frame)
      }
    }

    const offMount = editor.onMount(attach)
    const offUnmount = editor.onUnmount(detach)
    attach()
    return () => {
      offMount()
      offUnmount()
      detach()
    }
  }, [editor, editable, textJustify])
}
