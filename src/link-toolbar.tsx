"use client"

/**
 * Link toolbar (hover/caret link actions) and the Mod+K link popover.
 * SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Also exports shared floating boundary middleware and 500ms-delay MenuTooltip for sibling
 * pkg:menus surfaces (`insert-menu.tsx`, `selection-toolbar.tsx`).
 */
import type { BlockNoteEditor } from "@blocknote/core"
import { useBlockNoteEditor, useComponentsContext, useEditorState, type LinkToolbarProps } from "@blocknote/react"
import {
  cloneElement, createElement, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState,
  type ChangeEvent, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactElement, type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import { CopyIcon, ExternalLink, Link2, Pencil } from "@phil8-li/open-icon-library/react"
import { TextIcon } from "./editor-icons.tsx"
import { getEditorSurfaceStore, useEditorSurfaceState } from "./editor-surface-state.ts"
import { isComposingKey, NOTE_ICON_SIZE, NOTE_ICON_STROKE } from "./editor-ui.ts"
import { clampMenuViewportPosition, getEditorSafeBoundaryRect, getViewportRect } from "./floating-position.ts"
import { linkSchemaEnabled, requestSelectionLinkPopover } from "./link-controller.tsx"

export { noteSlashMiddleware, noteToolbarMiddleware } from "./floating-position.ts"
export {
  findWordUnderCaret, normalizeLinkUrl, validateLinkUrl, requestSelectionLinkPopover, NoteLinkToolbarController,
} from "./link-controller.tsx"

function safeExternalUrl(inputUrl: string): string {
  try {
    const base = typeof window !== "undefined" ? window.location.href : "https://localhost"
    const parsed = new URL(inputUrl, base)
    if (parsed.protocol !== "javascript:" && parsed.protocol !== "vbscript:") return parsed.href
  } catch { /* fallback below */ }
  return "#"
}

function mergeDescribedBy(existing: string | undefined, added: string | undefined): string | undefined {
  const parts = [existing, added].filter((v): v is string => Boolean(v && v.trim()))
  if (!parts.length) return undefined
  return Array.from(new Set(parts.join(" ").split(/\s+/u))).join(" ")
}

export function getToolbarButtons(container: HTMLElement | null) {
  if (!container) return []
  return Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
    .filter(el => el.offsetParent !== null && !el.disabled && !el.closest(".bn-menu-dropdown"))
}

export function handleToolbarRovingKeyDown(container: HTMLElement | null, event: ReactKeyboardEvent<HTMLElement>) {
  if (!container) return
  const key = event.key
  if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return
  const buttons = getToolbarButtons(container)
  if (buttons.length < 2) return
  const idx = event.target instanceof HTMLButtonElement ? buttons.indexOf(event.target) : -1
  if (idx < 0) return
  event.preventDefault()
  const rtl = getComputedStyle(container.querySelector(".bn-toolbar") ?? container).direction === "rtl"
  const step = (key === "ArrowRight") !== rtl ? 1 : -1
  const next = key === "Home" ? 0 : key === "End" ? buttons.length - 1 : (idx + step + buttons.length) % buttons.length
  buttons[next]?.focus()
}

async function copyUrlToClipboard(url: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url)
      return true
    }
  } catch {
    // Fallback below.
  }
  try {
    const area = document.createElement("textarea")
    area.value = url
    area.style.position = "fixed"
    area.style.opacity = "0"
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand("copy")
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------------------------
// Shared 500ms-delay tooltip (binds aria-describedby directly onto the interactive control)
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
  const anchorRef = useRef<HTMLElement | null>(null)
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

  const onFocusCapture = useCallback((event: ReactFocusEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null
    if (target?.matches?.(":focus-visible")) scheduleOpen()
  }, [scheduleOpen])

  useEffect(() => () => clearTimer(), [clearTimer])

  const isDirectDomElement = isValidElement(children) && typeof children.type === "string"

  // For composite trigger wrappers (e.g., Menu.Trigger / Popover.Trigger), attach aria-describedby directly to the interactive button.
  useLayoutEffect(() => {
    if (isDirectDomElement) return
    const root = anchorRef.current
    if (!root) return
    const interactive = root.querySelector<HTMLElement>("button, a, input, [role='menuitem'], [role='option']")
    if (!interactive) return
    if (interactive.getAttribute("data-one-orig-described") === null) {
      interactive.setAttribute("data-one-orig-described", interactive.getAttribute("aria-describedby") ?? "")
    }
    const base = interactive.getAttribute("data-one-orig-described") || undefined
    const merged = mergeDescribedBy(base, coords ? tooltipId : undefined)
    if (merged) interactive.setAttribute("aria-describedby", merged)
    else interactive.removeAttribute("aria-describedby")
  }, [coords, isDirectDomElement, tooltipId])

  let portalTarget: HTMLElement | null = null
  try {
    portalTarget = editor?.portalElement ?? null
  } catch {
    portalTarget = null
  }
  if (!portalTarget && typeof document !== "undefined") portalTarget = document.body

  const tooltipNode = coords && portalTarget
    ? createPortal(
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
    )
    : null

  if (isDirectDomElement) {
    const childEl = children as ReactElement<Record<string, any>> // eslint-disable-line @typescript-eslint/no-explicit-any
    const childProps = childEl.props
    const origRef = (childEl as unknown as { ref?: ((el: HTMLElement | null) => void) | { current: HTMLElement | null } }).ref
    const mergedRef = (el: HTMLElement | null) => {
      anchorRef.current = el
      if (typeof origRef === "function") origRef(el)
      else if (origRef && typeof origRef === "object") origRef.current = el
    }
    return (
      <>
        {cloneElement(childEl, {
          ref: mergedRef,
          "aria-describedby": mergeDescribedBy(childProps["aria-describedby"] as string | undefined, coords ? tooltipId : undefined),
          onPointerEnter: (e: unknown) => { childProps.onPointerEnter?.(e); scheduleOpen() },
          onPointerLeave: (e: unknown) => { childProps.onPointerLeave?.(e); closeNow() },
          onPointerDown: (e: unknown) => { childProps.onPointerDown?.(e); closeNow() },
          onFocus: (e: ReactFocusEvent<HTMLElement>) => { childProps.onFocus?.(e); onFocusCapture(e) },
          onBlur: (e: unknown) => { childProps.onBlur?.(e); closeNow() },
        })}
        {tooltipNode}
      </>
    )
  }

  return (
    <span
      ref={el => { anchorRef.current = el }}
      className={fullWidth ? "one-tooltip-wrap one-tooltip-wrap-block" : "one-tooltip-wrap"}
      onPointerEnter={scheduleOpen}
      onPointerLeave={closeNow}
      onPointerDown={closeNow}
      onFocus={onFocusCapture}
      onBlur={closeNow}
    >
      {children}
      {tooltipNode}
    </span>
  )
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

export function LinkFormFields({
  initialUrl,
  initialText,
  showTextField,
  isExisting,
  error,
  onClearError,
  onSubmit,
  onUnlink,
  onCancel,
}: {
  initialUrl: string
  initialText: string
  showTextField: boolean
  isExisting: boolean
  error?: string | null
  onClearError?: () => void
  onSubmit: (url: string, text: string) => void
  onUnlink?: () => void
  onCancel: () => void
}) {
  const editor = useBlockNoteEditor()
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
    if (isComposingKey(event.nativeEvent, editor.prosemirrorView)) {
      event.stopPropagation()
      return
    }
    if (event.key === "Enter") {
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
          aria-invalid={Boolean(error) || undefined}
          placeholder={isExisting ? "Edit link" : "Paste or type a link"}
          value={url}
          onChange={(e: ChangeEvent<HTMLInputElement>) => {
            onClearError?.()
            setUrl(e.currentTarget.value)
          }}
          onKeyDown={handleKeyDown}
        />
      </label>
      {onUnlink && (
        <button type="button" className="one-tb-btn" aria-label="Remove link" title="Remove link" onClick={onUnlink}>
          <UnlinkIcon />
        </button>
      )}
      {error && (
        <div className="one-link-error" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Existing-link hover/caret toolbar (rendered inside LinkToolbarController)
// ---------------------------------------------------------------------------------------------

export function NoteLinkToolbar(props: LinkToolbarProps) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const Components = useComponentsContext()
  const surfaceStore = getEditorSurfaceStore(editor)
  const surfaceState = useEditorSurfaceState(editor)
  const isEditable = useEditorState({ editor, selector: ({ editor: ed }) => ed.isEditable })
  const toolbarElRef = useRef<HTMLDivElement | null>(null)
  const editTriggerRef = useRef<HTMLButtonElement | null>(null)
  const ownerTokenRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    ownerTokenRef.current = surfaceStore.acquireSurface("linkOpen")
    return () => {
      surfaceStore.releaseSurface("linkOpen", ownerTokenRef.current)
      ownerTokenRef.current = undefined
    }
  }, [surfaceStore])

  const lastFocusTick = useRef(surfaceState.toolbarFocusTick)
  useEffect(() => {
    if (surfaceState.toolbarFocusTick === lastFocusTick.current) return
    lastFocusTick.current = surfaceState.toolbarFocusTick
    const first = toolbarElRef.current?.querySelector<HTMLButtonElement>("button.one-tb-btn")
    first?.focus()
  }, [surfaceState.toolbarFocusTick])

  if (!Components) return null

  const canModify = isEditable && linkSchemaEnabled(editor)
  const snappedRange = { from: props.range.from, to: props.range.to }
  const snappedDoc = editor.prosemirrorState.doc
  const snappedText = (() => {
    try {
      return snappedDoc.textBetween(snappedRange.from, snappedRange.to)
    } catch {
      return props.text
    }
  })()

  return (
    <div
      ref={toolbarElRef}
      className="one-toolbar-roving"
      onKeyDown={event => {
        if (isComposingKey(event.nativeEvent, editor.prosemirrorView)) event.stopPropagation()
        else handleToolbarRovingKeyDown(toolbarElRef.current, event)
      }}
    >
      <Components.LinkToolbar.Root className="bn-toolbar bn-link-toolbar one-link-toolbar">
        {canModify && (
          <MenuTooltip mainTooltip="Edit link">
            <button
              ref={editTriggerRef}
              type="button"
              className="one-tb-btn one-link-edit-btn"
              aria-label="Edit link"
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                props.setToolbarOpen?.(false)
                requestSelectionLinkPopover(editor, {
                  range: snappedRange,
                  url: props.url,
                  text: props.text,
                  restoreEl: editTriggerRef.current,
                })
              }}
            >
              <Pencil size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
              <span>Edit link</span>
            </button>
          </MenuTooltip>
        )}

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

        <MenuTooltip mainTooltip="Copy link">
          <button
            type="button"
            className="one-tb-btn"
            aria-label="Copy link"
            onClick={() => {
              void copyUrlToClipboard(props.url)
            }}
          >
            <CopyIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
          </button>
        </MenuTooltip>

        {canModify && (
          <MenuTooltip mainTooltip="Remove link">
            <button
              type="button"
              className="one-tb-btn"
              aria-label="Remove link"
              onClick={() => {
                if (!editor.isEditable || editor.prosemirrorView.composing || !linkSchemaEnabled(editor)) return
                const state = editor.prosemirrorState
                if (!state.doc.eq(snappedDoc)) return
                if (snappedRange.from < 0 || snappedRange.to > state.doc.content.size || snappedRange.from > snappedRange.to) return
                if (state.doc.textBetween(snappedRange.from, snappedRange.to) !== snappedText) return
                editor.transact(tr => {
                  const linkMarkType = editor.pmSchema.marks.link
                  if (linkMarkType) tr.removeMark(snappedRange.from, snappedRange.to, linkMarkType).setMeta("preventAutolink", true)
                })
                props.setToolbarOpen?.(false)
                editor.focus()
              }}
            >
              <span aria-hidden="true"><UnlinkIcon /></span>
            </button>
          </MenuTooltip>
        )}
      </Components.LinkToolbar.Root>
    </div>
  )
}

/** Read-only link toolbar allowing readers to open or copy links when the editor is non-editable. */
export function ReadOnlyLinkToolbarHost({ editor }: { editor: BlockNoteEditor<any, any, any> }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const surfaceStore = getEditorSurfaceStore(editor)
  const [hovered, setHovered] = useState<{ url: string; anchorEl: HTMLAnchorElement; pos: { left: number; top: number } } | null>(null)
  const barRef = useRef<HTMLDivElement | null>(null)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const ownerTokenRef = useRef<number | undefined>(undefined)

  const clearClose = () => {
    clearTimeout(closeTimerRef.current)
    closeTimerRef.current = undefined
  }

  const scheduleClose = useCallback(() => {
    clearClose()
    closeTimerRef.current = setTimeout(() => setHovered(null), 220)
  }, [])

  useEffect(() => {
    const dom = editor.domElement
    if (!dom) return
    const openForLink = (anchor: HTMLAnchorElement) => {
      const href = anchor.getAttribute("href")
      if (!href) return
      clearClose()
      const rect = anchor.getBoundingClientRect()
      const safe = getEditorSafeBoundaryRect(editor, 8) ?? getViewportRect(8)
      const pos = clampMenuViewportPosition({
        anchorRect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        menuWidth: 88,
        menuHeight: 40,
        safe,
        placement: "bottom-start",
        gap: 6,
      })
      setHovered({ url: href, anchorEl: anchor, pos: { left: pos.left, top: pos.top } })
    }
    const onMouseOver = (event: MouseEvent) => {
      const a = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null
      if (a && dom.contains(a)) openForLink(a)
    }
    const onMouseOut = (event: MouseEvent) => {
      const from = (event.target as Element | null)?.closest?.("a[href]")
      const to = event.relatedTarget as Node | null
      if (from && (!to || (!from.contains(to) && !barRef.current?.contains(to)))) scheduleClose()
    }
    const onFocusIn = (event: FocusEvent) => {
      const a = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null
      if (a && dom.contains(a)) openForLink(a)
    }
    dom.addEventListener("mouseover", onMouseOver)
    dom.addEventListener("mouseout", onMouseOut)
    dom.addEventListener("focusin", onFocusIn)
    return () => {
      clearClose()
      dom.removeEventListener("mouseover", onMouseOver)
      dom.removeEventListener("mouseout", onMouseOut)
      dom.removeEventListener("focusin", onFocusIn)
    }
  }, [editor, scheduleClose])

  useEffect(() => {
    if (hovered) {
      ownerTokenRef.current = surfaceStore.acquireSurface("linkOpen")
      return () => {
        surfaceStore.releaseSurface("linkOpen", ownerTokenRef.current)
        ownerTokenRef.current = undefined
      }
    }
    surfaceStore.releaseSurface("linkOpen", ownerTokenRef.current)
    ownerTokenRef.current = undefined
    return undefined
  }, [hovered, surfaceStore])

  const portalTarget = editor.portalElement ?? (typeof document !== "undefined" ? document.body : null)
  if (!hovered || !portalTarget) return null

  return createPortal(
    <div
      ref={barRef}
      className="bn-toolbar bn-link-toolbar one-link-toolbar one-readonly-link-toolbar"
      style={{ position: "fixed", left: hovered.pos.left, top: hovered.pos.top }}
      onMouseEnter={clearClose}
      onMouseLeave={scheduleClose}
      onKeyDown={event => {
        if (isComposingKey(event.nativeEvent, editor.prosemirrorView)) return
        if (event.key === "Escape") {
          event.preventDefault()
          setHovered(null)
          hovered.anchorEl.focus()
          return
        }
        handleToolbarRovingKeyDown(barRef.current, event)
      }}
    >
      <MenuTooltip mainTooltip="Open in new tab">
        <button
          type="button"
          className="one-tb-btn"
          aria-label="Open in new tab"
          onClick={() => window.open(safeExternalUrl(hovered.url), "_blank", "noopener,noreferrer")}
        >
          <ExternalLink size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
        </button>
      </MenuTooltip>
      <MenuTooltip mainTooltip="Copy link">
        <button
          type="button"
          className="one-tb-btn"
          aria-label="Copy link"
          onClick={() => { void copyUrlToClipboard(hovered.url) }}
        >
          <CopyIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
        </button>
      </MenuTooltip>
    </div>,
    portalTarget,
  )
}
