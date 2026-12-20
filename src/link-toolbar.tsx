"use client"

/**
 * Link toolbar (hover/caret link actions) and the Mod+K link popover.
 * SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Also exports shared floating boundary middleware and 500ms-delay MenuTooltip for sibling
 * pkg:menus surfaces (`insert-menu.tsx`, `selection-toolbar.tsx`).
 */
import type { BlockNoteEditor } from "@blocknote/core"
import {
  DEFAULT_LINK_PROTOCOL, FormattingToolbarExtension, LinkToolbarExtension, ShowSelectionExtension, VALID_LINK_PROTOCOLS,
} from "@blocknote/core/extensions"
import {
  LinkToolbarController, PositionPopover, useBlockNoteEditor, useComponentsContext, useEditorDOMElement, useExtension,
  type FloatingUIOptions, type LinkToolbarProps,
} from "@blocknote/react"
import { ExternalLink, Link2, Pencil, Trash2 } from "@phil8-li/open-icon-library/react"
import { TextSelection, type EditorState } from "@tiptap/pm/state"
import {
  createElement, useCallback, useEffect, useId, useMemo, useRef, useState,
  type ChangeEvent, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import { TextIcon } from "./editor-icons.tsx"
import { floatingTransition, isApplePlatform, NOTE_ICON_SIZE, NOTE_ICON_STROKE } from "./editor-ui.ts"

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------------------------

const WORD_CHAR_RE = /[\p{L}\p{N}_-]/u

/** Finds the word surrounding `offset` inside a text string (`""` if cursor is in whitespace/empty). */
export function findWordUnderCaret(text: string, offset: number): { start: number; end: number; word: string } {
  const clamped = Math.max(0, Math.min(offset, text.length))
  const atCursor = clamped < text.length && WORD_CHAR_RE.test(text[clamped]!)
  const beforeCursor = clamped > 0 && WORD_CHAR_RE.test(text[clamped - 1]!)
  if (!atCursor && !beforeCursor) return { start: clamped, end: clamped, word: "" }
  let start = clamped
  let end = clamped
  while (start > 0 && WORD_CHAR_RE.test(text[start - 1]!)) start--
  while (end < text.length && WORD_CHAR_RE.test(text[end]!)) end++
  return { start, end, word: text.slice(start, end) }
}

/** Normalizes a pasted/typed link URL, returning "" for blank or unsafe javascript/vbscript/data inputs. */
export function normalizeLinkUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  if (/^(?:javascript|vbscript|data):/i.test(trimmed)) return ""
  if (trimmed.startsWith("/") || trimmed.startsWith("#") || trimmed.startsWith("./") || trimmed.startsWith("../")) {
    return trimmed
  }
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed)
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase()
    if (VALID_LINK_PROTOCOLS.includes(scheme)) return trimmed
    return ""
  }
  return `${DEFAULT_LINK_PROTOCOL}://${trimmed}`
}

function safeExternalUrl(inputUrl: string): string {
  try {
    const base = typeof window !== "undefined" ? window.location.href : "https://localhost"
    const parsed = new URL(inputUrl, base)
    if (parsed.protocol !== "javascript:" && parsed.protocol !== "vbscript:") return parsed.href
  } catch { /* fallback below */ }
  return "#"
}

function getWordRangeInProseMirror(state: EditorState): { from: number; to: number; text: string } {
  const { $from } = state.selection
  const parent = $from.parent
  if (!parent.isTextblock) return { from: $from.pos, to: $from.pos, text: "" }
  const blockStart = $from.start()
  const caretOffset = $from.parentOffset

  // Group contiguous text nodes so inline marks (bold/italic) within one word stay together.
  let runStart = 0
  let runText = ""
  let found: { startPos: number; text: string } | null = null
  parent.forEach((child, offset) => {
    if (found) return
    if (child.isText) {
      if (!runText) runStart = offset
      runText += child.text ?? ""
      return
    }
    if (caretOffset >= runStart && caretOffset <= offset && runText) {
      found = { startPos: blockStart + runStart, text: runText }
    }
    runText = ""
    runStart = offset + child.nodeSize
  })
  if (!found && runText && caretOffset >= runStart && caretOffset <= parent.content.size) {
    found = { startPos: blockStart + runStart, text: runText }
  }
  if (!found) return { from: $from.pos, to: $from.pos, text: "" }
  const localOffset = caretOffset - (found.startPos - blockStart)
  const word = findWordUnderCaret(found.text, localOffset)
  if (!word.word) return { from: $from.pos, to: $from.pos, text: "" }
  return { from: found.startPos + word.start, to: found.startPos + word.end, text: word.word }
}

// ---------------------------------------------------------------------------------------------
// Shared floating boundary middleware (no @floating-ui/* import)
// ---------------------------------------------------------------------------------------------

type RectBox = { x: number; y: number; left: number; top: number; right: number; bottom: number; width: number; height: number }

function getEditorBoundaryRect(editor: BlockNoteEditor<any, any, any>): RectBox | undefined { // eslint-disable-line @typescript-eslint/no-explicit-any
  const dom = editor.domElement
  const body = dom?.closest<HTMLElement>(".one-body")
  if (!body) return undefined
  const editorRoot = dom?.closest<HTMLElement>(".one-editor")
  const bodyRect = body.getBoundingClientRect()
  const toolbar = editorRoot?.querySelector<HTMLElement>(".one-toolbar")
  const toolbarRect = toolbar?.getBoundingClientRect()
  const top = toolbarRect ? Math.max(bodyRect.top, toolbarRect.bottom) : bodyRect.top
  const bottom = Math.max(top, bodyRect.bottom)
  return {
    x: bodyRect.left,
    y: top,
    left: bodyRect.left,
    top,
    right: bodyRect.right,
    bottom,
    width: Math.max(0, bodyRect.right - bodyRect.left),
    height: Math.max(0, bottom - top),
  }
}

function flipPlacementVertical(placement: string): string {
  if (placement.startsWith("top")) return placement.replace(/^top/, "bottom")
  if (placement.startsWith("bottom")) return placement.replace(/^bottom/, "top")
  return placement
}

/**
 * Plain Floating UI middleware array: 8px offset, flip within `.one-body` + viewport (never
 * overlapping `.one-toolbar`), and shift with 8px padding and 8px viewport insets.
 */
export function noteToolbarMiddleware(
  editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  distance = 8,
  padding = 8,
): NonNullable<NonNullable<FloatingUIOptions["useFloatingOptions"]>["middleware"]> {
  return [
    {
      name: "oneOffset",
      fn(state: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
        const side = String(state.placement).split("-")[0]
        if (side === "top") return { y: state.y - distance }
        if (side === "bottom") return { y: state.y + distance }
        if (side === "left") return { x: state.x - distance }
        if (side === "right") return { x: state.x + distance }
        return {}
      },
    },
    {
      name: "oneFlip",
      async fn(state: any): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
        const boundary = getEditorBoundaryRect(editor)
        const prev = state.middlewareData?.oneFlip
        if (prev?.done) return {}
        const overflow = await state.platform.detectOverflow(state, {
          ...(boundary ? { boundary } : {}),
          rootBoundary: "viewport",
          padding,
        })
        const side = String(state.placement).split("-")[0]
        const primaryOverflow = side === "top" ? overflow.top : side === "bottom" ? overflow.bottom : 0
        if (!prev?.triedOpposite) {
          if (primaryOverflow <= 0) return { data: { done: true } }
          const opposite = flipPlacementVertical(String(state.placement))
          if (opposite === state.placement) return { data: { done: true } }
          return {
            data: { triedOpposite: true, initialPlacement: state.placement, initialOverflow: primaryOverflow },
            reset: { placement: opposite },
          }
        }
        // If opposite side overflows strictly more than the original side, revert.
        if (primaryOverflow > prev.initialOverflow) {
          return {
            data: { done: true },
            reset: { placement: prev.initialPlacement },
          }
        }
        return { data: { done: true } }
      },
    },
    {
      name: "oneShift",
      async fn(state: any): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
        const boundary = getEditorBoundaryRect(editor)
        let x = state.x as number
        let y = state.y as number
        if (boundary) {
          const bd = await state.platform.detectOverflow(
            { ...state, x, y },
            { boundary, rootBoundary: "viewport", padding },
          )
          if (bd.left > 0) x += bd.left
          else if (bd.right > 0) x -= bd.right
        }
        const vp = await state.platform.detectOverflow(
          { ...state, x, y },
          { rootBoundary: "viewport", padding },
        )
        if (vp.left > 0) x += vp.left
        else if (vp.right > 0) x -= vp.right
        if (vp.top > 0) y += vp.top
        else if (vp.bottom > 0) y -= vp.bottom
        return { x, y }
      },
    },
  ]
}

/**
 * Floating UI middleware for the insert/slash menu: 6px offset, bottom-start preference with
 * vertical flip inside `.one-body` (never overlapping `.one-toolbar`), 8px viewport shift, and a
 * `--one-slash-max-h` height cap equal to the available space.
 */
export function noteSlashMiddleware(
  editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  distance = 6,
  padding = 8,
): NonNullable<NonNullable<FloatingUIOptions["useFloatingOptions"]>["middleware"]> {
  return [
    ...noteToolbarMiddleware(editor, distance, padding),
    {
      name: "oneSlashSize",
      fn(state: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
        const boundary = getEditorBoundaryRect(editor)
        const side = String(state.placement).split("-")[0]
        const winH = typeof window !== "undefined" ? window.innerHeight : 900
        let available = winH - padding * 2
        if (side === "bottom") {
          const maxBottom = Math.min(boundary ? boundary.bottom - padding : winH - padding, winH - padding)
          available = Math.max(120, Math.floor(maxBottom - Number(state.y)))
        } else if (side === "top") {
          const minTop = Math.max(boundary ? boundary.top + padding : padding, padding)
          const refY = Number(state.rects?.reference?.y ?? state.y)
          available = Math.max(120, Math.floor(refY - distance - minTop))
        }
        const floating = state.elements?.floating as HTMLElement | undefined
        if (floating) {
          floating.style.setProperty("--one-slash-max-h", `${available}px`)
        }
        return {}
      },
    },
  ]
}

// ---------------------------------------------------------------------------------------------
// Shared 500ms-delay tooltip (rendered into editor.portalElement so .one-editor CSS applies)
// ---------------------------------------------------------------------------------------------

export function MenuTooltip({
  mainTooltip,
  secondaryTooltip,
  placement = "top",
  fullWidth = false,
  disabled = false,
  children,
}: {
  mainTooltip: string
  secondaryTooltip?: string
  placement?: "top" | "bottom" | "right"
  fullWidth?: boolean
  disabled?: boolean
  children: ReactNode
}) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const anchorRef = useRef<HTMLSpanElement>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [coords, setCoords] = useState<{ left: number; top: number; place: "top" | "bottom" | "right" | "left" } | null>(null)
  const tooltipId = useId()

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const closeNow = useCallback(() => {
    clearTimer()
    setCoords(null)
  }, [clearTimer])

  const openFromAnchor = useCallback(() => {
    const el = anchorRef.current
    if (!el || typeof window === "undefined") return
    const rect = el.getBoundingClientRect()
    if (!rect.width && !rect.height) return
    if (placement === "right") {
      const preferRight = rect.right + 180 < window.innerWidth
      setCoords({
        left: preferRight ? rect.right + 8 : Math.max(8, rect.left - 8),
        top: Math.max(8, Math.min(window.innerHeight - 36, rect.top + rect.height / 2)),
        place: preferRight ? "right" : "left",
      })
      return
    }
    const useBottom = placement === "bottom" || rect.top < 48
    setCoords({
      left: Math.max(16, Math.min(window.innerWidth - 16, rect.left + rect.width / 2)),
      top: useBottom ? rect.bottom + 6 : rect.top - 6,
      place: useBottom ? "bottom" : "top",
    })
  }, [placement])

  const scheduleOpen = useCallback(() => {
    if (disabled) return
    clearTimer()
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      openFromAnchor()
    }, 500)
  }, [clearTimer, disabled, openFromAnchor])

  useEffect(() => {
    if (disabled) closeNow()
  }, [closeNow, disabled])

  const onFocus = useCallback((event: ReactFocusEvent<HTMLSpanElement>) => {
    const target = event.target as HTMLElement | null
    if (target?.matches?.(":focus-visible")) scheduleOpen()
  }, [scheduleOpen])

  useEffect(() => () => clearTimer(), [clearTimer])

  let portalTarget: HTMLElement | null = null
  try {
    portalTarget = editor?.portalElement ?? null
  } catch {
    portalTarget = null
  }
  if (!portalTarget && typeof document !== "undefined") portalTarget = document.body

  return (
    <span
      ref={anchorRef}
      className={fullWidth ? "one-tooltip-wrap one-tooltip-wrap-block" : "one-tooltip-wrap"}
      aria-describedby={coords ? tooltipId : undefined}
      onPointerEnter={scheduleOpen}
      onPointerLeave={closeNow}
      onPointerDown={closeNow}
      onFocus={onFocus}
      onBlur={closeNow}
    >
      {children}
      {coords && portalTarget && createPortal(
        <div
          id={tooltipId}
          role="tooltip"
          className="bn-tooltip one-tooltip"
          data-placement={coords.place}
          style={{ left: `${coords.left}px`, top: `${coords.top}px` }}
        >
          <span>{mainTooltip}</span>
          {secondaryTooltip && <kbd className="one-kbd one-tooltip-shortcut">{secondaryTooltip}</kbd>}
        </div>,
        portalTarget,
      )}
    </span>
  )
}

// ---------------------------------------------------------------------------------------------
// Link form & selection Mod-K bridge
// ---------------------------------------------------------------------------------------------

const OPEN_LINK_EVENT = "one:open-link-editor"

/** Opens the anchored link popover for the current selection (used by Selection bar's link button). */
export function requestSelectionLinkPopover(editor: BlockNoteEditor<any, any, any>): void { // eslint-disable-line @typescript-eslint/no-explicit-any
  editor.domElement?.dispatchEvent(new CustomEvent(OPEN_LINK_EVENT, { bubbles: false }))
}

const UnlinkIcon = ({ size = NOTE_ICON_SIZE, strokeWidth = NOTE_ICON_STROKE }: { size?: number; strokeWidth?: number }) =>
  createElement("svg", {
    xmlns: "http://www.w3.org/2000/svg",
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    fill: "none",
    stroke: "currentColor",
    strokeWidth,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
  },
    createElement("path", { d: "m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71" }),
    createElement("path", { d: "m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71" }),
    createElement("line", { x1: "8", y1: "2", x2: "8", y2: "5" }),
    createElement("line", { x1: "2", y1: "8", x2: "5", y2: "8" }),
    createElement("line", { x1: "16", y1: "19", x2: "16", y2: "22" }),
    createElement("line", { x1: "19", y1: "16", x2: "22", y2: "16" }),
  )

function LinkFormFields({
  initialUrl,
  initialText,
  showTextField,
  isExisting,
  onSubmit,
  onCancel,
}: {
  initialUrl: string
  initialText: string
  showTextField: boolean
  isExisting: boolean
  onSubmit: (url: string, text: string) => void
  onCancel: () => void
}) {
  const [url, setUrl] = useState(initialUrl)
  const [text, setText] = useState(initialText)
  const urlInputRef = useRef<HTMLInputElement>(null)
  const textInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setUrl(initialUrl)
    setText(initialText)
  }, [initialUrl, initialText])

  useEffect(() => {
    const focusTarget = showTextField && !initialText ? textInputRef.current : urlInputRef.current
    requestAnimationFrame(() => focusTarget?.focus())
  }, [initialText, showTextField])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      onSubmit(url, text)
      return
    }
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
  }

  return (
    <div className="one-link-form" role="group" aria-label={isExisting ? "Edit link" : "Add link"}>
      {showTextField && (
        <label className="one-link-field">
          <span className="one-link-field-icon" aria-hidden="true">
            <TextIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />
          </span>
          <input
            ref={textInputRef}
            type="text"
            name="title"
            className="one-link-input"
            aria-label="Text"
            placeholder="Link text"
            value={text}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setText(e.currentTarget.value)}
            onKeyDown={handleKeyDown}
          />
        </label>
      )}
      <label className="one-link-field">
        <span className="one-link-field-icon" aria-hidden="true">
          <Link2 size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />
        </span>
        <input
          ref={urlInputRef}
          type="text"
          name="url"
          className="one-link-input"
          aria-label="URL"
          placeholder={isExisting ? "Edit link" : "Paste or type a link"}
          value={url}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setUrl(e.currentTarget.value)}
          onKeyDown={handleKeyDown}
        />
      </label>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Existing-link hover/caret toolbar (rendered inside LinkToolbarController)
// ---------------------------------------------------------------------------------------------

function NoteLinkToolbar(props: LinkToolbarProps) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const Components = useComponentsContext()
  const { editLink, deleteLink } = useExtension(LinkToolbarExtension)
  const [editing, setEditing] = useState(false)

  const setOpen = useCallback((open: boolean) => {
    setEditing(open)
    props.setToolbarPositionFrozen?.(open)
  }, [props])

  const restoreCaret = useCallback(() => {
    setOpen(false)
    requestAnimationFrame(() => editor.focus())
  }, [editor, setOpen])

  if (!Components) return null

  return (
    <Components.LinkToolbar.Root className="bn-toolbar bn-link-toolbar one-link-toolbar">
      <Components.Generic.Popover.Root open={editing} onOpenChange={setOpen}>
        <MenuTooltip mainTooltip="Edit link" disabled={editing}>
          <Components.Generic.Popover.Trigger>
            <button
              type="button"
              className="one-tb-btn one-link-edit-btn"
              aria-label="Edit link"
              aria-expanded={editing}
              onClick={() => setOpen(!editing)}
            >
              <Pencil size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
              <span>Edit link</span>
            </button>
          </Components.Generic.Popover.Trigger>
        </MenuTooltip>
        <Components.Generic.Popover.Content className="bn-popover-content bn-form-popover one-link-popover" variant="form-popover">
          <LinkFormFields
            initialUrl={props.url}
            initialText={props.text}
            showTextField={true}
            isExisting={true}
            onSubmit={(nextUrl, nextText) => {
              const normalized = normalizeLinkUrl(nextUrl)
              if (!normalized) {
                deleteLink(props.range.from)
              } else {
                editLink(normalized, nextText || normalized, props.range.from)
              }
              setOpen(false)
              props.setToolbarOpen?.(false)
            }}
            onCancel={restoreCaret}
          />
        </Components.Generic.Popover.Content>
      </Components.Generic.Popover.Root>

      <MenuTooltip mainTooltip="Open in new tab">
        <button
          type="button"
          className="one-tb-btn"
          aria-label="Open in new tab"
          onClick={() => {
            window.open(safeExternalUrl(props.url), "_blank", "noopener,noreferrer")
          }}
        >
          <ExternalLink size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
        </button>
      </MenuTooltip>

      <MenuTooltip mainTooltip="Remove link">
        <button
          type="button"
          className="one-tb-btn"
          aria-label="Remove link"
          onClick={() => {
            deleteLink(props.range.from)
            props.setToolbarOpen?.(false)
          }}
        >
          <span aria-hidden="true"><UnlinkIcon /></span>
        </button>
      </MenuTooltip>
    </Components.LinkToolbar.Root>
  )
}

// ---------------------------------------------------------------------------------------------
// Mod-K & Selection link popover host + LinkToolbarController
// ---------------------------------------------------------------------------------------------

type LinkDraft = {
  range: { from: number; to: number }
  restoreSelection: { from: number; to: number }
  text: string
  url: string
  twoFields: boolean
  isExisting: boolean
}

function linkSchemaEnabled(editor: BlockNoteEditor<any, any, any>): boolean { // eslint-disable-line @typescript-eslint/no-explicit-any
  return "link" in editor.schema.inlineContentSchema && editor.schema.inlineContentSchema.link === "link"
}

function captureLinkDraft(editor: BlockNoteEditor<any, any, any>): LinkDraft | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!editor.isEditable || !linkSchemaEnabled(editor)) return null
  const state = editor.prosemirrorState
  const { selection } = state
  if (selection.$from.parent.type.spec.code) return null

  const blocks = editor.getSelection()?.blocks || [editor.getTextCursorPosition().block]
  if (!blocks.some(b => b.content !== undefined)) return null

  if (selection.empty) {
    const existing = editor.getLinkMarkAtPos(selection.from)
    if (existing) {
      return {
        range: { from: existing.from, to: existing.to },
        restoreSelection: { from: selection.from, to: selection.to },
        text: existing.text,
        url: existing.href,
        twoFields: true,
        isExisting: true,
      }
    }
    const word = getWordRangeInProseMirror(state)
    return {
      range: { from: word.from, to: word.to },
      restoreSelection: { from: selection.from, to: selection.to },
      text: word.text,
      url: "",
      twoFields: true,
      isExisting: false,
    }
  }

  const existingUrl = editor.getSelectedLinkUrl() ?? ""
  return {
    range: { from: selection.from, to: selection.to },
    restoreSelection: { from: selection.from, to: selection.to },
    text: editor.getSelectedText(),
    url: existingUrl,
    twoFields: false,
    isExisting: Boolean(existingUrl),
  }
}

/** Mounted inside `NoteEditorSurface` (which is rendered with `linkToolbar={false}`). */
export function NoteLinkToolbarController() {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const editorDOMElement = useEditorDOMElement()
  const formattingToolbar = useExtension(FormattingToolbarExtension)
  const { showSelection } = useExtension(ShowSelectionExtension)
  const [draft, setDraft] = useState<LinkDraft | null>(null)

  const openDraft = useCallback(() => {
    const next = captureLinkDraft(editor)
    if (!next) return
    formattingToolbar?.store.setState(false)
    setDraft(next)
  }, [editor, formattingToolbar])

  useEffect(() => {
    showSelection(Boolean(draft), "oneLinkPopover")
    return () => showSelection(false, "oneLinkPopover")
  }, [draft, showSelection])

  // Mod-K (Cmd+K on Apple, Ctrl+K elsewhere) and selection-bar link button trigger.
  useEffect(() => {
    if (!editorDOMElement) return
    const apple = isApplePlatform()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.shiftKey || event.repeat) return
      const mod = apple ? (event.metaKey && !event.ctrlKey) : (event.ctrlKey || event.metaKey)
      if (!mod || event.key.toLowerCase() !== "k") return
      if (!editor.isEditable || !linkSchemaEnabled(editor)) return
      event.preventDefault()
      event.stopPropagation()
      openDraft()
    }
    const onOpenEvent = () => {
      openDraft()
    }
    editorDOMElement.addEventListener("keydown", onKeyDown, true)
    editorDOMElement.addEventListener(OPEN_LINK_EVENT, onOpenEvent)
    return () => {
      editorDOMElement.removeEventListener("keydown", onKeyDown, true)
      editorDOMElement.removeEventListener(OPEN_LINK_EVENT, onOpenEvent)
    }
  }, [editor, editorDOMElement, openDraft])

  const restoreCaret = useCallback((target: LinkDraft) => {
    setDraft(null)
    editor.transact(tr => {
      const max = tr.doc.content.size
      const from = Math.min(target.restoreSelection.from, max)
      const to = Math.min(target.restoreSelection.to, max)
      tr.setSelection(TextSelection.create(tr.doc, from, to))
    })
    requestAnimationFrame(() => editor.focus())
  }, [editor])

  const applyDraft = useCallback((target: LinkDraft, rawUrl: string, rawText: string) => {
    const normalized = normalizeLinkUrl(rawUrl)
    setDraft(null)
    if (!normalized) {
      if (target.isExisting) {
        editor.transact(tr => {
          const linkMarkType = editor.pmSchema.marks.link
          if (linkMarkType) tr.removeMark(target.range.from, target.range.to, linkMarkType).setMeta("preventAutolink", true)
        })
      }
      requestAnimationFrame(() => editor.focus())
      return
    }
    const linkMark = editor.pmSchema.mark("link", { href: normalized })
    const displayText = rawText.trim() ? rawText : normalized
    editor.transact(tr => {
      if (target.twoFields) {
        const existingText = tr.doc.textBetween(target.range.from, target.range.to)
        if (displayText !== existingText) {
          tr.insertText(displayText, target.range.from, target.range.to)
        }
        const linkEnd = target.range.from + displayText.length
        tr.addMark(target.range.from, linkEnd, linkMark)
        tr.setSelection(TextSelection.create(tr.doc, linkEnd))
      } else {
        tr.addMark(target.range.from, target.range.to, linkMark)
        tr.setSelection(TextSelection.create(tr.doc, target.range.from, target.range.to))
      }
    })
    requestAnimationFrame(() => editor.focus())
  }, [editor])

  const linkToolbarFloating = useMemo<FloatingUIOptions>(() => ({
    useFloatingOptions: {
      ...(draft ? { open: false } : {}),
      placement: "bottom-start",
      middleware: noteToolbarMiddleware(editor),
    },
    useTransitionStylesProps: floatingTransition("toolbar"),
  }), [draft, editor])

  const draftFloating = useMemo<FloatingUIOptions>(() => ({
    useFloatingOptions: {
      open: Boolean(draft),
      onOpenChange: (open, _event, reason) => {
        if (open) return
        if (reason === "escape-key" && draft) restoreCaret(draft)
        else setDraft(null)
      },
      placement: "bottom-start",
      middleware: noteToolbarMiddleware(editor),
    },
    useTransitionStylesProps: floatingTransition("toolbar"),
    focusManagerProps: { disabled: true },
    elementProps: { style: { zIndex: 55 } },
  }), [draft, editor, restoreCaret])

  return (
    <>
      <LinkToolbarController linkToolbar={NoteLinkToolbar} floatingUIOptions={linkToolbarFloating} />
      <PositionPopover position={draft?.range} {...draftFloating}>
        {draft && (
          <div className="bn-form-popover one-link-popover">
            <LinkFormFields
              initialUrl={draft.url}
              initialText={draft.text}
              showTextField={draft.twoFields}
              isExisting={draft.isExisting}
              onSubmit={(u, t) => applyDraft(draft, u, t)}
              onCancel={() => restoreCaret(draft)}
            />
          </div>
        )}
      </PositionPopover>
    </>
  )
}
