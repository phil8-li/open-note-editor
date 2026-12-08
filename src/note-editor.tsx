"use client"

import { BlockNoteEditor, docToBlocks, type Block, type PartialBlock } from "@blocknote/core"
import { NoteEditorSurface, useCreateNoteEditor } from "./surface.ts"
import { Button } from "@phil8-li/open-design-system/react"
import { SparklesIcon } from "@phil8-li/open-icon-library/react"
import { closeHistory } from "@tiptap/pm/history"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { noteFormatSources, readNoteFormatPlan, readNoteFormatSources, type NoteFormatPlan, type NoteFormatSource } from "./auto-format.ts"
import { createNoteFormatTransaction, createNoteTranscriptTransaction } from "./transactions.ts"
import type { DictationProvider } from "./voice.ts"
import { VoiceDraft } from "./voice-draft.tsx"

export type NoteEditorSnapshot = {
  blocks: Block[]
  /** Portable interchange. Native blocks retain the full editing structure. */
  markdown: string
}

export type NoteEditorProps = ({ initialBlocks?: PartialBlock[]; initialMarkdown?: never }
  | { initialBlocks?: never; initialMarkdown?: string }) & {
  noteId: string
  label?: string
  editable?: boolean
  theme?: "light" | "dark"
  onChange?: (snapshot: NoteEditorSnapshot) => void
  requestFormat?: (sources: NoteFormatSource[], signal: AbortSignal) => Promise<unknown>
  dictation?: DictationProvider
}

type FormatPhase = { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "review"; original: ProseMirrorNode; plan: NoteFormatPlan; preview: Block[] }

type EditorNotice = { source: "format" | "dictation"; message: string }

const subscribe = () => () => {}
const clientSnapshot = () => true
const serverSnapshot = () => false

export function NoteEditor(props: NoteEditorProps) {
  const mounted = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot)
  return <section className="one-editor" data-editor-phase={mounted ? "ready" : "loading"} aria-label={props.label ?? "Note"}>
    {mounted ? <EditorSession key={props.noteId} {...props} /> : <>
      {(props.editable !== false && (props.requestFormat || props.dictation)) && <div className="one-toolbar">
        {props.dictation && <Button type="button" variant="ghost" disabled>Start dictation</Button>}
        {props.requestFormat && <Button type="button" variant="secondary" disabled>Format with AI</Button>}
      </div>}
      <div className="one-body one-loading" role="status" aria-label="Loading note">
        <span /><span /><span />
      </div>
    </>}
  </section>
}

function EditorSession({
  label = "Note", initialBlocks, initialMarkdown, editable = true, theme = "light", onChange, requestFormat, dictation,
}: NoteEditorProps) {
  const [seed] = useState(() => initialMarkdown === undefined ? initialBlocks
    : BlockNoteEditor.create().tryParseMarkdownToBlocks(initialMarkdown))
  const editor = useCreateNoteEditor({
    initialContent: seed?.length ? seed : undefined,
    domAttributes: { editor: { "aria-label": label + " body" } },
  })
  const lastDocument = useRef(editor.prosemirrorState.doc)
  const reportChange = () => {
    // Tiptap also emits updates when the host changes edit permissions.
    const document = editor.prosemirrorState.doc
    const previous = lastDocument.current
    lastDocument.current = document
    if (editable && editor.isEditable && onChange && !document.eq(previous)) {
      onChange({ blocks: editor.document, markdown: editor.blocksToMarkdownLossy() })
    }
  }
  const [phase, setPhase] = useState<FormatPhase>({ kind: "idle" })
  const [notice, setNotice] = useState<EditorNotice | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pending = useRef<AbortController | null>(null)
  const formatButton = useRef<HTMLButtonElement>(null)

  useEffect(() => () => clearTimeout(noticeTimer.current), [])
  useEffect(() => () => {
    pending.current?.abort()
    pending.current = null
  }, [editor])
  useEffect(() => {
    if (editable && requestFormat) return
    pending.current?.abort()
    pending.current = null
    setPhase({ kind: "idle" })
    setNotice(current => current?.source === "format" ? null : current)
  }, [editable, requestFormat])

  const announce = (message: string, source: EditorNotice["source"] = "format") => {
    clearTimeout(noticeTimer.current)
    setNotice({ source, message })
    noticeTimer.current = setTimeout(() => setNotice(null), 4500)
  }

  const request = async () => {
    if (!editable || !editor.isEditable || !requestFormat || pending.current) return
    const original = editor.prosemirrorState.doc
    const input = noteFormatSources(original)
    if (!input.length) { announce("Add text to format."); return }
    const controller = new AbortController()
    pending.current = controller
    setPhase({ kind: "requesting" })
    announce("Checking format.")
    try {
      const sources = readNoteFormatSources(input)
      const result = await requestFormat(sources, controller.signal)
      if (controller.signal.aborted || pending.current !== controller) return
      const plan = readNoteFormatPlan(result, sources)
      const candidate = createNoteFormatTransaction(editor.prosemirrorState, original, plan)
      if (!candidate) {
        announce("The note is already formatted.")
        setPhase({ kind: "idle" })
        return
      }
      setPhase({ kind: "review", original, plan, preview: docToBlocks(candidate.doc) })
      announce("Format ready for review.")
    } catch {
      if (controller.signal.aborted || pending.current !== controller) return
      announce(editor.prosemirrorState.doc.eq(original)
        ? "Could not check the format. Try again."
        : "The note changed. Request a new format.")
      setPhase({ kind: "idle" })
    } finally {
      if (pending.current === controller) pending.current = null
    }
  }

  const dismiss = () => {
    pending.current?.abort()
    pending.current = null
    setPhase({ kind: "idle" })
    requestAnimationFrame(() => formatButton.current?.focus())
  }

  const apply = () => {
    if (phase.kind !== "review" || !editable || !editor.isEditable) return
    const view = editor.prosemirrorView
    try {
      const transaction = createNoteFormatTransaction(view.state, phase.original, phase.plan)
      if (transaction) {
        view.dispatch(transaction)
        view.dispatch(closeHistory(view.state.tr))
      }
    } catch {
      announce("The note changed. Request a new format.")
      dismiss()
      return
    }
    setPhase({ kind: "idle" })
    requestAnimationFrame(() => {
      if (editor.domElement?.isConnected) editor.focus()
    })
    announce("Format applied. Use Undo to restore the previous layout.")
  }

  const insert = (text: string) => {
    if (!editable || !editor.isEditable) return
    const view = editor.prosemirrorView
    const transaction = createNoteTranscriptTransaction(view.state, text)
    if (!transaction) return
    view.dispatch(transaction)
    view.dispatch(closeHistory(view.state.tr))
    editor.focus()
  }

  return <>
    {editable && (requestFormat || dictation) && <div className="one-toolbar">
      {dictation && <VoiceDraft capture={dictation} onInsert={insert} announce={message => announce(message, "dictation")} />}
      {requestFormat && <div className="one-actions" data-format-phase={phase.kind}>
        <Button type="button" ref={formatButton} variant="secondary" onClick={() => { void request() }}
          disabled={phase.kind !== "idle"} aria-busy={phase.kind === "requesting"}>
          <SparklesIcon size={16} />Format with AI
        </Button>
        {phase.kind === "requesting" && <Button type="button" variant="ghost" onClick={() => {
          dismiss()
          announce("Formatting cancelled.")
        }}>Cancel</Button>}
      </div>}
    </div>}
    <div className="one-body">
      <NoteEditorSurface editor={editor} editable={editable} theme={theme} className="one-note"
        onChange={reportChange} />
    </div>
    {phase.kind === "review" && editable && requestFormat &&
      <FormatReview blocks={phase.preview} theme={theme} onApply={apply} onDismiss={dismiss} />}
    <output className="one-status" role="status">{notice?.message}</output>
  </>
}

function FormatReview({ blocks, theme, onApply, onDismiss }: {
  blocks: Block[]; theme: "light" | "dark"; onApply: () => void; onDismiss: () => void
}) {
  const editor = useCreateNoteEditor({ initialContent: blocks })
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog ref={dialog} className="one-review" aria-label="Review format"
    onCancel={event => { event.preventDefault(); onDismiss() }}>
    <header><h2>Review format</h2></header>
    <div className="one-preview">
      <NoteEditorSurface editor={editor} editable={false} theme={theme} className="one-note"
        formattingToolbar={false} slashMenu={false} sideMenu={false} />
    </div>
    <footer className="one-actions">
      <Button type="button" variant="ghost" onClick={onDismiss} autoFocus>Cancel</Button>
      <Button type="button" onClick={onApply}>Apply format</Button>
    </footer>
  </dialog>
}
