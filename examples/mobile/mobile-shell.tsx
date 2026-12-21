/**
 * Mobile-first chrome for the demo (lazy chunk, never on the desktop import graph):
 * iPhone 18 Pro and Duo folded get floating Liquid Glass nav circles, a collapsing large title,
 * a bottom inset capsule with a detached Voice island, a keyboard-docked formatting accessory and
 * interactive sheets. Duo unfolded gets a hinge-aware two-pane book spread. The NoteEditor itself
 * lives in demo.tsx and is never remounted by any of this.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type PointerEvent as ReactPointerEvent } from "react"
import {
  applyPostureParams, isPreviewMessage, previewParams, useScrollMinimize, useVisualKeyboard, writeKeyboardInset, type DevicePosture,
} from "../../src/mobile-posture.ts"
import type { FormatTransitionOrigin } from "../../src/index.ts"
import {
  BLOCK_KINDS, activeMarks, applyLink, normalizeLink, blockPosition, blockText, currentBlock, deleteBlock, duplicateBlock, insertBlock, kindOf,
  moveBlock, outlineOf, selectedText, toggleBlockKind, toggleMark, turnBlockInto, type BlockKind, type Editor, type OutlineEntry,
} from "./editor-commands.ts"
import * as I from "./icons.tsx"
import { Segmented, Sheet } from "./sheet.tsx"
import type { MobileDemoApi } from "./types.ts"

type SheetName = "notes" | "insert" | "settings" | "voice" | "block" | "link"
type DuoTab = "notes" | "voice" | "outline"
type ShellState = { sheet: SheetName | null; sheetPane: "left" | "right"; blockId: string | null; focus: boolean; duoTab: DuoTab; query: string }

// One tiny store shared by the chrome and the Duo side pane. It lives above every posture branch,
// so the notes search, open pane and focus mode survive fold / unfold verbatim.
let shell: ShellState = { sheet: null, sheetPane: "right", blockId: null, focus: false, duoTab: "notes", query: "" }
const listeners = new Set<() => void>()
const setShell = (patch: Partial<ShellState>) => {
  shell = { ...shell, ...patch }
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
const useShell = () => useSyncExternalStore(subscribe, () => shell, () => shell)

const originOf = (el: Element | null | undefined): FormatTransitionOrigin | undefined => {
  if (!el) return undefined
  const rect = el.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height, coordinateSpace: "viewport" }
}
const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault()

/** Follows the live editor document and selection with one rAF-coalesced subscription. */
function useEditorTick(editorRef: MobileDemoApi["editorRef"]) {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let frame = 0
    let stops: (() => void)[] = []
    let poll = 0
    const bump = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => setTick(t => t + 1)) }
    const attach = () => {
      const editor = editorRef.current
      if (!editor) { poll = window.setTimeout(attach, 150); return }
      const off1 = editor.onChange(bump)
      const off2 = editor.onSelectionChange(bump)
      stops = [() => off1?.(), () => off2?.()]
      bump()
    }
    attach()
    return () => { cancelAnimationFrame(frame); clearTimeout(poll); for (const stop of stops) stop() }
  }, [editorRef])
  return tick
}

/** Mirrors the editor's own voice state (recording, connecting, formatting) from its DOM attributes. */
function useLiveStatus() {
  const [status, setStatus] = useState<{ kind: "recording" | "connecting" | "formatting" | null; since: number }>({ kind: null, since: 0 })
  useEffect(() => {
    const read = () => {
      const voice = document.querySelector(".one-editor .one-voice-btn")
      const kind = voice?.hasAttribute("data-voice-recording") ? "recording"
        : voice?.hasAttribute("data-voice-connecting") ? "connecting"
          : document.querySelector(".one-editor .one-actions[data-format-phase='requesting']") ? "formatting" : null
      setStatus(current => (current.kind === kind ? current : { kind, since: Date.now() }))
    }
    read()
    const observer = new MutationObserver(read)
    const root = document.getElementById("app")
    if (root) observer.observe(root, { subtree: true, attributes: true, attributeFilter: ["data-voice-recording", "data-voice-connecting", "data-format-phase"] })
    return () => observer.disconnect()
  }, [])
  const [, force] = useState(0)
  useEffect(() => {
    if (status.kind !== "recording") return
    const timer = setInterval(() => force(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [status.kind])
  return status
}

type Toast = { key: number; message: string; undo?: () => void }

function useToast() {
  const [toast, setToast] = useState<Toast | null>(null)
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(current => (current?.key === toast.key ? null : current)), 4200)
    return () => clearTimeout(timer)
  }, [toast])
  const show = useCallback((message: string, undo?: () => void) => setToast({ key: Date.now(), message, undo }), [])
  return { toast, show, clear: () => setToast(null) }
}

// ---- Shared pieces ------------------------------------------------------------------------------

function sheenHandlers() {
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    event.currentTarget.style.setProperty("--lg-px", `${((event.clientX - rect.left) / rect.width) * 100}%`)
    event.currentTarget.style.setProperty("--lg-py", `${((event.clientY - rect.top) / rect.height) * 100}%`)
  }
  return { onPointerDown: move, onPointerMove: move }
}

function VoiceLauncher({ api, onDone, compact = false }: { api: MobileDemoApi; onDone?: () => void; compact?: boolean }) {
  return <div className="mob-voice" data-compact={compact || undefined}>
    <button type="button" className="mob-record" onClick={() => { api.voiceHandle.current?.startRecording(); onDone?.() }}>
      <span className="mob-record-dot" aria-hidden="true"><I.Mic size={26} /></span>
      <span className="mob-record-text"><strong>Record voice note</strong><span>Speak freely in English and 中文. Formatting keeps your exact words.</span></span>
    </button>
    <div className="mob-health">{api.health}</div>
    <p className="one-group-label">Samples</p>
    <ul className="one-group">
      {api.samples.map(sample => <li key={sample.id}>
        <button type="button" className="one-row" data-sample={sample.id} onClick={() => { api.voiceHandle.current?.loadSample(sample.text, { mode: api.sampleMode }); onDone?.() }}>
          <span className="mob-row-icon" aria-hidden="true"><I.Waveform size={18} /></span>
          <span className="mob-row-text"><span className="mob-row-title">{sample.label}</span>
            <span className="mob-row-sub">{sample.text.slice(0, 64)}…</span></span>
          <I.Play size={16} className="mob-row-trail" />
        </button>
      </li>)}
      <li>
        <button type="button" className="one-row" onClick={() => { api.pickClip(); onDone?.() }}>
          <span className="mob-row-icon" aria-hidden="true"><I.Upload size={18} /></span>
          <span className="mob-row-text"><span className="mob-row-title">Test audio clip</span><span className="mob-row-sub">Transcribe a recording on this device</span></span>
        </button>
      </li>
    </ul>
    <p className="one-group-label">Sample playback</p>
    <Segmented label="Sample playback" name="playback" value={api.sampleMode} onChange={api.setSampleMode}
      options={[{ value: "stream", label: "Stream" }, { value: "instant", label: "Instant" }]} />
    <p className="one-group-label mob-gap">Formatter</p>
    <Segmented label="Voice formatter" name="formatter" value={api.formatter} onChange={api.setFormatter}
      options={[{ value: "model", label: "Local model" }, { value: "rules", label: "Bilingual rules" }]} />
  </div>
}

function NotesSearch({ query }: { query: string }) {
  return <label className="mob-search"><I.Search size={17} />
    <input type="search" placeholder="Search notes" aria-label="Search notes" value={query}
      onChange={event => setShell({ query: event.target.value })} />
  </label>
}

function NotesList({ api, onPick, query = "" }: { api: MobileDemoApi; onPick?: () => void; query?: string }) {
  const q = query.trim().toLowerCase()
  const notes = q ? api.notes.filter(note => `${note.title} ${note.excerpt}`.toLowerCase().includes(q)) : api.notes
  return <ul className="one-group mob-notes" aria-label="Notes">
    {notes.map(note => <li key={note.id}>
      <button type="button" className="one-row mob-note-row" data-note={note.id} aria-current={note.id === api.activeId ? "true" : undefined}
        onClick={() => { api.setActive(note.id); onPick?.() }}>
        <span className="mob-row-text">
          <span className="mob-row-title">{note.title}</span>
          <span className="mob-row-sub">{note.excerpt || "No additional text"}</span>
        </span>
        {note.voiceCount > 0 && <span className="mob-badge" aria-label={`${note.voiceCount} voice transcripts`}><I.Mic size={12} />{note.voiceCount}</span>}
        {note.id === api.activeId && <I.Check size={18} className="mob-row-check" />}
      </button>
    </li>)}
    {!notes.length && <li className="mob-empty">No notes match “{query}”.</li>}
  </ul>
}

function SettingsBody({ api, onOpenVoice, onBlock }: { api: MobileDemoApi; onOpenVoice?: () => void; onBlock?: () => void }) {
  const replayRef = useRef<HTMLButtonElement>(null)
  return <div className="mob-settings">
    <p className="one-group-label">Appearance</p>
    <Segmented label="Appearance" name="appearance" value={api.dark ? "dark" : "light"} onChange={value => api.setDark(value === "dark")}
      options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} />
    <p className="one-group-label mob-gap">Transition</p>
    <Segmented label="Transition" name="transition" value={api.transition} onChange={api.setTransition} options={api.transitionOptions} />
    <p className="one-group-label mob-gap">Alignment</p>
    <Segmented label="Alignment" name="alignment" value={api.alignment} onChange={api.setAlignment}
      options={api.alignmentOptions.map(option => ({ ...option, label: option.value === "native-justify" ? "Native" : option.label }))} />
    <ul className="one-group mob-gap-lg">
      <li><button type="button" ref={replayRef} className="one-row" disabled={!api.canReplay} data-action="replay"
        onClick={() => api.replay(originOf(replayRef.current))}>
        <span className="mob-row-icon" aria-hidden="true"><I.Play size={16} /></span><span className="mob-row-title">Replay transition</span>
        {!api.canReplay && <span className="mob-row-note">Format first</span>}
      </button></li>
      {api.canReset && <li><button type="button" className="one-row" data-action="reset" onClick={api.reset}>
        <span className="mob-row-icon" aria-hidden="true"><I.Reset size={18} /></span><span className="mob-row-title">Reset note</span>
      </button></li>}
      {onOpenVoice && <li><button type="button" className="one-row" data-action="voice" onClick={onOpenVoice}>
        <span className="mob-row-icon" aria-hidden="true"><I.Waveform size={18} /></span><span className="mob-row-title">Voice samples</span>
      </button></li>}
      {onBlock && <li><button type="button" className="one-row" data-action="block" onClick={onBlock}>
        <span className="mob-row-icon" aria-hidden="true"><I.Ellipsis size={18} /></span><span className="mob-row-title">Block actions</span>
      </button></li>}
    </ul>
    <p className="mob-footnote">Open Note Editor · MIT · Local-first voice, $0 cloud</p>
  </div>
}

const KIND_ICON: Record<BlockKind, (props: { size?: number }) => ReactNode> = {
  paragraph: I.Text, h1: I.HeadingOne, h2: I.HeadingTwo, h3: I.HeadingThree, bullet: I.BulletList, numbered: I.NumberedList,
  check: I.Checklist, quote: I.Quote, code: I.Code, table: I.Table,
}

function InsertGrid({ onPick }: { onPick: (kind: BlockKind) => void }) {
  return <div className="mob-insert-grid" role="list">
    {BLOCK_KINDS.map(entry => {
      const Icon = KIND_ICON[entry.kind]
      return <button key={entry.kind} type="button" role="listitem" className="mob-tile" data-kind={entry.kind} onClick={() => onPick(entry.kind)}>
        <span className="mob-tile-icon" aria-hidden="true"><Icon size={22} /></span>
        <span className="mob-tile-label">{entry.label}</span>
        <span className="mob-tile-hint">{entry.hint}</span>
      </button>
    })}
  </div>
}

function BlockActionsBody({ api, blockId, onDone, toast }: { api: MobileDemoApi; blockId: string | null; onDone: () => void; toast: (message: string, undo?: () => void) => void }) {
  const editor = api.editorRef.current
  const block = editor && blockId ? (() => { try { return editor.getBlock(blockId) } catch { return undefined } })() : undefined
  if (!editor || !block) return <p className="mob-empty">Place the caret in a block to see its actions.</p>
  const { index, count } = blockPosition(editor, block.id)
  const kind = kindOf(block)
  const excerpt = blockText(block as never).trim()
  const run = (fn: () => void, message?: string) => {
    fn()
    onDone()
    if (message) toast(message, () => editor.undo())
  }
  return <div className="mob-block">
    <p className="mob-block-preview"><span className="mob-block-kind">{BLOCK_KINDS.find(entry => entry.kind === kind)?.label ?? block.type}</span>{excerpt ? ` · ${excerpt.slice(0, 90)}` : ""}</p>
    <ul className="one-group">
      <li><button type="button" className="one-row" data-action="duplicate" onClick={() => run(() => duplicateBlock(editor, block.id), "Block duplicated")}>
        <span className="mob-row-icon" aria-hidden="true"><I.Duplicate size={18} /></span><span className="mob-row-title">Duplicate</span></button></li>
      <li><button type="button" className="one-row" data-action="move-up" disabled={index <= 0} onClick={() => run(() => moveBlock(editor, block.id, "up"))}>
        <span className="mob-row-icon" aria-hidden="true"><I.ArrowUp size={18} /></span><span className="mob-row-title">Move up</span></button></li>
      <li><button type="button" className="one-row" data-action="move-down" disabled={index < 0 || index >= count - 1} onClick={() => run(() => moveBlock(editor, block.id, "down"))}>
        <span className="mob-row-icon" aria-hidden="true"><I.ArrowDown size={18} /></span><span className="mob-row-title">Move down</span></button></li>
    </ul>
    <p className="one-group-label">Turn into</p>
    <div className="mob-turn-grid">
      {BLOCK_KINDS.filter(entry => entry.kind !== "table").map(entry => {
        const Icon = KIND_ICON[entry.kind]
        return <button key={entry.kind} type="button" className="mob-chip" aria-pressed={entry.kind === kind} data-kind={entry.kind}
          disabled={block.type === "table" || block.type === "image"}
          onClick={() => run(() => turnBlockInto(editor, block.id, entry.kind as Exclude<BlockKind, "table">))}>
          <Icon size={18} /><span>{entry.label}</span>
        </button>
      })}
    </div>
    <ul className="one-group mob-gap-lg">
      <li><button type="button" className="one-row mob-destructive" data-action="delete" onClick={() => run(() => deleteBlock(editor, block.id), "Block deleted")}>
        <span className="mob-row-icon" aria-hidden="true"><I.Trash size={18} /></span><span className="mob-row-title">Delete block</span></button></li>
    </ul>
  </div>
}

function LinkBody({ editor, onDone }: { editor: Editor | null; onDone: () => void }) {
  const [url, setUrl] = useState("")
  const [text, setText] = useState(() => selectedText(editor))
  const hasSelection = Boolean(selectedText(editor))
  // Plain text with a URL keyboard: `example.com` is valid once normalized to https://example.com.
  const href = normalizeLink(url)
  return <form className="mob-link" onSubmit={event => { event.preventDefault(); if (editor && href && applyLink(editor, href, hasSelection ? undefined : text)) onDone() }}>
    <label className="mob-field"><span>Address</span>
      <input type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="done"
        placeholder="example.com" value={url} onChange={event => setUrl(event.target.value)} aria-invalid={url.trim() && !href ? true : undefined} autoFocus />
    </label>
    {!hasSelection && <label className="mob-field"><span>Text</span>
      <input type="text" placeholder="Link text" value={text} onChange={event => setText(event.target.value)} />
    </label>}
    <button type="submit" className="mob-primary" disabled={!href}>Add link</button>
  </form>
}

// ---- Chrome --------------------------------------------------------------------------------------

function TopBar({ api, scrolled, live }: { api: MobileDemoApi; scrolled: boolean; live: boolean }) {
  const title = api.notes.find(note => note.id === api.activeId)?.title ?? "Note"
  return <div className="mob-topbar" data-scrolled={scrolled && !live ? "true" : "false"} data-live={live || undefined}>
    <button type="button" className="one-lg one-lg-btn one-lg-circle one-lg-sheen mob-nav" aria-label="Notes" data-control="notes-back"
      {...sheenHandlers()} onClick={() => setShell({ sheet: "notes", sheetPane: "right" })}>
      <I.ChevronLeft size={22} />
    </button>
    <button type="button" className="one-lg one-lg-pill mob-title-pill" aria-hidden={!scrolled || live} tabIndex={scrolled && !live ? 0 : -1}
      data-control="title-pill" onClick={() => api.scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" })}>
      <span>{title}</span>
    </button>
    <button type="button" className="one-lg one-lg-btn one-lg-circle one-lg-sheen mob-nav" aria-label="More" data-control="more"
      {...sheenHandlers()} onClick={() => setShell({ sheet: "settings", sheetPane: "right" })}>
      <I.Ellipsis size={22} />
    </button>
  </div>
}

type DockItem = "notes" | "insert" | "format"

function BottomDock({ api, minimized, expand, active, posture, hidden }: {
  api: MobileDemoApi; minimized: boolean; expand: () => void; active: DockItem | null; posture: DevicePosture; hidden: boolean
}) {
  const capsuleRef = useRef<HTMLDivElement>(null)
  const items = useRef(new Map<DockItem, HTMLButtonElement>())
  const [pressed, setPressed] = useState<DockItem | null>(null)
  const [lens, setLens] = useState<{ x: number; w: number } | null>(null)
  const lensItem = pressed ?? active
  const duo = posture === "duo-open"

  useLayoutEffect(() => {
    const el = lensItem ? items.current.get(lensItem) : null
    if (!el) { setLens(current => (current ? { ...current, w: current.w } : null)); return }
    setLens({ x: el.offsetLeft, w: el.offsetWidth })
  }, [lensItem, minimized])

  const itemAt = (x: number): DockItem | null => {
    for (const [key, el] of items.current) {
      const rect = el.getBoundingClientRect()
      if (x >= rect.left && x <= rect.right) return key
    }
    return null
  }
  const act = (item: DockItem, el: HTMLElement) => {
    if (item === "notes") setShell({ sheet: "notes", sheetPane: "right" })
    else if (item === "insert") setShell({ sheet: "insert", sheetPane: "right" })
    else api.format(originOf(el))
  }

  const register = (key: DockItem) => (el: HTMLButtonElement | null) => { if (el) items.current.set(key, el); else items.current.delete(key) }
  const sheen = sheenHandlers()
  return <nav className="mob-dock" aria-label="Note actions" data-minimized={minimized ? "true" : "false"} data-duo={duo || undefined}
    data-hidden={hidden ? "true" : undefined} aria-hidden={hidden || undefined}>
    <div ref={capsuleRef} className="one-lg one-lg-pill one-lg-sheen mob-capsule"
      onClickCapture={event => { if (minimized) { event.preventDefault(); event.stopPropagation(); expand() } }}
      onPointerDown={event => { sheen.onPointerDown(event); if (!minimized) setPressed(itemAt(event.clientX)) }}
      onPointerMove={event => { sheen.onPointerMove(event); if (pressed && event.buttons) setPressed(itemAt(event.clientX) ?? pressed) }}
      onPointerUp={() => setPressed(null)} onPointerCancel={() => setPressed(null)} onPointerLeave={() => setPressed(null)}>
      <span className="one-lg-lens" aria-hidden="true" data-visible={lens && lensItem ? "true" : "false"}
        style={{ "--lens-x": `${lens?.x ?? 0}px`, "--lens-w": `${lens?.w ?? 0}px` } as CSSProperties} />
      {!duo && <button type="button" ref={register("notes")} className="one-lg-btn mob-dock-item" data-item="notes"
        aria-label="Notes" aria-expanded={active === "notes"} onClick={event => act("notes", event.currentTarget)}>
        <I.NotesList size={22} /><span className="mob-dock-label">Notes</span>
      </button>}
      <button type="button" ref={register("insert")} className="one-lg-btn mob-dock-item" data-item="insert"
        aria-label="Insert block" aria-expanded={active === "insert"} onClick={event => act("insert", event.currentTarget)}>
        <span className="mob-plus" aria-hidden="true"><I.Plus size={20} /></span>{duo && <span className="mob-dock-label">Insert</span>}
      </button>
      <button type="button" ref={register("format")} className="one-lg-btn mob-dock-item" data-item="format"
        aria-label="Format note" onClick={event => act("format", event.currentTarget)}>
        <I.Sparkles size={22} /><span className="mob-dock-label">Format</span>
      </button>
    </div>
    <button type="button" className="one-lg one-lg-btn one-lg-circle one-lg-sheen mob-island" aria-label="Voice note" data-control="voice"
      {...sheen} onClick={() => (duo ? setShell({ duoTab: "voice", focus: false }) : setShell({ sheet: "voice", sheetPane: "right" }))}>
      <I.Mic size={minimized ? 20 : 24} />
    </button>
  </nav>
}

function KeyboardAccessory({ api, tick, onBlock, onLink }: { api: MobileDemoApi; tick: number; onBlock: () => void; onLink: () => void }) {
  void tick
  const editor = api.editorRef.current
  const block = currentBlock(editor)
  const kind = kindOf(block)
  const marks = activeMarks(editor)
  const run = (fn: (editor: Editor) => void) => () => { const live = api.editorRef.current; if (live) fn(live) }
  const formatRef = useRef<HTMLButtonElement>(null)
  const dismiss = () => {
    const root = document.documentElement
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    if (root.dataset.keyboardSource === "explicit") {
      writeKeyboardInset(root, 0)
      if (window.parent !== window) window.parent.postMessage({ type: "one-mobile-preview:keyboard", open: false }, location.origin)
    }
  }
  const button = (key: string, label: string, icon: ReactNode, onClick: () => void, pressed?: boolean) =>
    <button key={key} type="button" className="one-lg-btn mob-acc-btn" data-acc={key} aria-label={label}
      aria-pressed={pressed === undefined ? undefined : pressed} onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={onClick}>{icon}</button>
  return <div className="mob-accessory" role="toolbar" aria-label="Formatting">
    <div className="one-lg one-lg-pill mob-acc-capsule">
      <div className="mob-acc-scroll">
        {button("insert", "Insert block", <I.Plus size={20} />, () => setShell({ sheet: "insert", sheetPane: "right" }))}
        {button("h2", "Heading 2", <I.HeadingTwo size={21} />, run(ed => toggleBlockKind(ed, "h2")), kind === "h2")}
        {button("bold", "Bold", <I.Bold size={19} />, run(ed => toggleMark(ed, "bold")), Boolean(marks.bold))}
        {button("italic", "Italic", <I.Italic size={19} />, run(ed => toggleMark(ed, "italic")), Boolean(marks.italic))}
        {button("bullet", "Bulleted list", <I.BulletList size={20} />, run(ed => toggleBlockKind(ed, "bullet")), kind === "bullet")}
        {button("check", "Checklist", <I.Checklist size={20} />, run(ed => toggleBlockKind(ed, "check")), kind === "check")}
        {button("quote", "Quote", <I.Quote size={20} />, run(ed => toggleBlockKind(ed, "quote")), kind === "quote")}
        {button("link", "Link", <I.Link size={19} />, onLink)}
        {button("block", "Block actions", <I.Ellipsis size={20} />, onBlock)}
        <button type="button" ref={formatRef} className="one-lg-btn mob-acc-btn mob-acc-text" data-acc="format" aria-label="Format note"
          onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={() => api.format(originOf(formatRef.current))}>
          <I.Sparkles size={18} /><span>Format</span>
        </button>
        {button("voice", "Voice note", <I.Mic size={20} />, () => (api.posture === "duo-open" ? setShell({ duoTab: "voice" }) : setShell({ sheet: "voice", sheetPane: "right" })))}
      </div>
    </div>
    <button type="button" className="one-lg one-lg-btn one-lg-circle mob-acc-dismiss" aria-label="Hide keyboard" data-acc="dismiss"
      onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={dismiss}>
      <I.ChevronDown size={22} />
    </button>
  </div>
}

type LiveState = ReturnType<typeof useLiveStatus>

/**
 * Compact Live Status pill. It takes the compact title's slot below the safe area (never the
 * Dynamic Island or status bar) and, on Duo unfolded, stays inside the right pane.
 */
function LiveStatus({ status }: { status: LiveState }) {
  if (!status.kind) return null
  const seconds = Math.max(0, Math.floor((Date.now() - status.since) / 1000))
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
  const label = status.kind === "recording" ? "Recording" : status.kind === "connecting" ? "Starting mic" : "Formatting"
  return <button type="button" className="mob-live one-lg one-lg-pill"
    data-kind={status.kind} aria-live="polite" aria-label={`${label}${status.kind === "recording" ? ` ${clock}` : ""}`}
    onClick={() => document.querySelector(".one-editor .one-voice-collapse, .one-editor .one-actions")?.scrollIntoView({ block: "center", behavior: "smooth" })}>
    <span className="mob-live-lead">{status.kind === "formatting" ? <I.Sparkles size={14} /> : <span className="mob-live-dot" aria-hidden="true" />}{label}</span>
    <span className="mob-live-trail">{status.kind === "recording" ? clock : <I.Waveform size={14} />}</span>
  </button>
}

function ToastView({ toast, onClose }: { toast: Toast | null; onClose: () => void }) {
  if (!toast) return null
  return <div key={toast.key} className="one-lg one-lg-pill mob-toast" role="status">
    <span>{toast.message}</span>
    {toast.undo && <button type="button" className="one-lg-btn mob-toast-action" onClick={() => { toast.undo?.(); onClose() }}>Undo</button>}
  </div>
}

function DuoRightChrome() {
  const { focus } = useShell()
  return <div className="mob-duo-top">
    <button type="button" className="one-lg one-lg-btn one-lg-circle one-lg-sheen" aria-label={focus ? "Exit focus" : "Focus"} aria-pressed={focus}
      data-control="focus" {...sheenHandlers()} onClick={() => setShell({ focus: !focus })}>
      {focus ? <I.Collapse size={20} /> : <I.Expand size={20} />}
    </button>
    <button type="button" className="one-lg one-lg-btn one-lg-circle one-lg-sheen" aria-label="More" data-control="more"
      {...sheenHandlers()} onClick={() => setShell({ sheet: "settings", sheetPane: "right" })}>
      <I.Ellipsis size={20} />
    </button>
  </div>
}

/** Everything floating above the note on mobile postures. */
export function MobileChrome({ api }: { api: MobileDemoApi }) {
  const { posture } = api
  const state = useShell()
  const keyboard = useVisualKeyboard()
  const { minimized, scrolled, expand } = useScrollMinimize(api.scrollRef)
  const tick = useEditorTick(api.editorRef)
  const { toast, show, clear } = useToast()
  const live = useLiveStatus()
  const duo = posture === "duo-open"
  const close = useCallback(() => setShell({ sheet: null }), [])
  const openBlock = useCallback(() => {
    const block = currentBlock(api.editorRef.current) ?? (api.editorRef.current?.document[0] as { id: string } | undefined)
    setShell({ sheet: "block", sheetPane: "right", blockId: block?.id ?? null })
  }, [api.editorRef])

  // A preview (the hardware studio) drives theme, posture, safe areas and the simulated keyboard.
  const apiRef = useRef(api)
  apiRef.current = api
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const api = apiRef.current
      if (event.origin !== location.origin || !isPreviewMessage(event.data)) return
      const params = previewParams(event.data)
      const { theme, ...rest } = params
      const root = document.documentElement
      const keyboardWasOpen = root.dataset.virtualKeyboard === "open"
      applyPostureParams(rest, root)
      if (theme) api.setDark(theme === "dark")
      // Only an explicit keyboard activation focuses the editor, and it keeps the existing selection:
      // posture syncs (fold / unfold) never move the caret.
      if (!keyboardWasOpen && params.keyboard && params.keyboard > 0) api.editorRef.current?.focus()
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [])
  // Tell a hosting preview that the live instance is ready for posture, theme and keyboard state.
  useEffect(() => {
    if (window.parent !== window) window.parent.postMessage({ type: "one-mobile-preview:ready" }, location.origin)
  }, [])

  // The editor's own coarse-pointer block trigger opens the native Block actions sheet instead of a popover.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = (event.target as HTMLElement | null)?.closest?.(".one-coarse-block-btn")
      if (!target) return
      event.preventDefault()
      event.stopImmediatePropagation()
      openBlock()
    }
    document.addEventListener("click", onClick, true)
    return () => document.removeEventListener("click", onClick, true)
  }, [openBlock])

  // Left-edge swipe (0..24px) opens Notes, like the system back gesture.
  const edge = useRef<{ x: number; y: number; id: number } | null>(null)
  const edgeHandlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => { edge.current = { x: event.clientX, y: event.clientY, id: event.pointerId }; event.currentTarget.setPointerCapture(event.pointerId) },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      const start = edge.current
      if (!start || start.id !== event.pointerId) return
      const dx = event.clientX - start.x
      if (dx > 36 && Math.abs(event.clientY - start.y) < dx) { edge.current = null; setShell({ sheet: "notes", sheetPane: "right" }) }
    },
    onPointerUp: () => { edge.current = null },
    onPointerCancel: () => { edge.current = null },
  }

  const sheetPosture = posture
  const pane = state.sheetPane
  const activeDock: DockItem | null = state.sheet === "notes" ? "notes" : state.sheet === "insert" ? "insert" : null
  const voiceAction = duo ? undefined : () => setShell({ sheet: "voice" })

  return <>
    <div className="one-edge-scrim" data-edge="top" aria-hidden="true" />
    <div className="one-edge-scrim" data-edge={keyboard.open ? "keyboard" : "bottom"} aria-hidden="true" />
    {!duo && <TopBar api={api} scrolled={scrolled} live={Boolean(live.kind)} />}
    {duo && <DuoRightChrome />}
    {!keyboard.open && <BottomDock api={api} minimized={minimized} expand={expand} active={activeDock} posture={posture}
      hidden={Boolean(state.sheet) && !duo} />}
    {keyboard.open && <KeyboardAccessory api={api} tick={tick} onBlock={openBlock} onLink={() => setShell({ sheet: "link", sheetPane: "right" })} />}
    {!duo && <div className="mob-edge-swipe" aria-hidden="true" {...edgeHandlers} />}
    <LiveStatus status={live} />
    <ToastView toast={toast} onClose={clear} />

    <Sheet name="notes" title="Notes" posture={sheetPosture} pane={pane} open={state.sheet === "notes"} onClose={close} detents={["medium", "large"]}
      keyboardInset={keyboard.inset}>
      <NotesSearch query={state.query} />
      <NotesList api={api} onPick={close} query={state.query} />
    </Sheet>
    <Sheet name="insert" title="Insert block" posture={sheetPosture} pane={pane} open={state.sheet === "insert"} onClose={close} detents={["medium", "large"]} initialDetent="large"
      keyboardInset={keyboard.inset}>
      <InsertGrid onPick={kind => { const editor = api.editorRef.current; close(); if (editor) setTimeout(() => insertBlock(editor, kind), 40) }} />
    </Sheet>
    <Sheet name="settings" title={duo && pane === "left" ? "Settings" : "Settings & More"} posture={sheetPosture} pane={pane}
      open={state.sheet === "settings"} onClose={close} detents={["medium", "large"]} initialDetent="large" keyboardInset={keyboard.inset}>
      <SettingsBody api={api} onOpenVoice={voiceAction ?? (() => setShell({ sheet: null, duoTab: "voice" }))} onBlock={openBlock} />
    </Sheet>
    <Sheet name="voice" title="Voice" posture={sheetPosture} pane={pane} open={state.sheet === "voice"} onClose={close} detents={["medium", "large"]} initialDetent="large"
      keyboardInset={keyboard.inset}>
      <VoiceLauncher api={api} onDone={close} />
    </Sheet>
    <Sheet name="block" title="Block actions" posture={sheetPosture} pane={pane} open={state.sheet === "block"} onClose={close} detents={["medium", "large"]}
      keyboardInset={keyboard.inset}>
      <BlockActionsBody api={api} blockId={state.blockId} onDone={close} toast={show} />
    </Sheet>
    <Sheet name="link" title="Add link" posture={sheetPosture} pane={pane} open={state.sheet === "link"} onClose={close} detents={["medium"]}
      keyboardInset={keyboard.inset}>
      <LinkBody editor={api.editorRef.current} onDone={close} />
    </Sheet>
  </>
}

// ---- Duo unfolded: left pane ----------------------------------------------------------------------

function DuoSwitcher({ tab }: { tab: DuoTab }) {
  const tabs: readonly { value: DuoTab; label: string }[] = [{ value: "notes", label: "Notes" }, { value: "voice", label: "Voice" }, { value: "outline", label: "Outline" }]
  const index = tabs.findIndex(entry => entry.value === tab)
  return <div className="one-lg one-lg-pill mob-duo-switch" role="tablist" aria-label="Side pane"
    style={{ "--seg-index": index, "--seg-count": tabs.length } as CSSProperties}>
    <span className="one-lg-lens mob-duo-lens" data-visible="true" aria-hidden="true" />
    {tabs.map(entry => <button key={entry.value} type="button" role="tab" className="one-lg-btn" aria-selected={entry.value === tab}
      data-tab={entry.value} onClick={() => setShell({ duoTab: entry.value, focus: false })}>{entry.label}</button>)}
  </div>
}

function OutlineView({ api }: { api: MobileDemoApi }) {
  const tick = useEditorTick(api.editorRef)
  const data = useMemo(() => outlineOf(api.editorRef.current), [tick, api.activeId]) // eslint-disable-line react-hooks/exhaustive-deps
  const jump = (entry: OutlineEntry) => {
    const el = document.querySelector<HTMLElement>(`.one-editor [data-node-type="blockOuter"][data-id="${CSS.escape(entry.id)}"]`)
    const scroller = api.scrollRef.current
    if (el && scroller) {
      const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 72
      scroller.scrollTo({ top, behavior: "smooth" })
    }
    try { api.editorRef.current?.setTextCursorPosition(entry.id, "start") } catch { /* stale */ }
  }
  const minutes = Math.max(1, Math.round(data.words / 230))
  return <div className="mob-outline">
    <div className="mob-stats" role="group" aria-label="Note statistics">
      <div><strong>{data.words.toLocaleString()}</strong><span>Words</span></div>
      <div><strong>{data.blocks}</strong><span>Blocks</span></div>
      <div><strong>{minutes} min</strong><span>Read</span></div>
    </div>
    <p className="one-group-label">Headings</p>
    {data.headings.length
      ? <ul className="one-group">{data.headings.map(entry => <li key={entry.id}>
        <button type="button" className="one-row mob-outline-row" data-level={entry.level} onClick={() => jump(entry)}>
          <span className="mob-outline-level">H{entry.level}</span><span className="mob-row-title">{entry.text}</span>
        </button></li>)}</ul>
      : <div className="one-group mob-outline-empty"><p>No headings yet.</p>
        <button type="button" className="mob-primary" onClick={event => api.format(originOf(event.currentTarget))}><I.Sparkles size={16} />Format into sections</button></div>}
    <p className="one-group-label">Quick settings</p>
    <Segmented label="Transition" name="transition" value={api.transition} onChange={api.setTransition} options={api.transitionOptions} />
    <div className="mob-gap" />
    <Segmented label="Alignment" name="alignment" value={api.alignment} onChange={api.setAlignment}
      options={api.alignmentOptions.map(option => ({ ...option, label: option.value === "native-justify" ? "Native" : option.label }))} />
  </div>
}

function FocusCover({ api }: { api: MobileDemoApi }) {
  const tick = useEditorTick(api.editorRef)
  const data = useMemo(() => outlineOf(api.editorRef.current), [tick, api.activeId]) // eslint-disable-line react-hooks/exhaustive-deps
  const note = api.notes.find(entry => entry.id === api.activeId)
  return <div className="mob-cover">
    <p className="mob-cover-eyebrow">Focus</p>
    <h2 className="mob-cover-title">{note?.title}</h2>
    <p className="mob-cover-meta">{data.words.toLocaleString()} words · {Math.max(1, Math.round(data.words / 230))} min read</p>
    <p className="mob-cover-quote">{note?.excerpt}</p>
  </div>
}

export function DuoSidePane({ api }: { api: MobileDemoApi }) {
  const { duoTab, focus, query } = useShell()
  return <aside className="mob-duo-left one-duo-pane" aria-label="Notes, voice and outline" data-focus={focus || undefined}>
    {focus ? <FocusCover api={api} /> : <>
      <div className="mob-duo-head"><DuoSwitcher tab={duoTab} /></div>
      <div className="mob-duo-body" role="tabpanel" data-panel={duoTab}>
        {duoTab === "notes" && <>
          <NotesSearch query={query} />
          <p className="one-group-label">On this device</p>
          <NotesList api={api} query={query} />
        </>}
        {duoTab === "voice" && <VoiceLauncher api={api} compact />}
        {duoTab === "outline" && <OutlineView api={api} />}
      </div>
      {duoTab === "notes" && <div className="mob-duo-foot">
        <div className="one-lg one-lg-pill mob-duo-pill">
          <button type="button" className="one-lg-btn" aria-label={api.dark ? "Light appearance" : "Dark appearance"} data-control="theme"
            onClick={() => api.setDark(!api.dark)}>{api.dark ? <I.Sun size={19} /> : <I.Moon size={19} />}</button>
          <span className="mob-duo-pill-sep" aria-hidden="true" />
          <button type="button" className="one-lg-btn" aria-label="Settings" data-control="settings"
            onClick={() => setShell({ sheet: "settings", sheetPane: "left" })}><I.Gear size={19} /></button>
        </div>
      </div>}
    </>}
  </aside>
}

export default MobileChrome
