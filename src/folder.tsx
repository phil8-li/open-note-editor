// The pocket and fan adapt Rare UI by Swami Malode (MIT, see LICENSE-rare-ui.txt).
import { useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { folderMotion, type FolderMotion } from "./folder-geometry.js"
import { LibraryContext, type Destination, type MoveNote, type MovePhase } from "./note-move.js"

export type FolderState = "closed" | "open" | "receiving"
export type FolderProps = {
  name: string
  count?: number
  state?: FolderState
  size?: 144 | 120 | 88
  action?: ReactNode
  folderId?: string
  onOpen?: () => void
  onDropNote?: MoveNote
  motion?: FolderMotion
}

/** A paper folder. Only the name and actions participate in accessibility. */
export function Folder({ name, count = 0, state = "closed", size, action, folderId, onOpen, onDropNote, motion }: FolderProps) {
  const ref = useRef<HTMLSpanElement>(null)
  const target = useRef<Destination | null>(null)
  const gestures = useContext(LibraryContext)?.gestures
  const [phase, setPhase] = useState<MovePhase>()
  useLayoutEffect(() => {
    if (!gestures || !folderId) return
    const folder = target.current = { id: folderId, name, node: ref.current!, phase: setPhase, motion, drop: onDropNote }
    gestures.folders.set(folderId, folder)
    return () => {
      if (gestures.over === folder) gestures.hover()
      if (gestures.active?.folder === folder) gestures.active.stop()
      gestures.folders.delete(folderId)
      target.current = null
    }
  }, [gestures, folderId])
  useLayoutEffect(() => { if (target.current) Object.assign(target.current, { name, motion, drop: onDropNote }) })

  // Observe the clipping box and its text, not scroll position. This also handles
  // font substitution, dynamic type and the row changing to compact art.
  useLayoutEffect(() => {
    const text = ref.current!.querySelector(".ods-folder-clip bdi") as HTMLElement
    const clip = text.parentElement!
    const observer = new ResizeObserver(() => {
      const distance = Math.max(0, text.offsetWidth - clip.clientWidth)
      clip.style.setProperty("--travel", `${distance}px`)
      clip.style.setProperty("--glide", `${Math.min(7, Math.max(.8, distance / 32))}s`)
      clip.toggleAttribute("data-clipped", distance > 0)
    })
    observer.observe(clip)
    observer.observe(text)
    return () => observer.disconnect()
  }, [])
  const timing = { ...folderMotion, ...motion }
  const durations = Object.fromEntries(Object.entries(timing).map(([key, value]) => [`--ods-${key}-ms`, `${value}ms`])) as CSSProperties
  const sheets = Array.from({ length: Math.min(3, count) }, (_, i) => <i key={i} />)
  // The second pose is only painted for a reduced-motion dissolve.
  const stage = (
    <span className="ods-folder-stage">
      <svg viewBox="0 0 144 112">
        <path d="M2.5 91V30C2.5 17.02 2.5 9.881 7.1905 5.1905S19.02 .5 32 .5H56C66.71 .5 69.65 .5 77 7.5S87.29 14.5 98 14.5H112C124.98 14.5 132.119 14.5 136.8095 19.1905S141.5 31.02 141.5 44V91Z" />
      </svg>
      <svg viewBox="0 0 120 94">
        <path d="M2.5 76V25C2.5 14.22 2.5 8.291 6.3955 4.3955S16.22 .5 27 .5H46.666667C55.591667 .5 58.041667 .5 64.166667 6.5S72.741667 12.5 81.666667 12.5H93C103.78 12.5 109.709 12.5 113.6045 16.3955S117.5 26.22 117.5 37V76Z" />
      </svg>
      <span className="ods-folder-sheets">{sheets}</span>
      <span className="ods-folder-incoming" />
      <span className="ods-folder-flap" />
    </span>
  )
  return (
    <span data-slot="folder" data-size={size} data-state={phase === "held" ? "closed" : phase === "receiving-held" ? "receiving" : phase ?? state}
      data-held={phase === "held" || phase === "receiving-held" || undefined} ref={ref}
      onDragOver={event => {
        if (!gestures?.drag || !target.current || !(target.current.drop ?? gestures.persist)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = "move"
        gestures.hover(target.current)
      }}
      onDragLeave={event => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
        if (gestures?.over === target.current) gestures?.hover()
      }}
      onDrop={event => {
        if (!gestures?.drag || !target.current) return
        event.preventDefault()
        gestures.release(gestures.drag.id, target.current.id, { x: event.clientX, y: event.clientY })
      }}>
      <span className="ods-folder-art" aria-hidden="true" style={durations}>{stage}{stage}</span>
      <span className="ods-folder-name" aria-hidden={onOpen ? true : undefined}>
        <span className="ods-folder-clip"><bdi>{name}</bdi></span>
      </span>
      {onOpen && <button type="button" className="ods-folder-open" aria-label={name} onClick={onOpen} />}
      {action != null && <span className="ods-folder-action">{action}</span>}
    </span>
  )
}

export function FolderRow({ children }: { children: ReactNode }) {
  return (
    <div data-slot="folder-row">
      <div className="ods-folder-track" tabIndex={0}>{children}</div>
    </div>
  )
}
