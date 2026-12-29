import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { flyCard } from "./folder-flight.js"
import { folderMotion, type FolderMotion } from "./folder-geometry.js"

/** Called at release, not on arrival. False or a rejection restores the source. */
export type MoveNote = (noteId: string, folderId: string) => void | boolean | Promise<void | boolean>
export type NoteLibraryProps = {
  children: ReactNode
  onMoveNote?: MoveNote
  moveLabel?: string
  cancelLabel?: string
}
export type MovePhase = "open" | "receiving" | "receiving-held" | "held" | undefined
export type Destination = {
  id: string
  name: string
  node: HTMLElement
  phase: (state: MovePhase) => void
  motion?: FolderMotion
  drop?: MoveNote
}
type Card = { id: string; node: HTMLElement }

// One gesture per mounted library. Never read an id from the OS clipboard or an unrelated drag.
class Gestures {
  readonly folders = new Map<string, Destination>()
  readonly cards = new Map<string, HTMLElement>()
  readonly moving = new Map<HTMLElement, object>()
  drag?: Card
  over?: Destination
  active?: { folder: Destination; stop: () => void }
  persist?: MoveNote
  constructor(readonly choose: (card: Card | null) => void) {}

  hover(folder?: Destination) {
    if (this.over === folder) return
    this.over?.phase(undefined)
    this.over = folder
    folder?.phase("open")
  }

  endDrag() {
    this.drag = undefined
    this.hover()
  }

  move = (noteId: string, folderId: string) => this.release(noteId, folderId)

  release(noteId: string, folderId: string, point?: { x: number; y: number }) {
    const card = this.cards.get(noteId), folder = this.folders.get(folderId)
    const persist = folder?.drop ?? this.persist
    if (!folder || !card || !persist) return false
    this.endDrag()
    this.active?.stop()
    folder.phase("open")
    const timing = { ...folderMotion, ...folder.motion }
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches
    let receipt: number | undefined, remove: (() => void) | undefined
    // Native drag suppresses pointer events, so :hover alone may still describe the source.
    const doc = folder.node.ownerDocument
    let arrived = false, held = false, keepOpen = false
    const over = () => point && folder.node.contains(doc.elementFromPoint(point.x, point.y))
    const check = () => {
      if (!arrived || over()) return
      keepOpen = false
      if (held) stop()
      else folder.phase("receiving")
    }
    const pointer = (event: PointerEvent) => {
      point = { x: event.clientX, y: event.clientY }
      check()
    }
    const token = {}
    let pending = true, animating = true
    const show = () => {
      if (this.moving.get(card) === token) {
        this.moving.delete(card)
        delete card.dataset.moving
      }
    }
    const maybeShow = () => { if (!animating && !pending) show() }
    const stop = () => {
      window.clearTimeout(receipt)
      remove?.()
      animating = false
      maybeShow()
      doc.removeEventListener("pointermove", pointer)
      doc.removeEventListener("scroll", check, true)
      window.removeEventListener("blur", stop)
      folder.phase(undefined)
      if (this.active?.stop === stop) this.active = undefined
    }
    this.active = { folder, stop }
    if (point && !matchMedia("(pointer: coarse)").matches) {
      doc.addEventListener("pointermove", pointer)
      doc.addEventListener("scroll", check, true)
      window.addEventListener("blur", stop)
    } else point = undefined
    const arrive = () => {
      arrived = true
      keepOpen = !!over()
      folder.phase(keepOpen ? "receiving-held" : "receiving")
      receipt = window.setTimeout(() => {
        animating = false
        maybeShow()
        if (!keepOpen || !over()) { stop(); return }
        remove?.()
        held = true
        folder.phase("held")
      }, timing.receipt)
    }
    // Take the snapshot before calling the host: persisting may remove the card synchronously.
    if (!reduced && timing.flight > 0) remove = flyCard(card, folder.node, timing.flight, arrive)
    this.moving.set(card, token)
    card.dataset.moving = ""
    const settle = () => { pending = false; maybeShow() }
    const reject = () => {
      pending = false
      if (this.active?.stop === stop) stop()
      else maybeShow()
    }
    try {
      const result = persist(noteId, folderId)
      if (result === false) { reject(); return false }
      if (result != null && typeof (result as PromiseLike<unknown>).then === "function") {
        Promise.resolve(result).then(ok => { if (ok === false) reject(); else settle() }, reject)
      } else settle()
      if (!remove && this.active?.stop === stop) {
        if (reduced && !point) receipt = window.setTimeout(arrive, timing.receipt)
        else arrive()
      }
    } catch { reject(); return false }
    return true
  }
}

export const LibraryContext = createContext<{ gestures: Gestures; moveLabel: string } | null>(null)

/** Connect a host's own menu or keyboard shortcut to the same release and receipt as drag. */
export function useMoveNote() {
  return useContext(LibraryContext)?.gestures.move
}

/** Scope moves to the mounted cards and folders without owning the host's data. */
export function NoteLibrary({ children, onMoveNote, moveLabel = "Move to folder", cancelLabel = "Cancel" }: NoteLibraryProps) {
  const [source, choose] = useState<Card | null>(null)
  const [gestures] = useState(() => new Gestures(choose))
  const dialog = useRef<HTMLDialogElement>(null)
  const context = useMemo(() => ({ gestures, moveLabel }), [gestures, moveLabel])
  useLayoutEffect(() => { gestures.persist = onMoveNote }, [gestures, onMoveNote])
  useLayoutEffect(() => () => {
    gestures.endDrag()
    gestures.active?.stop()
    for (const card of gestures.moving.keys()) delete card.dataset.moving
    gestures.moving.clear()
  }, [gestures])
  useLayoutEffect(() => { if (source) dialog.current?.showModal() }, [source])
  return (
    <LibraryContext.Provider value={context}>
      {children}
      {source && (
        <dialog ref={dialog} className="one-note-destinations" role="dialog" aria-label={moveLabel} onClose={() => choose(null)}>
          <strong>{moveLabel}</strong>
          {[...gestures.folders.values()].filter(folder => folder.drop || onMoveNote).map(folder => (
            <button type="button" key={folder.id} onClick={() => {
              dialog.current?.close()
              if (gestures.cards.get(source.id) === source.node && gestures.move(source.id, folder.id)) {
                folder.node.querySelector<HTMLElement>(".ods-folder-open")?.focus({ preventScroll: true })
              }
            }}>{folder.name}</button>
          ))}
          <button type="button" onClick={() => dialog.current?.close()}>{cancelLabel}</button>
        </dialog>
      )}
    </LibraryContext.Provider>
  )
}
