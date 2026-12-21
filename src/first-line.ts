/**
 * DOM-measured first-line alignment for floating block affordances (one-design/SPEC.md §4).
 * Computes the vertical center of a block's first line box from live layout rects rather than
 * BlockNote's hard-coded per-type offset table, so alignment holds across any type scale or zoom.
 */

export type FirstLineRect = {
  /** Viewport-relative top edge of the first line (or synthetic anchor). */
  top: number
  /** Effective line box height so vertical center is `top + height / 2`. */
  height: number
}

export type FloatingFirstLineMiddlewareState = {
  x: number
  y: number
  placement: string
  /** Already measured by the fixed-position side menu. */
  fixedRect?: DOMRect
  offsets?: ReturnType<typeof readSideMenuOffsets>
  elements: {
    reference: unknown
    floating: HTMLElement
  }
  rects: {
    reference: { x: number; y: number; width: number; height: number }
    floating: { width: number; height: number }
  }
}

export type FloatingFirstLineMiddleware = {
  name: "oneFirstLine"
  fn: (state: FloatingFirstLineMiddlewareState) => { x: number; y: number }
}

const DEFAULT_SIDE_OFFSET = 6
const DEFAULT_TABLE_EXTRA_OFFSET = 24
const DEFAULT_FALLBACK_LINE_RATIO = 1.25
const DEFAULT_MEDIA_TOP_OFFSET = 12
const DEFAULT_MENU_HEIGHT = 24

function resolveStyle(el: Element): CSSStyleDeclaration | null {
  const view = el.ownerDocument?.defaultView
  if (!view || typeof view.getComputedStyle !== "function") return null
  return view.getComputedStyle(el)
}

/** Reads a numeric pixel CSS custom property from an element, returning `fallback` if unset. */
export function readCssPx(el: Element | null | undefined, token: string, fallback: number): number {
  return cssPx(el ? resolveStyle(el) : null, token, fallback)
}

function cssPx(style: CSSStyleDeclaration | null, token: string, fallback: number): number {
  const raw = style?.getPropertyValue(token).trim()
  if (!raw) return fallback
  const parsed = Number.parseFloat(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

/** All three properties inherit through the editor. Read them once per opening, not per hover. */
export function readSideMenuOffsets(el: Element | null) {
  const style = el ? resolveStyle(el) : null
  return {
    rtl: style?.direction === "rtl",
    baseOffset: cssPx(style, "--one-side-offset", DEFAULT_SIDE_OFFSET),
    tableExtraOffset: cssPx(style, "--one-side-table-offset", DEFAULT_TABLE_EXTRA_OFFSET),
  }
}

function hasLineBox(rect: DOMRect, cs: CSSStyleDeclaration | null): boolean {
  if (rect.height <= 0 || !cs?.lineHeight?.endsWith("px")) return false
  const height = Number.parseFloat(cs.lineHeight)
  return Number.isFinite(height) && height > 0
}

function resolveLineHeight(el: Element, cs: CSSStyleDeclaration | null, fallbackHeight?: number): number {
  if (cs) {
    const parsed = Number.parseFloat(cs.lineHeight)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
    const fontSize = Number.parseFloat(cs.fontSize)
    if (Number.isFinite(fontSize) && fontSize > 0) {
      return fallbackHeight && fallbackHeight > 0 ? fallbackHeight : fontSize * DEFAULT_FALLBACK_LINE_RATIO
    }
  }
  return fallbackHeight && fallbackHeight > 0 ? fallbackHeight : el.getBoundingClientRect().height
}

function firstInlineClientRect(el: Element): DOMRect | null {
  const doc = el.ownerDocument
  if (!doc || typeof doc.createRange !== "function") return null
  const range = doc.createRange()
  range.selectNodeContents(el)
  for (const rect of Array.from(range.getClientRects())) {
    if (rect.width > 0.5 && rect.height > 0.5) return rect
  }
  return null
}

/** Finds this block's direct `.bn-block-content`, avoiding nested child blocks in `.bn-block-group`. */
export function ownBlockContent(blockEl: Element): Element | null {
  if (blockEl.classList.contains("bn-block-content")) return blockEl
  for (const child of Array.from(blockEl.children)) {
    if (child.classList.contains("bn-block-content")) return child
    if (!child.classList.contains("bn-block-group")) {
      const nested = child.querySelector(".bn-block-content")
      if (nested) return nested
    }
  }
  return blockEl.querySelector(".bn-block-content")
}

/**
 * Measures the first line box `{ top, height }` of any BlockNote block from the live DOM:
 * - Text blocks: `.bn-inline-content` first line box using computed line-height (or inline box when empty).
 * - Code blocks: first line inside `<pre>`.
 * - Tables: first `<tr>` row box.
 * - File / media blocks: file row or caption, otherwise top edge + 12px.
 * - Other blocks (e.g. divider): `<hr>` or content element box.
 */
export function measureFirstLine(blockEl: Element): FirstLineRect | null {
  const contentEl = ownBlockContent(blockEl) ?? blockEl
  const contentType = contentEl.getAttribute("data-content-type")

  if (contentType === "codeBlock") {
    const pre = contentEl.querySelector("pre")
    if (pre) {
      const rect = pre.getBoundingClientRect()
      const cs = resolveStyle(pre)
      const borderTop = cs ? Number.parseFloat(cs.borderTopWidth) || 0 : 0
      const padTop = cs ? Number.parseFloat(cs.paddingTop) || 0 : 0
      const firstRect = hasLineBox(rect, cs) ? null : firstInlineClientRect(pre.querySelector("code") ?? pre)
      const height = resolveLineHeight(pre, cs, firstRect?.height)
      return { top: rect.top + borderTop + padTop, height }
    }
  }

  if (contentType === "table") {
    const row = contentEl.querySelector("tr") ?? contentEl.querySelector("td, th")
    if (row) {
      const rect = row.getBoundingClientRect()
      if (rect.height > 0) return { top: rect.top, height: rect.height }
    }
  }

  const isMedia = contentEl.hasAttribute("data-file-block")
    || contentType === "image"
    || contentType === "video"
    || contentType === "audio"
    || contentType === "file"
  if (isMedia) {
    const row = contentEl.querySelector(".bn-add-file-button, .bn-file-name-with-icon")
    if (row) {
      const rect = row.getBoundingClientRect()
      if (rect.height > 0) return { top: rect.top, height: rect.height }
    }
    const caption = contentEl.querySelector(".bn-file-caption")
    if (caption) {
      const rect = caption.getBoundingClientRect()
      if (rect.height > 0) return { top: rect.top, height: rect.height }
    }
    const mediaBox = contentEl.querySelector(".bn-file-block-content-wrapper") ?? contentEl
    const rect = mediaBox.getBoundingClientRect()
    return { top: rect.top + DEFAULT_MEDIA_TOP_OFFSET, height: 0 }
  }

  const inlineEl = contentEl.querySelector(".bn-inline-content")
  if (inlineEl) {
    const cs = resolveStyle(inlineEl)
    const rect = inlineEl.getBoundingClientRect()
    const borderTop = cs ? Number.parseFloat(cs.borderTopWidth) || 0 : 0
    const padTop = cs ? Number.parseFloat(cs.paddingTop) || 0 : 0
    const firstRect = hasLineBox(rect, cs) ? null : firstInlineClientRect(inlineEl)
    const height = resolveLineHeight(inlineEl, cs, firstRect?.height)
    const top = rect.height > 0 ? rect.top + borderTop + padTop : (firstRect?.top ?? rect.top)
    return { top, height }
  }

  const target = contentEl.querySelector("hr") ?? contentEl
  const rect = target.getBoundingClientRect()
  return { top: rect.top, height: rect.height }
}

/**
 * Computes the mainAxis and crossAxis offsets for the side menu relative to `blockEl`.
 * `crossAxis` aligns the menu's vertical center to the block's first line center.
 */
export function computeSideMenuOffset(options: {
  blockEl: Element
  menuHeight: number
  blockRect?: DOMRect
  baseOffset?: number
  tableExtraOffset?: number
}): { mainAxis: number; crossAxis: number } {
  const { blockEl, menuHeight } = options
  const contentEl = ownBlockContent(blockEl)
  const isTable = contentEl?.getAttribute("data-content-type") === "table"
  let { baseOffset, tableExtraOffset } = options
  if (baseOffset === undefined || tableExtraOffset === undefined) {
    const offsets = readSideMenuOffsets(blockEl.closest?.(".one-editor") ?? null)
    baseOffset ??= offsets.baseOffset
    tableExtraOffset ??= offsets.tableExtraOffset
  }
  const mainAxis = baseOffset + (isTable ? tableExtraOffset : 0)

  const blockRect = options.blockRect ?? blockEl.getBoundingClientRect()
  const firstLine = measureFirstLine(contentEl ?? blockEl)
  const crossAxis = firstLine
    ? (firstLine.top + firstLine.height / 2) - blockRect.top - menuHeight / 2
    : 0

  return { mainAxis, crossAxis }
}

function resolveReferenceElement(reference: unknown): Element | null {
  if (!reference || typeof reference !== "object") return null
  if ("getBoundingClientRect" in reference && "contextElement" in reference) {
    const ctx = (reference as { contextElement?: unknown }).contextElement
    return ctx instanceof Element ? ctx : null
  }
  return reference instanceof Element ? reference : null
}

/** Plain Floating UI middleware object (no `@floating-ui/*` runtime dependency). */
export function createFirstLineMiddleware(): FloatingFirstLineMiddleware {
  return {
    name: "oneFirstLine",
    fn(state) {
      const refEl = resolveReferenceElement(state.elements.reference)
      if (!refEl) return { x: state.x, y: state.y }
      const contentEl = ownBlockContent(refEl)
      const isTable = contentEl?.getAttribute("data-content-type") === "table"
      const menuHeight = state.rects.floating.height
        || state.elements.floating?.getBoundingClientRect().height
        || DEFAULT_MENU_HEIGHT
      const refRect = state.fixedRect ?? refEl.getBoundingClientRect()
      const { mainAxis, crossAxis } = computeSideMenuOffset({
        blockEl: refEl, menuHeight, blockRect: refRect, ...state.offsets,
      })
      const isRight = state.placement.startsWith("right")
      let nextX = state.x + (isRight ? mainAxis : -mainAxis)
      const win = refEl.ownerDocument?.defaultView
      const winW = win && typeof win.innerWidth === "number" ? win.innerWidth : 0
      if (winW > 0) {
        const floatingEl = state.elements.floating
        const isFixed = state.fixedRect !== undefined || (floatingEl && resolveStyle(floatingEl)?.position === "fixed")
        // Translate Floating UI's local `x` into viewport coordinates before clamping to the viewport.
        const originLeft = isFixed ? 0 : refRect.left - state.rects.reference.x
        const initialW = state.rects.floating.width
          || floatingEl?.getBoundingClientRect().width
          || 0
        let floatingW = initialW

        // When left gutter cannot fit the full 42px two-button side menu plus its offset (and table
        // handle clearance), toggle `data-compact` to hide the add button so the 20px grip stays
        // clear of prose and table handles (e.g. 200% zoom or narrow panes).
        if (!isRight && floatingEl) {
          const sideMenuEl = floatingEl.matches?.(".bn-side-menu, .one-side-menu")
            ? floatingEl
            : floatingEl.querySelector<HTMLElement>(".bn-side-menu, .one-side-menu")
          if (sideMenuEl) {
            const wasCompact = sideMenuEl.getAttribute("data-compact") === "true"
            const fullW = wasCompact ? 42 : Math.max(initialW, 42)
            const needsCompact = (refRect.left - 4) < (fullW + mainAxis + (isTable ? 12 : 0))
            if (needsCompact && !wasCompact) {
              sideMenuEl.setAttribute("data-compact", "true")
              if (sideMenuEl !== floatingEl) floatingEl.setAttribute("data-compact", "true")
              floatingW = floatingEl.getBoundingClientRect().width || 20
              nextX += initialW - floatingW
            } else if (!needsCompact && wasCompact) {
              sideMenuEl.removeAttribute("data-compact")
              if (sideMenuEl !== floatingEl) floatingEl.removeAttribute("data-compact")
              floatingW = floatingEl.getBoundingClientRect().width || fullW
              nextX += initialW - floatingW
            }
          }
        }

        const minX = 4 - originLeft
        const maxX = Math.max(minX, winW - floatingW - 4 - originLeft)
        nextX = Math.max(minX, Math.min(nextX, maxX))
      }
      return {
        x: nextX,
        y: state.y + crossAxis,
      }
    },
  }
}
