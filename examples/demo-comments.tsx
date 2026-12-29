import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { applyNoteOperations } from "../src/engine/operations.ts"
import {
  NoteComments, commentRange, type NoteCommentRange, type NoteCommentsController, type NoteCommentThread,
  type NoteCommentEntry, type NoteCommentDraft, type NoteCommentPerson,
} from "../src/comments.tsx"
import "../src/comments.css"

const me: NoteCommentPerson = { id: "1", name: "Robin Lee", kind: "person" }
const assistant: NoteCommentPerson = { id: "2", name: "Assistant", kind: "assistant" }
const lin: NoteCommentPerson = { id: "3", name: "林雨", kind: "person" }
const now = () => new Date().toISOString()
const seed: NoteCommentThread = {
  id: "rhythm", resolved: false,
  range: { version: 1, before: "“The eye tracks ", after: " before it decodes", unique: true,
    start: { blockId: "ed-p1", offset: 16 }, end: { blockId: "ed-p1", offset: 33 }, quote: "horizontal rhythm" },
  comments: [
    { id: "question", author: lin, createdAt: new Date(Date.now() - 180000).toISOString(),
      body: "@Assistant What sets the rhythm here?", mentions: [{ start: 0, end: 10, id: assistant.id }] },
    { id: "answer", author: assistant, createdAt: now(), body: "Even gaps help the eye move along the line. You could make that idea more concrete.",
      suggestion: { text: "the spacing between words" } },
  ],
}
const failed: NoteCommentThread = {
  id: "questions", resolved: false,
  range: { version: 1, before: "", after: "", unique: true,
    start: { blockId: "ed-h3", offset: 0 }, end: { blockId: "ed-h3", offset: 14 }, quote: "Open questions" },
  comments: [
    { id: "example", author: me, createdAt: now(), body: "@Assistant What would you add?",
      mentions: [{ start: 0, end: 10, id: assistant.id }] },
    { id: "offline", author: assistant, createdAt: now(), body: "", state: "failed", reason: "Connection lost." },
  ],
}

export function DemoComments({ controller, noteId }: { controller: NoteCommentsController; noteId: string }) {
  const [margin, setMargin] = useState<HTMLElement | null>(null)
  const [notes, setNotes] = useState<Record<string, NoteCommentThread[]>>({ "editorial-essay": [seed, failed] })
  const [drafts] = useState(() => new Map<string, Map<string, (NoteCommentDraft & { range?: NoteCommentRange }) | undefined>>())
  if (!drafts.has(noteId)) drafts.set(noteId, new Map())
  const jobs = useRef(new Map<string, number>())
  const update = (change: (threads: NoteCommentThread[]) => NoteCommentThread[]) =>
    setNotes(all => ({ ...all, [noteId]: change(all[noteId] ?? []) }))
  useLayoutEffect(() => {
    // Keep the last mapped ranges even if the editor disconnects before cleanup.
    let anchors = controller.getSnapshot()?.anchors, doc = controller.view?.state.doc
    const unsubscribe = controller.subscribe(() => {
      const current = controller.getSnapshot()?.anchors
      if (current?.size) {
        anchors = current
        doc = controller.view?.state.doc
      }
    })
    return () => {
      unsubscribe()
      if (anchors?.size) update(threads => threads.map(thread => {
        const anchor = anchors?.get(thread.id)
        if (!doc || anchor?.status !== "attached") return thread
        const range = commentRange(doc, anchor.from, anchor.to)
        if (!range || !thread.range) return thread
        return { ...thread, range: { ...range, unique: thread.range.unique } }
      }))
    }
  }, [controller, noteId])
  useEffect(() => {
    const timers = jobs.current
    return () => {
      timers.forEach(timer => clearTimeout(timer))
      timers.clear()
    }
  }, [])
  function replace(id: string, entry: NoteCommentEntry) {
    const view = controller.view
    const anchor = controller.getSnapshot()?.anchors.get(id)
    if (!view?.editable || view.composing || anchor?.status !== "attached" || !entry.suggestion) return false
    const range = commentRange(view.state.doc, anchor.from, anchor.to)
    if (!range || range.start.blockId !== range.end.blockId || range.quote !== anchor.range?.quote) return false
    const result = applyNoteOperations(view.state, [{
      type: "replaceText", id: range.start.blockId, from: range.start.offset, to: range.end.offset,
      expect: range.quote, text: entry.suggestion.text,
    }])
    if (result.status !== "applied") return false
    view.dispatch(result.transaction)
    return true
  }
  function remove(entry: NoteCommentEntry) {
    clearTimeout(jobs.current.get(entry.id))
    jobs.current.delete(entry.id)
    update(threads => threads.map(t => ({ ...t, comments: t.comments.filter(e => e.id !== entry.id) })).filter(t => t.comments.length))
  }
  function patch(id: string, fields: Partial<NoteCommentEntry>) {
    update(threads => threads.map(t => ({ ...t, comments: t.comments.map(e => e.id === id ? { ...e, ...fields } : e) })))
  }
  function answer(id: string) {
    jobs.current.set(id, window.setTimeout(() => {
      jobs.current.delete(id)
      patch(id, { state: undefined, body: "I’d follow this passage with a short example so readers can see the idea in practice." })
    }, 1500))
  }
  function entries(draft: NoteCommentDraft) {
    const list: NoteCommentEntry[] = [{ ...draft, author: me, createdAt: now(), id: crypto.randomUUID() }]
    if (draft.mentions?.some(m => m.id === assistant.id)) {
      const id = crypto.randomUUID()
      list.push({ id, author: assistant, createdAt: now(), body: "", state: "working" })
      answer(id)
    }
    return list
  }
  const resolve = (id: string, resolved: boolean) => update(threads => threads.map(t => t.id === id ? { ...t, resolved } : t))
  return <>
    <aside className="demo-comment-margin" ref={setMargin} aria-label="Comments" />
    <NoteComments key={noteId} controller={controller} drafts={drafts.get(noteId)} margin={margin} threads={notes[noteId] ?? []}
      mentions={[assistant, me, lin]} capabilities={{ comment: true, resolve: true, delete: true, applySuggestion: true }}
      applySuggestion={replace}
      create={(range, draft) => {
        const thread = { id: crypto.randomUUID(), range, resolved: false, comments: entries(draft) }
        update(threads => [...threads, thread])
        return thread.id
      }}
      reply={(id, draft) => {
        const added = entries(draft)
        update(threads => threads.map(t => t.id === id ? { ...t, comments: [...t.comments, ...added] } : t))
      }}
      resolve={id => resolve(id, true)} reopen={id => resolve(id, false)} delete={remove}
      stop={({ id }) => {
        clearTimeout(jobs.current.get(id))
        jobs.current.delete(id)
        patch(id, { state: "stopped" })
      }}
      retry={({ id }) => {
        patch(id, { state: "working", reason: undefined })
        answer(id)
      }} />
  </>
}
