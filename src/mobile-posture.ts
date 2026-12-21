/**
 * Zero-dependency device posture, virtual keyboard and scroll-minimize helpers for mobile hosts
 * (iPhone 18 Pro, iPhone Duo folded / unfolded). Pure functions carry every rule so they can be
 * unit-tested without a DOM; the React hooks only subscribe to browser signals and call them.
 *
 * Contract with the stylesheet (`./mobile-glass.css`):
 * - `<html data-device-posture="iphone-18-pro | duo-closed | duo-open">` (absent on desktop).
 * - `<html data-virtual-keyboard="open">` plus `--mobile-keyboard-inset: <px>` while a keyboard covers the page.
 * - `--mobile-safe-area-top` / `--mobile-safe-area-bottom` when a preview injects safe areas.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react"

export type DevicePosture = "iphone-18-pro" | "duo-closed" | "duo-open" | "desktop"

export const DEVICE_POSTURES: readonly DevicePosture[] = ["iphone-18-pro", "duo-closed", "duo-open", "desktop"]

/** Verified logical viewports and default safe areas (CSS px == iOS pt). */
export const DEVICE_GEOMETRY = {
  "iphone-18-pro": { width: 402, height: 874, safeTop: 62, safeBottom: 34, corner: 62 },
  "duo-closed": { width: 466, height: 678, safeTop: 54, safeBottom: 24, corner: 46 },
  "duo-open": { width: 890, height: 626, safeTop: 24, safeBottom: 20, corner: 32, hinge: { start: 437, end: 453 } },
} as const

/** Media queries in detection order (after an explicit `data-device-posture`). */
export const POSTURE_QUERIES: readonly (readonly [query: string, posture: DevicePosture])[] = [
  ["(horizontal-viewport-segments: 2)", "duo-open"],
  // min-height keeps a landscape iPhone (874×402, 956×440) out of the two-pane Duo layout; it stays a phone.
  ["(min-width: 820px) and (max-width: 1020px) and (min-height: 560px) and (max-height: 700px) and (pointer: coarse)", "duo-open"],
  ["(min-width: 430px) and (max-width: 560px) and (max-height: 740px)", "duo-closed"],
  ["(max-width: 767px)", "iphone-18-pro"],
  // A landscape iPhone keeps the phone chrome (and its safe-area handling) rather than desktop.
  ["(pointer: coarse) and (max-width: 1020px) and (max-height: 559px)", "iphone-18-pro"],
]

export function isDevicePosture(value: unknown): value is DevicePosture {
  return typeof value === "string" && (DEVICE_POSTURES as readonly string[]).includes(value)
}

/**
 * Progressive posture detection: an explicit posture wins, then dual-segment viewports, then the
 * Duo unfolded / folded size classes, then compact phones. Everything else is desktop (untouched).
 */
export function detectDevicePosture(env: {
  explicit?: string | null
  matches: (query: string) => boolean
}): DevicePosture {
  if (isDevicePosture(env.explicit)) return env.explicit
  for (const [query, posture] of POSTURE_QUERIES) {
    if (env.matches(query)) return posture
  }
  return "desktop"
}

export type PostureParams = {
  posture?: DevicePosture
  theme?: "light" | "dark"
  /** Safe-area insets in CSS px. */
  safeTop?: number
  safeBottom?: number
  /** Simulated keyboard height in CSS px (0 closes it). */
  keyboard?: number
}

const pixels = (value: string | null): number | undefined => {
  if (value == null || value.trim() === "") return undefined
  const number = Number(value.replace(/px$/u, ""))
  return Number.isFinite(number) && number >= 0 && number <= 2000 ? Math.round(number) : undefined
}

/** Reads `?posture=…&theme=…&sat=…&sab=…&kbd=…`. Returns `{}` when none are present. */
export function parsePostureParams(search: string): PostureParams {
  const params = new URLSearchParams(search)
  const out: PostureParams = {}
  const posture = params.get("posture")
  if (isDevicePosture(posture)) out.posture = posture
  const theme = params.get("theme")
  if (theme === "light" || theme === "dark") out.theme = theme
  const safeTop = pixels(params.get("sat"))
  if (safeTop !== undefined) out.safeTop = safeTop
  const safeBottom = pixels(params.get("sab"))
  if (safeBottom !== undefined) out.safeBottom = safeBottom
  const keyboard = pixels(params.get("kbd"))
  if (keyboard !== undefined) out.keyboard = keyboard
  return out
}

/** The minimal element surface the appliers touch (an `HTMLElement` in browsers, a stub in tests). */
export type PostureRoot = {
  dataset: Record<string, string | undefined>
  style: { setProperty: (name: string, value: string) => void; removeProperty: (name: string) => unknown }
  classList?: { toggle: (token: string, force?: boolean) => unknown }
}

/** Marks posture/keyboard values written by a preview or test so live detection never overrides them. */
export function applyPostureParams(params: PostureParams, root: PostureRoot): void {
  if (params.posture) {
    if (params.posture === "desktop") delete root.dataset.devicePosture
    else root.dataset.devicePosture = params.posture
    root.dataset.postureSource = "explicit"
  }
  if (params.theme && root.classList) root.classList.toggle("dark", params.theme === "dark")
  if (params.safeTop !== undefined) root.style.setProperty("--mobile-safe-area-top", `${params.safeTop}px`)
  if (params.safeBottom !== undefined) root.style.setProperty("--mobile-safe-area-bottom", `${params.safeBottom}px`)
  if (params.keyboard !== undefined) {
    root.dataset.keyboardSource = "explicit"
    writeKeyboardInset(root, params.keyboard)
  }
}

/** A same-origin `postMessage` from a hardware preview (studio) driving one live instance. */
export type PreviewMessage = PostureParams & { type: "one-mobile-preview" }

export function isPreviewMessage(data: unknown): data is PreviewMessage {
  return typeof data === "object" && data !== null && (data as { type?: unknown }).type === "one-mobile-preview"
}

/** Reads the posture fields of a preview message, dropping anything malformed. */
export function previewParams(message: PreviewMessage): PostureParams {
  const out: PostureParams = {}
  if (isDevicePosture(message.posture)) out.posture = message.posture
  if (message.theme === "light" || message.theme === "dark") out.theme = message.theme
  for (const key of ["safeTop", "safeBottom", "keyboard"] as const) {
    const value = message[key]
    if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 2000) out[key] = Math.round(value)
  }
  return out
}

/** Applies query parameters once, before the first render. A no-op when none are present. */
export function hydratePostureFromQuery(win: (Window & typeof globalThis) | undefined = globalThis.window): PostureParams {
  if (!win?.document) return {}
  const params = parsePostureParams(win.location.search)
  if (Object.keys(params).length) applyPostureParams(params, win.document.documentElement)
  return params
}

/**
 * Keyboard height from the layout viewport and the visual viewport. Small differences (browser
 * toolbars, pinch zoom rounding) stay below `threshold` and never count as a keyboard.
 */
export function keyboardInsetFrom(
  layoutHeight: number,
  viewport: { height: number; offsetTop: number; scale?: number } | null | undefined,
  threshold = 80,
): number {
  if (!viewport || !Number.isFinite(layoutHeight)) return 0
  if (viewport.scale !== undefined && viewport.scale > 1.01) return 0
  const inset = Math.round(layoutHeight - viewport.height - viewport.offsetTop)
  return inset >= threshold ? inset : 0
}

export function writeKeyboardInset(root: PostureRoot, inset: number): void {
  const px = Math.max(0, Math.round(inset))
  root.style.setProperty("--mobile-keyboard-inset", `${px}px`)
  if (px > 0) root.dataset.virtualKeyboard = "open"
  else delete root.dataset.virtualKeyboard
}

export type ScrollMinimizeState = { minimized: boolean; scrolled: boolean; anchor: number; last: number; direction: -1 | 0 | 1 }

export const SCROLL_MINIMIZE_DEFAULTS = { down: 40, up: 16, title: 36 } as const

export const initialScrollMinimizeState = (top = 0): ScrollMinimizeState =>
  ({ minimized: false, scrolled: top >= SCROLL_MINIMIZE_DEFAULTS.title, anchor: top, last: top, direction: 0 })

/**
 * Bottom-bar minimize rule: scrolling down more than `down` px from where the direction last
 * changed minimizes; scrolling up more than `up` px or reaching the top expands. `scrolled`
 * reports whether the large title has scrolled past `title` px (compact title pill visible).
 */
export function nextScrollMinimizeState(
  state: ScrollMinimizeState,
  top: number,
  options: { down?: number; up?: number; title?: number } = {},
): ScrollMinimizeState {
  const { down, up, title } = { ...SCROLL_MINIMIZE_DEFAULTS, ...options }
  const y = Math.max(0, top)
  const scrolled = y >= title
  const step = Math.sign(y - state.last) as -1 | 0 | 1
  let { anchor, direction } = state
  // A direction change restarts the distance measurement from the turning point.
  if (step !== 0 && step !== direction) {
    anchor = state.last
    direction = step
  }
  let minimized = state.minimized
  if (y <= 4) minimized = false
  else if (!minimized && direction > 0 && y - anchor > down) minimized = true
  else if (minimized && direction < 0 && anchor - y > up) minimized = false
  return { minimized, scrolled, anchor, last: y, direction }
}

// ---- React hooks --------------------------------------------------------------------------------

const rootOf = () => (typeof document === "undefined" ? null : document.documentElement)

let lastWritten: string | undefined

function readPosture(): DevicePosture {
  const root = rootOf()
  if (!root || typeof window === "undefined" || typeof window.matchMedia !== "function") return "desktop"
  // A value this module did not write (a host or preview set it, even before the first render) is explicit.
  const attribute = root.dataset.devicePosture
  if (root.dataset.postureSource !== "explicit" && isDevicePosture(attribute) && attribute !== lastWritten) {
    root.dataset.postureSource = "explicit"
  }
  const explicit = root.dataset.postureSource === "explicit" ? attribute ?? "desktop" : null
  return detectDevicePosture({ explicit, matches: query => window.matchMedia(query).matches })
}

function writePosture(posture: DevicePosture) {
  const root = rootOf()
  if (!root || root.dataset.postureSource === "explicit") return
  lastWritten = posture === "desktop" ? undefined : posture
  if (posture === "desktop") {
    if (root.dataset.devicePosture !== undefined) delete root.dataset.devicePosture
  } else if (root.dataset.devicePosture !== posture) {
    root.dataset.devicePosture = posture
  }
}

function subscribePosture(notify: () => void): () => void {
  const root = rootOf()
  if (!root || typeof window.matchMedia !== "function") return () => {}
  const lists = POSTURE_QUERIES.map(([query]) => window.matchMedia(query))
  const onChange = () => notify()
  for (const list of lists) list.addEventListener?.("change", onChange)
  // A preview or test that sets `data-device-posture` directly makes it explicit.
  const observer = new MutationObserver(() => {
    const value = root.dataset.devicePosture
    if (root.dataset.postureSource !== "explicit" && value !== lastWritten) root.dataset.postureSource = "explicit"
    notify()
  })
  observer.observe(root, { attributes: true, attributeFilter: ["data-device-posture", "data-posture-source"] })
  window.addEventListener("resize", onChange)
  return () => {
    for (const list of lists) list.removeEventListener?.("change", onChange)
    observer.disconnect()
    window.removeEventListener("resize", onChange)
  }
}

/**
 * The current posture, kept on `<html data-device-posture>` for CSS. Re-evaluates on media query
 * changes, resizes and explicit attribute writes (fold / unfold) without remounting anything.
 */
export function useDevicePosture(): DevicePosture {
  const [posture, setPosture] = useState<DevicePosture>(readPosture)
  useEffect(() => {
    const update = () => setPosture(readPosture())
    update()
    return subscribePosture(update)
  }, [])
  useEffect(() => { writePosture(posture) }, [posture])
  return posture
}

export type VisualKeyboard = { inset: number; open: boolean }

function readKeyboard(): string {
  const root = rootOf()
  if (!root) return "0"
  return root.dataset.virtualKeyboard === "open" ? root.style.getPropertyValue("--mobile-keyboard-inset").trim() || "0" : "0"
}

/**
 * Tracks the on-screen keyboard through `visualViewport`, writing `--mobile-keyboard-inset` and
 * `data-virtual-keyboard` on `<html>`. Explicit insets from a preview (`?kbd=` or the studio) win.
 */
export function useVisualKeyboard(options: { threshold?: number } = {}): VisualKeyboard {
  const { threshold = 80 } = options
  useEffect(() => {
    const root = rootOf()
    const viewport = typeof window === "undefined" ? undefined : window.visualViewport
    if (!root || !viewport) return
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (root.dataset.keyboardSource === "explicit") return
        writeKeyboardInset(root, keyboardInsetFrom(window.innerHeight, viewport, threshold))
      })
    }
    update()
    viewport.addEventListener("resize", update)
    viewport.addEventListener("scroll", update)
    return () => {
      cancelAnimationFrame(frame)
      viewport.removeEventListener("resize", update)
      viewport.removeEventListener("scroll", update)
    }
  }, [threshold])
  const [value, setValue] = useState(readKeyboard)
  useEffect(() => {
    const update = () => setValue(readKeyboard())
    update()
    return subscribeKeyboard(update)
  }, [])
  const inset = Number.parseFloat(value) || 0
  return { inset, open: inset > 0 }
}

function subscribeKeyboard(notify: () => void): () => void {
  const root = rootOf()
  if (!root) return () => {}
  const observer = new MutationObserver(notify)
  observer.observe(root, { attributes: true, attributeFilter: ["data-virtual-keyboard", "style"] })
  return () => observer.disconnect()
}

export type ScrollMinimize = { minimized: boolean; scrolled: boolean; expand: () => void }

/**
 * Minimizes floating bottom chrome on downward scroll and reveals a compact title once the large
 * title scrolls away. Pass the scrollport, or omit it to follow the document.
 */
export function useScrollMinimize(
  target?: RefObject<HTMLElement | null> | null,
  options: { down?: number; up?: number; title?: number; enabled?: boolean } = {},
): ScrollMinimize {
  const { enabled = true } = options
  const thresholds = useRef(options)
  thresholds.current = options
  const [state, setState] = useState(() => initialScrollMinimizeState())
  const stateRef = useRef(state)
  useEffect(() => {
    if (!enabled) return
    const element = target?.current ?? null
    const source: HTMLElement | Window | null = element ?? (typeof window === "undefined" ? null : window)
    if (!source) return
    const read = () => (element ? element.scrollTop : window.scrollY)
    let frame = 0
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const next = nextScrollMinimizeState(stateRef.current, read(), thresholds.current)
        const previous = stateRef.current
        stateRef.current = next
        if (next.minimized !== previous.minimized || next.scrolled !== previous.scrolled) setState(next)
      })
    }
    stateRef.current = initialScrollMinimizeState(read())
    setState(stateRef.current)
    source.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      source.removeEventListener("scroll", onScroll)
    }
  }, [target, enabled])
  const expand = useCallback(() => {
    const next = { ...stateRef.current, minimized: false, anchor: stateRef.current.last }
    stateRef.current = next
    setState(next)
  }, [])
  return { minimized: enabled && state.minimized, scrolled: enabled && state.scrolled, expand }
}
