import { useContext, useLayoutEffect, useRef, type ReactNode } from "react"
import { LibraryContext } from "./note-move.js"

export type NoteCardProps = {
  noteId?: string
  title?: string
  excerpt?: string
  date?: string
  thumbnail?: ReactNode
  untitled?: string
  empty?: string
  onOpen?: () => void
}

/** A paper preview. Only cards with an id inside NoteLibrary participate in moves. */
export function NoteCard({ noteId, title, excerpt, date, thumbnail, onOpen, untitled = "Untitled", empty = "No content" }: NoteCardProps) {
  const name = title?.trim() || untitled
  const text = excerpt?.trim()
  const ref = useRef<HTMLElement>(null)
  const library = useContext(LibraryContext)
  const gestures = noteId ? library?.gestures : undefined
  useLayoutEffect(() => {
    if (!gestures || !noteId) return
    const node = ref.current!
    gestures.cards.set(noteId, node)
    return () => {
      if (gestures.drag?.node === node) gestures.endDrag()
      gestures.cards.delete(noteId)
      if (gestures.moving.delete(node)) delete node.dataset.moving
    }
  }, [gestures, noteId])
  const choose = () => gestures?.choose({ id: noteId!, node: ref.current! })
  return (
    <article data-slot="note-card" className="one-note-card" ref={ref} draggable={!!gestures}
      onDragStart={event => {
        if (!gestures || !noteId) return
        event.dataTransfer.effectAllowed = "move"
        event.dataTransfer.setData("application/x-open-note", "move")
        gestures.drag = { id: noteId, node: event.currentTarget }
      }}
      onDragEnd={() => gestures?.endDrag()}
      onKeyDown={event => {
        if (gestures && !event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "m") {
          event.preventDefault()
          choose()
        }
      }}>
      <strong>{onOpen ? <button type="button" className="one-card-open" onClick={onOpen}>{name}</button> : name}</strong>
      {(text || !thumbnail) && <span className="one-card-excerpt">{text || empty}</span>}
      {thumbnail != null && <div className="one-card-thumbnail">{thumbnail}</div>}
      {date && <span className="one-card-date">{date}</span>}
      {gestures && <button type="button" className="one-card-move" aria-label={`${library!.moveLabel}: ${name}`}
        aria-haspopup="dialog" aria-keyshortcuts="M" onClick={choose}>•••</button>}
    </article>
  )
}
