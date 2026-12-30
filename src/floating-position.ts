import { useEffect, useMemo, useState } from "react"
import type { BlockNoteEditor } from "@blocknote/core"
import type { FloatingUIOptions } from "@blocknote/react"
import { prefersReducedMotion } from "./reduced-motion.ts"
import { floatingTransition, type FloatingMotionKind } from "./editor-ui.ts"

/** Reactive `prefers-reduced-motion` hook subscribing to OS/media-query changes. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => prefersReducedMotion())
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
    setReduced(mq.matches)
    const onChange = () => setReduced(mq.matches)
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange)
      return () => mq.removeEventListener("change", onChange)
    }
    return undefined
  }, [])
  return reduced
}

/** Reactive `useTransitionStylesProps` for BlockNote controllers honoring reduced-motion changes. */
export function useFloatingTransition(kind: FloatingMotionKind): NonNullable<FloatingUIOptions["useTransitionStylesProps"]> {
  const reduced = usePrefersReducedMotion()
  return useMemo(() => floatingTransition(kind, reduced), [kind, reduced])
}

export type RectBox = {
  x: number
  y: number
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

function makeRect(left: number, top: number, right: number, bottom: number): RectBox {
  const safeRight = Math.max(left, right)
  const safeBottom = Math.max(top, bottom)
  return {
    x: left,
    y: top,
    left,
    top,
    right: safeRight,
    bottom: safeBottom,
    width: safeRight - left,
    height: safeBottom - top,
  }
}

export function intersectRects(a: RectBox, b: RectBox): RectBox {
  return makeRect(
    Math.max(a.left, b.left),
    Math.max(a.top, b.top),
    Math.min(a.right, b.right),
    Math.min(a.bottom, b.bottom),
  )
}

export function getViewportRect(padding = 0): RectBox {
  if (typeof window === "undefined") {
    return makeRect(padding, padding, 1280 - padding, 900 - padding)
  }
  const vv = window.visualViewport
  const left = (vv?.offsetLeft ?? 0) + padding
  const top = (vv?.offsetTop ?? 0) + padding
  const width = vv?.width ?? window.innerWidth
  const height = vv?.height ?? window.innerHeight
  return makeRect(left, top, left + Math.max(0, width - padding * 2), top + Math.max(0, height - padding * 2))
}

function getScrollportRect(start: HTMLElement | undefined, padding: number, startRect?: DOMRect): RectBox {
  let { left, right, top, bottom } = getViewportRect(padding)
  if (!start) return makeRect(left, top, right, bottom)
  const win = start.ownerDocument.defaultView
  let ancestor: HTMLElement | null = start
  while (ancestor && ancestor !== start.ownerDocument.documentElement) {
    const cs = win?.getComputedStyle(ancestor)
    if (cs) {
      const ovX = cs.overflowX
      const ovY = cs.overflowY
      const clipX = ovX === "hidden" || ovX === "clip" || ovX === "auto" || ovX === "scroll"
      const clipY = ovY === "hidden" || ovY === "clip" || ovY === "auto" || ovY === "scroll"
      if (clipX || clipY) {
        const ar = ancestor === start && startRect ? startRect : ancestor.getBoundingClientRect()
        if (clipX) {
          const scale = ancestor.offsetWidth ? ar.width / ancestor.offsetWidth : 1
          const edge = ar.left + (ancestor.clientLeft ?? 0) * scale
          left = Math.max(left, edge + padding)
          right = Math.min(right, (ancestor.clientWidth ? edge + ancestor.clientWidth * scale : ar.right) - padding)
        }
        if (clipY) {
          const scale = ancestor.offsetHeight ? ar.height / ancestor.offsetHeight : 1
          const edge = ar.top + (ancestor.clientTop ?? 0) * scale
          top = Math.max(top, edge + padding)
          bottom = Math.min(bottom, (ancestor.clientHeight ? edge + ancestor.clientHeight * scale : ar.bottom) - padding)
        }
      }
    }
    ancestor = ancestor.parentElement
  }
  return makeRect(left, top, right, bottom)
}

function belowToolbar(rect: RectBox, root?: HTMLElement | null) {
  const toolbar = root?.querySelector<HTMLElement>(".one-toolbar")?.getBoundingClientRect()
  return toolbar && toolbar.height > 0 && toolbar.bottom > 0
    ? makeRect(rect.left, Math.max(rect.top, toolbar.bottom + 4), rect.right, rect.bottom)
    : rect
}

// The text column can be narrower than the editor. Use the same horizontal
// bounds for choosing controls and for shifting the floating surface.
export function getSelectionBoundary(dom: HTMLElement | undefined, padding = 8, boundary?: HTMLElement | null): RectBox {
  const root = dom?.closest<HTMLElement>(".one-editor")
  if (boundary) {
    const rect = boundary.getBoundingClientRect()
    return intersectRects(rect, belowToolbar(getScrollportRect(boundary, padding, rect), root))
  }
  const pane = (root ?? dom)?.getBoundingClientRect()
  const port = belowToolbar(getScrollportRect(dom, padding, root ? undefined : pane), root)
  if (!pane) return port
  return makeRect(Math.max(port.left, pane.left), port.top, Math.min(port.right, pane.right), port.bottom)
}

export function getEditorSafeBoundaryRect(
  editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  padding = 8,
): RectBox | undefined {
  const dom = editor.domElement
  const body = dom?.closest<HTMLElement>(".one-body")
  if (!body) return undefined
  const editorRoot = dom?.closest<HTMLElement>(".one-editor")
  const bodyRect = body.getBoundingClientRect()
  const scrollport = belowToolbar(getScrollportRect(body, padding, bodyRect), editorRoot)
  const left = Math.max(scrollport.left, bodyRect.left)
  const right = Math.min(scrollport.right, bodyRect.right)
  let { top, bottom } = scrollport

  if (bodyRect.top > top) {
    top = bodyRect.top
  }

  // Constrain bottom to the visible .one-body rectangle whenever the visible body region is tall
  // enough to house a menu; for very short notes (e.g. a 1-block empty note), allow controlled
  // fallback below .one-body while avoiding interactive sibling regions below .one-body/.one-editor.
  const clippedBodyBottom = Math.min(bottom, bodyRect.bottom)
  if (clippedBodyBottom - top >= 220) {
    bottom = clippedBodyBottom
  } else {
    let siblingLimit = bottom
    const inspectSibling = (startEl: Element | null | undefined) => {
      let el = startEl?.nextElementSibling ?? null
      while (el) {
        if (el instanceof HTMLElement && !el.hidden) {
          const sr = el.getBoundingClientRect()
          if (
            sr.height > 0
            && sr.top >= bodyRect.bottom - 2
            && !el.classList.contains("one-toast-stack")
            && !el.classList.contains("one-sr-only")
            && el.querySelector("button, a[href], input, select, textarea, [tabindex], [role='button']")
          ) {
            siblingLimit = Math.min(siblingLimit, sr.top - padding)
            break
          }
        }
        el = el.nextElementSibling
      }
    }
    inspectSibling(body)
    inspectSibling(editorRoot)
    if (siblingLimit - top >= 140) {
      bottom = Math.min(bottom, siblingLimit)
    }
  }

  return makeRect(left, top, right, bottom)
}

function flipPlacementVertical(placement: string): string {
  if (placement.startsWith("top")) return placement.replace(/^top/, "bottom")
  if (placement.startsWith("bottom")) return placement.replace(/^bottom/, "top")
  return placement
}

/**
 * Shared Floating UI middleware array: configurable main-axis offset, vertical flip within the
 * safe editor boundary + viewport (never overlapping sticky `.one-toolbar`), and both-axis shift
 * inside the safe boundary and visual viewport.
 */
export function noteToolbarMiddleware(
  editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  distance = 8,
  padding = 8,
  options?: { maxBlockVar?: string; minHeight?: number; selection?: boolean; boundary?: HTMLElement | null },
): NonNullable<NonNullable<FloatingUIOptions["useFloatingOptions"]>["middleware"]> {
  const maxBlockVar = options?.maxBlockVar
  const minHeight = options?.minHeight ?? 64
  const getBoundary = () => options?.selection
    ? getSelectionBoundary(editor.domElement, padding, options.boundary)
    : getEditorSafeBoundaryRect(editor, padding)

  const middlewares: NonNullable<NonNullable<FloatingUIOptions["useFloatingOptions"]>["middleware"]> = [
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
        const safe = getBoundary() ?? getViewportRect(padding)
        const prev = state.middlewareData?.oneFlip
        if (prev?.done) return {}
        const floating = state.elements?.floating as HTMLElement | undefined
        const refEl = state.elements?.reference as { getBoundingClientRect?: () => DOMRect } | undefined
        if (options?.selection) floating?.style.setProperty("--one-selection-width", `${safe.width}px`)
        if (maxBlockVar && floating && !prev?.triedOpposite) {
          // Clear previous max-height cap before deciding placement so a prior tight placement does not prevent flipping.
          floating.style.removeProperty(maxBlockVar)
        }
        const side = String(state.placement).split("-")[0]
        if (refEl?.getBoundingClientRect) {
          const refRect = refEl.getBoundingClientRect()
          const floatingRect = floating?.getBoundingClientRect()
          const desiredHeight = Math.max(floatingRect?.height ?? 0, Number(state.rects?.floating?.height ?? 0))
          const spaceBelow = Math.floor(safe.bottom - (refRect.bottom + distance))
          const spaceAbove = Math.floor((refRect.top - distance) - safe.top)
          const availableHere = side === "top" ? spaceAbove : spaceBelow
          const availableOpposite = side === "top" ? spaceBelow : spaceAbove
          if (!prev?.triedOpposite) {
            if (availableHere >= desiredHeight || availableOpposite <= availableHere) {
              return { data: { done: true } }
            }
            const opposite = flipPlacementVertical(String(state.placement))
            if (opposite === state.placement) return { data: { done: true } }
            return {
              data: { triedOpposite: true, initialPlacement: state.placement, initialSpace: availableHere },
              reset: { placement: opposite },
            }
          }
          return { data: { done: true } }
        }
        return { data: { done: true } }
      },
    },
  ]

  if (maxBlockVar) {
    middlewares.push({
      name: "oneSize",
      fn(state: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
        const floating = state.elements?.floating as HTMLElement | undefined
        const refEl = state.elements?.reference as { getBoundingClientRect?: () => DOMRect } | undefined
        if (!floating || !refEl?.getBoundingClientRect) return {}

        const safe = getEditorSafeBoundaryRect(editor, padding) ?? getViewportRect(padding)
        const refRect = refEl.getBoundingClientRect()
        const side = String(state.placement).split("-")[0]

        let available = safe.height
        if (side === "bottom") {
          available = Math.floor(safe.bottom - (refRect.bottom + distance))
        } else if (side === "top") {
          available = Math.floor((refRect.top - distance) - safe.top)
        } else {
          available = Math.floor(safe.bottom - Math.max(safe.top, refRect.top))
        }

        const clamped = Math.max(Math.min(minHeight, Math.floor(safe.height)), available)
        const preHeight = Number(state.rects?.floating?.height ?? 0) || floating.getBoundingClientRect().height
        floating.style.setProperty(maxBlockVar, `${clamped}px`)
        // Re-read post-cap height and keep top-flipped menus anchored `distance` px above reference.
        const postHeight = floating.getBoundingClientRect().height || Math.min(preHeight, clamped)
        if (side === "top" && Math.abs(preHeight - postHeight) > 0.5) {
          return { y: Number(state.y) + (preHeight - postHeight) }
        }
        return {}
      },
    })
  }

  middlewares.push({
    name: "oneShift",
    // Floating UI compares functions by source. Replace captured bounds when the host swaps panes.
    options: options?.boundary ? Symbol("selection boundary") : undefined,
    async fn(state: any): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
      const boundary = getBoundary()
      let x = state.x as number
      let y = state.y as number
      if (boundary) {
        const bd = await state.platform.detectOverflow(
          { ...state, x, y },
          { boundary, rootBoundary: "viewport", padding: 0 },
        )
        if (bd.left > 0) x += bd.left
        else if (bd.right > 0) x -= bd.right
        if (bd.top > 0) y += bd.top
        else if (bd.bottom > 0) y -= bd.bottom
        if (options?.selection) return { x, y }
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
  })

  return middlewares
}

/**
 * Floating UI middleware for the insert/slash menu: 6px offset, bottom-start preference with
 * vertical flip inside safe editor boundary (never overlapping `.one-toolbar`), `--one-slash-max-h`
 * height cap calculated in viewport coordinates BEFORE top-alignment correction, and 8px shift.
 */
export function noteSlashMiddleware(
  editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  distance = 6,
  padding = 8,
): NonNullable<NonNullable<FloatingUIOptions["useFloatingOptions"]>["middleware"]> {
  return noteToolbarMiddleware(editor, distance, padding, {
    maxBlockVar: "--one-slash-max-h",
    minHeight: 72,
  })
}

/** Compute fixed-viewport position for a right-anchored menu (or reference-rect popover) within safe bounds. */
export function clampMenuViewportPosition(params: {
  anchorRect: { left: number; top: number; bottom: number; right: number }
  menuWidth: number
  menuHeight: number
  safe: RectBox
  placement?: "bottom-start" | "right-start"
  gap?: number
}): { left: number; top: number; maxHeight: number; placement: "bottom-start" | "right-start" | "top-start" } {
  const { anchorRect, menuWidth, menuHeight, safe, placement = "bottom-start", gap = 6 } = params

  if (placement === "right-start") {
    let left = anchorRect.right + gap
    if (left + menuWidth > safe.right) {
      left = Math.max(safe.left, anchorRect.left - menuWidth - gap)
    }
    left = Math.max(safe.left, Math.min(left, Math.max(safe.left, safe.right - menuWidth)))
    const maxHeight = Math.max(120, Math.floor(safe.bottom - safe.top))
    const effH = Math.min(menuHeight, maxHeight)
    const top = Math.max(safe.top, Math.min(anchorRect.top, Math.max(safe.top, safe.bottom - effH)))
    return { left, top, maxHeight, placement: "right-start" }
  }

  const spaceBelow = Math.floor(safe.bottom - (anchorRect.bottom + gap))
  const spaceAbove = Math.floor((anchorRect.top - gap) - safe.top)
  const useTop = spaceBelow < menuHeight && spaceAbove > spaceBelow
  const chosenPlacement: "bottom-start" | "top-start" = useTop ? "top-start" : "bottom-start"
  const availH = Math.max(80, useTop ? spaceAbove : spaceBelow)
  const effH = Math.min(menuHeight, availH)
  const rawTop = useTop ? anchorRect.top - gap - effH : anchorRect.bottom + gap
  const top = Math.max(safe.top, Math.min(rawTop, Math.max(safe.top, safe.bottom - effH)))
  const left = Math.max(safe.left, Math.min(anchorRect.left, Math.max(safe.left, safe.right - menuWidth)))
  return { left, top, maxHeight: availH, placement: chosenPlacement }
}
