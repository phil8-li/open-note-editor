"use client"

import { BlockNoteEditor, createExtension, docToBlocks, type Block, type PartialBlock } from "@blocknote/core"
import {
  FormattingToolbar, FormattingToolbarController, getFormattingToolbarItems, useBlockNoteEditor, useComponentsContext,
  useEditorSelectionChange, type FormattingToolbarProps,
} from "@blocknote/react"
import { NoteEditorSurface, useCreateNoteEditor } from "./surface.ts"
import { Button } from "@phil8-li/open-design-system/react"
import { LoaderCircle, SparklesIcon } from "@phil8-li/open-icon-library/react"
import { closeHistory, undo } from "@tiptap/pm/history"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import type { EditorState, Transaction } from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"
import {
  createContext, useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  useSyncExternalStore,
  type ComponentType, type PointerEvent as ReactPointerEvent, type Ref, type RefObject,
} from "react"
import {
  noteFormatSources, noteSelectionFormatSources, readNoteFormatPlan, readNoteFormatSources, type NoteFormatPlan, type NoteFormatSource,
} from "./auto-format.ts"
import {
  createFastJustifyPlugin, FAST_JUSTIFY_PLUGIN_KEY, refreshFastJustify, setFastJustifyMode, type TextJustifyMode,
} from "./fast-justify.ts"
import {
  detectFormatOpportunities, detectSelectionFormatOpportunity, type FormatOpportunity, type FormatOpportunityReason,
} from "./format-detector.ts"
import {
  isSiriWaveStyle, normalizeFormatTransitionStyle, runFormatTransition, startSiriWaveAnticipation,
  type FormatTransitionBlock, type FormatTransitionHandle, type FormatTransitionOrigin, type FormatTransitionStyle,
  type FormatTransitionStyleInput, type SiriWaveAnticipationHandle, type SiriWaveHandoff, type WavesHandoff,
} from "./format-transition.ts"
import {
  createLocalVoiceProvider, DEFAULT_LOCAL_VOICE_SERVER_URL, LocalVoiceServerError, transcribeAudioBlob, type LocalVoiceProviderOptions,
} from "./local-voice-provider.ts"
import {
  createNoteFormatTransaction, createNoteTranscriptTransaction, createScopedNoteFormatTransaction, createSelectionNoteFormatTransaction,
  createVoiceBlocksTransaction, createVoiceReplaceBlocksTransaction, type ScopedNoteFormatResult,
} from "./transactions.ts"
import { buildInertEditorShell } from "./inert-editor-shell.ts"
import { useVoiceNote, type VoiceSampleOptions } from "./use-voice-note.ts"
import { detectVoiceLanguages } from "./voice-format.ts"
import type {
  DictationProvider, VoiceDetectedLanguage, VoiceEngineStatus, VoiceFormattedBlock, VoiceFormatter, VoiceLanguageMode, VoiceNoteRecord,
  VoiceProvider,
} from "./voice.ts"
import { VoiceDraft } from "./voice-draft.tsx"
import {
  MicrophoneIcon, NoteViewSwitch, shortVoiceModel, VoiceMode, VoiceTranscriptView, VoiceUndoToast,
  type VoiceModeNotice, type VoiceSample,
} from "./voice-mode.tsx"

export type NoteEditorSnapshot = {
  blocks: Block[]
  /** Portable interchange. Native blocks retain the full editing structure. */
  markdown: string
  /** Verbatim voice transcripts saved with the note. Present when voice mode is on or records exist. */
  voiceRecords?: VoiceNoteRecord[]
}

/** Options for the built-in local voice provider (`npm run voice:server`). */
export type NoteEditorVoiceOptions = LocalVoiceProviderOptions & {
  defaultAutoFormat?: boolean
  defaultLanguage?: VoiceLanguageMode
  initialRecords?: readonly VoiceNoteRecord[]
}

/** Imperative voice controls for hosts and demos: samples, uploaded clips, and the note view. */
export type NoteEditorVoiceHandle = {
  open: () => void
  startRecording: () => void
  loadSample: (text: string, options?: VoiceSampleOptions) => void
  /** Transcribes recorded or uploaded audio with the local server, then reviews it like a recording. */
  transcribeClip: (audio: Blob, name?: string) => Promise<boolean>
  showView: (view: "formatted" | "raw") => void
}

/** A press handoff from `startSiriWaveAnticipation().release()` (a `WavesHandoff` has the same shape). */
export type NoteEditorFormatHandoff = SiriWaveHandoff | WavesHandoff

/** Imperative formatting controls for hosts and demos: trigger format, replay transition, undo. */
export type NoteEditorFormatHandle = {
  format: (options?: {
    origin?: FormatTransitionOrigin
    pressure?: number
    handoff?: NoteEditorFormatHandoff
    style?: FormatTransitionStyleInput
  }) => Promise<boolean>
  replayLastTransition: (options?: {
    style?: FormatTransitionStyleInput
    origin?: FormatTransitionOrigin
    pressure?: number
    handoff?: NoteEditorFormatHandoff
  }) => boolean
  undoFormat: () => boolean
  readonly canReplay: boolean
}

/**
 * Tells `requestFormat` what is being formatted. Hosts that ignore it keep working: the sources
 * alone always describe the text, and the editor validates every plan against them.
 */
export type NoteFormatRequestContext = {
  /** "note": Format with AI. "block": a floating pill. "selection": the selection toolbar or Mod+Shift+F. */
  scope: "note" | "block" | "selection"
  /** Why the floating pill suggested the block ("ordinal-steps", "parallel-list", ...). Block scope only. */
  reason?: FormatOpportunityReason
  /** Heading (or short label line) right before the first source block, for list or step intent. */
  precedingHeading?: string
  /** True when the selection covers only part of one block: the single source is that fragment. */
  partial?: boolean
}

export type NoteEditorProps = ({ initialBlocks?: PartialBlock[]; initialMarkdown?: never }
  | { initialBlocks?: never; initialMarkdown?: string }) & {
  noteId: string
  label?: string
  editable?: boolean
  theme?: "light" | "dark"
  onChange?: (snapshot: NoteEditorSnapshot) => void
  /**
   * Proposes a structure for the sources. Also powers the floating block pills and the selection
   * toolbar's Auto-format button, which send only the targeted block or selected text.
   */
  requestFormat?: (sources: NoteFormatSource[], signal: AbortSignal, context?: NoteFormatRequestContext) => Promise<unknown>
  /** Active auto-format & voice transformation transition. Default "siri-wave"; legacy "siri" and "waves" run "siri-wave". */
  formatTransition?: FormatTransitionStyleInput
  /** Paragraph justification treatment. Default "fast-justify". */
  textJustify?: TextJustifyMode
  /** "inline" (default) applies directly on the note canvas with Undo toast; "dialog" opens FormatReview modal first. */
  formatReviewMode?: "inline" | "dialog"
  /** Imperative formatting controls for hosts and demos (format, replay last transition, undo). */
  formatHandleRef?: Ref<NoteEditorFormatHandle | null>
  /** Called when a cached format transition becomes available or clears for replay. */
  onCanReplayChange?: (canReplay: boolean) => void
  /** Speech capture. Alone it adds plain dictation; with voice mode on it is the fallback when the local server is offline. */
  dictation?: DictationProvider
  /** Turns on voice mode: `true`, options for the local server provider, or any `VoiceProvider`. */
  voice?: boolean | VoiceProvider | NoteEditorVoiceOptions
  /** A capture provider for voice mode. Same as passing a provider to `voice`. */
  voiceCapture?: VoiceProvider
  /** Replaces the provider's transcript formatter. */
  formatVoice?: VoiceFormatter
  /** Local voice server for capture and formatting. Default http://127.0.0.1:8765. */
  voiceServerUrl?: string
  /** One-click sample transcripts in the empty voice panel. */
  voiceSamples?: readonly VoiceSample[]
  initialVoiceRecords?: readonly VoiceNoteRecord[]
  /** Called when a voice record is saved or changes (insert, Revert to raw, Restore formatted). */
  onVoiceRecordSave?: (record: VoiceNoteRecord, records: VoiceNoteRecord[]) => void
  /** Play the active format transition over voice blocks as they land in the note. Default true. */
  voiceLanding?: boolean
  voiceHandleRef?: Ref<NoteEditorVoiceHandle | null>
}

type FormatPhase = { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "review"; original: ProseMirrorNode; plan: NoteFormatPlan; preview: Block[] }

type EditorNotice = { source: "format" | "dictation"; message: string }

type VoiceToast =
  | { key: number; kind: "discard" }
  | { key: number; kind: "delete"; id: string }
  | { key: number; kind: "format"; message: string }

type Landing = { ids: string[]; blocks: VoiceFormattedBlock[]; raw: string; languages: VoiceDetectedLanguage[] }

/** A raw block cloned right before a scoped commit, positioned relative to `.one-body`. */
type CapturedBlock = { id: string; clone: HTMLElement; left: number; top: number; width: number; height: number }

/** Scoped (pill or selection) runs replay only over the blocks they changed. */
type ScopedTransitionSnapshot = {
  raw: CapturedBlock[]
  resultBlockIds: string[]
  /** Body-relative top of the first result block on the first run; replay re-anchors the raw clones to it. */
  anchorTop?: number
}

type FormatTransitionSnapshot = {
  rawContainerTemplate: HTMLElement | null
  rawTranscript: string
  formattedBlocks: FormatTransitionBlock[]
  detectedLanguages: ("en" | "zh")[]
  scope?: ScopedTransitionSnapshot
}

type PremountedFormatShield =
  | { kind: "whole"; stage: HTMLElement; rawWrap: HTMLElement; hide: HTMLStyleElement; teardown: () => void }
  | { kind: "scoped"; stage: HTMLElement; rawLayer: { wrap: HTMLElement; doc: HTMLElement }; hide: HTMLStyleElement; teardown: () => void }

type PendingFormatRun = {
  style: FormatTransitionStyle
  origin?: FormatTransitionOrigin
  pressure?: number
  handoff?: NoteEditorFormatHandoff
  snapshot: FormatTransitionSnapshot
  /** Raw-pose overlay mounted synchronously before `view.dispatch` so the formatted live DOM never flashes. */
  premounted?: PremountedFormatShield
}

type ActiveTransitionRun = { handle: FormatTransitionHandle; teardown: () => void }

type ScopedBusy = { kind: "block"; blockId: string } | { kind: "selection" }

type ScopedRequest =
  | { kind: "block"; opportunity: FormatOpportunity; trigger: HTMLElement | null }
  | { kind: "selection"; trigger: HTMLElement | null; origin?: FormatTransitionOrigin }

const subscribe = () => () => {}
const clientSnapshot = () => true
const serverSnapshot = () => false

function isVoiceProvider(value: unknown): value is VoiceProvider {
  return Boolean(value && typeof value === "object" && typeof (value as VoiceProvider).startCapture === "function")
}

function voiceIsOn(props: NoteEditorProps) {
  return Boolean(props.voice || props.voiceCapture || props.voiceServerUrl || props.formatVoice || props.voiceSamples?.length)
}

function originFromElement(el: HTMLElement | null): FormatTransitionOrigin | undefined {
  if (!el) return undefined
  const rect = el.getBoundingClientRect()
  if (!rect.width && !rect.height) return undefined
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    width: rect.width,
    height: rect.height,
    coordinateSpace: "viewport",
  }
}

function extractFormatTransitionBlocks(doc: ProseMirrorNode): FormatTransitionBlock[] {
  const blocks: FormatTransitionBlock[] = []
  doc.descendants(node => {
    if (node.type.name !== "blockContainer") return
    const body = node.firstChild
    if (!body) return false
    const id = typeof node.attrs.id === "string" ? node.attrs.id : `b-${blocks.length}`
    let text = ""
    body.forEach(inline => {
      if (inline.isText) text += inline.text
      else if (inline.type.name === "hardBreak") text += "\n"
    })
    if (!text.trim()) return false
    const name = body.type.name
    let type: FormatTransitionBlock["type"] = "paragraph"
    let level: 2 | 3 | undefined
    let checked: boolean | undefined
    if (name === "heading") {
      type = "heading"
      level = body.attrs.level === 3 ? 3 : 2
    } else if (name === "bulletListItem") {
      type = "bulletListItem"
    } else if (name === "numberedListItem") {
      type = "numberedListItem"
    } else if (name === "checkListItem") {
      type = "checkListItem"
      checked = Boolean(body.attrs.checked)
    } else if (name === "quote" || name === "blockquote") {
      type = "quote"
    }
    blocks.push({
      id,
      type,
      ...(level ? { level } : {}),
      ...(checked !== undefined ? { checked } : {}),
      text,
    })
    return false
  })
  return blocks
}

function sanitizeEditorClone(container: HTMLElement, theme?: "light" | "dark"): HTMLElement {
  const clone = container.cloneNode(true) as HTMLElement
  // Drop any transient menus/toolbars cloned inside the container.
  for (const floating of Array.from(clone.querySelectorAll(".bn-side-menu, .bn-formatting-toolbar, .bn-suggestion-menu"))) {
    floating.remove()
  }
  for (const node of [clone, ...Array.from(clone.querySelectorAll<HTMLElement>("*"))]) {
    node.removeAttribute("contenteditable")
    node.removeAttribute("id")
    node.classList?.remove("ProseMirror-focused", "ProseMirror-selectednode")
    if (theme && node.hasAttribute("data-color-scheme")) {
      node.setAttribute("data-color-scheme", theme)
    }
  }
  return clone
}

function cloneEditorContainer(body: HTMLElement | null, theme?: "light" | "dark"): HTMLElement | null {
  if (!body) return null
  const container = body.querySelector<HTMLElement>(".one-note-live .bn-container")
    ?? body.querySelector<HTMLElement>(".bn-container")
  if (!container) return null
  return sanitizeEditorClone(container, theme)
}

/** The live ProseMirror view, or null before mount and after unmount. */
function getEditorView(editor: BlockNoteEditor<any, any, any>): EditorView | null {
  try {
    return (editor.prosemirrorView as unknown as EditorView | undefined) ?? null
  } catch {
    return null
  }
}

function blockOuterOf(root: ParentNode | null | undefined, id: string): HTMLElement | null {
  if (!root || !id) return null
  return root.querySelector<HTMLElement>(`[data-node-type="blockOuter"][data-id="${CSS.escape(id)}"]`)
}

/** An inert copy of one block: no ids, no editing hooks, no floating menus. */
function sanitizeBlockClone(outer: HTMLElement, theme?: "light" | "dark"): HTMLElement {
  const clone = outer.cloneNode(true) as HTMLElement
  for (const floating of Array.from(clone.querySelectorAll(".bn-side-menu, .bn-formatting-toolbar, .bn-suggestion-menu"))) {
    floating.remove()
  }
  for (const node of [clone, ...Array.from(clone.querySelectorAll<HTMLElement>("*"))]) {
    node.removeAttribute("contenteditable")
    node.removeAttribute("id")
    node.classList?.remove("ProseMirror-focused", "ProseMirror-selectednode")
    if (theme && node.hasAttribute("data-color-scheme")) node.setAttribute("data-color-scheme", theme)
  }
  return clone
}

/** Clones the given live blocks with their `.one-body`-relative boxes (taken right before a scoped commit). */
function captureBlocks(body: HTMLElement, ids: readonly string[], theme?: "light" | "dark"): CapturedBlock[] {
  const live = body.querySelector<HTMLElement>(".one-note-live")
  const bodyBox = body.getBoundingClientRect()
  const captured: CapturedBlock[] = []
  for (const id of ids) {
    const outer = blockOuterOf(live, id)
    if (!outer) continue
    const box = outer.getBoundingClientRect()
    captured.push({
      id,
      clone: sanitizeBlockClone(outer, theme),
      left: box.left - bodyBox.left,
      top: box.top - bodyBox.top,
      width: box.width,
      height: box.height,
    })
  }
  return captured
}

/** Top-level block ids and types: changes when blocks split, merge, retype, or Undo restores them. */
function structureSignature(doc: ProseMirrorNode): string {
  const parts: string[] = []
  doc.firstChild?.forEach(child => {
    const body = child.firstChild
    parts.push(`${String(child.attrs.id ?? "")}:${body?.type.name ?? ""}:${String(body?.attrs.level ?? "")}`)
  })
  return parts.join("|")
}

/** Top-level block ids that a non-empty selection touches. */
function selectionBlockIds(state: EditorState): string[] {
  const { selection, doc } = state
  if (selection.empty) return []
  const ids: string[] = []
  doc.firstChild?.forEach((child, offset) => {
    const from = 1 + offset
    const to = from + child.nodeSize
    if (from < selection.to && to > selection.from && typeof child.attrs.id === "string") ids.push(child.attrs.id)
  })
  return ids
}

function plainBlockText(node: ProseMirrorNode | null | undefined): string {
  let text = ""
  node?.forEach(inline => {
    if (inline.isText) text += inline.text
    else if (inline.type.name === "hardBreak") text += "\n"
  })
  return text
}

/** The heading (or short label line) right before `blockId`, so hosts can read list and step intent. */
function precedingHeadingContext(doc: ProseMirrorNode, blockId: string | undefined): { precedingHeading?: string } {
  if (!blockId) return {}
  let previous: ProseMirrorNode | null = null
  let found: ProseMirrorNode | null = null
  doc.firstChild?.forEach(child => {
    if (found) return
    if (child.attrs.id === blockId) found = previous
    else previous = child
  })
  const body = (found as ProseMirrorNode | null)?.firstChild
  if (!body) return {}
  const text = plainBlockText(body).trim()
  if (!text) return {}
  if (body.type.name === "heading") return { precedingHeading: text }
  if (body.type.name === "paragraph" && text.length <= 48 && !/[\r\n.!?。！？]/u.test(text)) return { precedingHeading: text }
  return {}
}

/** Re-solves fast-justify for every block now (also the one holding the caret), with zero history. */
function refreshJustify(view: EditorView | null) {
  if (!view) return
  try {
    if (FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)?.mode !== "left") refreshFastJustify(view)
  } catch {
    // The plugin is not installed on this view.
  }
}

/** A snapshot can replay only while the blocks it produced are still in the note with the same types. */
function isSnapshotReplayable(snapshot: FormatTransitionSnapshot | null, doc: ProseMirrorNode): boolean {
  if (!snapshot || !snapshot.formattedBlocks.length) return false
  const current = new Map(extractFormatTransitionBlocks(doc).map(block => [block.id, block.type]))
  return snapshot.formattedBlocks.every(block => current.get(block.id) === block.type)
}

/** Center of the current DOM selection, for selection-anchored transitions. */
function selectionOrigin(view: EditorView | null): FormatTransitionOrigin | undefined {
  try {
    const selection = view?.dom.ownerDocument.getSelection()
    if (selection && selection.rangeCount > 0) {
      const rect = selection.getRangeAt(0).getBoundingClientRect()
      if (rect.width || rect.height) {
        return {
          x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height,
          coordinateSpace: "viewport",
        }
      }
    }
    if (view) {
      const start = view.coordsAtPos(view.state.selection.from)
      return { x: start.left, y: (start.top + start.bottom) / 2, coordinateSpace: "viewport" }
    }
  } catch {
    // Fall back to the engine's default origin.
  }
  return undefined
}

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? ""
  return /mac|iphone|ipad|ipod/i.test(platform)
}

export function NoteEditor(props: NoteEditorProps) {
  const mounted = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot)
  const voiceOn = voiceIsOn(props)
  const editorRootRef = useRef<HTMLElement>(null)
  return <section ref={editorRootRef} className="one-editor" data-editor-phase={mounted ? "ready" : "loading"} aria-label={props.label ?? "Note"}>
    {mounted ? <EditorSession key={props.noteId} {...props} editorRootRef={editorRootRef} /> : <>
      {(props.editable !== false && (props.requestFormat || props.dictation || voiceOn)) && <div className="one-toolbar">
        {voiceOn ? <Button type="button" variant="ghost" disabled><MicrophoneIcon size={16} />Voice note</Button>
          : props.dictation && <Button type="button" variant="ghost" disabled>Start dictation</Button>}
        {props.requestFormat && <Button type="button" variant="secondary" disabled>Format with AI</Button>}
      </div>}
      <div className="one-body one-loading" role="status" aria-label="Loading note">
        <span /><span /><span />
      </div>
    </>}
  </section>
}

function EditorSession(props: NoteEditorProps & { editorRootRef: RefObject<HTMLElement | null> }) {
  const {
    noteId, label = "Note", initialBlocks, initialMarkdown, editable = true, theme = "light", onChange, requestFormat, dictation,
    formatTransition = "siri-wave", textJustify = "fast-justify", formatReviewMode = "inline", formatHandleRef, onCanReplayChange,
    voice, voiceCapture, formatVoice, voiceServerUrl, voiceSamples, initialVoiceRecords, onVoiceRecordSave, voiceLanding = true,
    voiceHandleRef, editorRootRef,
  } = props
  // Legacy "siri" and "waves" run the content-only "siri-wave" engine.
  const transitionStyle = normalizeFormatTransitionStyle(formatTransition)
  const [seed] = useState(() => initialMarkdown === undefined ? initialBlocks
    : BlockNoteEditor.create().tryParseMarkdownToBlocks(initialMarkdown))
  // Disable right-edge negative margin hanging in live inline flow so browsers never wrap a
  // punctuation-bearing word onto the next line and collapse the space following it.
  const fastJustifyExtension = useMemo(
    () => createExtension({
      key: "one-fast-justify",
      prosemirrorPlugins: [createFastJustifyPlugin({ initialMode: textJustify, options: { hangPunctuation: 0 } })],
    }),
    [], // eslint-disable-line react-hooks/exhaustive-deps -- mode updates live via setFastJustifyMode
  )
  const editor = useCreateNoteEditor({
    initialContent: seed?.length ? seed : undefined,
    domAttributes: { editor: { "aria-label": label + " body" } },
    extensions: [fastJustifyExtension],
  })
  const uid = useId()
  const voiceOn = editable && voiceIsOn(props)
  const voiceOptions: NoteEditorVoiceOptions = voice && typeof voice === "object" && !isVoiceProvider(voice) ? voice : {}
  const serverUrl = voiceServerUrl ?? voiceOptions.serverUrl
  const recordsRef = useRef<VoiceNoteRecord[]>([...(initialVoiceRecords ?? voiceOptions.initialRecords ?? [])])
  const keepsRecords = voiceOn || recordsRef.current.length > 0
  const selectionFormatOn = editable && Boolean(requestFormat)

  const lastDocument = useRef(editor.prosemirrorState.doc)
  const lastFormatSnapshotRef = useRef<FormatTransitionSnapshot | null>(null)
  const canReplayRef = useRef(false)
  const reportCanReplay = (value: boolean) => {
    if (canReplayRef.current === value) return
    canReplayRef.current = value
    onCanReplayChange?.(value)
  }
  const snapshot = (): NoteEditorSnapshot => ({
    blocks: editor.document,
    markdown: editor.blocksToMarkdownLossy(),
    ...(keepsRecords ? { voiceRecords: [...recordsRef.current] } : {}),
  })
  const reportChange = () => {
    // Tiptap also emits updates when the host changes edit permissions.
    const document = editor.prosemirrorState.doc
    const previous = lastDocument.current
    lastDocument.current = document
    if (document.eq(previous)) return
    // Replay stays available only while the formatted blocks are still there (Undo turns it off, Redo back on).
    if (lastFormatSnapshotRef.current) {
      const replayable = isSnapshotReplayable(lastFormatSnapshotRef.current, document)
      // ⌘Z already reverted the format: its Undo toast would now undo something else, so it leaves.
      if (canReplayRef.current && !replayable) setToast(current => current?.kind === "format" ? null : current)
      reportCanReplay(replayable)
    }
    if (editable && editor.isEditable && onChange) onChange(snapshot())
  }
  const [phase, setPhase] = useState<FormatPhase>({ kind: "idle" })
  const [notice, setNotice] = useState<EditorNotice | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pending = useRef<AbortController | null>(null)
  const scopedPending = useRef<AbortController | null>(null)
  const formatButton = useRef<HTMLButtonElement>(null)
  const voiceButton = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const voiceChecks = useRef<Readonly<Record<string, boolean>>>({})
  const pendingLanding = useRef<Landing | null>(null)
  const landingRun = useRef<ActiveTransitionRun | null>(null)
  const pendingFormatRun = useRef<PendingFormatRun | null>(null)
  const formatRun = useRef<ActiveTransitionRun | null>(null)
  const anticipationRef = useRef<SiriWaveAnticipationHandle | null>(null)
  const anticipationCleanupRef = useRef<(() => void) | null>(null)
  const releasedHandoffRef = useRef<{ handoff: NoteEditorFormatHandoff; timer: ReturnType<typeof setTimeout> } | null>(null)
  const selectionShortcutRef = useRef<() => boolean>(() => false)
  const dialogContextRef = useRef<{
    rawTranscript: string
    origin?: FormatTransitionOrigin
    handoff?: NoteEditorFormatHandoff
    style: FormatTransitionStyle
  } | null>(null)
  const clipRequest = useRef<AbortController | null>(null)
  const announceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [landingTick, setLandingTick] = useState(0)
  const [formatRunTick, setFormatRunTick] = useState(0)
  const [runActive, setRunActive] = useState(false)
  const [scopedBusy, setScopedBusy] = useState<ScopedBusy | null>(null)
  const [noteView, setNoteView] = useState<"formatted" | "raw">("formatted")
  const [voiceStatus, setVoiceStatus] = useState("")
  const [voiceAlert, setVoiceAlert] = useState("")
  const [toast, setToast] = useState<VoiceToast | null>(null)
  const [pendingClip, setPendingClip] = useState<string | null>(null)
  const [clipNotice, setClipNotice] = useState<VoiceModeNotice | null>(null)

  const clearAnticipation = () => {
    anticipationCleanupRef.current?.()
    anticipationCleanupRef.current = null
    anticipationRef.current?.cancel()
    anticipationRef.current = null
  }
  const clearReleasedHandoff = () => {
    if (releasedHandoffRef.current) {
      clearTimeout(releasedHandoffRef.current.timer)
      releasedHandoffRef.current = null
    }
  }
  /** The handoff of the press that started this click (released anticipation), if any. */
  const takeHandoff = (): NoteEditorFormatHandoff | undefined => {
    if (releasedHandoffRef.current) {
      const { handoff } = releasedHandoffRef.current
      clearReleasedHandoff()
      return handoff
    }
    if (anticipationRef.current) {
      anticipationCleanupRef.current?.()
      anticipationCleanupRef.current = null
      const handoff = anticipationRef.current.release()
      anticipationRef.current = null
      return handoff
    }
    return undefined
  }
  const clearPendingShield = () => {
    const queued = pendingFormatRun.current
    if (!queued) return
    pendingFormatRun.current = null
    queued.premounted?.teardown()
  }
  const settleActiveRuns = () => {
    clearPendingShield()
    const landing = landingRun.current
    landingRun.current = null
    landing?.handle.settle()
    const fmt = formatRun.current
    formatRun.current = null
    fmt?.handle.settle()
  }
  /** Floating pills step aside while any content transition plays. */
  const watchRun = (run: ActiveTransitionRun | null) => {
    setRunActive(Boolean(formatRun.current || landingRun.current))
    if (!run) return
    void run.handle.finished.then(() => {
      if (formatRun.current === run) formatRun.current = null
      if (landingRun.current === run) landingRun.current = null
      setRunActive(Boolean(formatRun.current || landingRun.current))
    }, () => {})
  }

  // Live-switch paragraph justification via ProseMirror metadata without remounting or touching Undo
  // history. A layout effect runs after BlockNote mounts the view and before the first paint, so the
  // note never shows a frame of ragged text.
  useLayoutEffect(() => {
    let cancelled = false
    const applyJustifyMode = () => {
      if (cancelled) return false
      try {
        const view = getEditorView(editor)
        if (!view?.dom?.isConnected) return false
        const currentMode = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)?.mode
        if (currentMode !== textJustify) setFastJustifyMode(view, textJustify)
        else if (textJustify !== "left") refreshFastJustify(view)
        return true
      } catch {
        return false
      }
    }
    if (!applyJustifyMode()) {
      const frame = requestAnimationFrame(() => { applyJustifyMode() })
      return () => { cancelled = true; cancelAnimationFrame(frame) }
    }
    return () => { cancelled = true }
  }, [editor, textJustify])

  // Notify host on mount/note reset that replay cache starts empty.
  useEffect(() => {
    canReplayRef.current = false
    onCanReplayChange?.(false)
    return () => { onCanReplayChange?.(false) }
  }, [noteId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => {
    clearTimeout(noticeTimer.current)
    clearTimeout(announceTimer.current)
    clearAnticipation()
    clearReleasedHandoff()
    clearPendingShield()
    clipRequest.current?.abort()
    landingRun.current?.handle.cancel()
    landingRun.current = null
    formatRun.current?.handle.cancel()
    formatRun.current = null
  }, [])
  useEffect(() => () => {
    pending.current?.abort()
    pending.current = null
    scopedPending.current = null
  }, [editor])
  useEffect(() => {
    clearAnticipation()
    clearReleasedHandoff()
    settleActiveRuns()
  }, [transitionStyle])
  useEffect(() => {
    if (editable && requestFormat) return
    pending.current?.abort()
    pending.current = null
    scopedPending.current = null
    clearAnticipation()
    clearReleasedHandoff()
    setPhase({ kind: "idle" })
    setScopedBusy(null)
    setNotice(current => current?.source === "format" ? null : current)
  }, [editable, requestFormat])

  const announce = (message: string, source: EditorNotice["source"] = "format") => {
    clearTimeout(noticeTimer.current)
    setNotice({ source, message })
    noticeTimer.current = setTimeout(() => setNotice(null), 4500)
  }

  /** Polite / assertive announcements to visually hidden live regions (avoiding stacked toasts). */
  const announceVoice = (message: string, priority: "polite" | "assertive" = "polite") => {
    const text = message.replace("Raw transcript saved below.", "Raw transcript kept in the Raw transcript view.")
    const set = priority === "assertive" ? setVoiceAlert : setVoiceStatus
    clearTimeout(announceTimer.current)
    // Clear first so a repeated message is announced again.
    set("")
    announceTimer.current = setTimeout(() => set(text), 40)
  }

  // --- Voice: provider, insertion, records ---
  const provider = useMemo<VoiceProvider>(() => {
    const base = voiceCapture ?? (isVoiceProvider(voice) ? voice : createLocalVoiceProvider({
      ...voiceOptions,
      serverUrl,
      fallbackDictation: voiceOptions.fallbackDictation ?? dictation,
    }))
    if (!formatVoice) return base
    // The provider's own formatter no longer runs, so its status must not name it.
    const strip = ({ formatterMode: _mode, formatterModel: _model, ...status }: VoiceEngineStatus): VoiceEngineStatus => status
    const checkHealth = base.checkHealth
    return {
      id: base.id, label: base.label, asDictationProvider: base.asDictationProvider, formatTranscript: formatVoice,
      startCapture: (callbacks, options) => base.startCapture({
        ...callbacks,
        ...(callbacks.onEngine ? { onEngine: status => callbacks.onEngine?.(strip(status)) } : {}),
      }, options),
      ...(checkHealth ? { checkHealth: async (signal?: AbortSignal) => strip(await checkHealth(signal)) } : {}),
    }
  }, [voice, voiceCapture, formatVoice, serverUrl, dictation]) // eslint-disable-line react-hooks/exhaustive-deps

  const dispatchVoice = (result: { transaction: Transaction; insertedBlockIds: string[] } | null) => {
    if (!result) return null
    const view = editor.prosemirrorView
    view.dispatch(result.transaction)
    view.dispatch(closeHistory(view.state.tr))
    return result.insertedBlockIds
  }
  const rawParagraphs = (raw: string): VoiceFormattedBlock[] => raw.split(/\r?\n/u).map(text => text.trim()).filter(Boolean)
    .map(text => ({ id: "", type: "paragraph", text }))
  const insertVoiceBlocks = (blocks: readonly VoiceFormattedBlock[]) => {
    if (!editable || !editor.isEditable) throw new Error("The note is read-only.")
    return dispatchVoice(createVoiceBlocksTransaction(editor.prosemirrorView.state, blocks)) ?? []
  }
  const queueLanding = (landing: Landing) => {
    pendingLanding.current = landing
    setLandingTick(tick => tick + 1)
  }

  const voiceNote = useVoiceNote({
    noteId,
    provider,
    serverUrl,
    initialRecords: recordsRef.current,
    defaultLanguage: voiceOptions.defaultLanguage,
    defaultAutoFormat: voiceOptions.defaultAutoFormat,
    hotwords: voiceOptions.hotwords,
    existingNoteContext: () => editor.blocksToMarkdownLossy().slice(-1500),
    onInsertFormatted: (blocks, record) => {
      const checks = voiceChecks.current
      const ticked = blocks.map(block => block.type === "checkListItem" && block.id in checks ? { ...block, checked: checks[block.id] } : block)
      const ids = insertVoiceBlocks(ticked)
      queueLanding({
        ids, blocks: voiceLanding ? ticked : [], raw: record.editedRawTranscript ?? record.rawTranscript, languages: record.detectedLanguages,
      })
      return ids
    },
    onInsertRaw: raw => {
      const ids = insertVoiceBlocks(rawParagraphs(raw))
      queueLanding({ ids, blocks: [], raw: "", languages: [] })
      return ids
    },
    hasBlock: id => {
      try { return Boolean(editor.getBlock(id)) } catch { return false }
    },
    onReplaceBlocks: (ids, next) => {
      if (!editable || !editor.isEditable) return null
      return dispatchVoice(createVoiceReplaceBlocksTransaction(editor.prosemirrorView.state, ids, next))
    },
    onRecordsChange: next => {
      const previous = recordsRef.current
      recordsRef.current = next
      for (const record of next) {
        if (previous.find(entry => entry.id === record.id) !== record) onVoiceRecordSave?.(record, next)
      }
      if (editable && onChange) onChange(snapshot())
      if (!next.length) setNoteView("formatted")
    },
    onAnnounce: announceVoice,
  })
  const records = voiceNote.records

  // Discard keeps an Undo for at least 6 s.
  const discardable = useRef(voiceNote.canUndoDiscard)
  useEffect(() => {
    if (voiceNote.canUndoDiscard && !discardable.current) setToast({ key: Date.now(), kind: "discard" })
    if (!voiceNote.canUndoDiscard) setToast(current => current?.kind === "discard" ? null : current)
    discardable.current = voiceNote.canUndoDiscard
  }, [voiceNote.canUndoDiscard])

  // --- Transition over voice blocks as they land in the note ---
  const focusNote = () => requestAnimationFrame(() => { if (editor.domElement?.isConnected) editor.focus() })
  useLayoutEffect(() => {
    const landing = pendingLanding.current
    pendingLanding.current = null
    if (!landing) return
    focusNote()
    const editorEl = editor.domElement
    const body = bodyRef.current
    if (!editorEl || !body || !landing.ids.length) return
    const find = (id: string) => editorEl.querySelector<HTMLElement>(`[data-node-type="blockOuter"][data-id="${CSS.escape(id)}"]`)
      ?? editorEl.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)
    const elements = landing.ids.map(find)
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    elements.at(-1)?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" })
    if (!landing.blocks.length || elements.some(element => !element)) return
    clearPendingShield()
    landingRun.current?.handle.cancel()
    formatRun.current?.handle.cancel()
    formatRun.current = null
    try {
      landingRun.current = startLanding(body, editorEl, elements as HTMLElement[], landing, transitionStyle, theme)
    } catch {
      landingRun.current = null
    }
    watchRun(landingRun.current)
  }, [landingTick]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- Content-only transition over freshly formatted blocks (whole note, a pill's block, a selection, Replay) ---
  useLayoutEffect(() => {
    const run = pendingFormatRun.current
    pendingFormatRun.current = null
    if (!run) return
    const body = bodyRef.current
    if (!body) {
      run.premounted?.teardown()
      return
    }
    landingRun.current?.handle.cancel()
    landingRun.current = null
    formatRun.current?.handle.cancel()
    formatRun.current = null
    try {
      formatRun.current = run.snapshot.scope
        ? startScopedFormatTransition(body, run, theme)
        : startOnCanvasFormatTransition(body, run, theme)
      if (!formatRun.current) run.premounted?.teardown()
    } catch {
      run.premounted?.teardown()
      formatRun.current = null
    }
    watchRun(formatRun.current)
  }, [formatRunTick]) // eslint-disable-line react-hooks/exhaustive-deps

  // Any press or key in the editor settles an active landing or format run synchronously.
  // Escape settles/cancels from anywhere in the document (e.g. when focus sits on a host button).
  // Mod+Shift+F formats a non-empty text selection.
  useEffect(() => {
    const root = editorRootRef.current ?? bodyRef.current?.closest<HTMLElement>(".one-editor")
    if (!root) return
    const doc = root.ownerDocument
    const apple = isApplePlatform()
    const onPointerDown = (event: Event) => {
      const target = event.target as HTMLElement | null
      if (target?.closest(".one-toast-stack")) return
      settleActiveRuns()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      settleActiveRuns()
      const mod = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (!mod || !event.shiftKey || event.altKey || event.repeat) return
      if (event.key.toLowerCase() !== "f" && event.code !== "KeyF") return
      const view = getEditorView(editor)
      if (!view || !(event.target instanceof Node) || !view.dom.contains(event.target)) return
      if (!selectionShortcutRef.current()) return
      event.preventDefault()
      event.stopPropagation()
    }
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      if (scopedPending.current) {
        scopedPending.current.abort()
        scopedPending.current = null
        pending.current = null
        setScopedBusy(null)
        announce("Formatting cancelled.")
      }
      if (!formatRun.current && !landingRun.current && !anticipationRef.current) return
      clearAnticipation()
      clearReleasedHandoff()
      settleActiveRuns()
    }
    root.addEventListener("pointerdown", onPointerDown, true)
    root.addEventListener("keydown", onKeyDown, true)
    doc.addEventListener("keydown", onDocumentKeyDown, true)
    return () => {
      root.removeEventListener("pointerdown", onPointerDown, true)
      root.removeEventListener("keydown", onKeyDown, true)
      doc.removeEventListener("keydown", onDocumentKeyDown, true)
    }
  }, [editorRootRef]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- Clips and the imperative voice handle ---
  const transcribeClip = async (audio: Blob, name = "the audio clip") => {
    if (!voiceOn) return false
    clipRequest.current?.abort()
    const request = new AbortController()
    clipRequest.current = request
    setNoteView("formatted")
    setClipNotice(null)
    voiceNote.open()
    setPendingClip(name)
    announceVoice(`Transcribing ${name}.`)
    try {
      const result = await transcribeAudioBlob(audio, {
        serverUrl: serverUrl ?? DEFAULT_LOCAL_VOICE_SERVER_URL, language: voiceNote.languageMode, signal: request.signal,
      })
      if (request.signal.aborted) return false
      const text = (result.rawText || result.text).trim()
      if (!text) {
        const message = `No speech found in ${name}.`
        setClipNotice({ tone: "error", message })
        announceVoice(message, "assertive")
        return false
      }
      voiceNote.loadSampleTranscript(text, {
        mode: "instant",
        label: `Clip · ${shortVoiceModel(result.model) || "local model"}`,
        meta: {
          durationMs: result.durationMs, inferenceMs: result.inferenceMs, rtf: result.rtf, model: result.model,
          engine: result.model, language: result.language, detectedLanguages: result.detectedLanguages, segments: result.segments,
        },
      })
      return true
    } catch (error) {
      if (request.signal.aborted) return false
      const message = error instanceof LocalVoiceServerError && error.loading
        ? "The local speech model is still loading. Try again in a few seconds."
        : error instanceof LocalVoiceServerError && error.code === "transcription-failed"
          ? `Could not transcribe ${name}. Try a WAV, MP3, M4A or WebM file.`
          : "Could not reach the local voice server. Start it with npm run voice:server, then try again."
      setClipNotice({ tone: "error", message })
      announceVoice(message, "assertive")
      return false
    } finally {
      if (clipRequest.current === request) {
        clipRequest.current = null
        setPendingClip(null)
      }
    }
  }

  useImperativeHandle(voiceHandleRef, () => ({
    open: () => { setNoteView("formatted"); voiceNote.open() },
    startRecording: () => { setNoteView("formatted"); setClipNotice(null); voiceNote.startRecording() },
    loadSample: (text, options) => { setNoteView("formatted"); setClipNotice(null); voiceNote.loadSampleTranscript(text, options) },
    transcribeClip,
    showView: view => setNoteView(view === "raw" && voiceNote.records.length ? "raw" : "formatted"),
  }))

  // --- Format with AI, floating block pills and the selection toolbar: content-only anticipation, ---
  // --- direct commit with one Undo step, Replay ---

  /**
   * Siri Wave press anticipation on a format control (toolbar button, block pill, selection button):
   * the target words take a soft iridescent breath and lean toward the control. Content only.
   */
  const beginAnticipation = (trigger: HTMLElement, event: ReactPointerEvent<HTMLElement>, blockIds?: readonly string[]) => {
    if (!isSiriWaveStyle(transitionStyle) || phase.kind !== "idle" || pending.current || !editable || !editor.isEditable) return
    if (event.button !== 0) return
    const body = bodyRef.current
    const live = body?.querySelector<HTMLElement>(".one-note-live") ?? undefined
    const origin = originFromElement(trigger)
    if (!body || !origin) return
    clearAnticipation()
    clearReleasedHandoff()
    settleActiveRuns()
    const anticipation = startSiriWaveAnticipation({
      stageEl: body,
      targetEl: live,
      blockIds: blockIds?.length ? blockIds : undefined,
      origin,
      pointerEvent: event.nativeEvent,
      theme,
    })
    anticipationRef.current = anticipation
    const win = trigger.ownerDocument.defaultView
    if (!win) return
    const onMove = (e: PointerEvent) => { anticipation.update(e) }
    const onCancel = () => { clearAnticipation() }
    const onUp = (e: PointerEvent) => {
      anticipationCleanupRef.current?.()
      anticipationCleanupRef.current = null
      const active = anticipationRef.current
      anticipationRef.current = null
      if (!active) return
      const target = e.target as Node | null
      if (target && trigger.contains(target)) {
        const handoff = active.release()
        clearReleasedHandoff()
        const timer = setTimeout(() => { releasedHandoffRef.current = null }, 300)
        releasedHandoffRef.current = { handoff, timer }
      } else {
        active.cancel()
      }
    }
    win.addEventListener("pointermove", onMove)
    win.addEventListener("pointerup", onUp, true)
    win.addEventListener("pointercancel", onCancel, true)
    anticipationCleanupRef.current = () => {
      win.removeEventListener("pointermove", onMove)
      win.removeEventListener("pointerup", onUp, true)
      win.removeEventListener("pointercancel", onCancel, true)
    }
  }

  const onFormatPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const button = formatButton.current
    if (button) beginAnticipation(button, event)
  }

  const commitFormatWithTransition = (
    transaction: Transaction,
    rawTranscript: string,
    style: FormatTransitionStyle,
    origin?: FormatTransitionOrigin,
    pressure?: number,
    handoff?: NoteEditorFormatHandoff,
  ) => {
    const view = editor.prosemirrorView
    const body = bodyRef.current
    clearPendingShield()
    landingRun.current?.handle.cancel()
    landingRun.current = null
    formatRun.current?.handle.cancel()
    formatRun.current = null

    // Clone the raw note and mask `.one-note-live` BEFORE committing so ProseMirror's synchronous
    // DOM update never flashes formatted blocks ahead of the transition stage (nor triggers
    // BlockNote's 200ms font-size/margin CSS transitions).
    const rawContainerTemplate = cloneEditorContainer(body, theme)
    const premounted = body && rawContainerTemplate
      ? premountWholeFormatShield(body, rawContainerTemplate, style, theme)
      : undefined

    try {
      // Single-step atomic Undo boundary: ⌘Z / Ctrl+Z or 1-click Undo restores the entire pre-format note.
      view.dispatch(transaction)
      view.dispatch(closeHistory(view.state.tr))
      // Justify the block holding the caret now too, so the destination pose is final.
      refreshJustify(view)
    } catch (error) {
      premounted?.teardown()
      throw error
    }

    const formattedBlocks = extractFormatTransitionBlocks(view.state.doc)
    const detectedLanguages = detectVoiceLanguages(rawTranscript).detectedLanguages
    const nextSnapshot: FormatTransitionSnapshot = { rawContainerTemplate, rawTranscript, formattedBlocks, detectedLanguages }
    lastFormatSnapshotRef.current = nextSnapshot
    reportCanReplay(true)
    pendingFormatRun.current = {
      style,
      origin: origin ?? handoff?.origin ?? originFromElement(formatButton.current),
      pressure: pressure ?? handoff?.pressure,
      handoff,
      snapshot: nextSnapshot,
      premounted,
    }
    setFormatRunTick(tick => tick + 1)
  }

  /** Commits a pill or selection format in one Undo step and plays the transition over those blocks only. */
  const commitScopedFormat = (
    view: EditorView,
    result: ScopedNoteFormatResult,
    sources: readonly NoteFormatSource[],
    style: FormatTransitionStyle,
    origin?: FormatTransitionOrigin,
    handoff?: NoteEditorFormatHandoff,
  ) => {
    const body = bodyRef.current
    clearPendingShield()
    landingRun.current?.handle.cancel()
    landingRun.current = null
    formatRun.current?.handle.cancel()
    formatRun.current = null

    // Clone the raw blocks and mask the targeted live blocks BEFORE committing so the live DOM
    // never flashes formatted blocks before React runs the transition layout effect.
    const raw = body ? captureBlocks(body, result.sourceBlockIds, theme) : []
    const hideIds = Array.from(new Set([...result.sourceBlockIds, ...result.resultBlockIds]))
    const premounted = body && raw.length
      ? premountScopedFormatShield(body, raw, hideIds, style)
      : undefined

    try {
      view.dispatch(result.transaction)
      view.dispatch(closeHistory(view.state.tr))
      refreshJustify(view)
    } catch (error) {
      premounted?.teardown()
      throw error
    }

    const resultIds = new Set(result.resultBlockIds)
    const formattedBlocks = extractFormatTransitionBlocks(view.state.doc).filter(block => resultIds.has(block.id))
    const rawTranscript = sources.map(source => source.text).join("\n")
    const nextSnapshot: FormatTransitionSnapshot = {
      rawContainerTemplate: null,
      rawTranscript,
      formattedBlocks,
      detectedLanguages: detectVoiceLanguages(rawTranscript).detectedLanguages,
      scope: { raw, resultBlockIds: [...result.resultBlockIds] },
    }
    lastFormatSnapshotRef.current = nextSnapshot
    reportCanReplay(formattedBlocks.length > 0)
    pendingFormatRun.current = {
      style,
      origin: origin ?? handoff?.origin,
      pressure: handoff?.pressure,
      handoff,
      snapshot: nextSnapshot,
      premounted,
    }
    setFormatRunTick(tick => tick + 1)
  }

  const request = async (options?: {
    origin?: FormatTransitionOrigin
    pressure?: number
    handoff?: NoteEditorFormatHandoff
    style?: FormatTransitionStyleInput
  }): Promise<boolean> => {
    if (!editable || !editor.isEditable || !requestFormat || pending.current || phase.kind !== "idle") return false
    const effectiveStyle = normalizeFormatTransitionStyle(options?.style ?? transitionStyle)
    const handoff = options?.handoff ?? takeHandoff()
    const origin = options?.origin ?? handoff?.origin ?? originFromElement(formatButton.current)
    const pressure = options?.pressure ?? handoff?.pressure

    setNoteView("formatted")
    settleActiveRuns()

    const original = editor.prosemirrorState.doc
    const input = noteFormatSources(original)
    if (!input.length) { announce("Add text to format."); return false }
    const rawTranscript = input.map(source => source.text).join("\n")

    const controller = new AbortController()
    pending.current = controller
    setPhase({ kind: "requesting" })
    announceVoice("Formatting note.")

    try {
      const sources = readNoteFormatSources(input)
      const result = await requestFormat(sources, controller.signal, { scope: "note" })
      if (controller.signal.aborted || pending.current !== controller) return false
      const plan = readNoteFormatPlan(result, sources)
      const candidate = createNoteFormatTransaction(editor.prosemirrorState, original, plan)
      if (!candidate) {
        announce("The note is already formatted.")
        setPhase({ kind: "idle" })
        return false
      }
      if (formatReviewMode === "dialog") {
        dialogContextRef.current = { rawTranscript, origin, handoff, style: effectiveStyle }
        setPhase({ kind: "review", original, plan, preview: docToBlocks(candidate.doc) })
        announce("Format ready for review.")
        return true
      }

      commitFormatWithTransition(candidate, rawTranscript, effectiveStyle, origin, pressure, handoff)
      setPhase({ kind: "idle" })
      setNotice(null)
      setToast({ key: Date.now(), kind: "format", message: "Note formatted." })
      announceVoice("Note formatted. Use Undo to restore the previous layout.")
      return true
    } catch {
      if (controller.signal.aborted || pending.current !== controller) return false
      announce(editor.prosemirrorState.doc.eq(original)
        ? "Could not format the note. Try again."
        : "The note changed. Request a new format.")
      setPhase({ kind: "idle" })
      return false
    } finally {
      if (pending.current === controller) pending.current = null
    }
  }

  /**
   * Formats ONLY a pill's block or the selected text: sends just those sources, commits one atomic
   * Undo step, and plays the content-only transition over the changed blocks, anchored at the control.
   */
  const requestScoped = async (target: ScopedRequest): Promise<boolean> => {
    if (!editable || !editor.isEditable || !requestFormat || pending.current || phase.kind !== "idle") return false
    const view = getEditorView(editor)
    if (!view) return false
    const style = transitionStyle
    const handoff = takeHandoff()
    const origin = (target.kind === "selection" ? target.origin : undefined)
      ?? originFromElement(target.trigger) ?? handoff?.origin ?? selectionOrigin(view)
    settleActiveRuns()

    const snapshotDoc = view.state.doc
    let sources: NoteFormatSource[]
    let range: { from: number; to: number } | null = null
    let context: NoteFormatRequestContext
    if (target.kind === "block") {
      sources = noteFormatSources(snapshotDoc, { blockIds: target.opportunity.blockIds })
      context = { scope: "block", reason: target.opportunity.reason, ...precedingHeadingContext(snapshotDoc, sources[0]?.id) }
    } else {
      const opportunity = detectSelectionFormatOpportunity(view.state)
      if (!opportunity) { announce("Select text to format."); return false }
      range = { from: opportunity.from, to: opportunity.to }
      const selection = noteSelectionFormatSources(snapshotDoc, opportunity.from, opportunity.to)
      sources = selection.sources
      // Headings and list items already carry their structure.
      if (sources.length && sources.every(source => source.kind !== "paragraph")) {
        announce("Selection is already formatted.")
        return false
      }
      context = selection.isPartialBlock
        ? { scope: "selection", partial: true }
        : { scope: "selection", ...precedingHeadingContext(snapshotDoc, sources[0]?.id) }
    }
    if (!sources.length) {
      announce(target.kind === "selection" ? "Select text to format." : "This block has no text to format.")
      return false
    }

    const controller = new AbortController()
    pending.current = controller
    scopedPending.current = controller
    setScopedBusy(target.kind === "block" ? { kind: "block", blockId: target.opportunity.blockId } : { kind: "selection" })
    announceVoice(target.kind === "block" ? "Formatting block." : "Formatting selection.")
    try {
      const checked = readNoteFormatSources(sources)
      const result = await requestFormat(checked, controller.signal, context)
      if (controller.signal.aborted || pending.current !== controller) return false
      const current = getEditorView(editor)
      if (!current || !current.state.doc.eq(snapshotDoc)) {
        announce("The note changed. Try again.")
        return false
      }
      const scoped = target.kind === "block"
        ? createScopedNoteFormatTransaction(current.state, snapshotDoc, target.opportunity.blockIds, result)
        : createSelectionNoteFormatTransaction(current.state, snapshotDoc, range!.from, range!.to, result)
      if (!scoped) {
        announce(target.kind === "selection" ? "Selection is already formatted." : "This block is already formatted.")
        return false
      }
      commitScopedFormat(current, scoped, checked, style, origin, handoff)
      setNotice(null)
      const message = target.kind === "selection" ? "Selection formatted." : "Block formatted."
      setToast({ key: Date.now(), kind: "format", message })
      announceVoice(`${message} Use Undo to restore the previous text.`)
      focusNote()
      return true
    } catch {
      if (controller.signal.aborted || pending.current !== controller) return false
      const changed = !(getEditorView(editor)?.state.doc.eq(snapshotDoc) ?? false)
      announce(changed
        ? "The note changed. Try again."
        : target.kind === "selection" ? "Could not format the selection. Try again." : "Could not format this block. Try again.")
      return false
    } finally {
      if (pending.current === controller) pending.current = null
      if (scopedPending.current === controller) scopedPending.current = null
      setScopedBusy(current => (pending.current ? current : null))
    }
  }

  // Mod+Shift+F reads the latest state through this ref (the key listener is installed once).
  selectionShortcutRef.current = () => {
    if (!selectionFormatOn || !editor.isEditable || pending.current || phase.kind !== "idle") return false
    const view = getEditorView(editor)
    if (!view || !detectSelectionFormatOpportunity(view.state)) return false
    void requestScoped({ kind: "selection", trigger: null, origin: selectionOrigin(view) })
    return true
  }

  // Stable API for the selection toolbar button (rendered by BlockNote inside its floating toolbar).
  const selectionActionsRef = useRef({
    format: (_trigger: HTMLElement | null) => {},
    pointerDown: (_event: ReactPointerEvent<HTMLElement>) => {},
  })
  selectionActionsRef.current = {
    format: trigger => { void requestScoped({ kind: "selection", trigger }) },
    pointerDown: event => {
      const view = getEditorView(editor)
      beginAnticipation(event.currentTarget, event, view ? selectionBlockIds(view.state) : undefined)
    },
  }
  const selectionBusy = scopedBusy !== null || phase.kind !== "idle"
  const selectionApi = useMemo<SelectionFormatApi>(() => ({
    busy: selectionBusy,
    format: trigger => selectionActionsRef.current.format(trigger),
    pointerDown: event => selectionActionsRef.current.pointerDown(event),
  }), [selectionBusy])

  const onPillPointerDown = (opportunity: FormatOpportunity, event: ReactPointerEvent<HTMLButtonElement>) => {
    beginAnticipation(event.currentTarget, event, opportunity.blockIds)
  }
  const onPillActivate = (opportunity: FormatOpportunity, button: HTMLButtonElement) => {
    void requestScoped({ kind: "block", opportunity, trigger: button })
  }

  const dismiss = () => {
    pending.current?.abort()
    pending.current = null
    clearAnticipation()
    clearReleasedHandoff()
    dialogContextRef.current = null
    setPhase({ kind: "idle" })
    requestAnimationFrame(() => formatButton.current?.focus())
  }

  const apply = () => {
    if (phase.kind !== "review" || !editable || !editor.isEditable) return
    const view = editor.prosemirrorView
    const ctx = dialogContextRef.current
    dialogContextRef.current = null
    try {
      const transaction = createNoteFormatTransaction(view.state, phase.original, phase.plan)
      if (transaction) {
        commitFormatWithTransition(
          transaction,
          ctx?.rawTranscript ?? noteFormatSources(phase.original).map(s => s.text).join("\n"),
          ctx?.style ?? transitionStyle,
          ctx?.origin,
          ctx?.handoff?.pressure,
          ctx?.handoff,
        )
      }
    } catch {
      announce("The note changed. Request a new format.")
      dismiss()
      return
    }
    setPhase({ kind: "idle" })
    setNotice(null)
    setToast({ key: Date.now(), kind: "format", message: "Note formatted." })
    focusNote()
    announceVoice("Note formatted. Use Undo to restore the previous layout.")
  }

  const undoFormat = (): boolean => {
    if (!editable || !editor.isEditable) return false
    settleActiveRuns()
    const view = editor.prosemirrorView
    const undone = undo(view.state, view.dispatch)
    if (!undone) return false
    setToast(current => current?.kind === "format" ? null : current)
    focusNote()
    announceVoice("Format undone.")
    return true
  }

  const replayLastTransition = (options?: {
    style?: FormatTransitionStyleInput
    origin?: FormatTransitionOrigin
    pressure?: number
    handoff?: NoteEditorFormatHandoff
  }): boolean => {
    const snap = lastFormatSnapshotRef.current
    const doc = editor.prosemirrorState.doc
    if (!snap || !isSnapshotReplayable(snap, doc)) return false
    setNoteView("formatted")
    settleActiveRuns()
    const style = normalizeFormatTransitionStyle(options?.style ?? transitionStyle)
    const resultIds = snap.scope ? new Set(snap.scope.resultBlockIds) : null
    const formattedBlocks = extractFormatTransitionBlocks(doc).filter(block => !resultIds || resultIds.has(block.id))
    const nextSnapshot: FormatTransitionSnapshot = {
      ...snap,
      formattedBlocks: formattedBlocks.length ? formattedBlocks : snap.formattedBlocks,
    }
    // Replay never reuses a raster from an earlier press: Siri Wave moves the live content only.
    const replayHandoff: NoteEditorFormatHandoff | undefined = options?.handoff
      ? { ...options.handoff, preCapturedRawCanvas: null }
      : undefined
    pendingFormatRun.current = {
      style,
      origin: options?.origin ?? replayHandoff?.origin ?? originFromElement(formatButton.current),
      pressure: options?.pressure ?? replayHandoff?.pressure,
      handoff: replayHandoff,
      snapshot: nextSnapshot,
    }
    setFormatRunTick(tick => tick + 1)
    return true
  }

  useImperativeHandle(formatHandleRef, () => ({
    format: request,
    replayLastTransition,
    undoFormat,
    get canReplay() {
      return isSnapshotReplayable(lastFormatSnapshotRef.current, editor.prosemirrorState.doc)
    },
  }))

  const insert = (text: string) => {
    if (!editable || !editor.isEditable) return
    const view = editor.prosemirrorView
    const transaction = createNoteTranscriptTransaction(view.state, text)
    if (!transaction) return
    view.dispatch(transaction)
    view.dispatch(closeHistory(view.state.tr))
    editor.focus()
  }

  // --- Voice toolbar and the raw transcript view ---
  const voicePanelId = `${uid}-voice`
  const viewId = `${uid}-view`
  const hasDraft = Boolean(voiceNote.rawOriginal.trim())
  const toggleVoice = () => {
    setClipNotice(null)
    if (!voiceNote.isOpen) {
      setNoteView("formatted")
      if (hasDraft) voiceNote.open()
      else voiceNote.startRecording()
      return
    }
    if (voiceNote.phase === "recording") { voiceNote.stopRecording(); return }
    voiceNote.close()
  }
  const hasBlocks = (ids: readonly string[]) => ids.some(id => {
    try { return Boolean(editor.getBlock(id)) } catch { return false }
  })
  const copyRecord = async (record: VoiceNoteRecord) => {
    try {
      await navigator.clipboard.writeText(record.editedRawTranscript ?? record.rawTranscript)
      announceVoice("Raw transcript copied.")
    } catch {
      announceVoice("Could not copy. Select the raw text and copy it.", "assertive")
    }
  }
  const toggleRecord = (record: VoiceNoteRecord) => {
    if (voiceNote.toggleRecordMode(record.id) === "unavailable") return
    setNoteView("formatted")
    focusNote()
  }
  const reopenRecord = (record: VoiceNoteRecord) => {
    setNoteView("formatted")
    voiceNote.reopenRecord(record.id)
    voiceNote.setReviewTab("split")
    requestAnimationFrame(() => document.getElementById(voicePanelId)?.scrollIntoView({ block: "nearest" }))
  }
  const deleteRecord = (record: VoiceNoteRecord) => {
    voiceNote.deleteRecord(record.id)
    setToast({ key: Date.now(), kind: "delete", id: record.id })
  }
  const showRaw = noteView === "raw" && records.length > 0
  const toolbar = (editable && (requestFormat || dictation || voiceOn)) || records.length > 0
  const formatBusy = phase.kind !== "idle" || scopedBusy !== null
  const pillsHidden = !selectionFormatOn || showRaw || phase.kind !== "idle" || runActive || scopedBusy?.kind === "selection"

  return <>
    {toolbar && <div className="one-toolbar">
      {editable && voiceOn && <Button type="button" ref={voiceButton} variant={voiceNote.isOpen ? "secondary" : "ghost"}
        aria-expanded={voiceNote.isOpen} aria-controls={voiceNote.isOpen ? voicePanelId : undefined}
        data-voice-draft={!voiceNote.isOpen && hasDraft ? "" : undefined} onClick={toggleVoice}>
        <MicrophoneIcon size={16} />Voice note
      </Button>}
      {editable && !voiceOn && dictation && <VoiceDraft capture={dictation} onInsert={insert} announce={message => announce(message, "dictation")} />}
      {editable && requestFormat && <div className="one-actions" data-format-phase={phase.kind} data-wave-skip="">
        <Button type="button" ref={formatButton} variant="secondary"
          onPointerDown={onFormatPointerDown}
          onClick={() => { if (!formatBusy) void request() }}
          aria-disabled={formatBusy ? true : undefined}
          aria-busy={phase.kind === "requesting" ? true : undefined}>
          <SparklesIcon size={16} />
          <span className="one-swap">
            <span data-active={phase.kind !== "requesting" ? "" : undefined} aria-hidden={phase.kind === "requesting" || undefined}>Format with AI</span>
            <span data-active={phase.kind === "requesting" ? "" : undefined} aria-hidden={phase.kind !== "requesting" || undefined}>Formatting</span>
          </span>
        </Button>
        {phase.kind === "requesting" && <Button type="button" variant="ghost" onClick={() => {
          dismiss()
          announce("Formatting cancelled.")
        }}>Cancel</Button>}
      </div>}
      {records.length > 0 && <div className="one-toolbar-end">
        <NoteViewSwitch view={showRaw ? "raw" : "formatted"} count={records.length} onChange={setNoteView} controls={viewId} />
      </div>}
    </div>}
    {voiceOn && voiceNote.isOpen && <VoiceMode id={voicePanelId} controller={voiceNote} returnFocusRef={voiceButton}
      samples={voiceSamples} pendingClip={pendingClip} notice={clipNotice} announce={announceVoice}
      formatTransition={transitionStyle} textJustify={textJustify} theme={theme}
      onCheckedChange={checks => { voiceChecks.current = checks }} />}
    <div ref={bodyRef} id={showRaw ? undefined : viewId} className="one-body" hidden={showRaw}>
      <div className="one-note-live">
        <NoteEditorSurface editor={editor} editable={editable} theme={theme} className="one-note"
          onChange={reportChange} formattingToolbar={!selectionFormatOn}>
          {selectionFormatOn && <SelectionFormatContext.Provider value={selectionApi}>
            <FormattingToolbarController formattingToolbar={SelectionFormattingToolbar} />
          </SelectionFormatContext.Provider>}
        </NoteEditorSurface>
      </div>
      {selectionFormatOn && <FormatPillLayer editor={editor} bodyRef={bodyRef} hidden={pillsHidden}
        busyBlockId={scopedBusy?.kind === "block" ? scopedBusy.blockId : null}
        onPillPointerDown={onPillPointerDown} onPillActivate={onPillActivate} />}
    </div>
    {showRaw && <VoiceTranscriptView id={viewId} records={records} editable={editable && voiceOn} hasBlocks={hasBlocks}
      onCopy={record => { void copyRecord(record) }} onToggleMode={toggleRecord} onReopen={reopenRecord} onDelete={deleteRecord} />}
    {phase.kind === "review" && editable && requestFormat &&
      <FormatReview blocks={phase.preview} theme={theme} textJustify={textJustify} onApply={apply} onDismiss={dismiss} />}
    <div className="one-toast-stack">
      {toast?.kind === "format" && <VoiceUndoToast key={toast.key} message={toast.message}
        onAction={() => { undoFormat() }} onDismiss={() => setToast(null)} />}
      {toast?.kind === "discard" && <VoiceUndoToast key={toast.key} message="Voice draft discarded."
        onAction={() => { setToast(null); voiceNote.undoDiscard() }} onDismiss={() => setToast(null)} />}
      {toast?.kind === "delete" && <VoiceUndoToast key={toast.key} message="Voice transcript deleted."
        onAction={() => { setToast(null); voiceNote.restoreRecord(toast.id) }} onDismiss={() => setToast(null)} />}
      <output className="one-status" role="status" aria-live="polite" aria-atomic="true">{notice?.message}</output>
    </div>
    <output className="one-sr-only" role="status" aria-live="polite" aria-atomic="true">{voiceStatus}</output>
    <div className="one-sr-only" role="alert" aria-live="assertive" aria-atomic="true">{voiceAlert}</div>
  </>
}

const WHOLE_TRANSITION_HIDE_CSS =
  ".one-body[data-format-transition] > .one-note-live{visibility:hidden;opacity:0}"
  + ".one-body[data-format-transition] .bn-block-outer,.one-body[data-format-transition] .bn-block-content,"
  + ".one-format-stage .bn-block-outer,.one-format-stage .bn-block-content{transition:none!important}"

function scopedTransitionHideCss(ids: readonly string[]): string {
  const hideRule = ids.length
    ? `${ids.map(id => `.one-body[data-format-scope] > .one-note-live [data-node-type="blockOuter"][data-id="${CSS.escape(id)}"]`).join(",")}{visibility:hidden;opacity:0}`
    : ""
  return `${hideRule}.one-body[data-format-scope] .bn-block-outer,.one-body[data-format-scope] .bn-block-content,.one-format-stage .bn-block-outer,.one-format-stage .bn-block-content{transition:none!important}`
}

function placeScopedClone(clone: HTMLElement, box: { left: number; top: number; width: number }, stageTop: number) {
  clone.style.position = "absolute"
  clone.style.left = `${box.left}px`
  clone.style.top = `${box.top - stageTop}px`
  clone.style.width = `${box.width}px`
  clone.style.margin = "0"
}

/**
 * Mounts the raw-pose overlay and hides `.one-note-live` synchronously before `view.dispatch`
 * so the freshly formatted live DOM never paints a flash frame ahead of the transition stage.
 */
function premountWholeFormatShield(
  body: HTMLElement,
  rawContainerTemplate: HTMLElement,
  style: FormatTransitionStyle,
  theme: "light" | "dark",
): Extract<PremountedFormatShield, { kind: "whole" }> {
  const stage = document.createElement("div")
  stage.className = "one-format-stage one-bp-stage"
  stage.setAttribute("aria-hidden", "true")
  stage.inert = true

  const rawWrap = document.createElement("div")
  rawWrap.className = "one-format-raw"
  rawWrap.appendChild(sanitizeEditorClone(rawContainerTemplate, theme))

  const hide = document.createElement("style")
  hide.textContent = WHOLE_TRANSITION_HIDE_CSS
  stage.append(hide, rawWrap)
  body.appendChild(stage)
  body.setAttribute("data-format-transition", style)

  let tornDown = false
  const teardown = () => {
    if (tornDown) return
    tornDown = true
    stage.remove()
    body.removeAttribute("data-format-transition")
  }
  return { kind: "whole", stage, rawWrap, hide, teardown }
}

/**
 * Mounts the scoped raw-pose overlay and hides the targeted live blocks synchronously before
 * `view.dispatch`, preventing a flash of the formatted block and suppressing BlockNote's 200ms
 * font-size/margin transitions before layout measurement.
 */
function premountScopedFormatShield(
  body: HTMLElement,
  raw: readonly CapturedBlock[],
  hideIds: readonly string[],
  style: FormatTransitionStyle,
): Extract<PremountedFormatShield, { kind: "scoped" }> | undefined {
  const live = body.querySelector<HTMLElement>(".one-note-live")
  const container = live?.querySelector<HTMLElement>(".bn-container")
  const editorEl = live?.querySelector<HTMLElement>(".bn-editor")
  if (!raw.length || !live || !container || !editorEl) return undefined

  const pad = 8
  const top = Math.min(...raw.map(box => box.top)) - pad
  const bottom = Math.max(...raw.map(box => box.top + box.height)) + pad

  const stage = document.createElement("div")
  stage.className = "one-format-stage one-bp-stage"
  stage.setAttribute("data-scope", "scoped")
  stage.setAttribute("aria-hidden", "true")
  stage.inert = true
  stage.style.top = `${top}px`
  stage.style.height = `${Math.max(1, bottom - top)}px`

  const rawLayer = makeScopeLayer(container, editorEl, "raw")
  for (const block of raw) {
    const clone = block.clone.cloneNode(true) as HTMLElement
    placeScopedClone(clone, block, top)
    rawLayer.doc.appendChild(clone)
  }

  const hide = document.createElement("style")
  hide.textContent = scopedTransitionHideCss(hideIds)
  stage.append(hide, rawLayer.wrap)
  body.appendChild(stage)
  body.setAttribute("data-format-scope", style)

  let tornDown = false
  const teardown = () => {
    if (tornDown) return
    tornDown = true
    stage.remove()
    body.removeAttribute("data-format-scope")
  }
  return { kind: "scoped", stage, rawLayer, hide, teardown }
}

/**
 * Plays the active format transition directly over the note canvas without mutating
 * ProseMirror's live DOM: clones of raw and formatted containers sit inside an inert
 * overlay at exact coordinates while `.one-note-live` holds layout height via `visibility: hidden`.
 * The engine moves only content (words, markers, rich elements) inside that stage.
 */
function startOnCanvasFormatTransition(
  body: HTMLElement,
  run: PendingFormatRun,
  theme: "light" | "dark",
): ActiveTransitionRun {
  const { snapshot, style, origin, pressure, handoff, premounted } = run
  const shield = premounted?.kind === "whole" && premounted.stage.parentNode === body ? premounted : null
  if (premounted && !shield) premounted.teardown()

  let stage: HTMLElement
  let rawWrap: HTMLElement
  let teardown: () => void

  if (shield) {
    stage = shield.stage
    rawWrap = shield.rawWrap
    teardown = shield.teardown
  } else {
    stage = document.createElement("div")
    stage.className = "one-format-stage one-bp-stage"
    stage.setAttribute("aria-hidden", "true")
    stage.inert = true

    rawWrap = document.createElement("div")
    rawWrap.className = "one-format-raw"
    if (snapshot.rawContainerTemplate) {
      const rawClone = sanitizeEditorClone(snapshot.rawContainerTemplate, theme)
      rawWrap.appendChild(rawClone)
    } else {
      rawWrap.hidden = true
    }

    const hide = document.createElement("style")
    hide.textContent = WHOLE_TRANSITION_HIDE_CSS
    stage.append(hide, rawWrap)
    body.appendChild(stage)
    body.setAttribute("data-format-transition", style)

    let tornDown = false
    teardown = () => {
      if (tornDown) return
      tornDown = true
      stage.remove()
      body.removeAttribute("data-format-transition")
    }
  }

  const formattedWrap = document.createElement("div")
  formattedWrap.className = "one-format-formatted"
  const liveContainer = body.querySelector<HTMLElement>(".one-note-live .bn-container")
    ?? body.querySelector<HTMLElement>(".bn-container")
  if (liveContainer) {
    const formattedClone = sanitizeEditorClone(liveContainer, theme)
    const byId = new Map(snapshot.formattedBlocks.map(block => [block.id, block]))
    const outerNodes = Array.from(formattedClone.querySelectorAll<HTMLElement>('[data-node-type="blockOuter"]'))
    outerNodes.forEach((node, index) => {
      const id = node.getAttribute("data-id") ?? snapshot.formattedBlocks[index]?.id ?? `block-${index}`
      const meta = byId.get(id) ?? snapshot.formattedBlocks[index]
      node.setAttribute("data-voice-block-id", id)
      node.setAttribute("data-voice-block-type", meta?.type ?? "paragraph")
      if (meta?.type === "heading") node.setAttribute("data-level", String(meta.level === 3 ? 3 : 2))
    })
    formattedWrap.appendChild(formattedClone)
  }

  stage.appendChild(formattedWrap)

  // Siri Wave never rasterizes the surface, so a handoff never carries a captured canvas.
  const sanitizedHandoff: SiriWaveHandoff | null = handoff ? { ...handoff, preCapturedRawCanvas: null } : null

  let innerHandle: FormatTransitionHandle
  try {
    innerHandle = runFormatTransition(style, {
      stageEl: stage,
      rawEl: rawWrap,
      formattedEl: formattedWrap,
      rawTranscript: snapshot.rawTranscript,
      formattedBlocks: snapshot.formattedBlocks,
      detectedLanguages: snapshot.detectedLanguages,
      origin,
      pressure,
      siriWaveHandoff: sanitizedHandoff,
      theme,
      settleOnPointerDown: false,
    })
  } catch (error) {
    teardown()
    throw error
  }

  return wrapRun(innerHandle, teardown)
}

/**
 * One inert copy of BlockNote's container + editor shells so cloned blocks keep their exact
 * typography. The clones go in the shell's `.bn-block-group` (`doc`), never straight into the
 * `.bn-editor` copy: BlockNote's document-wide side menu measures the block group of every
 * `.bn-editor` on each mouse move and throws when one has none.
 */
function makeScopeLayer(container: HTMLElement, editorEl: HTMLElement, kind: "raw" | "formatted") {
  const wrap = document.createElement("div")
  wrap.className = `one-scope-wrap one-scope-${kind}`
  const shell = buildInertEditorShell(document, container, editorEl, {
    root: "one-scope-root",
    doc: "one-scope-doc",
    group: "one-scope-group",
  })
  wrap.appendChild(shell.root)
  return { wrap, doc: shell.group }
}

/**
 * Plays the active transition over ONLY the blocks a pill or a selection format changed. A stage
 * covers just their vertical band; it holds clones of the raw blocks (captured before the commit)
 * and of the formatted blocks, and a stylesheet rule hides only those live blocks while it plays.
 * Every other paragraph, image and list stays untouched, pixel for pixel.
 */
function startScopedFormatTransition(body: HTMLElement, run: PendingFormatRun, theme: "light" | "dark"): ActiveTransitionRun | null {
  const { snapshot, style, origin, pressure, handoff, premounted } = run
  const shield = premounted?.kind === "scoped" && premounted.stage.parentNode === body ? premounted : null
  if (premounted && !shield) premounted.teardown()

  const scope = snapshot.scope
  const live = body.querySelector<HTMLElement>(".one-note-live")
  const container = live?.querySelector<HTMLElement>(".bn-container")
  const editorEl = live?.querySelector<HTMLElement>(".bn-editor")
  if (!scope || !live || !container || !editorEl) {
    shield?.teardown()
    return null
  }

  const bodyBox = body.getBoundingClientRect()
  const results = scope.resultBlockIds
    .map(id => ({ id, el: blockOuterOf(live, id) }))
    .filter((entry): entry is { id: string; el: HTMLElement } => Boolean(entry.el))
  if (!results.length) {
    shield?.teardown()
    return null
  }
  const resultBoxes = results.map(({ el }) => {
    const box = el.getBoundingClientRect()
    return { left: box.left - bodyBox.left, top: box.top - bodyBox.top, width: box.width, height: box.height }
  })
  // Replay re-anchors the raw clones to where the formatted blocks sit now.
  if (scope.anchorTop === undefined) scope.anchorTop = resultBoxes[0].top
  const shift = resultBoxes[0].top - scope.anchorTop
  const rawBoxes = scope.raw.map(block => ({ ...block, top: block.top + shift }))
  const pad = 8
  const top = Math.min(...rawBoxes.map(box => box.top), ...resultBoxes.map(box => box.top)) - pad
  const bottom = Math.max(...rawBoxes.map(box => box.top + box.height), ...resultBoxes.map(box => box.top + box.height)) + pad

  let stage: HTMLElement
  let rawLayer: { wrap: HTMLElement; doc: HTMLElement }
  let teardown: () => void

  if (shield) {
    stage = shield.stage
    rawLayer = shield.rawLayer
    teardown = shield.teardown
    stage.style.top = `${top}px`
    stage.style.height = `${Math.max(1, bottom - top)}px`
    rawLayer.doc.replaceChildren()
    for (const block of rawBoxes) {
      const clone = block.clone.cloneNode(true) as HTMLElement
      placeScopedClone(clone, block, top)
      rawLayer.doc.appendChild(clone)
    }
    shield.hide.textContent = scopedTransitionHideCss(results.map(entry => entry.id))
  } else {
    stage = document.createElement("div")
    stage.className = "one-format-stage one-bp-stage"
    stage.setAttribute("data-scope", "scoped")
    stage.setAttribute("aria-hidden", "true")
    stage.inert = true
    stage.style.top = `${top}px`
    stage.style.height = `${Math.max(1, bottom - top)}px`

    rawLayer = makeScopeLayer(container, editorEl, "raw")
    for (const block of rawBoxes) {
      const clone = block.clone.cloneNode(true) as HTMLElement
      placeScopedClone(clone, block, top)
      rawLayer.doc.appendChild(clone)
    }

    const hide = document.createElement("style")
    hide.textContent = scopedTransitionHideCss(results.map(entry => entry.id))
    stage.append(hide, rawLayer.wrap)
    body.appendChild(stage)
    body.setAttribute("data-format-scope", style)

    let tornDown = false
    teardown = () => {
      if (tornDown) return
      tornDown = true
      stage.remove()
      body.removeAttribute("data-format-scope")
    }
  }

  const formattedLayer = makeScopeLayer(container, editorEl, "formatted")
  const metaById = new Map(snapshot.formattedBlocks.map(block => [block.id, block]))
  results.forEach(({ id, el }, index) => {
    const clone = sanitizeBlockClone(el, theme)
    const meta = metaById.get(id)
    clone.setAttribute("data-voice-block-id", id)
    clone.setAttribute("data-voice-block-type", meta?.type ?? "paragraph")
    placeScopedClone(clone, resultBoxes[index], top)
    formattedLayer.doc.appendChild(clone)
  })
  stage.appendChild(formattedLayer.wrap)

  let innerHandle: FormatTransitionHandle
  try {
    innerHandle = runFormatTransition(style, {
      stageEl: stage,
      rawEl: rawLayer.wrap,
      formattedEl: formattedLayer.wrap,
      rawTranscript: snapshot.rawTranscript,
      formattedBlocks: snapshot.formattedBlocks,
      detectedLanguages: snapshot.detectedLanguages,
      origin,
      pressure,
      siriWaveHandoff: handoff ? { ...handoff, preCapturedRawCanvas: null } : null,
      theme,
      settleOnPointerDown: false,
    })
  } catch (error) {
    teardown()
    throw error
  }
  return wrapRun(innerHandle, teardown)
}

function wrapRun(innerHandle: FormatTransitionHandle, teardown: () => void): ActiveTransitionRun {
  const handle: FormatTransitionHandle = {
    cancel: () => {
      innerHandle.cancel()
      teardown()
    },
    settle: () => {
      innerHandle.settle()
      teardown()
    },
    finished: innerHandle.finished,
  }
  void innerHandle.finished.then(teardown, teardown)
  return { handle, teardown }
}

/**
 * Plays the active format transition over freshly inserted voice blocks without touching the
 * editor's DOM: the blocks are cloned into an inert overlay on the same coordinates, the real
 * blocks are hidden by a stylesheet rule, and the overlay is removed when the run ends.
 */
function startLanding(
  body: HTMLElement,
  editorEl: HTMLElement,
  elements: HTMLElement[],
  landing: Landing,
  formatTransition: FormatTransitionStyle,
  theme: "light" | "dark",
): ActiveTransitionRun {
  const container = editorEl.closest<HTMLElement>(".bn-container")
  const bodyBox = body.getBoundingClientRect()
  const boxes = elements.map(element => element.getBoundingClientRect())
  const pad = 12
  const top = Math.min(...boxes.map(box => box.top)) - bodyBox.top - pad
  const bottom = Math.max(...boxes.map(box => box.bottom)) - bodyBox.top + pad
  const stage = document.createElement("div")
  stage.className = "one-landing one-bp-stage"
  stage.setAttribute("aria-hidden", "true")
  stage.inert = true
  stage.style.top = `${top}px`
  stage.style.height = `${bottom - top}px`

  // Same guard as the scoped stage: clones live in the shell's `.bn-block-group`, so BlockNote's
  // document-wide side menu never meets a `.bn-editor` copy without one while the landing plays.
  const { root, doc, group } = buildInertEditorShell(document, container, editorEl, {
    root: "one-landing-root",
    doc: "one-landing-doc",
    group: "one-landing-group",
  })
  const raw = document.createElement("div")
  raw.hidden = true
  const blocks = landing.blocks.filter(block => block.text.trim()).map((block, index) => ({ ...block, id: landing.ids[index] ?? block.id }))
  elements.forEach((element, index) => {
    const box = boxes[index]
    const clone = element.cloneNode(true) as HTMLElement
    for (const node of [clone, ...Array.from(clone.querySelectorAll<HTMLElement>("[contenteditable],[id]"))]) {
      node.removeAttribute("contenteditable")
      node.removeAttribute("id")
    }
    clone.setAttribute("data-voice-block-id", landing.ids[index])
    clone.setAttribute("data-voice-block-type", blocks[index]?.type ?? "paragraph")
    clone.style.position = "absolute"
    clone.style.left = `${box.left - bodyBox.left}px`
    clone.style.top = `${box.top - bodyBox.top - top}px`
    clone.style.width = `${box.width}px`
    clone.style.margin = "0"
    group.appendChild(clone)
  })
  const hide = document.createElement("style")
  hide.textContent = `${landing.ids.map(id => `.one-body[data-voice-landing] > .one-note-live [data-node-type="blockOuter"][data-id="${CSS.escape(id)}"]`).join(",")}{visibility:hidden;opacity:0}`
  stage.append(hide, raw, root)
  body.appendChild(stage)
  body.setAttribute("data-voice-landing", "")
  let tornDown = false
  const teardown = () => {
    if (tornDown) return
    tornDown = true
    stage.remove()
    body.removeAttribute("data-voice-landing")
  }
  let innerHandle: FormatTransitionHandle
  try {
    innerHandle = runFormatTransition(formatTransition, {
      stageEl: stage,
      rawEl: raw,
      formattedEl: doc,
      rawTranscript: landing.raw,
      formattedBlocks: blocks,
      detectedLanguages: landing.languages,
      theme,
      settleOnPointerDown: false,
    })
  } catch (error) {
    teardown()
    throw error
  }
  return wrapRun(innerHandle, teardown)
}

function FormatReview({ blocks, theme, textJustify = "fast-justify", onApply, onDismiss }: {
  blocks: Block[]; theme: "light" | "dark"; textJustify?: TextJustifyMode; onApply: () => void; onDismiss: () => void
}) {
  const fastJustifyExtension = useMemo(
    () => createExtension({
      key: "one-fast-justify",
      prosemirrorPlugins: [createFastJustifyPlugin({ initialMode: textJustify })],
    }),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const editor = useCreateNoteEditor({ initialContent: blocks, extensions: [fastJustifyExtension] })
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  // Before paint, like the live editor: the preview never flashes ragged text.
  useLayoutEffect(() => {
    const view = getEditorView(editor)
    if (!view?.dom?.isConnected) return
    try {
      if (FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)?.mode !== textJustify) setFastJustifyMode(view, textJustify)
      else if (textJustify !== "left") refreshFastJustify(view)
    } catch {
      // Ignore before view mount.
    }
  }, [editor, textJustify])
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

// ---------------------------------------------------------------------------------------------
// Selection toolbar: BlockNote's own FormattingToolbar items, a hairline, then Auto-format
// ---------------------------------------------------------------------------------------------

type SelectionFormatApi = {
  busy: boolean
  format: (trigger: HTMLElement | null) => void
  pointerDown: (event: ReactPointerEvent<HTMLElement>) => void
}

const SelectionFormatContext = createContext<SelectionFormatApi | null>(null)

/** Stable module-level toolbar so BlockNote's FormattingToolbarController never remounts it. */
function SelectionFormattingToolbar(props: FormattingToolbarProps) {
  return <FormattingToolbar {...props}>
    {getFormattingToolbarItems(props.blockTypeSelectItems)}
    <SelectionAutoFormatButton />
  </FormattingToolbar>
}

function SelectionAutoFormatButton() {
  const api = useContext(SelectionFormatContext)
  const editor = useBlockNoteEditor()
  const Components = useComponentsContext()
  const read = useCallback(() => Boolean(detectSelectionFormatOpportunity(editor.prosemirrorState)), [editor])
  const [canFormat, setCanFormat] = useState(read)
  const onSelectionChange = useCallback(() => setCanFormat(read()), [read])
  useEditorSelectionChange(onSelectionChange, editor)
  if (!api || !Components || !canFormat) return null
  const apple = isApplePlatform()
  // BlockNote's toolbar button forwards extra props (data-slot, pointer handlers) to its root button.
  const ToolbarButton = Components.FormattingToolbar.Button as unknown as ComponentType<Record<string, unknown>>
  return <>
    <span className="one-toolbar-sep" aria-hidden="true" />
    <ToolbarButton
      className="one-selection-format-btn"
      label="Auto-format selected text"
      mainTooltip="Auto-format selection"
      secondaryTooltip={apple ? "⌘⇧F" : "Ctrl+Shift+F"}
      isDisabled={api.busy}
      data-slot="selection-auto-format"
      aria-keyshortcuts={apple ? "Meta+Shift+F" : "Control+Shift+F"}
      onPointerDown={(event: ReactPointerEvent<HTMLElement>) => api.pointerDown(event)}
      onClick={(event: { currentTarget: EventTarget | null }) => {
        api.format(event.currentTarget instanceof HTMLElement ? event.currentTarget : null)
      }}
    >
      <SparklesIcon size={16} />
      <span>Auto-format</span>
    </ToolbarButton>
  </>
}

// ---------------------------------------------------------------------------------------------
// Floating Auto-format pills: one per detected opportunity, in a non-flow overlay (CLS = 0)
// ---------------------------------------------------------------------------------------------

const PILL_HEIGHT = 28
/** Minimum vertical pitch between two pills that share a column, so they never touch. */
const PILL_PITCH = 38
const PILL_GUTTER_GAP = 12
const PILL_EDGE_MARGIN = 8
/** Clear space kept between an in-column pill and the nearest glyph run. */
const PILL_TEXT_CLEARANCE = 10
const PILL_DESKTOP_MIN_WIDTH = 768
const PILL_DETECT_DEBOUNCE_MS = 220

type PillPlacement = "gutter" | "inline-end-top" | "inline-end-bottom"

type PillSlot = {
  opportunity: FormatOpportunity
  placement: PillPlacement
  /** `.one-body`-relative px. */
  left: number
  top: number
  /** Icon-only 28px circle, for a narrow column where the labelled pill finds no clear spot. */
  compact: boolean
  /** Faded while a selection or the selection toolbar covers it. */
  muted: boolean
}

type Box = { left: number; top: number; right: number; bottom: number }

const NO_OPPORTUNITIES: readonly FormatOpportunity[] = []
const NO_SLOTS: readonly PillSlot[] = []

function toBox(rect: { left: number; top: number; right: number; bottom: number }): Box {
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
}

function boxesIntersect(a: Box, b: Box): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

/** One box per rendered line of an inline-content element, from its real glyph runs. */
function lineBoxesOf(el: Element): Box[] {
  const doc = el.ownerDocument
  if (typeof doc.createRange !== "function") return []
  const range = doc.createRange()
  range.selectNodeContents(el)
  const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0.5 && rect.height > 0.5)
  rects.sort((a, b) => a.top - b.top || a.left - b.left)
  const lines: Box[] = []
  for (const rect of rects) {
    const center = rect.top + rect.height / 2
    const line = lines.find(entry => center > entry.top && center < entry.bottom)
    if (line) {
      line.left = Math.min(line.left, rect.left)
      line.right = Math.max(line.right, rect.right)
      line.top = Math.min(line.top, rect.top)
      line.bottom = Math.max(line.bottom, rect.bottom)
    } else {
      lines.push(toBox(rect))
    }
  }
  return lines
}

/** What a pill must never cover inside one block: its text lines, or the whole box of a rich block. */
function blockObstacles(outer: HTMLElement | undefined): Box[] {
  const content = outer?.querySelector<HTMLElement>(".bn-block-content")
  if (!content) return []
  const inline = content.querySelector<HTMLElement>(".bn-inline-content")
  if (inline) return lineBoxesOf(inline)
  return [toBox(content.getBoundingClientRect())]
}

/** Horizontal room for an overhanging pill: the viewport, or the nearest ancestor that clips. */
function horizontalBounds(el: HTMLElement): { left: number; right: number } {
  const doc = el.ownerDocument
  const win = doc.defaultView
  let left = 0
  let right = doc.documentElement.clientWidth || win?.innerWidth || 0
  for (let node = el.parentElement; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
    const overflowX = win?.getComputedStyle(node).overflowX
    if (overflowX && overflowX !== "visible") {
      const rect = node.getBoundingClientRect()
      left = Math.max(left, rect.left)
      right = Math.min(right, rect.right)
      break
    }
  }
  return { left, right }
}

function estimatePillWidth(label: string): number {
  // 8px start padding + 14px icon + 5px gap + label + 10px end padding + 2px border.
  return Math.ceil(label.length * 7.2) + 39
}

/**
 * Seats one pill per opportunity. On desktop with room, pills sit in the trailing gutter beside the
 * block's first line (never over text, never near BlockNote's leading side menu). Otherwise they sit
 * inside the block at the column's end edge, on the first or the last line, wherever no glyph run
 * sits: labelled first, then as an icon-only circle. Pills that share a column keep a 38px pitch; a
 * pill with no clear spot on its own block waits (the selection toolbar still formats it).
 */
function computePillSlots(
  body: HTMLElement,
  opportunities: readonly FormatOpportunity[],
  widthOf: (opportunity: FormatOpportunity) => number,
  mutedBlockIds: ReadonlySet<string>,
): PillSlot[] {
  if (!opportunities.length || !body.isConnected) return []
  const live = body.querySelector<HTMLElement>(".one-note-live")
  if (!live) return []
  const bodyBox = body.getBoundingClientRect()
  if (bodyBox.width <= 0 || bodyBox.height <= 0) return []
  const win = body.ownerDocument.defaultView
  const rtl = win?.getComputedStyle(body).direction === "rtl"
  const desktop = (win?.innerWidth ?? 0) >= PILL_DESKTOP_MIN_WIDTH
  const bounds = horizontalBounds(body)
  const outers = Array.from(live.querySelectorAll<HTMLElement>('[data-node-type="blockOuter"][data-id]'))
  const indexById = new Map(outers.map((outer, index) => [outer.getAttribute("data-id") ?? "", index]))
  const obstacleCache = new Map<number, Box[]>()
  const obstaclesAt = (index: number) => {
    let boxes = obstacleCache.get(index)
    if (!boxes) {
      boxes = blockObstacles(outers[index])
      obstacleCache.set(index, boxes)
    }
    return boxes
  }
  const toolbarEl = body.querySelector<HTMLElement>(".bn-formatting-toolbar")
  const toolbarRect = toolbarEl?.getBoundingClientRect()
  const toolbarBox = toolbarRect && toolbarRect.width > 0 && toolbarRect.height > 0 ? toBox(toolbarRect) : null

  type Entry = { opportunity: FormatOpportunity; index: number; content: Box; lines: Box[] }
  const entries: Entry[] = []
  for (const opportunity of opportunities) {
    const index = indexById.get(opportunity.blockId)
    if (index === undefined) continue
    const contentEl = outers[index].querySelector<HTMLElement>(".bn-block-content")
    if (!contentEl) continue
    const lines = obstaclesAt(index)
    if (!lines.length) continue
    entries.push({ opportunity, index, content: toBox(contentEl.getBoundingClientRect()), lines })
  }
  entries.sort((a, b) => a.content.top - b.content.top || b.opportunity.priority - a.opportunity.priority)

  const placed: Box[] = []
  const slots: PillSlot[] = []
  for (const entry of entries) {
    const width = widthOf(entry.opportunity)
    const first = entry.lines[0]
    const last = entry.lines[entry.lines.length - 1]
    const centerOn = (line: Box) => line.top + (line.bottom - line.top - PILL_HEIGHT) / 2
    const columnEnd = rtl ? entry.content.left : entry.content.right
    const gutterX = rtl ? columnEnd - PILL_GUTTER_GAP - width : columnEnd + PILL_GUTTER_GAP
    const gutterFits = desktop && (rtl
      ? gutterX >= bounds.left + PILL_EDGE_MARGIN
      : gutterX + width <= bounds.right - PILL_EDGE_MARGIN)
    const endX = (w: number) => rtl ? columnEnd : columnEnd - w
    type Candidate = { placement: PillPlacement; x: number; y: number; w: number; compact: boolean; textSafe: boolean }
    const inColumn = (placement: PillPlacement, line: Box, compact: boolean): Candidate => {
      const w = compact ? PILL_HEIGHT : width
      return { placement, x: endX(w), y: centerOn(line), w, compact, textSafe: false }
    }
    const candidates: Candidate[] = gutterFits
      ? [{ placement: "gutter", x: gutterX, y: centerOn(first), w: width, compact: false, textSafe: true }]
      : [
        inColumn("inline-end-top", first, false),
        inColumn("inline-end-bottom", last, false),
        inColumn("inline-end-top", first, true),
        inColumn("inline-end-bottom", last, true),
      ]
    const neighbors = [entry.index - 1, entry.index, entry.index + 1].filter(index => index >= 0 && index < outers.length)
    for (const candidate of candidates) {
      let y = candidate.y
      for (const other of placed) {
        const sharesColumn = other.left < candidate.x + candidate.w && other.right > candidate.x
        if (sharesColumn && y < other.top + PILL_PITCH && y > other.top - PILL_PITCH) y = other.top + PILL_PITCH
      }
      // Stay attached to the block, and inside the note body.
      if (y + PILL_HEIGHT / 2 > entry.content.bottom + 4 || y < bodyBox.top) continue
      const pill: Box = { left: candidate.x, top: y, right: candidate.x + candidate.w, bottom: y + PILL_HEIGHT }
      if (!candidate.textSafe) {
        // The 28px pill fits the leading between glyph boxes of a 26px line pitch: keep 1px clear above and below.
        const guard: Box = {
          left: pill.left - PILL_TEXT_CLEARANCE, right: pill.right + PILL_TEXT_CLEARANCE, top: pill.top - 1, bottom: pill.bottom + 1,
        }
        if (neighbors.some(index => obstaclesAt(index).some(box => boxesIntersect(guard, box)))) continue
        if (pill.left < bodyBox.left - 0.5 || pill.right > bodyBox.right + 0.5) continue
      }
      const nearToolbar = toolbarBox !== null && boxesIntersect(
        { left: pill.left - 6, top: pill.top - 6, right: pill.right + 6, bottom: pill.bottom + 6 },
        toolbarBox,
      )
      placed.push(pill)
      placed.sort((a, b) => a.top - b.top)
      slots.push({
        opportunity: entry.opportunity,
        placement: candidate.placement,
        left: Math.round(pill.left - bodyBox.left),
        top: Math.round(pill.top - bodyBox.top),
        compact: candidate.compact,
        muted: nearToolbar || entry.opportunity.blockIds.some(id => mutedBlockIds.has(id)),
      })
      break
    }
  }
  return slots
}

function sameOpportunities(a: readonly FormatOpportunity[], b: readonly FormatOpportunity[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry.blockId === b[index].blockId && entry.reason === b[index].reason)
}

function sameSlots(a: readonly PillSlot[], b: readonly PillSlot[]): boolean {
  return a.length === b.length && a.every((slot, index) => {
    const other = b[index]
    return slot.opportunity === other.opportunity && slot.placement === other.placement && slot.left === other.left &&
      slot.top === other.top && slot.muted === other.muted && slot.compact === other.compact
  })
}

/** A short excerpt per opportunity so two pills with one label still have distinct accessible names. */
function opportunityExcerpts(doc: ProseMirrorNode, opportunities: readonly FormatOpportunity[]): Map<string, string> {
  const wanted = new Set(opportunities.map(opportunity => opportunity.blockId))
  const excerpts = new Map<string, string>()
  doc.firstChild?.forEach(child => {
    const id = typeof child.attrs.id === "string" ? child.attrs.id : ""
    if (!wanted.has(id)) return
    // Drop wrapping quotation marks: the accessible name adds its own.
    const text = plainBlockText(child.firstChild).replace(/\s+/gu, " ").trim().replace(/^["“”‘’'「『]+/u, "")
    if (/[\u3400-\u9fff\u3040-\u30ff]/u.test(text.slice(0, 8))) {
      excerpts.set(id, text.length > 14 ? `${text.slice(0, 14)}…` : text)
    } else {
      const words = text.split(" ")
      excerpts.set(id, words.length > 6 ? `${words.slice(0, 6).join(" ")}…` : text)
    }
  })
  return excerpts
}

function pillAccessibleName(opportunity: FormatOpportunity, excerpt: string | undefined): string {
  const detail = opportunity.tooltip ? `${opportunity.tooltip.charAt(0).toLowerCase()}${opportunity.tooltip.slice(1)}` : opportunity.ariaLabel
  return excerpt ? `${opportunity.label}: ${detail}, “${excerpt}”` : `${opportunity.label}: ${detail}`
}

function FormatPillLayer({ editor, bodyRef, hidden, busyBlockId, onPillPointerDown, onPillActivate }: {
  editor: BlockNoteEditor<any, any, any>
  bodyRef: RefObject<HTMLDivElement | null>
  hidden: boolean
  busyBlockId: string | null
  onPillPointerDown: (opportunity: FormatOpportunity, event: ReactPointerEvent<HTMLButtonElement>) => void
  onPillActivate: (opportunity: FormatOpportunity, button: HTMLButtonElement) => void
}) {
  const [opportunities, setOpportunities] = useState<readonly FormatOpportunity[]>(NO_OPPORTUNITIES)
  const [slots, setSlots] = useState<readonly PillSlot[]>(NO_SLOTS)
  const [layoutVersion, setLayoutVersion] = useState(0)
  const excerptsRef = useRef<ReadonlyMap<string, string>>(new Map())
  const widthsRef = useRef(new Map<string, number>())
  const pillsRef = useRef(new Map<string, HTMLButtonElement>())

  const detect = useCallback(() => {
    const doc = editor.prosemirrorState.doc
    const next = detectFormatOpportunities(doc)
    excerptsRef.current = opportunityExcerpts(doc, next)
    setOpportunities(previous => sameOpportunities(previous, next) ? previous : next)
  }, [editor])

  // Immediate on mount (a note switch remounts the session).
  useLayoutEffect(() => { detect() }, [detect])

  // Re-detect: 220ms after typing, never while an IME composes, at once after a structural change
  // (format commit, Undo, Redo, Enter). Re-seat on every transaction, resize and font load.
  useEffect(() => {
    const tiptap = editor._tiptapEditor
    let frame = 0
    let detectTimer: ReturnType<typeof setTimeout> | undefined
    let toolbarTimer: ReturnType<typeof setTimeout> | undefined
    let signature = structureSignature(editor.prosemirrorState.doc)
    const relayout = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        setLayoutVersion(version => version + 1)
      })
    }
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (transaction.docChanged) {
        clearTimeout(detectTimer)
        if (!getEditorView(editor)?.composing) {
          const next = structureSignature(transaction.doc)
          const immediate = next !== signature || Boolean(transaction.getMeta("history$"))
          signature = next
          if (immediate) detect()
          else detectTimer = setTimeout(detect, PILL_DETECT_DEBOUNCE_MS)
        }
      } else if (transaction.selectionSet) {
        // BlockNote positions the selection toolbar a moment later; re-check collisions then.
        clearTimeout(toolbarTimer)
        toolbarTimer = setTimeout(relayout, 120)
      }
      relayout()
    }
    const onCompositionEnd = () => {
      clearTimeout(detectTimer)
      signature = structureSignature(editor.prosemirrorState.doc)
      detectTimer = setTimeout(detect, PILL_DETECT_DEBOUNCE_MS)
    }
    tiptap.on("transaction", onTransaction)
    const dom = getEditorView(editor)?.dom
    dom?.addEventListener("compositionend", onCompositionEnd)
    const body = bodyRef.current
    const win = body?.ownerDocument.defaultView ?? (typeof window === "undefined" ? null : window)
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(relayout) : null
    if (body) observer?.observe(body)
    win?.addEventListener("resize", relayout)
    const fonts = body?.ownerDocument.fonts
    fonts?.addEventListener?.("loadingdone", relayout)
    return () => {
      tiptap.off("transaction", onTransaction)
      dom?.removeEventListener("compositionend", onCompositionEnd)
      observer?.disconnect()
      win?.removeEventListener("resize", relayout)
      fonts?.removeEventListener?.("loadingdone", relayout)
      clearTimeout(detectTimer)
      clearTimeout(toolbarTimer)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [editor, detect, bodyRef])

  // Seat the pills before paint.
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (hidden || !body || !opportunities.length) {
      setSlots(previous => previous.length ? NO_SLOTS : previous)
      return
    }
    const view = getEditorView(editor)
    const muted = new Set(view ? selectionBlockIds(view.state) : [])
    const next = computePillSlots(
      body,
      opportunities,
      opportunity => widthsRef.current.get(opportunity.label) ?? estimatePillWidth(opportunity.label),
      muted,
    )
    setSlots(previous => sameSlots(previous, next) ? previous : next)
  }, [opportunities, layoutVersion, hidden, editor, bodyRef])

  // Calibrate widths from the rendered pills, then re-seat once (still before paint).
  useLayoutEffect(() => {
    let changed = false
    for (const slot of slots) {
      if (slot.compact) continue
      const width = pillsRef.current.get(slot.opportunity.blockId)?.offsetWidth ?? 0
      if (width > 0 && Math.abs((widthsRef.current.get(slot.opportunity.label) ?? 0) - width) > 0.5) {
        widthsRef.current.set(slot.opportunity.label, width)
        changed = true
      }
    }
    if (changed) setLayoutVersion(version => version + 1)
  }, [slots])

  if (!slots.length) return null
  return <div className="one-format-pills" role="region" aria-label="Formatting suggestions">
    {slots.map(slot => {
      const { opportunity } = slot
      const busy = busyBlockId === opportunity.blockId
      const muted = !busy && (slot.muted || busyBlockId !== null)
      return <button key={opportunity.blockId} type="button" className="one-block-format-pill"
        ref={element => {
          if (element) pillsRef.current.set(opportunity.blockId, element)
          else pillsRef.current.delete(opportunity.blockId)
        }}
        data-placement={slot.placement}
        data-compact={slot.compact ? "" : undefined}
        data-reason={opportunity.reason}
        data-state={busy ? "busy" : muted ? "muted" : "idle"}
        style={{ left: slot.left, top: slot.top }}
        aria-label={pillAccessibleName(opportunity, excerptsRef.current.get(opportunity.blockId))}
        aria-busy={busy || undefined}
        aria-disabled={busy || undefined}
        inert={muted || undefined}
        // Keep the caret and selection in the note for pointer users.
        onMouseDown={event => event.preventDefault()}
        onPointerDown={event => { if (!busy) onPillPointerDown(opportunity, event) }}
        onClick={event => { if (!busy) onPillActivate(opportunity, event.currentTarget) }}>
        {/* Busy swaps the sparkle for a same-size spinner, so the pill never changes width. */}
        {busy ? <LoaderCircle size={14} className="one-spin" /> : <SparklesIcon size={14} />}
        {!slot.compact && <span>{opportunity.label}</span>}
      </button>
    })}
  </div>
}
