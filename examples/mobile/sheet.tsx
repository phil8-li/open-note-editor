/**
 * Interactive Liquid Glass bottom sheet: grabber, multi-detent (.medium / .large) snapping with
 * velocity, rubber-band drag past the top, swipe-to-dismiss, scrim tap, Escape, focus trap,
 * `inert` background and focus return. Single-detent on Duo folded; pane-scoped on Duo unfolded.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type PointerEvent as ReactPointerEvent } from "react"
import { createPortal } from "react-dom"
import type { DevicePosture } from "../../src/mobile-posture.ts"
import { Close } from "./icons.tsx"

export type Detent = "medium" | "large"
type Phase = "enter" | "open" | "closing"

export type SheetProps = {
  open: boolean
  onClose: () => void
  title: string
  posture: DevicePosture
  children: ReactNode
  detents?: readonly Detent[]
  initialDetent?: Detent
  /** Duo unfolded: which pane the sheet belongs to. */
  pane?: "left" | "right"
  /** Optional trailing header action (e.g. Done). */
  action?: { label: string; icon: ReactNode; onClick: () => void }
  /** Stable hook for tests and styling. */
  name: string
  /** Height of an on-screen keyboard; the sheet docks above it and shrinks to stay inside the safe viewport. */
  keyboardInset?: number
}

const DISMISS_DISTANCE = 110
const DISMISS_VELOCITY = 0.55
const rubber = (distance: number, dimension: number) => (distance * dimension * 0.55) / (dimension + distance * 0.55)

function geometry(posture: DevicePosture, keyboardInset = 0) {
  const vh = typeof window === "undefined" ? 800 : window.innerHeight
  const root = typeof document === "undefined" ? null : document.documentElement
  const safeTop = root ? Number.parseFloat(getComputedStyle(root).getPropertyValue("--mobile-safe-area-top")) || 0 : 0
  // Everything is measured inside the safe viewport above the keyboard, so the header never leaves it.
  const room = Math.max(160, vh - keyboardInset)
  const large = Math.round(room - safeTop - 10)
  if (posture === "iphone-18-pro") return { medium: Math.min(large, Math.round(vh * 0.5)), large, single: false }
  if (posture === "duo-open") {
    const height = Math.min(560, Math.round(room - safeTop - 24))
    return { medium: height, large: height, single: true }
  }
  const height = Math.round(room - safeTop - 18)
  return { medium: height, large: height, single: true }
}

export function Sheet({ open, onClose, title, posture, children, detents = ["medium", "large"], initialDetent, pane = "right", action, name, keyboardInset = 0 }: SheetProps) {
  const [mounted, setMounted] = useState(open)
  const [phase, setPhase] = useState<Phase>("enter")
  const [detent, setDetent] = useState<Detent>(initialDetent ?? detents[0] ?? "medium")
  const [geo, setGeo] = useState(() => geometry(posture, keyboardInset))
  const panelRef = useRef<HTMLElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const drag = useRef<{ id: number; y: number; t: number; h: number; samples: { y: number; t: number }[] } | null>(null)
  const titleId = useId()
  const single = geo.single || detents.length < 2
  const effectiveDetent: Detent = geo.single ? "large" : detents.length < 2 ? detents[0] ?? "medium" : detent
  const height = effectiveDetent === "large" ? geo.large : geo.medium

  useEffect(() => {
    if (open) {
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      setDetent(initialDetent ?? detents[0] ?? "medium")
      setGeo(geometry(posture, keyboardInset))
      setMounted(true)
      setPhase("enter")
      const frame = requestAnimationFrame(() => requestAnimationFrame(() => setPhase("open")))
      return () => cancelAnimationFrame(frame)
    }
    if (!mounted) return
    setPhase("closing")
    const timer = setTimeout(() => setMounted(false), 380)
    return () => clearTimeout(timer)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!mounted) return
    const onResize = () => setGeo(geometry(posture, keyboardInset))
    onResize()
    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [mounted, posture, keyboardInset])

  // Modal: the page behind is inert while open; focus returns to the trigger afterwards.
  useEffect(() => {
    if (!open) return
    const app = document.getElementById("app")
    app?.setAttribute("inert", "")
    const focusTimer = setTimeout(() => panelRef.current?.focus({ preventScroll: true }), 30)
    return () => {
      clearTimeout(focusTimer)
      app?.removeAttribute("inert")
      const target = returnFocus.current
      if (target?.isConnected && !target.closest("[contenteditable=true]")) target.focus({ preventScroll: true })
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== "Tab" || !panelRef.current) return
      const focusable = [...panelRef.current.querySelectorAll<HTMLElement>("button:not([disabled]), input, textarea, select, [href], [tabindex]:not([tabindex='-1'])")]
        .filter(el => el.offsetParent !== null)
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
  }, [open, onClose])

  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    panel.style.setProperty("--sheet-h", `${height}px`)
    panel.style.setProperty("--sheet-dy", "0px")
  }, [height, mounted])

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return
    const panel = panelRef.current
    if (!panel) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, y: event.clientY, t: event.timeStamp, h: height, samples: [{ y: event.clientY, t: event.timeStamp }] }
    panel.dataset.dragging = "true"
  }, [height])

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const state = drag.current
    const panel = panelRef.current
    if (!state || !panel || state.id !== event.pointerId) return
    state.samples.push({ y: event.clientY, t: event.timeStamp })
    while (state.samples.length > 2 && event.timeStamp - state.samples[0].t > 90) state.samples.shift()
    const dy = event.clientY - state.y
    if (dy >= 0) {
      panel.style.setProperty("--sheet-h", `${state.h}px`)
      panel.style.setProperty("--sheet-dy", `${dy}px`)
    } else {
      const room = !single && effectiveDetent === "medium" ? geo.large - state.h : 0
      const up = -dy
      const grow = up <= room ? up : room + rubber(up - room, 120)
      panel.style.setProperty("--sheet-dy", "0px")
      panel.style.setProperty("--sheet-h", `${state.h + grow}px`)
    }
  }, [effectiveDetent, geo.large, single])

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const state = drag.current
    const panel = panelRef.current
    if (!state || !panel || state.id !== event.pointerId) return
    drag.current = null
    delete panel.dataset.dragging
    const dy = event.clientY - state.y
    const first = state.samples[0]
    const elapsed = Math.max(1, event.timeStamp - first.t)
    const velocity = (event.clientY - first.y) / elapsed
    panel.style.setProperty("--sheet-dy", "0px")
    panel.style.setProperty("--sheet-h", `${state.h}px`)
    if (dy > 0) {
      if (dy > DISMISS_DISTANCE || velocity > DISMISS_VELOCITY) {
        const canStep = !single && effectiveDetent === "large" && detents.includes("medium")
        if (canStep && dy < geo.large - geo.medium + 60 && velocity < 1.6) setDetent("medium")
        else onClose()
      }
    } else if (dy < 0 && !single && effectiveDetent === "medium" && detents.includes("large") && (-dy > 60 || velocity < -DISMISS_VELOCITY)) {
      setDetent("large")
    }
  }, [detents, effectiveDetent, geo.large, geo.medium, onClose, single])

  if (!mounted || typeof document === "undefined") return null
  return createPortal(
    <div className="one-sheet-layer" data-phase={phase} data-posture={posture} data-pane={posture === "duo-open" ? pane : undefined}>
      <div className="one-sheet-scrim" aria-hidden="true" onClick={onClose} />
      <section ref={panelRef} className="one-sheet one-lg" role="dialog" aria-modal="true" aria-labelledby={titleId}
        tabIndex={-1} data-sheet={name} data-detent={geo.single ? "single" : effectiveDetent}>
        <header className="one-sheet-header" onPointerDown={onPointerDown} onPointerMove={onPointerMove}
          onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
          <div className="one-sheet-grabber" aria-hidden="true" />
          <div className="one-sheet-titlebar">
            <button type="button" className="one-lg-btn one-lg-circle one-sheet-action" aria-label={`Close ${title}`} onClick={onClose}>
              <Close size={18} />
            </button>
            <h2 className="one-sheet-title" id={titleId}>{title}</h2>
            {action
              ? <button type="button" className="one-lg-btn one-lg-circle one-sheet-action" data-tone="primary" aria-label={action.label} onClick={action.onClick}>{action.icon}</button>
              : <span aria-hidden="true" />}
          </div>
        </header>
        <div className="one-sheet-body">{children}</div>
      </section>
    </div>,
    document.body,
  )
}

/** Native segmented control with a sliding thumb, used inside sheets and panes. */
export function Segmented<T extends string>({ label, value, options, onChange, name }: {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
  name?: string
}) {
  const index = Math.max(0, options.findIndex(option => option.value === value))
  return <div className="one-seg" role="group" aria-label={label} data-seg={name}
    style={{ "--seg-count": options.length, "--seg-index": index } as CSSProperties}>
    <span className="one-seg-thumb" aria-hidden="true" />
    {options.map(option => <button key={option.value} type="button" aria-pressed={option.value === value}
      onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>
}
