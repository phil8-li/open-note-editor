"use client"

import { createExtension, docToBlocks, type BlockNoteEditor, type BlockNoteEditorOptions, type Block, type PartialBlock } from "@blocknote/core"
import { NoteEditorSurface, useCreateNoteEditor } from "./surface.ts"
import { NOTE_DROP_CURSOR, NoteSideMenuController, NoteTableHandlesController } from "./block-controls.tsx"
import { NoteBlockMenuHost, NoteSlashMenuController, NoteLinkToolbarController, NoteFormattingToolbarController } from "./menu-controllers.tsx"
import type { SelectionToolbarProps } from "./selection-controller.tsx"
import { getNoteBlockSchema } from "./block-actions.ts"
import { BLOCK_WINDOW_KEY, compositionSettled, createBlockWindowPlugin } from "./block-window.ts"
import { createTableWindowPlugin, TABLE_WINDOW_KEY } from "./table-window.ts"
import { windowedNoteSchema } from "./window-schema.ts"
import { effectiveJustificationForElement, noteContentOptions, useContentSemantics } from "./content-options.ts"
import { measureFirstLine } from "./first-line.ts"
import { getEditorSurfaceStore, getCachedFormatOpportunities, isSurfaceBlockingAiForEditor, resolveSafeSelectionBookmark, useEditorSurfaceState } from "./editor-surface-state.ts"
import { noteKeyboardExtension } from "./keyboard.ts"
import { NoteActionsContext, type NoteActions } from "./note-actions.tsx"
import { Button } from "@phil8-li/open-design-system/react/button"
import { lastNoteBlocks, noteSnapshot } from "./note-snapshot.ts"
import { directBlocks, freshNoteState } from "./note-state.ts"
import { LoaderCircle, SparklesIcon, X } from "@phil8-li/open-icon-library/react"
import { undo } from "@tiptap/pm/history"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import type { EditorState, SelectionBookmark, Transaction } from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"
import {
  Fragment, memo, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type PointerEvent as ReactPointerEvent, type ReactElement, type Ref, type RefObject,
} from "react"
import {
  noteFormatSources, noteSelectionFormatSources, readNoteFormatPlan, readNoteFormatSources, type NoteFormatPlan, type NoteFormatSource,
} from "./auto-format.ts"
import { createApprovedNoteFormat, leftBlocksMessage, type ApprovedNoteFormat } from "./approved-format.ts"
import { prefersReducedMotion } from "./reduced-motion.ts"
import { AI_LABELS, ariaKeyshortcuts, formatShortcut, isApplePlatform, MOTION, NOTE_SHORTCUTS } from "./editor-ui.ts"
import { isFormatUndoEligible, reconcileFormatUndoDoc } from "./format-undo.ts"
import {
  createFastJustifyPlugin, FAST_JUSTIFY_PLUGIN_KEY, isFastJustifyCurrent, refreshFastJustify, setFastJustifyMode, type TextJustifyMode,
} from "./fast-justify.ts"
import {
  detectExecutableSelectionFormat, detectFormatOpportunities, formatOpportunityExcerpt, hasStructuralBlockChange,
  updateFormatOpportunities, type FormatOpportunity, type FormatOpportunityReason,
} from "./format-detector.ts"
import { isSiriWaveStyle, normalizeFormatTransitionStyle } from "./transition-style.ts"
import { buildInertEditorShell, ink, loadTransition, runLoadedTransition, siriWave, transitionReady } from "./transition-loader.ts"
import {
  type FormatTransitionBlock, type FormatTransitionHandle, type FormatTransitionOrigin, type FormatTransitionStyle,
  type FormatTransitionStyleInput, type SiriWaveAnticipationHandle, type SiriWaveHandoff, type WavesHandoff,
} from "./format-transition.ts"
import type { LocalVoiceProviderOptions } from "./local-voice-provider.ts"
import { DEFAULT_LOCAL_VOICE_SERVER_URL } from "./voice-health.ts"
import {
  captureVoiceInsertionAnchor as captureVoiceAnchor, createNoteTranscriptTransaction, createVoiceInsertAtAnchorTransaction,
  createVoiceReplaceBlocksTransaction, dispatchWithCollabIsolation, finalizeCollabHistoryBoundary, findAppliedBlockIds,
  mapVoiceInsertionAnchor, type ScopedNoteFormatResult, type VoiceInsertionAnchor,
} from "./transactions.ts"
import type { UseVoiceNoteController, UseVoiceNoteOptions, VoiceSampleOptions } from "./use-voice-note.ts"
import { detectVoiceLanguages } from "./voice-languages.ts"
import type {
  DictationProvider, VoiceDetectedLanguage, VoiceFormattedBlock, VoiceFormatter, VoiceLanguageMode, VoiceNoteRecord,
  VoiceProvider,
} from "./voice.ts"
import { MicrophoneIcon } from "./editor-icons.tsx"
import { shortVoiceModel } from "./voice-model.ts"
import type { VoiceModeNotice, VoiceSample } from "./voice-mode.tsx"
import { lazyComponent } from "./lazy-component.tsx"

const loadVoiceUI = () => import("./voice-mode.tsx")
const VoiceRuntimeHost = /* @__PURE__ */ lazyComponent(() => import("./voice-runtime.tsx").then(m => m.default))
const VoiceDraft = /* @__PURE__ */ lazyComponent(() => import("./voice-draft.tsx").then(m => m.VoiceDraft))
const VoiceMode = /* @__PURE__ */ lazyComponent(() => loadVoiceUI().then(m => m.VoiceMode))
const VoiceTranscriptView = /* @__PURE__ */ lazyComponent(() => loadVoiceUI().then(m => m.VoiceTranscriptView))
const VoiceUndoToast = /* @__PURE__ */ lazyComponent(() => loadVoiceUI().then(m => m.VoiceUndoToast))
const NoteViewSwitch = /* @__PURE__ */ lazyComponent(() => loadVoiceUI().then(m => m.NoteViewSwitch))

function preloadVoice() {
  VoiceRuntimeHost.preload()
  VoiceMode.preload()
}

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
  /** Block IDs whose sent source text is a partial selection fragment (e.g. partial multi-block selection). */
  partialBlockIds?: readonly string[]
}

export type NoteEditorProps = ({ initialBlocks?: PartialBlock[]; initialMarkdown?: never }
  | { initialBlocks?: never; initialMarkdown?: string }) & {
  noteId: string
  label?: string
  editable?: boolean
  theme?: "light" | "dark"
  onChange?: (snapshot: NoteEditorSnapshot) => void
  /** Per-block results after a format commit or when every planned edit was skipped. */
  onFormatOutcomes?: (outcomes: Readonly<ApprovedNoteFormat["outcomes"]>) => void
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
  /** The live BlockNote editor, for host chrome such as a mobile keyboard formatting accessory. */
  editorRef?: Ref<BlockNoteEditor<any, any, any> | null> // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Optional collaborative undo/history adapter (for example Yjs yUndoPlugin) overriding local ProseMirror history. */
  collabHistory?: {
    isolateBefore?: (tr: Transaction) => Transaction
    isolateAfter?: (view: EditorView) => void
    undo?: (state: EditorState, dispatch: (tr: Transaction) => void) => boolean
  }
  /**
   * "auto" (default): above 2,000 top-level blocks or 2,000 rows in one table, keep only the blocks or rows
   * near the viewport and selection in the page. "off": render everything. The document is complete in both modes.
   * Read when the editor mounts.
   */
  windowing?: "auto" | "off"
  /**
   * BlockNote extensions of the host, added after the extensions of this package. An extension that owns the
   * content (for example a collaboration binding) must be used without `initialBlocks` and `initialMarkdown`.
   * Read when the editor mounts.
   */
  extensions?: BlockNoteEditorOptions<any, any, any>["extensions"] // eslint-disable-line @typescript-eslint/no-explicit-any
  /**
   * Stores a file that the person pastes, drops or picks, and returns its address, or an update for its block.
   * Without it the editor takes no files, and says so. Give it at mount; a later function replaces it.
   */
  uploadFile?: (file: File, blockId?: string) => Promise<string | Record<string, any>> // eslint-disable-line @typescript-eslint/no-explicit-any
} & Omit<SelectionToolbarProps, "boundary">

type FormatPhase = { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "review"; original: ProseMirrorNode; plan: NoteFormatPlan; preview: Block[] }

type EditorNotice = { source: "format" | "dictation" | "file"; message: string }

type VoiceToast =
  | { key: number; kind: "discard"; open: boolean }
  | { key: number; kind: "delete"; id: string; open: boolean }

type FormatChip = {
  key: number
  scope: "note" | "block" | "selection"
  blockIds: readonly string[]
  closing: boolean
}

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
  /** Per-doc memo and block index hints so replayability checks stay O(K) on large notes. */
  replayCache?: WeakMap<ProseMirrorNode, boolean>
  hintIndices?: Map<string, number>
}

type PremountedFormatShield =
  | { kind: "whole"; stage: HTMLElement; rawWrap: HTMLElement; hide: HTMLStyleElement; teardown: () => void }
  | { kind: "scoped"; stage: HTMLElement; rawLayer: { wrap: HTMLElement; doc: HTMLElement }; hide: HTMLStyleElement; teardown: () => void }

const FIRST_FRAME_LIMIT_MS = 250

type PendingFormatRun = {
  /** Includes the raw capture, dispatch and time waiting for the layout effect. */
  startedAt: number
  style: FormatTransitionStyle
  origin?: FormatTransitionOrigin
  pressure?: number
  handoff?: NoteEditorFormatHandoff
  snapshot: FormatTransitionSnapshot
  /** Raw-pose overlay mounted synchronously before `view.dispatch` so the formatted live DOM never flashes. */
  premounted?: PremountedFormatShield
  /** Queues the anchored `'Formatted · Undo'` chip once the transition settles. */
  undoAnchor?: { scope: "note" | "block" | "selection"; blockIds: readonly string[] }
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

function blockTransitionType(body: ProseMirrorNode): FormatTransitionBlock["type"] {
  const name = body.type.name
  if (name === "heading") return "heading"
  if (name === "bulletListItem") return "bulletListItem"
  if (name === "numberedListItem") return "numberedListItem"
  if (name === "checkListItem") return "checkListItem"
  if (name === "quote" || name === "blockquote") return "quote"
  return "paragraph"
}

function hasVisibleBlockText(body: ProseMirrorNode): boolean {
  let visible = false
  body.forEach(inline => {
    if (visible) return
    if (inline.isText && inline.text && inline.text.trim()) visible = true
  })
  return visible
}

function extractFormatTransitionBlocks(doc: ProseMirrorNode, filterIds?: ReadonlySet<string>): FormatTransitionBlock[] {
  const blocks: FormatTransitionBlock[] = []
  let remaining = filterIds ? filterIds.size : Infinity
  if (filterIds && remaining === 0) return blocks
  doc.descendants(node => {
    if (remaining === 0) return false
    if (node.type.name !== "blockContainer") return
    const body = node.firstChild
    if (!body) return false
    const id = typeof node.attrs.id === "string" ? node.attrs.id : `b-${blocks.length}`
    if (filterIds && !filterIds.has(id)) return false
    let text = ""
    body.forEach(inline => {
      if (inline.isText) text += inline.text
      else if (inline.type.name === "hardBreak") text += "\n"
    })
    if (!text.trim()) return false
    const type = blockTransitionType(body)
    const level: 2 | 3 | undefined = type === "heading" ? (body.attrs.level === 3 ? 3 : 2) : undefined
    const checked: boolean | undefined = type === "checkListItem" ? Boolean(body.attrs.checked) : undefined
    blocks.push({
      id,
      type,
      ...(level ? { level } : {}),
      ...(checked !== undefined ? { checked } : {}),
      text,
    })
    if (filterIds) remaining--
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
  return root.querySelector<HTMLElement>(`[data-node-type="blockOuter"][data-id="${CSS.escape(id)}"]:not([data-one-far])`)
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

/** True while only a part of the note is in the page. Whole-note clones would then miss most of it. */
function isWindowed(state: EditorState): boolean {
  return Boolean(BLOCK_WINDOW_KEY.getState(state)?.on || TABLE_WINDOW_KEY.getState(state)?.tables.length)
}

/** A whole-note replay needs every block in the page. A scoped one needs only its own blocks. */
function canReplay(snapshot: FormatTransitionSnapshot | null, state: EditorState): boolean {
  return isSnapshotReplayable(snapshot, state.doc) && Boolean(snapshot?.scope || !isWindowed(state))
}

const FINISH_WORD = "Finish the current word, then format."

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
  const cache = snapshot.replayCache ?? (snapshot.replayCache = new WeakMap())
  const cached = cache.get(doc)
  if (cached !== undefined) return cached

  const group = doc.firstChild
  const wantedBlocks = snapshot.formattedBlocks
  if (group && group.type.name === "blockGroup") {
    const hints = snapshot.hintIndices ?? (snapshot.hintIndices = new Map())
    // O(K) fast path using remembered top-level indices (with local ±2 drift probe).
    let allMatchedViaHints = hints.size >= wantedBlocks.length
    if (allMatchedViaHints) {
      for (const expected of wantedBlocks) {
        const idx = hints.get(expected.id)
        if (idx === undefined) { allMatchedViaHints = false; break }
        let hitIdx = -1
        for (const delta of [0, 1, -1, 2, -2]) {
          const probe = idx + delta
          if (probe < 0 || probe >= group.childCount) continue
          const child = group.child(probe)
          if (child.type.name === "blockContainer" && child.attrs.id === expected.id) {
            hitIdx = probe
            break
          }
        }
        if (hitIdx < 0) { allMatchedViaHints = false; break }
        const body = group.child(hitIdx).firstChild
        if (!body || blockTransitionType(body) !== expected.type || !hasVisibleBlockText(body)) {
          cache.set(doc, false)
          return false
        }
        if (hitIdx !== idx) hints.set(expected.id, hitIdx)
      }
      if (allMatchedViaHints) {
        cache.set(doc, true)
        return true
      }
    }

    // Single pass checking ONLY block IDs (zero text concatenation on non-matching blocks), stopping early.
    const wanted = new Map(wantedBlocks.map(block => [block.id, block.type]))
    let remaining = wanted.size
    for (let i = 0; i < group.childCount && remaining > 0; i++) {
      const child = group.child(i)
      if (child.type.name !== "blockContainer") continue
      const id = typeof child.attrs.id === "string" ? child.attrs.id : ""
      if (!id) continue
      const expectedType = wanted.get(id)
      if (expectedType === undefined) continue
      const body = child.firstChild
      if (!body || blockTransitionType(body) !== expectedType || !hasVisibleBlockText(body)) {
        cache.set(doc, false)
        return false
      }
      hints.set(id, i)
      wanted.delete(id)
      remaining--
    }
    const ok = remaining === 0
    cache.set(doc, ok)
    return ok
  }

  const wantedIds = new Set(wantedBlocks.map(block => block.id))
  const current = new Map(extractFormatTransitionBlocks(doc, wantedIds).map(block => [block.id, block.type]))
  const ok = wantedBlocks.every(block => current.get(block.id) === block.type)
  cache.set(doc, ok)
  return ok
}

/** Top-level block id holding the selection head, or null when unresolvable. */
function caretBlockIdOf(state: EditorState): string | null {
  const { $from } = state.selection
  for (let depth = $from.depth; depth >= 1; depth--) {
    const node = $from.node(depth)
    if (node.type.name === "blockContainer" && typeof node.attrs.id === "string") return node.attrs.id
  }
  return null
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

export function NoteEditor(props: NoteEditorProps) {
  const mounted = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot)
  const voiceOn = voiceIsOn(props)
  const editorRootRef = useRef<HTMLElement>(null)
  return <section ref={editorRootRef} className="one-editor" data-editor-phase={mounted ? "ready" : "loading"}
    data-color-scheme={props.theme ?? "light"} data-editable={props.editable !== false ? "true" : "false"}
    aria-label={props.label ?? "Note"}>
    {mounted ? <EditorSession {...props} editorRootRef={editorRootRef} /> : <>
      {(props.editable !== false && (props.requestFormat || props.dictation || voiceOn)) && <div className="one-toolbar">
        {voiceOn ? <Button type="button" variant="ghost" disabled><MicrophoneIcon size={16} /><span className="one-toolbar-label">Record voice</span></Button>
          : props.dictation && <Button type="button" variant="ghost" disabled>Start dictation</Button>}
        {props.requestFormat && <Button type="button" variant="ghost" className="one-format-btn" disabled>
          <SparklesIcon size={16} className="one-ai-sparkle" /><span className="one-toolbar-label">{AI_LABELS.note}</span>
        </Button>}
      </div>}
      <div className="one-body one-loading" role="status" aria-label="Loading note">
        <span /><span /><span />
      </div>
    </>}
  </section>
}

// Keep the button interactive while its optional tooltip loads. Do not replace
// a pressed trigger between pointerdown and click, or lose keyboard focus.
function FormatButtonTooltip({ children, label, style, button }: {
  children: ReactElement
  label: string
  style: FormatTransitionStyle
  button: RefObject<HTMLButtonElement | null>
}) {
  const [tooltip, setTooltip] = useState<typeof import("./format-tooltip.tsx")>()
  const restoreFocus = useRef(false)
  const open = useRef(false)
  useLayoutEffect(() => {
    const trigger = button.current
    if (!trigger) return
    if (tooltip && restoreFocus.current) trigger.focus({ preventScroll: true })
    restoreFocus.current = false
    let alive = true
    const prepare = async () => {
      void loadTransition(style)
      if (tooltip) return
      const module = await import("./format-tooltip.tsx").catch(() => null)
      if (!module || !alive || trigger.matches(":active")) return
      restoreFocus.current = trigger === trigger.ownerDocument.activeElement
      open.current = trigger.matches(":hover, :focus-visible")
      setTooltip(module)
    }
    trigger.addEventListener("pointerenter", prepare)
    trigger.addEventListener("focus", prepare)
    return () => {
      alive = false
      trigger.removeEventListener("pointerenter", prepare)
      trigger.removeEventListener("focus", prepare)
    }
  }, [style, button, tooltip])
  if (!tooltip) return children
  const Tooltip = tooltip.default
  return <Tooltip label={label} defaultOpen={open.current}>{children}</Tooltip>
}

function EditorSession(props: NoteEditorProps & { editorRootRef: RefObject<HTMLElement | null> }) {
  const {
    noteId, label = "Note", initialBlocks, initialMarkdown, editable = true, theme = "light", onChange, requestFormat, onFormatOutcomes, dictation,
    formatTransition = "siri-wave", textJustify = "fast-justify", formatReviewMode = "inline", formatHandleRef, onCanReplayChange,
    voice, voiceCapture, formatVoice, voiceServerUrl, voiceSamples, initialVoiceRecords, onVoiceRecordSave, voiceLanding = true,
    voiceHandleRef, editorRootRef, editorRef, collabHistory, windowing = "auto", extensions, uploadFile,
  } = props
  // Legacy "siri" and "waves" run the content-only "siri-wave" engine.
  const transitionStyle = normalizeFormatTransitionStyle(formatTransition)
  // The first render decides: a schema and its plugins belong to the whole life of an editor.
  const [windowed] = useState(windowing !== "off")
  const noteSchema = useMemo(() => windowed ? windowedNoteSchema(getNoteBlockSchema()) : getNoteBlockSchema(), [windowed])
  // Disable right-edge negative margin hanging in live inline flow so browsers never wrap a
  // punctuation-bearing word onto the next line and collapse the space following it.
  const fastJustifyExtension = useMemo(
    () => createExtension({
      key: "one-fast-justify",
      prosemirrorPlugins: [createFastJustifyPlugin({ initialMode: textJustify, options: { hangPunctuation: 0 } })],
    }),
    [], // eslint-disable-line react-hooks/exhaustive-deps -- mode updates live via setFastJustifyMode
  )
  const windowExtension = useMemo(
    () => createExtension({ key: "one-block-window", prosemirrorPlugins: [createBlockWindowPlugin(), createTableWindowPlugin()] }),
    [],
  )
  // A new view first renders its document without plugins, so a long note would mount in full. Its editor
  // starts empty, and the layout effect below installs the note before the first paint. So does a note with unknown content.
  const [direct] = useState(() => directBlocks(initialBlocks))
  const uploadRef = useRef({ upload: uploadFile, fail: () => {} })
  uploadRef.current.upload = uploadFile ?? uploadRef.current.upload
  const [upload] = useState(() => uploadFile && (async (file: File, blockId?: string) => {
    try { return await uploadRef.current.upload!(file, blockId) } catch (error) { uploadRef.current.fail(); throw error }
  }))
  const editor = useCreateNoteEditor({
    schema: noteSchema as any, // eslint-disable-line @typescript-eslint/no-explicit-any
    initialContent: direct,
    ...(upload ? { uploadFile: upload } : {}),
    ...noteContentOptions({ label, editable }),
    ...(NOTE_DROP_CURSOR ? { dropCursor: NOTE_DROP_CURSOR } : {}),
    extensions: [...(windowed ? [windowExtension] : []), fastJustifyExtension, noteKeyboardExtension, ...(extensions ?? [])],
  })
  useContentSemantics(editor, { editable, textJustify })
  const uid = useId()
  const voiceOn = editable && voiceIsOn(props)
  const voiceOptions: NoteEditorVoiceOptions = voice && typeof voice === "object" && !isVoiceProvider(voice) ? voice : {}
  const serverUrl = voiceServerUrl ?? voiceOptions.serverUrl
  // The records and queued voice commands belong to this note, not to the reusable view.
  const recordsRef = useMemo(() => ({ current: [...(initialVoiceRecords ?? voiceOptions.initialRecords ?? [])] }), [noteId])
  const callbacks = useRef({ onChange, onVoiceRecordSave, onCanReplayChange, onFormatOutcomes })
  callbacks.current = { onChange, onVoiceRecordSave, onCanReplayChange, onFormatOutcomes }
  const reportSkippedFormat = (error: unknown) => {
    if (error instanceof Error && "outcomes" in error && Array.isArray(error.outcomes)) {
      callbacks.current.onFormatOutcomes?.(error.outcomes)
    }
  }
  const keepsRecords = voiceOn || recordsRef.current.length > 0
  const selectionFormatOn = editable && Boolean(requestFormat)

  const lastDocument = useRef(editor.prosemirrorState.doc)
  const postFormatDocRef = useRef<ProseMirrorNode | null>(null)
  const lastFormatSnapshotRef = useRef<FormatTransitionSnapshot | null>(null)
  const canReplayRef = useRef(false)
  const reportCanReplay = (value: boolean) => {
    if (canReplayRef.current === value) return
    canReplayRef.current = value
    callbacks.current.onCanReplayChange?.(value)
  }
  const snapshot = () => noteSnapshot(editor, keepsRecords ? recordsRef.current : undefined)
  const closeFormatChip = () => {
    pendingUndoAnchorRef.current = null
    setFormatChip(current => (current && !current.closing ? { ...current, closing: true } : current))
  }
  const closeVoiceToast = (kind?: VoiceToast["kind"]) => {
    setToast(current => (current && (!kind || current.kind === kind) && current.open ? { ...current, open: false } : current))
  }
  const reportChange = useCallback(() => {
    // Tiptap also emits updates when the host changes edit permissions.
    const document = editor.prosemirrorState.doc
    const previous = lastDocument.current
    lastDocument.current = document
    if (document.eq(previous)) return
    // F3: format Undo is valid only while the live doc still equals the exact post-format snapshot.
    const reconciled = reconcileFormatUndoDoc(postFormatDocRef.current, document)
    if (reconciled.invalidated) {
      postFormatDocRef.current = null
      closeFormatChip()
    }
    // Replay stays available only while the formatted blocks are still there (Undo turns it off, Redo back on).
    if (lastFormatSnapshotRef.current) {
      reportCanReplay(canReplay(lastFormatSnapshotRef.current, editor.prosemirrorState))
    }
    if (editable && editor.isEditable) callbacks.current.onChange?.(snapshot())
  }, [editor, editable, recordsRef, keepsRecords])
  const [phase, setPhase] = useState<FormatPhase>({ kind: "idle" })
  const [notice, setNotice] = useState<EditorNotice | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pending = useRef<AbortController | null>(null)
  const scopedPending = useRef<AbortController | null>(null)
  const formatButton = useRef<HTMLButtonElement>(null)
  const voiceButton = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const voiceCollapseRef = useRef<HTMLDivElement>(null)
  const lastEditorBookmarkRef = useRef<SelectionBookmark | null>(null)
  const voiceAnchorBookmarkRef = useRef<SelectionBookmark | null>(null)
  const lastEditorAnchorRef = useRef<VoiceInsertionAnchor | null>(null)
  const voiceAnchorRef = useRef<VoiceInsertionAnchor | null>(null)
  const collabHistoryRef = useRef(collabHistory)
  collabHistoryRef.current = collabHistory
  const pendingLanding = useRef<Landing | null>(null)
  const landingRun = useRef<ActiveTransitionRun | null>(null)
  const pendingFormatRun = useRef<PendingFormatRun | null>(null)
  const pendingReplay = useRef<{ style: FormatTransitionStyle } | null>(null)
  const formatRun = useRef<ActiveTransitionRun | null>(null)
  const pendingUndoAnchorRef = useRef<{ scope: "note" | "block" | "selection"; blockIds: readonly string[] } | null>(null)
  const anticipationRef = useRef<SiriWaveAnticipationHandle | null>(null)
  const anticipationCleanupRef = useRef<(() => void) | null>(null)
  const releasedHandoffRef = useRef<{ handoff: NoteEditorFormatHandoff; timer: ReturnType<typeof setTimeout> } | null>(null)
  const selectionShortcutRef = useRef<() => boolean>(() => false)
  const noteShortcutRef = useRef<() => boolean>(() => false)
  const dialogContextRef = useRef<{
    rawTranscript: string
    origin?: FormatTransitionOrigin
    handoff?: NoteEditorFormatHandoff
    style: FormatTransitionStyle
  } | null>(null)
  const clipRequest = useRef<AbortController | null>(null)
  const announceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const formatChipExitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const voiceCollapseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [landingTick, setLandingTick] = useState(0)
  const [formatRunTick, setFormatRunTick] = useState(0)
  const [runActive, setRunActive] = useState(false)
  const [scopedBusy, setScopedBusy] = useState<ScopedBusy | null>(null)
  const [noteView, setNoteView] = useState<"formatted" | "raw">("formatted")
  const [voiceStatus, setVoiceStatus] = useState("")
  const [voiceAlert, setVoiceAlert] = useState("")
  const [toast, setToast] = useState<VoiceToast | null>(null)
  const [formatChip, setFormatChip] = useState<FormatChip | null>(null)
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
    pendingReplay.current = null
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

  // Without content from the host, the editor keeps what an extension put there.
  const installedNote = useRef(direct || (initialBlocks === undefined && initialMarkdown === undefined) ? noteId : null)
  useLayoutEffect(() => {
    const view = getEditorView(editor)
    if (!view || view.isDestroyed) return
    view.dom.setAttribute("aria-label", `${label} body`)
    if (installedNote.current === noteId) return
    const blocks = initialMarkdown === undefined ? initialBlocks : editor.tryParseMarkdownToBlocks(initialMarkdown)
    const state = freshNoteState(view.state, blocks as PartialBlock[] | undefined)
    installedNote.current = noteId
    pending.current?.abort()
    pending.current = scopedPending.current = null
    clipRequest.current?.abort()
    clipRequest.current = null
    clearTimeout(noticeTimer.current)
    clearTimeout(announceTimer.current)
    clearTimeout(voiceCollapseTimer.current)
    clearTimeout(formatChipExitTimer.current)
    clearAnticipation()
    clearReleasedHandoff()
    settleActiveRuns()
    siriWave?.disposeSiriWaveGlPool()
    pendingLanding.current = pendingUndoAnchorRef.current = dialogContextRef.current = null
    lastEditorBookmarkRef.current = voiceAnchorBookmarkRef.current = null
    lastEditorAnchorRef.current = voiceAnchorRef.current = null
    postFormatDocRef.current = lastFormatSnapshotRef.current = null
    canReplayRef.current = false
    setRunActive(false)
    setPhase({ kind: "idle" })
    setScopedBusy(null)
    setFormatChip(null)
    setToast(null)
    setNotice(null)
    setPendingClip(null)
    setClipNotice(null)
    setVoiceStatus("")
    setVoiceAlert("")
    setNoteView("formatted")
    setVoiceClosing(false)
    setActivated(undefined)
    setRuntime(current => current?.owner === recordsRef ? current : undefined)
    voiceOpenRef.current = false
    getEditorSurfaceStore(editor).reset()
    lastDocument.current = state.doc
    view.updateState(state)
    const mode = effectiveJustificationForElement(view.dom, textJustify)
    if (FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)?.mode !== mode) setFastJustifyMode(view, mode)
    else if (mode !== "left" && !isFastJustifyCurrent(view)) refreshFastJustify(view)
  }, [editor, noteId, label])
  // After the note: a host that receives the editor can read the full document at once.
  useImperativeHandle(editorRef, () => editor, [editor])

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
        const targetMode = effectiveJustificationForElement(view.dom, textJustify)
        const currentMode = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)?.mode
        if (currentMode !== targetMode) setFastJustifyMode(view, targetMode)
        else if (targetMode !== "left" && !isFastJustifyCurrent(view)) refreshFastJustify(view)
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

  useLayoutEffect(() => () => {
    clearTimeout(noticeTimer.current)
    clearTimeout(announceTimer.current)
    clearTimeout(formatChipExitTimer.current)
    clearTimeout(voiceCollapseTimer.current)
    clearAnticipation()
    clearReleasedHandoff()
    clearPendingShield()
    clipRequest.current?.abort()
    landingRun.current?.handle.cancel()
    landingRun.current = null
    formatRun.current?.handle.cancel()
    formatRun.current = null
    pendingUndoAnchorRef.current = null
    siriWave?.disposeSiriWaveGlPool()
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
    postFormatDocRef.current = null
    pendingUndoAnchorRef.current = null
    clearAnticipation()
    clearReleasedHandoff()
    setPhase({ kind: "idle" })
    setScopedBusy(null)
    setFormatChip(null)
    setNotice(current => current?.source === "format" ? null : current)
  }, [editable, requestFormat])

  const announce = (message: string, source: EditorNotice["source"] = "format") => {
    clearTimeout(noticeTimer.current)
    setNotice({ source, message })
    noticeTimer.current = setTimeout(() => setNotice(null), 4500)
  }
  uploadRef.current.fail = () => announce("The file was not uploaded. Try again from its block.", "file")
  const refuseFile = useRef(announce)
  refuseFile.current = announce
  useEffect(() => {
    const dom = getEditorView(editor)?.dom
    if (!dom) return
    // BlockNote takes a file only when no text comes with it. Without this, the browser leaves the page to open a dropped file.
    const onFile = (event: ClipboardEvent | DragEvent) => {
      const types = [...("clipboardData" in event ? event.clipboardData : event.dataTransfer)?.types ?? []]
      if (!editor.isEditable || editor.uploadFile || !types.includes("Files") || types.some(type => type.startsWith("text/") || type.startsWith("blocknote/"))) return
      event.preventDefault()
      event.stopPropagation()
      refuseFile.current("This note cannot take files. Add a link to the file instead.", "file")
    }
    dom.addEventListener("paste", onFile, true)
    dom.addEventListener("drop", onFile, true)
    return () => {
      dom.removeEventListener("paste", onFile, true)
      dom.removeEventListener("drop", onFile, true)
    }
  }, [editor])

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
  const dispatchVoice = (result: { transaction: Transaction; insertedBlockIds: string[] } | null) => {
    if (!result) return null
    const view = editor.prosemirrorView
    const { applied, docAfter } = dispatchWithCollabIsolation(view, result.transaction, collabHistoryRef.current)
    if (!applied) return []
    return findAppliedBlockIds(docAfter, result.insertedBlockIds, view.state.selection.from)
  }
  const rawParagraphs = (raw: string): VoiceFormattedBlock[] => raw.split(/\r?\n/u).map(text => text.trim()).filter(Boolean)
    .map(text => ({ id: "", type: "paragraph", text }))
  const insertVoiceBlocks = (blocks: readonly VoiceFormattedBlock[]) => {
    if (!editable || !editor.isEditable) throw new Error("The note is read-only.")
    const state = editor.prosemirrorView.state
    const stableAnchor = voiceAnchorRef.current ?? lastEditorAnchorRef.current
    const anchorArg = stableAnchor ?? resolveSafeSelectionBookmark(state.doc, voiceAnchorBookmarkRef.current ?? lastEditorBookmarkRef.current)?.$from.pos
    const tx = createVoiceInsertAtAnchorTransaction(state, blocks, anchorArg)
    const ids = dispatchVoice(tx) ?? []
    if (ids.length > 0) {
      voiceAnchorRef.current = null
      voiceAnchorBookmarkRef.current = null
    }
    return ids
  }
  const queueLanding = (landing: Landing) => {
    pendingLanding.current = landing
    setLandingTick(tick => tick + 1)
  }

  useEffect(() => {
    return editor.onSelectionChange(() => {
      const focused = typeof editor.isFocused === "function" ? editor.isFocused() : Boolean(editor.isFocused)
      if (!focused) return
      try {
        lastEditorBookmarkRef.current = editor.prosemirrorState.selection.getBookmark()
        lastEditorAnchorRef.current = captureVoiceAnchor(editor.prosemirrorState)
      } catch {
        // Ignore transient invalid selection state.
      }
    })
  }, [editor])

  useEffect(() => {
    const tiptap = editor._tiptapEditor
    // Plugins append transactions, for example to give a new block its id.
    const onTransaction = ({ transaction, appendedTransactions = [] }: { transaction: Transaction; appendedTransactions?: Transaction[] }) => {
      if (transaction.docChanged || appendedTransactions.some(tr => tr.docChanged)) settleActiveRuns()
      for (const tr of [transaction, ...appendedTransactions]) {
        voiceAnchorRef.current = mapVoiceInsertionAnchor(voiceAnchorRef.current, tr)
        lastEditorAnchorRef.current = mapVoiceInsertionAnchor(lastEditorAnchorRef.current, tr)
      }
    }
    tiptap.on("transaction", onTransaction)
    return () => { tiptap.off("transaction", onTransaction) }
  }, [editor])

  useEffect(() => {
    if (voiceOn) return
    clipRequest.current?.abort()
    clipRequest.current = null
    setPendingClip(null)
  }, [voiceOn])

  const captureVoiceInsertionAnchor = () => {
    if (lastEditorAnchorRef.current) {
      voiceAnchorRef.current = lastEditorAnchorRef.current
    } else {
      try {
        voiceAnchorRef.current = captureVoiceAnchor(editor.prosemirrorState)
      } catch {
        voiceAnchorRef.current = null
      }
    }
    if (lastEditorBookmarkRef.current) {
      voiceAnchorBookmarkRef.current = lastEditorBookmarkRef.current
      return
    }
    try {
      voiceAnchorBookmarkRef.current = editor.prosemirrorState.selection.getBookmark()
    } catch {
      voiceAnchorBookmarkRef.current = null
    }
  }

  const reanchorVoiceInsertion = () => {
    try {
      const fresh = captureVoiceAnchor(editor.prosemirrorState)
      voiceAnchorRef.current = fresh
      lastEditorAnchorRef.current = fresh
      voiceAnchorBookmarkRef.current = editor.prosemirrorState.selection.getBookmark()
      lastEditorBookmarkRef.current = voiceAnchorBookmarkRef.current
    } catch {
      voiceAnchorRef.current = null
      voiceAnchorBookmarkRef.current = null
    }
  }

  const runtimeOptions = useMemo<UseVoiceNoteOptions>(() => ({
    noteId,
    enabled: voiceOn,
    serverUrl,
    initialRecords: recordsRef.current,
    defaultLanguage: voiceOptions.defaultLanguage,
    defaultAutoFormat: voiceOptions.defaultAutoFormat,
    hotwords: voiceOptions.hotwords,
    existingNoteContext: () => editor.blocksToMarkdownLossy(lastNoteBlocks(editor.prosemirrorState.doc, 1500)).slice(-1500),
    onBeforeCaptureStart: captureVoiceInsertionAnchor,
    onReanchor: reanchorVoiceInsertion,
    onInsertFormatted: (blocks, record) => {
      const ids = insertVoiceBlocks(blocks)
      if (ids.length > 0) {
        queueLanding({
          ids, blocks: voiceLanding ? blocks : [], raw: record.editedRawTranscript ?? record.rawTranscript, languages: record.detectedLanguages,
        })
      }
      return ids
    },
    onInsertRaw: raw => {
      const ids = insertVoiceBlocks(rawParagraphs(raw))
      if (ids.length > 0) {
        queueLanding({ ids, blocks: [], raw: "", languages: [] })
      }
      return ids
    },
    hasBlock: id => {
      try { return Boolean(editor.getBlock(id)) } catch { return false }
    },
    onReplaceBlocks: (ids, next, context) => {
      if (!editable || !editor.isEditable) return null
      const change = createVoiceReplaceBlocksTransaction(editor.prosemirrorView.state, ids, next, undefined, { expected: context?.expected })
      const applied = dispatchVoice(change)
      return applied && applied.length > 0 ? { blockIds: applied, keptBlockIds: change?.keptBlockIds ?? [] } : null
    },
    onRecordsChange: next => {
      const previous = recordsRef.current
      recordsRef.current = next
      for (const record of next) {
        if (previous.find(entry => entry.id === record.id) !== record) callbacks.current.onVoiceRecordSave?.(record, next)
      }
      if (editable) callbacks.current.onChange?.(snapshot())
      if (!next.length) setNoteView("formatted")
    },
    onAnnounce: announceVoice,
  }), [recordsRef, voiceOn, serverUrl, voice, voiceLanding, editable, editor])
  const [runtime, setRuntime] = useState<{ owner: typeof recordsRef; controller: UseVoiceNoteController }>()
  const [activated, setActivated] = useState<typeof recordsRef>()
  const publish = useCallback((controller: UseVoiceNoteController) => {
    setRuntime({ owner: recordsRef, controller })
  }, [recordsRef])
  const voiceNote = runtime?.owner === recordsRef ? runtime.controller : undefined
  const records = voiceNote?.records ?? recordsRef.current
  const voiceQueue = useMemo(() => new Set<(handle: NoteEditorVoiceHandle | null) => void>(), [recordsRef])
  useLayoutEffect(() => () => {
    for (const call of voiceQueue) call(null)
    voiceQueue.clear()
  }, [voiceQueue])
  useEffect(() => {
    if (voiceNote?.isOpen) void loadTransition(transitionStyle)
  }, [voiceNote?.isOpen, transitionStyle])

  // Discard keeps an Undo for at least 6 s.
  const discardable = useRef(voiceNote?.canUndoDiscard)
  useEffect(() => {
    if (voiceNote?.canUndoDiscard && !discardable.current) setToast({ key: Date.now(), kind: "discard", open: true })
    if (!voiceNote?.canUndoDiscard) closeVoiceToast("discard")
    discardable.current = voiceNote?.canUndoDiscard
  }, [voiceNote?.canUndoDiscard])

  // Voice panel collapse motion: grid-template-rows 0fr->1fr on open, 1fr->0fr over --one-dur-exit
  // while keeping VoiceMode mounted & inert on the exact frame `isOpen` becomes false (no flash unmount).
  const [voiceAnimState, setVoiceAnimState] = useState<"open" | "closed">("closed")
  const [voiceClosing, setVoiceClosing] = useState(false)
  const voiceOpenRef = useRef(voiceNote?.isOpen)
  const voiceRendered = Boolean(voiceOn && (voiceNote?.isOpen || voiceClosing || voiceOpenRef.current))
  useLayoutEffect(() => {
    clearTimeout(voiceCollapseTimer.current)
    voiceCollapseTimer.current = undefined
    if (!voiceOn) {
      voiceOpenRef.current = false
      setVoiceClosing(false)
      setVoiceAnimState("closed")
      return
    }
    if (voiceNote?.isOpen) {
      const wasOpen = voiceOpenRef.current
      voiceOpenRef.current = true
      setVoiceClosing(false)
      if (prefersReducedMotion()) {
        setVoiceAnimState("open")
        return
      }
      if (!wasOpen) {
        setVoiceAnimState("closed")
        // Force initial 0fr track commitment before transitioning to 1fr on the next frame.
        void voiceCollapseRef.current?.offsetHeight
        const frame = requestAnimationFrame(() => setVoiceAnimState("open"))
        return () => cancelAnimationFrame(frame)
      }
      setVoiceAnimState("open")
      return
    }
    if (!voiceOpenRef.current) return
    voiceOpenRef.current = false
    setVoiceAnimState("closed")
    if (prefersReducedMotion()) {
      setVoiceClosing(false)
      return
    }
    setVoiceClosing(true)
    voiceCollapseTimer.current = setTimeout(() => {
      voiceCollapseTimer.current = undefined
      setVoiceClosing(false)
    }, MOTION.exit + 32)
  }, [voiceOn, voiceNote?.isOpen])

  // Show the format Undo chip when the transition settles, never prematurely, and only if doc still matches.
  const revealFormatChip = useCallback((anchor: { scope: "note" | "block" | "selection"; blockIds: readonly string[] }) => {
    const view = getEditorView(editor)
    if (!view || !isFormatUndoEligible(postFormatDocRef.current, view.state.doc)) return
    setFormatChip({ key: Date.now(), scope: anchor.scope, blockIds: anchor.blockIds, closing: false })
    const message = anchor.scope === "note"
      ? "Note formatted. Use Undo to restore the previous layout."
      : anchor.scope === "selection"
        ? "Selection formatted. Use Undo to restore the previous text."
        : "Block formatted. Use Undo to restore the previous text."
    announceVoice(message)
  }, [editor]) // eslint-disable-line react-hooks/exhaustive-deps

  // Unmount closing format chip once its exit animation finishes.
  useEffect(() => {
    clearTimeout(formatChipExitTimer.current)
    formatChipExitTimer.current = undefined
    if (!formatChip?.closing) return
    const key = formatChip.key
    const wait = prefersReducedMotion() ? MOTION.out + 20 : MOTION.exit + 30
    formatChipExitTimer.current = setTimeout(() => {
      formatChipExitTimer.current = undefined
      setFormatChip(current => (current?.key === key && current.closing ? null : current))
    }, wait)
  }, [formatChip])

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
    // A long insert can put its first blocks outside the window. Then the blocks land without a transition.
    const find = (id: string) => blockOuterOf(editorEl, id)
      ?? editorEl.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]:not([data-one-far])`)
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
    if (!body || performance.now() - run.startedAt >= FIRST_FRAME_LIMIT_MS) {
      run.premounted?.teardown()
      if (run.undoAnchor) revealFormatChip(run.undoAnchor)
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
    const activeRun = formatRun.current
    watchRun(activeRun)
    if (run.undoAnchor) {
      const anchor = run.undoAnchor
      pendingUndoAnchorRef.current = anchor
      if (!activeRun) {
        if (pendingUndoAnchorRef.current === anchor) {
          pendingUndoAnchorRef.current = null
          revealFormatChip(anchor)
        }
      } else {
        void activeRun.handle.finished.then(outcome => {
          if (pendingUndoAnchorRef.current !== anchor) return
          pendingUndoAnchorRef.current = null
          if (outcome === "completed") revealFormatChip(anchor)
        }, () => {})
      }
    }
  }, [formatRunTick]) // eslint-disable-line react-hooks/exhaustive-deps

  // Any press or key in the editor settles an active landing or format run synchronously.
  // Escape settles/cancels from anywhere in the document (e.g. when focus sits on a host button).
  // Mod+Shift+F formats a selection or collapsed-caret suggestion; Mod+Shift+Enter formats the note.
  useEffect(() => {
    const root = editorRootRef.current ?? bodyRef.current?.closest<HTMLElement>(".one-editor")
    if (!root) return
    const doc = root.ownerDocument
    const apple = isApplePlatform()
    const onPointerDown = (event: Event) => {
      const target = event.target as HTMLElement | null
      if (target?.closest(".one-toast-stack, .one-undo-chip")) return
      settleActiveRuns()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      settleActiveRuns()
      const mod = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (!mod || !event.shiftKey || event.altKey || event.repeat) return
      const key = event.key.toLowerCase()
      if (key === "f" || event.code === "KeyF") {
        const view = getEditorView(editor)
        if (!view || !(event.target instanceof Node) || !view.dom.contains(event.target)) return
        if (!selectionShortcutRef.current()) return
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (event.key === "Enter" || event.code === "Enter") {
        if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return
        if (!noteShortcutRef.current()) return
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      let cancelledRequest = false
      if (scopedPending.current) {
        scopedPending.current.abort()
        scopedPending.current = null
        pending.current = null
        setScopedBusy(null)
        cancelledRequest = true
      } else if (pending.current) {
        pending.current.abort()
        pending.current = null
        dialogContextRef.current = null
        setPhase(current => (current.kind === "requesting" ? { kind: "idle" } : current))
        cancelledRequest = true
      }
      if (cancelledRequest) {
        clearAnticipation()
        clearReleasedHandoff()
        announce("Formatting cancelled.")
        event.preventDefault()
      }
      if (!formatRun.current && !landingRun.current && !anticipationRef.current
        && !pendingReplay.current && !pendingFormatRun.current) return
      clearAnticipation()
      clearReleasedHandoff()
      settleActiveRuns()
    }
    root.addEventListener("compositionstart", settleActiveRuns, true)
    root.addEventListener("beforeinput", settleActiveRuns, true)
    root.addEventListener("pointerdown", onPointerDown, true)
    root.addEventListener("keydown", onKeyDown, true)
    doc.addEventListener("keydown", onDocumentKeyDown, true)
    return () => {
      root.removeEventListener("compositionstart", settleActiveRuns, true)
      root.removeEventListener("beforeinput", settleActiveRuns, true)
      root.removeEventListener("pointerdown", onPointerDown, true)
      root.removeEventListener("keydown", onKeyDown, true)
      doc.removeEventListener("keydown", onDocumentKeyDown, true)
    }
  }, [editorRootRef]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- Clips and the imperative voice handle ---
  const transcribeClip = async (audio: Blob, name = "the audio clip") => {
    if (!voiceOn || !voiceNote) return false
    clipRequest.current?.abort()
    const request = new AbortController()
    clipRequest.current = request
    setNoteView("formatted")
    setClipNotice(null)
    voiceNote.open()
    setPendingClip(name)
    announceVoice(`Transcribing ${name}.`)
    let local: typeof import("./local-voice-provider.ts") | undefined
    try {
      local = await import("./local-voice-provider.ts")
      if (request.signal.aborted) return false
      const result = await local.transcribeAudioBlob(audio, {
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
      const message = local && error instanceof local.LocalVoiceServerError && error.loading
        ? "The local speech model is still loading. Try again in a few seconds."
        : local && error instanceof local.LocalVoiceServerError && error.code === "transcription-failed"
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

  const voiceHandle: NoteEditorVoiceHandle | undefined = voiceNote ? {
    open: () => {
      if (!voiceOn) return
      setNoteView("formatted")
      voiceNote.open()
    },
    startRecording: () => {
      if (!voiceOn) return
      setNoteView("formatted")
      setClipNotice(null)
      voiceNote.startRecording()
    },
    loadSample: (text, options) => {
      if (!voiceOn) return
      setNoteView("formatted")
      setClipNotice(null)
      voiceNote.loadSampleTranscript(text, options)
    },
    transcribeClip,
    showView: view => setNoteView(view === "raw" && voiceNote.records.length ? "raw" : "formatted"),
  } : undefined
  // Cold clicks and imperative host calls share the same queue. A note switch
  // cancels pending work (including promises for clips) before the next paint.
  const activate = (call: (handle: NoteEditorVoiceHandle | null) => void) => {
    if (!voiceOn) return call(null)
    if (voiceHandle) return call(voiceHandle)
    voiceQueue.add(call)
    preloadVoice()
    setActivated(recordsRef)
  }
  useLayoutEffect(() => {
    if (!voiceHandle) return
    for (const call of voiceQueue) call(voiceOn ? voiceHandle : null)
    voiceQueue.clear()
  })
  useImperativeHandle(voiceHandleRef, () => ({
    open: () => activate(handle => handle?.open()),
    startRecording: () => activate(handle => handle?.startRecording()),
    loadSample: (text, options) => activate(handle => handle?.loadSample(text, options)),
    transcribeClip: (audio, name) => new Promise<boolean>(resolve => {
      activate(handle => resolve(handle?.transcribeClip(audio, name) ?? false))
    }),
    showView: view => setNoteView(view === "raw" && records.length ? "raw" : "formatted"),
  }))

  // --- Format with AI, floating block pills and the selection toolbar: content-only anticipation, ---
  // --- direct commit with one Undo step, Replay ---

  /**
   * Press anticipation on a format control (toolbar button, block pill, selection button):
   * Siri Wave adds a soft iridescent breath; Ink gathers subtle weight near the pressed control.
   */
  const beginAnticipation = (trigger: HTMLElement, event: ReactPointerEvent<HTMLElement>, blockIds?: readonly string[]) => {
    const isInk = transitionStyle === "ink"
    if ((!isSiriWaveStyle(transitionStyle) && !isInk) || phase.kind !== "idle" || pending.current || !editable || !editor.isEditable) return
    if (event.button !== 0) return
    const body = bodyRef.current
    const live = body?.querySelector<HTMLElement>(".one-note-live") ?? undefined
    const origin = originFromElement(trigger)
    if (!body || !origin) return
    clearAnticipation()
    clearReleasedHandoff()
    settleActiveRuns()
    const anticipation = isInk
      ? ink?.startInkAnticipation({
        stageEl: body,
        targetEl: live,
        blockIds: blockIds?.length ? blockIds : undefined,
        origin,
        pointerEvent: event.nativeEvent,
        theme,
      })
      : siriWave?.startSiriWaveAnticipation({
        stageEl: body,
        targetEl: live,
        blockIds: blockIds?.length ? blockIds : undefined,
        origin,
        pointerEvent: event.nativeEvent,
        theme,
      })
    if (!anticipation) return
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
    // Do not let the pointer move focus out of the live editable surface.
    if (event.button === 0) event.preventDefault()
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
    const startedAt = performance.now()
    const body = bodyRef.current
    clearPendingShield()
    landingRun.current?.handle.cancel()
    landingRun.current = null
    formatRun.current?.handle.cancel()
    formatRun.current = null
    postFormatDocRef.current = null
    pendingUndoAnchorRef.current = null
    setFormatChip(null)

    // Clone the raw note and mask `.one-note-live` BEFORE committing so ProseMirror's synchronous
    // DOM update never flashes formatted blocks ahead of the transition stage (nor triggers
    // BlockNote's 200ms font-size/margin CSS transitions).
    // A windowed note has no elements for its far blocks, so it commits without a transition.
    const windowed = isWindowed(view.state)
    const rawContainerTemplate = windowed ? null : cloneEditorContainer(body, theme)
    const premounted = body && rawContainerTemplate
      ? premountWholeFormatShield(body, rawContainerTemplate, style, theme)
      : undefined

    try {
      // Single-step atomic Undo boundary: ⌘Z / Ctrl+Z or 1-click Undo restores the entire pre-format note.
      const docBefore = view.state.doc
      const collab = collabHistoryRef.current
      if (collab?.isolateBefore) view.dispatch(collab.isolateBefore(transaction))
      else view.dispatch(transaction)
      if (view.state.doc === docBefore) {
        premounted?.teardown()
        return false
      }
      finalizeCollabHistoryBoundary(view, collab)
      // Justify the block holding the caret now too, so the destination pose is final.
      refreshJustify(view)
    } catch (error) {
      premounted?.teardown()
      throw error
    }

    lastDocument.current = view.state.doc
    postFormatDocRef.current = view.state.doc
    // The format itself can add enough blocks to start the window.
    if (windowed || isWindowed(view.state)) {
      premounted?.teardown()
      lastFormatSnapshotRef.current = null
      reportCanReplay(false)
      revealFormatChip({ scope: "note", blockIds: [] })
      return true
    }
    const formattedBlocks = extractFormatTransitionBlocks(view.state.doc)
    const detectedLanguages = detectVoiceLanguages(rawTranscript).detectedLanguages
    const nextSnapshot: FormatTransitionSnapshot = { rawContainerTemplate, rawTranscript, formattedBlocks, detectedLanguages }
    lastFormatSnapshotRef.current = nextSnapshot
    reportCanReplay(true)
    pendingFormatRun.current = {
      startedAt,
      style,
      origin: origin ?? handoff?.origin ?? originFromElement(formatButton.current),
      pressure: pressure ?? handoff?.pressure,
      handoff,
      snapshot: nextSnapshot,
      premounted,
      undoAnchor: { scope: "note", blockIds: [] },
    }
    setFormatRunTick(tick => tick + 1)
    return true
  }

  /** Commits a pill or selection format in one Undo step and plays the transition over those blocks only. */
  const commitScopedFormat = (
    view: EditorView,
    scope: "block" | "selection",
    result: ScopedNoteFormatResult,
    sources: readonly NoteFormatSource[],
    style: FormatTransitionStyle,
    origin?: FormatTransitionOrigin,
    handoff?: NoteEditorFormatHandoff,
  ) => {
    const startedAt = performance.now()
    const body = bodyRef.current
    clearPendingShield()
    landingRun.current?.handle.cancel()
    landingRun.current = null
    formatRun.current?.handle.cancel()
    formatRun.current = null
    postFormatDocRef.current = null
    pendingUndoAnchorRef.current = null
    setFormatChip(null)

    // Clone the raw blocks and mask the targeted live blocks BEFORE committing so the live DOM
    // never flashes formatted blocks before React runs the transition layout effect.
    const raw = body ? captureBlocks(body, result.sourceBlockIds, theme) : []
    const hideIds = Array.from(new Set([...result.sourceBlockIds, ...result.resultBlockIds]))
    const premounted = body && raw.length
      ? premountScopedFormatShield(body, raw, hideIds, style)
      : undefined

    try {
      const docBefore = view.state.doc
      const collab = collabHistoryRef.current
      if (collab?.isolateBefore) view.dispatch(collab.isolateBefore(result.transaction))
      else view.dispatch(result.transaction)
      if (view.state.doc === docBefore) {
        premounted?.teardown()
        return false
      }
      finalizeCollabHistoryBoundary(view, collab)
      refreshJustify(view)
    } catch (error) {
      premounted?.teardown()
      throw error
    }

    lastDocument.current = view.state.doc
    postFormatDocRef.current = view.state.doc
    const resultIds = new Set(result.resultBlockIds)
    const formattedBlocks = extractFormatTransitionBlocks(view.state.doc, resultIds)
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
      startedAt,
      style,
      origin: origin ?? handoff?.origin,
      pressure: handoff?.pressure,
      handoff,
      snapshot: nextSnapshot,
      premounted,
      undoAnchor: { scope, blockIds: [...result.resultBlockIds] },
    }
    setFormatRunTick(tick => tick + 1)
    return true
  }

  const request = async (options?: {
    origin?: FormatTransitionOrigin
    pressure?: number
    handoff?: NoteEditorFormatHandoff
    style?: FormatTransitionStyleInput
  }): Promise<boolean> => {
    if (!editable || !editor.isEditable || !requestFormat || pending.current || phase.kind !== "idle") return false
    if (getEditorView(editor)?.composing) { announce(FINISH_WORD); return false }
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
      const [result] = await Promise.all([requestFormat(sources, controller.signal, { scope: "note" }), loadTransition(effectiveStyle)])
      await compositionSettled(editor.prosemirrorView, controller.signal)
      if (controller.signal.aborted || pending.current !== controller) return false
      if (!editor.isEditable) {
        setPhase({ kind: "idle" })
        return false
      }
      const plan = readNoteFormatPlan(result, sources)
      const candidate = createApprovedNoteFormat(editor.prosemirrorState, original, plan)
      if (!candidate) {
        announce("The note is already formatted.")
        setPhase({ kind: "idle" })
        return false
      }
      if (formatReviewMode === "dialog") {
        dialogContextRef.current = { rawTranscript, origin, handoff, style: effectiveStyle }
        setPhase({ kind: "review", original, plan, preview: docToBlocks(candidate.transaction.doc) })
        announce("Format ready for review.")
        return true
      }

      const committed = commitFormatWithTransition(candidate.transaction, rawTranscript, effectiveStyle, origin, pressure, handoff)
      setPhase({ kind: "idle" })
      if (!committed) return false
      callbacks.current.onFormatOutcomes?.(candidate.outcomes)
      if (candidate.left.length) announce(leftBlocksMessage(candidate.left))
      else setNotice(null)
      return true
    } catch (error) {
      if (controller.signal.aborted || pending.current !== controller) return false
      reportSkippedFormat(error)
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
    if (view.composing) { announce(FINISH_WORD); return false }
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
      const eligibility = detectExecutableSelectionFormat(view.state)
      if (!eligibility.eligible || !eligibility.opportunity) {
        announce(eligibility.reason === "Selection is already formatted"
          ? "Selection is already formatted."
          : "Select text to format.")
        return false
      }
      const opportunity = eligibility.opportunity
      range = { from: opportunity.from, to: opportunity.to }
      const selection = noteSelectionFormatSources(snapshotDoc, opportunity.from, opportunity.to)
      sources = selection.sources
      if (sources.length && sources.every(source => source.kind !== "paragraph")) {
        announce("Selection is already formatted.")
        return false
      }
      const partialIds = selection.partialBlocks ? Object.keys(selection.partialBlocks) : undefined
      context = selection.isPartialBlock
        ? { scope: "selection", partial: true }
        : {
            scope: "selection",
            ...(partialIds?.length ? { partialBlockIds: partialIds } : {}),
            ...precedingHeadingContext(snapshotDoc, sources[0]?.id),
          }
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
      const [result] = await Promise.all([requestFormat(checked, controller.signal, context), loadTransition(style)])
      await compositionSettled(view, controller.signal)
      if (controller.signal.aborted || pending.current !== controller || !editor.isEditable) return false
      // Blocks that changed since the request are left as they are.
      const current = getEditorView(editor)
      if (!current) return false
      const scoped = createApprovedNoteFormat(current.state, snapshotDoc, result,
        target.kind === "block" ? { blockIds: target.opportunity.blockIds } : { range: range! })
      if (!scoped) {
        announce(target.kind === "selection" ? "Selection is already formatted." : "This block is already formatted.")
        return false
      }
      const committed = commitScopedFormat(current, target.kind, scoped, checked, style, origin, handoff)
      if (!committed) return false
      callbacks.current.onFormatOutcomes?.(scoped.outcomes)
      if (scoped.left.length) announce(leftBlocksMessage(scoped.left))
      else setNotice(null)
      focusNote()
      return true
    } catch (error) {
      if (controller.signal.aborted || pending.current !== controller) return false
      reportSkippedFormat(error)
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

  // Mod+Shift+F formats a selection or the collapsed-caret block's suggestion.
  selectionShortcutRef.current = () => {
    if (!selectionFormatOn || !editor.isEditable || pending.current || phase.kind !== "idle") return false
    const view = getEditorView(editor)
    if (!view) return false
    if (view.composing) { announce(FINISH_WORD); return false }
    if (!view.state.selection.empty) {
      if (!detectExecutableSelectionFormat(view.state).eligible) return false
      void requestScoped({ kind: "selection", trigger: null, origin: selectionOrigin(view) })
      return true
    }
    const blockId = caretBlockIdOf(view.state)
    if (!blockId) return false
    const opportunity = detectFormatOpportunities(view.state.doc).find(
      entry => entry.blockId === blockId || entry.blockIds.includes(blockId),
    )
    if (!opportunity) return false
    const pillEl = bodyRef.current?.querySelector<HTMLElement>(`.one-block-format-pill[data-block-id="${CSS.escape(opportunity.blockId)}"]`) ?? null
    void requestScoped({ kind: "block", opportunity, trigger: pillEl })
    return true
  }
  noteShortcutRef.current = () => {
    if (!selectionFormatOn || !editor.isEditable || pending.current || phase.kind !== "idle" || scopedBusy !== null || showRaw) return false
    // The input method still needs this key press, so it stays unhandled.
    if (getEditorView(editor)?.composing) { announce(FINISH_WORD); return false }
    void request()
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
  const onPillPointerDown = (opportunity: FormatOpportunity, event: ReactPointerEvent<HTMLElement>) => {
    beginAnticipation(event.currentTarget, event, opportunity.blockIds)
  }
  const onPillActivate = (opportunity: FormatOpportunity, button: HTMLElement | null) => {
    void requestScoped({ kind: "block", opportunity, trigger: button })
  }

  // Stable actions for every BlockNote-rendered surface (src/note-actions.tsx). Functions read the
  // latest closures through a ref so the context value only changes with busy/editable state.
  const noteActionsRef = useRef({
    formatNote: (_trigger?: HTMLElement | null) => {},
    formatBlock: (_opportunity: FormatOpportunity, _trigger: HTMLElement | null) => {},
    pointerDownBlock: (_opportunity: FormatOpportunity, _event: ReactPointerEvent<HTMLElement>) => {},
    announce: (_message: string) => {},
  })
  noteActionsRef.current = {
    formatNote: () => { if (phase.kind === "idle" && scopedBusy === null) void request() },
    formatBlock: (opportunity, trigger) => onPillActivate(opportunity, trigger),
    pointerDownBlock: (opportunity, event) => onPillPointerDown(opportunity, event),
    announce: message => announceVoice(message),
  }
  const actionsBusy = scopedBusy !== null || phase.kind !== "idle"
  const busyBlockId = scopedBusy?.kind === "block" ? scopedBusy.blockId : null
  const noteActions = useMemo<NoteActions>(() => ({
    editable,
    ai: selectionFormatOn,
    textJustify,
    busy: actionsBusy,
    busyBlockId,
    preloadFormat: () => { void loadTransition(transitionStyle) },
    formatNote: trigger => noteActionsRef.current.formatNote(trigger),
    formatSelection: trigger => selectionActionsRef.current.format(trigger),
    formatBlock: (opportunity, trigger) => noteActionsRef.current.formatBlock(opportunity, trigger),
    pointerDownSelection: event => selectionActionsRef.current.pointerDown(event),
    pointerDownBlock: (opportunity, event) => noteActionsRef.current.pointerDownBlock(opportunity, event),
    announce: message => noteActionsRef.current.announce(message),
  }), [editable, selectionFormatOn, textJustify, actionsBusy, busyBlockId, transitionStyle])

  const dismiss = () => {
    pending.current?.abort()
    pending.current = null
    clearAnticipation()
    clearReleasedHandoff()
    dialogContextRef.current = null
    setPhase({ kind: "idle" })
    // Moving the focus would end a word that an input method composes in the note.
    const focusButton = () => { if (!getEditorView(editor)?.composing) formatButton.current?.focus() }
    focusButton()
    requestAnimationFrame(focusButton)
  }

  const apply = () => {
    if (phase.kind !== "review" || !editable || !editor.isEditable) return
    const view = editor.prosemirrorView
    const ctx = dialogContextRef.current
    dialogContextRef.current = null
    let left: ApprovedNoteFormat["left"] = []
    try {
      const candidate = createApprovedNoteFormat(view.state, phase.original, phase.plan)
      if (candidate) {
        const committed = commitFormatWithTransition(
          candidate.transaction,
          ctx?.rawTranscript ?? noteFormatSources(phase.original).map(s => s.text).join("\n"),
          ctx?.style ?? transitionStyle,
          ctx?.origin,
          ctx?.handoff?.pressure,
          ctx?.handoff,
        )
        if (committed) {
          left = candidate.left
          callbacks.current.onFormatOutcomes?.(candidate.outcomes)
        }
      }
    } catch (error) {
      reportSkippedFormat(error)
      announce("The note changed. Request a new format.")
      dismiss()
      return
    }
    setPhase({ kind: "idle" })
    if (left.length) announce(leftBlocksMessage(left))
    else setNotice(null)
    focusNote()
  }

  const undoFormat = (): boolean => {
    if (!editable || !editor.isEditable) return false
    const view = getEditorView(editor)
    if (!view || !isFormatUndoEligible(postFormatDocRef.current, view.state.doc)) return false
    settleActiveRuns()
    const collab = collabHistoryRef.current
    const undone = collab?.undo ? collab.undo(view.state, view.dispatch) : undo(view.state, view.dispatch)
    if (!undone) return false
    postFormatDocRef.current = null
    closeFormatChip()
    focusNote()
    announceVoice("Format undone.")
    return true
  }

  const replayLastTransition = (options?: {
    style?: FormatTransitionStyleInput
    origin?: FormatTransitionOrigin
    pressure?: number
    handoff?: NoteEditorFormatHandoff
  }, startedAt = performance.now()): boolean => {
    const snap = lastFormatSnapshotRef.current
    const doc = editor.prosemirrorState.doc
    if (!snap || !canReplay(snap, editor.prosemirrorState)) return false
    const style = normalizeFormatTransitionStyle(options?.style ?? transitionStyle)
    if (pendingReplay.current?.style === style) return true
    setNoteView("formatted")
    settleActiveRuns()
    if (!transitionReady(style)) {
      const replay = { style }
      pendingReplay.current = replay
      void loadTransition(style).then(() => {
        if (pendingReplay.current !== replay) return
        pendingReplay.current = null
        if (performance.now() - startedAt < FIRST_FRAME_LIMIT_MS && transitionReady(style)
          && lastFormatSnapshotRef.current === snap && getEditorView(editor)?.state.doc === doc) {
          replayLastTransition(options, startedAt)
        }
      })
      return true
    }
    const resultIds = snap.scope ? new Set(snap.scope.resultBlockIds) : undefined
    const formattedBlocks = extractFormatTransitionBlocks(doc, resultIds)
    const nextSnapshot: FormatTransitionSnapshot = {
      ...snap,
      formattedBlocks: formattedBlocks.length ? formattedBlocks : snap.formattedBlocks,
    }
    // Replay never reuses a raster from an earlier press: Siri Wave moves the live content only.
    const replayHandoff: NoteEditorFormatHandoff | undefined = options?.handoff
      ? { ...options.handoff, preCapturedRawCanvas: null }
      : undefined
    pendingFormatRun.current = {
      startedAt,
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
      return canReplay(lastFormatSnapshotRef.current, editor.prosemirrorState)
    },
  }))

  const insert = (text: string) => {
    if (!editable || !editor.isEditable) return
    const view = editor.prosemirrorView
    const transaction = createNoteTranscriptTransaction(view.state, text)
    if (!transaction) return
    dispatchWithCollabIsolation(view, transaction, collabHistoryRef.current)
    editor.focus()
  }

  // --- Voice toolbar and the raw transcript view ---
  const voicePanelId = `${uid}-voice`
  const viewId = `${uid}-view`
  const hasDraft = Boolean(voiceNote?.rawOriginal.trim())
  const toggleVoice = () => {
    if (!voiceNote) return activate(handle => handle?.startRecording())
    setClipNotice(null)
    if (!voiceNote?.isOpen) {
      setNoteView("formatted")
      if (hasDraft) voiceNote.open()
      else voiceNote.startRecording()
      return
    }
    if (voiceNote.phase === "recording" || voiceNote.phase === "connecting") { voiceNote.stopRecording(); return }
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
    if (voiceNote?.toggleRecordMode(record.id) === "unavailable") return
    setNoteView("formatted")
    focusNote()
  }
  const reopenRecord = (record: VoiceNoteRecord) => {
    setNoteView("formatted")
    voiceNote?.reopenRecord(record.id)
    voiceNote?.setReviewTab("split")
    requestAnimationFrame(() => document.getElementById(voicePanelId)?.scrollIntoView({ block: "nearest" }))
  }
  const deleteRecord = (record: VoiceNoteRecord) => {
    voiceNote?.deleteRecord(record.id)
    setToast({ key: Date.now(), kind: "delete", id: record.id, open: true })
  }
  const showRaw = noteView === "raw" && records.length > 0
  const toolbar = (editable && (requestFormat || dictation || voiceOn)) || records.length > 0
  const formatBusy = phase.kind !== "idle" || scopedBusy !== null
  const pillsHidden = !selectionFormatOn || showRaw || phase.kind !== "idle" || runActive || scopedBusy?.kind === "selection"
  const voiceButtonLabel = voiceNote?.isOpen
    ? voiceNote.phase === "connecting"
      ? "Connecting…"
      : voiceNote.phase === "recording"
        ? "Stop recording"
        : hasDraft ? "Hide voice draft" : "Hide voice"
    : hasDraft ? "Resume voice draft" : "Record voice"
  const voiceButtonShortLabel = voiceNote?.isOpen
    ? voiceNote.phase === "connecting"
      ? "Connecting…"
      : voiceNote.phase === "recording"
        ? "Stop"
        : hasDraft ? "Hide draft" : "Hide voice"
    : hasDraft ? "Resume" : "Record"
  const formatTooltip = `${AI_LABELS.noteTooltip} · ${formatShortcut(NOTE_SHORTCUTS.formatNote)}`
  const [chipPlacement, setChipPlacement] = useState<{
    mode: "note" | "block" | "toast"
    left?: number
    top?: number
  }>({ mode: "toast" })
  const [toastDock, setToastDock] = useState<{ edge: "top" | "bottom"; offsetPx: number }>({
    edge: "bottom",
    offsetPx: 16,
  })

  useLayoutEffect(() => {
    const hasBottomStack = Boolean((formatChip && chipPlacement.mode === "toast") || toast?.open || notice?.message)
    if (!hasBottomStack || showRaw) return
    const updateToastDock = () => {
      const win = typeof window === "undefined" ? null : window
      if (!win) return
      const vv = win.visualViewport
      const vvTop = vv?.offsetTop ?? 0
      const vvHeight = vv?.height ?? win.innerHeight
      const vvBottom = vvTop + vvHeight
      const kbHeight = Math.max(0, win.innerHeight - vvHeight)
      const narrow = win.innerWidth < PILL_DESKTOP_MIN_WIDTH
      const topSafe = Math.round(vvTop + 8)

      let overlapsBottom = kbHeight > 100
      if (!overlapsBottom && narrow) {
        const body = bodyRef.current
        const live = body?.querySelector<HTMLElement>(".one-note-live")
        const blockId = formatChip?.blockIds[0]
        const targetBlockEl = blockId ? blockOuterOf(live, blockId) : null
        const view = getEditorView(editor)
        let activeTop = Infinity
        let activeBottom = -Infinity
        if (targetBlockEl) {
          const r = targetBlockEl.getBoundingClientRect()
          activeTop = r.top
          activeBottom = r.bottom
        } else if (view) {
          try {
            const c = view.coordsAtPos(view.state.selection.from)
            activeTop = c.top
            activeBottom = c.bottom
          } catch {
            // Ignore detached selection.
          }
        }
        const bodyRect = body?.getBoundingClientRect()
        const bottomBandTop = vvBottom - 76
        const bottomHitsActive = activeBottom >= bottomBandTop && activeTop <= vvBottom
        const bodyReachesBottom = Boolean(bodyRect && bodyRect.bottom >= bottomBandTop)
        if (bottomHitsActive || bodyReachesBottom) {
          overlapsBottom = true
        }
      }

      if (overlapsBottom) {
        setToastDock({ edge: "top", offsetPx: topSafe })
      } else {
        setToastDock({ edge: "bottom", offsetPx: Math.max(16, Math.round(win.innerHeight - vvBottom + 16)) })
      }
    }
    updateToastDock()
    const win = typeof window === "undefined" ? null : window
    const vv = win?.visualViewport
    win?.addEventListener("resize", updateToastDock)
    win?.addEventListener("scroll", updateToastDock, true)
    vv?.addEventListener("resize", updateToastDock)
    vv?.addEventListener("scroll", updateToastDock)
    return () => {
      win?.removeEventListener("resize", updateToastDock)
      win?.removeEventListener("scroll", updateToastDock, true)
      vv?.removeEventListener("resize", updateToastDock)
      vv?.removeEventListener("scroll", updateToastDock)
    }
  }, [chipPlacement.mode, editor, editorRootRef, formatChip, notice?.message, showRaw, toast?.open])

  useLayoutEffect(() => {
    if (!formatChip || showRaw) {
      setChipPlacement({ mode: "toast" })
      return
    }
    const resolve = () => {
      const win = typeof window === "undefined" ? null : window
      const vw = win?.innerWidth ?? 0
      if (formatChip.scope === "note") {
        if (voiceNote?.isOpen || voiceClosing) {
          setChipPlacement({ mode: "toast" })
          return
        }
        if (vw < PILL_DESKTOP_MIN_WIDTH) {
          if (formatButton.current) {
            setChipPlacement({ mode: "note" })
            return
          }
          setChipPlacement({ mode: "toast" })
          return
        }
        const actionsRect = formatButton.current?.closest(".one-actions")?.getBoundingClientRect()
        const toolbarEnd = formatButton.current?.closest(".one-toolbar")?.querySelector<HTMLElement>(".one-toolbar-end")?.getBoundingClientRect()
        const maxRight = toolbarEnd ? toolbarEnd.left - 8 : vw - PILL_EDGE_MARGIN
        if (actionsRect && actionsRect.right + 8 + 230 <= maxRight) {
          setChipPlacement({ mode: "note" })
          return
        }
        setChipPlacement({ mode: "toast" })
        return
      }
      if (vw < PILL_DESKTOP_MIN_WIDTH) {
        setChipPlacement({ mode: "toast" })
        return
      }
      const body = bodyRef.current
      const live = body?.querySelector<HTMLElement>(".one-note-live")
      const blockId = formatChip.blockIds[0]
      const outer = blockId ? blockOuterOf(live, blockId) : null
      const content = outer?.querySelector<HTMLElement>(".bn-block-content")
      if (body && content) {
        const bodyBox = body.getBoundingClientRect()
        const contentBox = content.getBoundingClientRect()
        const inline = content.querySelector<HTMLElement>(".bn-inline-content")
        const firstLine = (inline ? lineBoxesOf(inline)[0] : undefined) ?? toBox(contentBox)
        const rtl = win?.getComputedStyle(body).direction === "rtl"
        const bounds = horizontalBounds(body)
        const estimatedWidth = 250
        const gutterLeft = rtl ? contentBox.left - PILL_GUTTER_GAP - estimatedWidth : contentBox.right + PILL_GUTTER_GAP
        const fitsGutter = rtl ? gutterLeft >= bounds.left + PILL_EDGE_MARGIN : gutterLeft + estimatedWidth <= bounds.right - PILL_EDGE_MARGIN
        if (fitsGutter) {
          const center = (firstLine.top + firstLine.bottom) / 2
          setChipPlacement({
            mode: "block",
            left: Math.round(gutterLeft - bodyBox.left),
            top: Math.max(4, Math.round(center - bodyBox.top - 14)),
          })
          return
        }
      }
      setChipPlacement({ mode: "toast" })
    }
    resolve()
    const win = typeof window === "undefined" ? null : window
    win?.addEventListener("resize", resolve)
    return () => { win?.removeEventListener("resize", resolve) }
  }, [formatChip, showRaw, voiceNote?.isOpen, voiceClosing])

  const renderFormatChip = (mode: "note" | "block" | "toast") => {
    if (runActive || !formatChip || chipPlacement.mode !== mode) return null
    return <FormatUndoChip
      key={formatChip.key}
      closing={formatChip.closing}
      anchor={mode}
      style={mode === "block" ? { left: chipPlacement.left, top: chipPlacement.top } : undefined}
      onUndo={() => { void undoFormat() }}
      onRequestClose={closeFormatChip}
      onUnmount={() => setFormatChip(current => (current?.key === formatChip.key ? null : current))}
    />
  }

  return <>
    {(activated === recordsRef || records.length > 0) && <VoiceRuntimeHost key={noteId} options={runtimeOptions} publish={publish} voice={voice}
      voiceCapture={voiceCapture} dictation={dictation} formatVoice={formatVoice} />}
    {toolbar && <div className="one-toolbar">
      {editable && voiceOn && <Button type="button" ref={voiceButton} variant="ghost"
        className="one-voice-btn" onPointerEnter={preloadVoice} onFocus={preloadVoice}
        aria-label={voiceButtonLabel}
        aria-expanded={voiceNote?.isOpen ?? false} aria-controls={voiceRendered ? voicePanelId : undefined}
        data-voice-draft={!voiceNote?.isOpen && hasDraft ? "" : undefined}
        data-voice-recording={voiceNote?.isOpen && voiceNote.phase === "recording" ? "" : undefined}
        data-voice-connecting={voiceNote?.isOpen && voiceNote.phase === "connecting" ? "" : undefined}
        onClick={toggleVoice}>
        <MicrophoneIcon size={16} />
        <span className="one-toolbar-label one-toolbar-label-full" aria-hidden="true">{voiceButtonLabel}</span>
        <span className="one-toolbar-label one-toolbar-label-short" aria-hidden="true">{voiceButtonShortLabel}</span>
      </Button>}
      {editable && !voiceOn && dictation && <VoiceDraft capture={dictation} onInsert={insert} announce={message => announce(message, "dictation")} />}
      {editable && requestFormat && <div className="one-actions" data-format-phase={phase.kind} data-wave-skip="">
        <FormatButtonTooltip label={formatTooltip} style={transitionStyle} button={formatButton}>
            <Button type="button" ref={formatButton} variant="ghost" className="one-format-btn"
              onPointerDown={onFormatPointerDown}
              onClick={() => {
                if (formatBusy) return
                // Keyboard activation (or a toolbar click before the first edit) starts
                // outside the view. ProseMirror focuses synchronously without scrolling.
                const view = getEditorView(editor)
                if (view && !view.hasFocus() && !view.composing) view.focus()
                void request()
              }}
              aria-label={phase.kind === "requesting" ? AI_LABELS.noteBusy : AI_LABELS.note}
              aria-description={formatTooltip}
              aria-keyshortcuts={ariaKeyshortcuts(NOTE_SHORTCUTS.formatNote)}
              aria-disabled={formatBusy ? true : undefined}
              aria-busy={phase.kind === "requesting" ? true : undefined}>
              {phase.kind === "requesting"
                ? <LoaderCircle size={16} className="one-spin" />
                : <SparklesIcon size={16} className="one-ai-sparkle" />}
              <span className="one-swap one-toolbar-label" aria-label={phase.kind === "requesting" ? AI_LABELS.noteBusy : undefined}>
                <span data-active={phase.kind !== "requesting" ? "" : undefined} aria-hidden={phase.kind === "requesting" || undefined}>{AI_LABELS.note}</span>
                <span data-active={phase.kind === "requesting" ? "" : undefined} aria-hidden={phase.kind !== "requesting" || undefined}>Formatting…</span>
              </span>
            </Button>
        </FormatButtonTooltip>
        {phase.kind === "requesting" && <Button type="button" variant="ghost" onClick={() => {
          dismiss()
          announce("Formatting cancelled.")
        }}>Cancel</Button>}
        {renderFormatChip("note")}
      </div>}
      {records.length > 0 && <div className="one-toolbar-end">
        <NoteViewSwitch view={showRaw ? "raw" : "formatted"} count={records.length} onChange={setNoteView} controls={viewId} />
      </div>}
    </div>}
    {voiceNote && voiceRendered && <div ref={voiceCollapseRef} className="one-voice-collapse"
      data-state={voiceAnimState} inert={!voiceNote?.isOpen || undefined}
      onTransitionEnd={event => {
        if (event.target === event.currentTarget && event.propertyName === "grid-template-rows" && !voiceNote?.isOpen) {
          clearTimeout(voiceCollapseTimer.current)
          voiceCollapseTimer.current = undefined
          setVoiceClosing(false)
        }
      }}>
      <div className="one-voice-collapse-inner">
        <VoiceMode id={voicePanelId} controller={voiceNote} returnFocusRef={voiceButton}
          samples={voiceSamples} pendingClip={pendingClip} notice={clipNotice} announce={announceVoice}
          formatTransition={transitionStyle} textJustify={textJustify} theme={theme} />
      </div>
    </div>}
    <div ref={bodyRef} id={showRaw ? undefined : viewId} className="one-body" hidden={showRaw}>
      <div className="one-note-live">
        {/* Floating surfaces are mounted explicitly (seams owned by the refinement packages). */}
        <NoteEditorSurfaceHost noteId={noteId} editor={editor} editable={editable} theme={theme} noteActions={noteActions} reportChange={reportChange}
          onComment={props.onComment} toolbarItems={props.toolbarItems} />
      </div>
      {selectionFormatOn && <FormatPillLayer key={noteId} editor={editor} bodyRef={bodyRef} hidden={pillsHidden}
        busyBlockId={scopedBusy?.kind === "block" ? scopedBusy.blockId : null}
        preloadFormat={noteActions.preloadFormat} onPillPointerDown={onPillPointerDown} onPillActivate={onPillActivate} />}
      {renderFormatChip("block")}
    </div>
    {showRaw && <VoiceTranscriptView id={viewId} records={records} editable={editable && voiceOn} hasBlocks={hasBlocks}
      onCopy={record => { void copyRecord(record) }} onToggleMode={toggleRecord} onReopen={reopenRecord} onDelete={deleteRecord} />}
    {phase.kind === "review" && editable && requestFormat &&
      <FormatReview blocks={phase.preview} theme={theme} textJustify={textJustify}
        isComposing={() => Boolean(getEditorView(editor)?.composing)} onApply={apply} onDismiss={dismiss} />}
    <div
      className="one-toast-stack"
      data-toast-edge={toastDock.edge}
      style={toastDock.edge === "top" ? { top: `${toastDock.offsetPx}px`, bottom: "auto" } : { bottom: `calc(${toastDock.offsetPx}px + env(safe-area-inset-bottom, 0px))` }}
    >
      {renderFormatChip("toast")}
      {toast?.kind === "discard" && <VoiceUndoToast key={toast.key} open={toast.open} message="Voice draft discarded."
        onAction={() => { closeVoiceToast("discard"); voiceNote?.undoDiscard() }}
        onDismiss={() => setToast(current => current?.key === toast.key ? null : current)} />}
      {toast?.kind === "delete" && <VoiceUndoToast key={toast.key} open={toast.open} message="Voice transcript deleted."
        onAction={() => { closeVoiceToast("delete"); voiceNote?.restoreRecord(toast.id) }}
        onDismiss={() => setToast(current => current?.key === toast.key ? null : current)} />}
      <output className="one-status" hidden={runActive && notice?.source === "format"} role="status" aria-live="polite" aria-atomic="true">{notice?.message}</output>
    </div>
    <output className="one-sr-only" role="status" aria-live="polite" aria-atomic="true">{voiceStatus}</output>
    <div className="one-sr-only" role="alert" aria-live="assertive" aria-atomic="true">{voiceAlert}</div>
  </>
}

const NoteEditorSurfaceHost = memo(function NoteEditorSurfaceHost({ noteId, editor, editable, theme, noteActions, reportChange, onComment, toolbarItems }: SelectionToolbarProps & {
  noteId: string
  editor: BlockNoteEditor<any, any, any>
  editable: boolean
  theme: "light" | "dark"
  noteActions: NoteActions
  reportChange: () => void
}) {
  return <NoteActionsContext.Provider value={noteActions}>
    <NoteEditorSurface editor={editor} editable={editable} theme={theme} className="one-note"
      onChange={reportChange} formattingToolbar={false} linkToolbar={false} slashMenu={false} sideMenu={false}
      tableHandles={false}>
      <Fragment key={noteId}>
        <NoteFormattingToolbarController onComment={onComment} toolbarItems={toolbarItems} />
        <NoteLinkToolbarController />
        <NoteSlashMenuController />
        <NoteSideMenuController />
        <NoteTableHandlesController />
        <NoteBlockMenuHost />
      </Fragment>
    </NoteEditorSurface>
  </NoteActionsContext.Provider>
})

const WHOLE_TRANSITION_HIDE_CSS =
  ".one-body[data-format-transition] > .one-note-live{visibility:hidden;opacity:0}"
  // A hidden element loses the focus, and the next keys with it. The parent keeps `opacity:0`, so nothing shows.
  + ".one-body[data-format-transition] > .one-note-live .bn-editor{visibility:visible}"
  + ".one-body[data-format-transition] .bn-block-outer,.one-body[data-format-transition] .bn-block-content,"
  + ".one-format-stage .bn-block-outer,.one-format-stage .bn-block-content{transition:none!important}"

function scopedTransitionHideCss(ids: readonly string[]): string {
  // The transparent parent still hides the glyphs. Keep only its text boxes hit-testable
  // so the pointer can settle the overlay before the browser places the caret.
  const selector = ids.map(id => `.one-body[data-format-scope] > .one-note-live [data-node-type="blockOuter"][data-id="${CSS.escape(id)}"]`).join(",")
  const hideRule = selector
    ? `${selector}{visibility:hidden;opacity:0}:is(${selector}) .bn-inline-content{visibility:visible}`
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
    innerHandle = runLoadedTransition(style, {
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

  return wrapRun(innerHandle, teardown, body, style, run.startedAt)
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
    innerHandle = runLoadedTransition(style, {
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
  return wrapRun(innerHandle, teardown, body, style, run.startedAt)
}

function wrapRun(
  innerHandle: FormatTransitionHandle,
  removeStage: () => void,
  body: HTMLElement,
  style: FormatTransitionStyle,
  startedAt: number,
): ActiveTransitionRun {
  // Captures cover the visible lines only. Stop before a scroll or reflow can
  // expose uncaptured text, including inside a nested scroll container.
  const doc = body.ownerDocument
  const width = body.clientWidth
  const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
    if (body.clientWidth !== width) handle.settle()
  })
  const onScroll = (event: Event) => {
    const node = event.target as Node | null
    if (node && (node.contains(body) || body.contains(node))) handle.settle()
  }
  let removed = false
  let frame: number | undefined
  const teardown = () => {
    if (removed) return
    removed = true
    if (frame !== undefined) cancelAnimationFrame(frame)
    resize?.disconnect()
    doc.removeEventListener("scroll", onScroll, true)
    removeStage()
    if (isSiriWaveStyle(style)) siriWave?.disposeSiriWaveGlPool()
  }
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
  if (performance.now() - startedAt >= FIRST_FRAME_LIMIT_MS) {
    handle.settle()
  } else {
    resize?.observe(body)
    doc.addEventListener("scroll", onScroll, true)
    frame = requestAnimationFrame(() => {
      frame = undefined
      if (performance.now() - startedAt >= FIRST_FRAME_LIMIT_MS) handle.settle()
    })
  }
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
  const startedAt = performance.now()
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
    innerHandle = runLoadedTransition(formatTransition, {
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
  return wrapRun(innerHandle, teardown, body, formatTransition, startedAt)
}

const UNDO_CHIP_DURATION_MS = 8000

/**
 * Anchored format Undo chip ('Formatted · Undo (⌘Z)'), or toast-stack fallback on narrow widths.
 * Lasts 8 s, pauses on hover/focus/hidden tab, and plays its exit animation before unmounting.
 */
function FormatUndoChip({ closing, anchor, style, onUndo, onRequestClose, onUnmount }: {
  closing: boolean
  anchor: "note" | "block" | "toast"
  style?: { left?: number; top?: number }
  onUndo: () => void
  onRequestClose: () => void
  onUnmount: () => void
}) {
  const [hover, setHover] = useState(false)
  const [focus, setFocus] = useState(false)
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.visibilityState === "hidden")
  const remaining = useRef(UNDO_CHIP_DURATION_MS)
  const closeRef = useRef(onRequestClose)
  closeRef.current = onRequestClose
  const unmountRef = useRef(onUnmount)
  unmountRef.current = onUnmount

  useEffect(() => {
    const onVisibility = () => setHidden(document.visibilityState === "hidden")
    document.addEventListener("visibilitychange", onVisibility)
    return () => document.removeEventListener("visibilitychange", onVisibility)
  }, [])

  const paused = closing || hover || focus || hidden
  useEffect(() => {
    if (paused) return
    const started = Date.now()
    const timer = setTimeout(() => closeRef.current(), remaining.current)
    return () => {
      clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (Date.now() - started))
    }
  }, [paused])

  const shortcut = formatShortcut(NOTE_SHORTCUTS.undo)
  const className = anchor === "toast" ? "one-undo-chip one-toast" : "one-undo-chip"
  return <div
    className={className}
    data-anchor={anchor}
    data-state={closing ? "closed" : "open"}
    data-wave-skip=""
    role="group"
    aria-label="Format notification"
    aria-hidden={closing || undefined}
    style={style}
    onAnimationEnd={event => {
      if (closing && event.target === event.currentTarget && event.animationName.includes("out")) unmountRef.current()
    }}
    onPointerEnter={() => setHover(true)}
    onPointerLeave={() => setHover(false)}
    onFocus={() => setFocus(true)}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocus(false) }}>
    <span className="one-undo-chip-label">Formatted </span>
    <span className="one-undo-chip-sep" aria-hidden="true">· </span>
    <button type="button" className="one-undo-chip-action"
      tabIndex={closing ? -1 : 0}
      onMouseDown={event => event.preventDefault()}
      onClick={() => { if (!closing) onUndo() }}>
      Undo ({shortcut})
    </button>
    <button type="button" className="one-undo-chip-dismiss" aria-label="Dismiss"
      tabIndex={closing ? -1 : 0}
      onMouseDown={event => event.preventDefault()}
      onClick={() => { if (!closing) onRequestClose() }}>
      <X size={14} />
    </button>
  </div>
}

function FormatReview({ blocks, theme, textJustify = "fast-justify", isComposing, onApply, onDismiss }: {
  blocks: Block[]; theme: "light" | "dark"; textJustify?: TextJustifyMode
  /** True while an input method composes a word in the note. The review then stays open. */
  isComposing: () => boolean; onApply: () => void; onDismiss: () => void
}) {
  const fastJustifyExtension = useMemo(
    () => createExtension({
      key: "one-fast-justify",
      prosemirrorPlugins: [createFastJustifyPlugin({ initialMode: textJustify })],
    }),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const noteSchema = useMemo(() => getNoteBlockSchema(), [])
  const editor = useCreateNoteEditor({ schema: noteSchema as any, initialContent: blocks, extensions: [fastJustifyExtension] }) // eslint-disable-line @typescript-eslint/no-explicit-any
  const dialog = useRef<HTMLDialogElement>(null)
  const [closing, setClosing] = useState<"apply" | "dismiss" | null>(null)
  const closingRef = useRef<"apply" | "dismiss" | null>(null)
  const [message, setMessage] = useState("")
  const exitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    dialog.current?.showModal()
    return () => clearTimeout(exitTimer.current)
  }, [])

  // Before paint, like the live editor: the preview never flashes ragged text and matches 34em fallback.
  useLayoutEffect(() => {
    const view = getEditorView(editor)
    if (!view?.dom?.isConnected) return
    const syncMode = () => {
      try {
        const effective = effectiveJustificationForElement(view.dom, textJustify)
        if (FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)?.mode !== effective) setFastJustifyMode(view, effective)
        else if (effective !== "left" && !isFastJustifyCurrent(view)) refreshFastJustify(view)
      } catch {
        // Ignore before view mount.
      }
    }
    syncMode()
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncMode)
    resize?.observe(view.dom)
    return () => resize?.disconnect()
  }, [editor, textJustify])

  /** Closing the dialog moves the focus, and that would end the word. So the plan waits here for a second press. */
  const waitsForWord = (action: "apply" | "dismiss") => {
    const waits = action === "apply" && isComposing()
    setMessage(waits ? FINISH_WORD : "")
    return waits
  }

  const finishClose = (action: "apply" | "dismiss") => {
    // The dialog and its backdrop each end an animation. A second run would apply the plan again and report a failure.
    if (!closingRef.current) return
    closingRef.current = null
    clearTimeout(exitTimer.current)
    exitTimer.current = undefined
    if (waitsForWord(action)) { setClosing(null); return }
    if (dialog.current?.open) dialog.current.close()
    if (action === "apply") onApply()
    else onDismiss()
  }

  const beginClose = (action: "apply" | "dismiss") => {
    if (closingRef.current || waitsForWord(action)) return
    closingRef.current = action
    setClosing(action)
    const wait = prefersReducedMotion() ? MOTION.out + 20 : MOTION.exit + 30
    clearTimeout(exitTimer.current)
    exitTimer.current = setTimeout(() => finishClose(action), wait)
  }

  return <dialog ref={dialog} className="one-review" aria-label="Review format"
    data-state={closing ? "closed" : "open"}
    onAnimationEnd={event => {
      if (closingRef.current && event.target === event.currentTarget && event.animationName.includes("out")) {
        finishClose(closingRef.current)
      }
    }}
    onClick={event => { if (event.target === dialog.current) beginClose("dismiss") }}
    onCancel={event => { event.preventDefault(); beginClose("dismiss") }}>
    <header><h2>Review format</h2></header>
    <div className="one-preview">
      <NoteEditorSurface editor={editor} editable={false} theme={theme} className="one-note"
        formattingToolbar={false} slashMenu={false} sideMenu={false} />
    </div>
    <footer className="one-actions">
      {message && <span role="alert">{message}</span>}
      <Button type="button" variant="ghost" disabled={Boolean(closing)} onClick={() => beginClose("dismiss")} autoFocus>Cancel</Button>
      <Button type="button" disabled={Boolean(closing)} onClick={() => beginClose("apply")}>Apply format</Button>
    </footer>
  </dialog>
}

// The selection toolbar lives in ./selection-toolbar.tsx (pkg:menus).

// ---------------------------------------------------------------------------------------------
// Single AI suggestion: one 24px circle in the trailing gutter, expanding to a 28px pill
// ---------------------------------------------------------------------------------------------

const SUGGESTION_REST_SIZE = 24
const SUGGESTION_CARET_IDLE_MS = 600
const SUGGESTION_POINTER_MOVE_PX = 4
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
  /** `.one-body`-relative px. One of left or right is set so expansion grows in the safe direction. */
  left?: number
  right?: number
  top: number
  /** Compact 24px icon-only mode on very tight inline widths. */
  compact: boolean
}

type Box = { left: number; top: number; right: number; bottom: number }

const NO_OPPORTUNITIES: readonly FormatOpportunity[] = []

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

function horizontalClip(el: HTMLElement): HTMLElement | null {
  const doc = el.ownerDocument
  for (let node = el.parentElement; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
    const overflowX = doc.defaultView?.getComputedStyle(node).overflowX
    if (overflowX && overflowX !== "visible") return node
  }
  return null
}

/** Cache the clipping element, not its position: host sidebars can move it without resizing the note. */
function horizontalBounds(el: HTMLElement, clip = horizontalClip(el)): { left: number; right: number } {
  const doc = el.ownerDocument
  const width = doc.documentElement.clientWidth || doc.defaultView?.innerWidth || 0
  const rect = clip?.getBoundingClientRect()
  return rect ? { left: Math.max(0, rect.left), right: Math.min(width, rect.right) } : { left: 0, right: width }
}

function estimatePillWidth(label: string): number {
  return Math.ceil(label.length * 7.2) + 39
}

function isVisibleOverlay(el: Element): boolean {
  const style = el.ownerDocument.defaultView?.getComputedStyle(el)
  if (style && (style.display === "none" || style.visibility === "hidden")) return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

function hasOpenEditorOverlay(root: HTMLElement | null, portal: HTMLElement | null | undefined): boolean {
  const selector = ".bn-suggestion-menu, .bn-menu-dropdown, .bn-formatting-toolbar, .bn-link-toolbar, .bn-form-popover"
  for (const container of [root, portal]) {
    if (!container) continue
    for (const el of Array.from(container.querySelectorAll(selector))) {
      if (isVisibleOverlay(el)) return true
    }
  }
  return false
}

/** Resolves the block id under `(clientX, clientY)` inside `.one-body`, preserving the pill itself. */
function resolveBlockIdAtPointer(body: HTMLElement, target: EventTarget | null, clientX: number, clientY: number): string | "__KEEP__" | null {
  if (target instanceof Element) {
    if (target.closest(".one-block-format-pill")) return "__KEEP__"
    const direct = target.closest('[data-node-type="blockOuter"][data-id]')
    if (direct && body.contains(direct)) return direct.getAttribute("data-id")
  }
  const doc = body.ownerDocument
  const live = body.querySelector<HTMLElement>(".one-note-live")
  if (!live) return null
  const bodyBox = body.getBoundingClientRect()
  if (clientX < bodyBox.left || clientX > bodyBox.right || clientY < bodyBox.top || clientY > bodyBox.bottom) return null
  if (typeof doc.elementFromPoint === "function") {
    const liveBox = live.getBoundingClientRect()
    const probeX = Math.max(liveBox.left + 8, Math.min(liveBox.right - 8, clientX))
    const hitEl = doc.elementFromPoint(probeX, clientY)
    const hitOuter = hitEl?.closest?.('[data-node-type="blockOuter"][data-id]')
    if (hitOuter && live.contains(hitOuter)) return hitOuter.getAttribute("data-id")
  }
  const group = live.querySelector<HTMLElement>(".bn-block-group")
  const candidates = group ? Array.from(group.querySelectorAll(":scope > .bn-block-outer")) : []
  for (const child of candidates) {
    if (child.getAttribute?.("data-node-type") !== "blockOuter") continue
    const rect = child.getBoundingClientRect()
    if (clientY >= rect.top && clientY <= rect.bottom) {
      return child.getAttribute("data-id")
    }
  }
  return null
}

/**
 * Seats the single AI suggestion as a 24px circle centered on the block's first line box (±1px)
 * using shared `measureFirstLine`, expanding only when full pill width fits without touching prose.
 */
function computeSingleSuggestionSlot(
  body: HTMLElement,
  opportunity: FormatOpportunity | null,
  expandedWidth: number,
  geometry: RefObject<{ clip: HTMLElement | null; rtl: boolean } | null>,
): PillSlot | null {
  if (!opportunity || !body.isConnected) return null
  const live = body.querySelector<HTMLElement>(".one-note-live")
  if (!live) return null
  const bodyBox = body.getBoundingClientRect()
  if (bodyBox.width <= 0 || bodyBox.height <= 0) return null
  const outer = blockOuterOf(live, opportunity.blockId)
  if (!outer) return null
  const contentEl = outer.querySelector<HTMLElement>(".bn-block-content")
  if (!contentEl) return null
  const content = toBox(contentEl.getBoundingClientRect())
  const inline = contentEl.querySelector<HTMLElement>(".bn-inline-content")
  const measured = measureFirstLine(outer)
  // On desktop only the line height matters. Narrow placement checks actual
  // glyph obstacles below, after the gutter fast path.
  const first: Box = measured
    ? { ...content, top: measured.top, bottom: measured.top + measured.height }
    : (inline && lineBoxesOf(inline)[0]) || content

  const win = body.ownerDocument.defaultView
  const { rtl, clip } = geometry.current ??= {
    rtl: win?.getComputedStyle(body).direction === "rtl",
    clip: horizontalClip(body),
  }
  const bounds = horizontalBounds(body, clip)
  const desktop = (win?.innerWidth ?? 0) >= PILL_DESKTOP_MIN_WIDTH
  const centerY = (line: Box) => Math.round((line.top + line.bottom) / 2 - bodyBox.top - SUGGESTION_REST_SIZE / 2)

  const gutterCircleX = rtl
    ? content.left - PILL_GUTTER_GAP - SUGGESTION_REST_SIZE
    : content.right + PILL_GUTTER_GAP
  const gutterCircleFits = desktop && (rtl
    ? gutterCircleX >= bounds.left + PILL_EDGE_MARGIN
    : gutterCircleX + SUGGESTION_REST_SIZE <= bounds.right - PILL_EDGE_MARGIN)

  if (gutterCircleFits) {
    const expandedFitsOutward = rtl
      ? content.left - PILL_GUTTER_GAP - expandedWidth >= bounds.left + PILL_EDGE_MARGIN
      : content.right + PILL_GUTTER_GAP + expandedWidth <= bounds.right - PILL_EDGE_MARGIN
    const top = centerY(first)
    if (rtl) {
      return expandedFitsOutward
        ? { opportunity, placement: "gutter", right: Math.round(bodyBox.right - (content.left - PILL_GUTTER_GAP)), top, compact: false }
        : { opportunity, placement: "gutter", left: Math.round(gutterCircleX - bodyBox.left), top, compact: true }
    }
    return expandedFitsOutward
      ? { opportunity, placement: "gutter", left: Math.round(gutterCircleX - bodyBox.left), top, compact: false }
      : { opportunity, placement: "gutter", right: Math.round(bodyBox.right - (gutterCircleX + SUGGESTION_REST_SIZE)), top, compact: true }
  }

  // Narrow fallback: place only on the first line box trailing space, never falling back to the last line.
  const prev = outer.previousElementSibling instanceof HTMLElement ? outer.previousElementSibling : null
  const neighbors = prev ? [prev, outer] : [outer]
  const neighborObstacles = neighbors.flatMap(el => blockObstacles(el))
  const columnEnd = rtl ? content.left : content.right
  const circleLeft = rtl ? columnEnd : columnEnd - SUGGESTION_REST_SIZE
  const topViewport = Math.round((first.top + first.bottom) / 2 - SUGGESTION_REST_SIZE / 2)
  if (topViewport + SUGGESTION_REST_SIZE / 2 > content.bottom + 4 || topViewport < bodyBox.top) return null
  if (circleLeft < bounds.left - 0.5 || circleLeft + SUGGESTION_REST_SIZE > bounds.right + 0.5) return null
  if (circleLeft < bodyBox.left - 0.5 || circleLeft + SUGGESTION_REST_SIZE > bodyBox.right + 0.5) return null

  const restGuard: Box = {
    left: circleLeft - PILL_TEXT_CLEARANCE,
    right: circleLeft + SUGGESTION_REST_SIZE + PILL_TEXT_CLEARANCE,
    top: topViewport - 1,
    bottom: topViewport + SUGGESTION_REST_SIZE + 1,
  }
  if (neighborObstacles.some(box => boxesIntersect(restGuard, box))) return null

  const expandedGuard: Box = rtl
    ? { left: columnEnd - PILL_TEXT_CLEARANCE, right: columnEnd + expandedWidth + PILL_TEXT_CLEARANCE, top: topViewport - 2, bottom: topViewport + SUGGESTION_REST_SIZE + 2 }
    : { left: columnEnd - expandedWidth - PILL_TEXT_CLEARANCE, right: columnEnd + PILL_TEXT_CLEARANCE, top: topViewport - 2, bottom: topViewport + SUGGESTION_REST_SIZE + 2 }
  const expandedFits = expandedGuard.left >= bounds.left && expandedGuard.right <= bounds.right
    && !neighborObstacles.some(box => boxesIntersect(expandedGuard, box))
  const top = Math.round(topViewport - bodyBox.top)
  return rtl
    ? { opportunity, placement: "inline-end-top", left: Math.round(circleLeft - bodyBox.left), top, compact: !expandedFits }
    : { opportunity, placement: "inline-end-top", right: Math.round(bodyBox.right - columnEnd), top, compact: !expandedFits }
}

function sameOpportunities(a: readonly FormatOpportunity[], b: readonly FormatOpportunity[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry.blockId === b[index].blockId && entry.reason === b[index].reason)
}

function sameSlot(a: PillSlot | null, b: PillSlot | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.opportunity === b.opportunity && a.placement === b.placement && a.left === b.left &&
    a.right === b.right && a.top === b.top && a.compact === b.compact
}

function pillAccessibleName(opportunity: FormatOpportunity, excerpt: string | undefined): string {
  const detail = opportunity.tooltip ? `${opportunity.tooltip.charAt(0).toLowerCase()}${opportunity.tooltip.slice(1)}` : opportunity.ariaLabel
  return excerpt ? `${opportunity.label}: ${detail}, “${excerpt}”` : `${opportunity.label}: ${detail}`
}

function FormatPillLayer({ editor, bodyRef, hidden, busyBlockId, preloadFormat, onPillPointerDown, onPillActivate }: {
  preloadFormat: () => void
  editor: BlockNoteEditor<any, any, any>
  bodyRef: RefObject<HTMLDivElement | null>
  hidden: boolean
  busyBlockId: string | null
  onPillPointerDown: (opportunity: FormatOpportunity, event: ReactPointerEvent<HTMLButtonElement>) => void
  onPillActivate: (opportunity: FormatOpportunity, button: HTMLButtonElement) => void
}) {
  const [opportunities, setOpportunities] = useState<readonly FormatOpportunity[]>(NO_OPPORTUNITIES)
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null)
  const [caretBlockId, setCaretBlockId] = useState<string | null>(null)
  const [caretIdleReady, setCaretIdleReady] = useState(false)
  const [typingHidden, setTypingHidden] = useState(false)
  const [composing, setComposing] = useState(false)
  const [selectionEmpty, setSelectionEmpty] = useState(true)
  const [overlayOpen, setOverlayOpen] = useState(false)
  const geometry = useRef<{ clip: HTMLElement | null; rtl: boolean } | null>(null)
  const busyRef = useRef(busyBlockId)
  busyRef.current = busyBlockId
  const [dragging, setDragging] = useState(false)
  const [editorFocused, setEditorFocused] = useState(false)
  const [pillFocused, setPillFocused] = useState(false)
  const [renderedSlot, setRenderedSlot] = useState<PillSlot | null>(null)
  const [visible, setVisible] = useState(false)
  const [layoutVersion, setLayoutVersion] = useState(0)

  const opportunitiesRef = useRef<readonly FormatOpportunity[]>(NO_OPPORTUNITIES)
  const detectedDocRef = useRef<ProseMirrorNode | null>(null)
  const pillRef = useRef<HTMLButtonElement | null>(null)
  const hasMountedPillRef = useRef(false)
  const typingHiddenRef = useRef(false)
  const composingRef = useRef(false)
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null)
  const suppressedPointerPosRef = useRef<{ x: number; y: number } | null>(null)

  const surfaceState = useEditorSurfaceState(editor)
  const surfaceBlocked = isSurfaceBlockingAiForEditor(surfaceState)

  const applyOpportunities = useCallback((doc: ProseMirrorNode, next: readonly FormatOpportunity[]) => {
    detectedDocRef.current = doc
    opportunitiesRef.current = next
    setOpportunities(previous => sameOpportunities(previous, next) ? previous : next)
  }, [])

  const detect = useCallback(() => {
    const doc = editor.prosemirrorState.doc
    const next = getCachedFormatOpportunities(doc, () => detectFormatOpportunities(doc))
    applyOpportunities(doc, next)
  }, [editor, applyOpportunities])

  const detectIncremental = useCallback((transaction: Transaction) => {
    const prevDoc = detectedDocRef.current
    if (prevDoc && prevDoc === transaction.before) {
      const next = updateFormatOpportunities(prevDoc, opportunitiesRef.current, transaction)
      applyOpportunities(transaction.doc, next)
      return
    }
    detect()
  }, [applyOpportunities, detect])

  // Read the new document after the parent installs its state in layout.
  useEffect(() => { detect() }, [detect])

  // Track typing, composing, caret idle (600ms), pointer hover, overlays and drag state.
  useEffect(() => {
    const tiptap = editor._tiptapEditor
    const body = bodyRef.current
    const root = body?.closest<HTMLElement>(".one-editor") ?? null
    const doc = body?.ownerDocument ?? document
    const win = doc.defaultView ?? (typeof window === "undefined" ? null : window)
    const dom = getEditorView(editor)?.dom ?? null
    let frame = 0
    let pointerFrame = 0
    let pendingPointer: { target: EventTarget | null; clientX: number; clientY: number } | null = null
    let detectTimer: ReturnType<typeof setTimeout> | undefined
    let caretTimer: ReturnType<typeof setTimeout> | undefined
    let pendingTx: Transaction | null = null

    const relayout = (source?: ResizeObserverEntry[] | Event) => {
      if (source) geometry.current = null
      if (frame || (typingHiddenRef.current && !renderedSlotRef.current && !busyRef.current)) return
      frame = requestAnimationFrame(() => {
        frame = 0
        setLayoutVersion(version => version + 1)
      })
    }

    const syncOverlays = () => {
      setOverlayOpen(hasOpenEditorOverlay(root, editor.portalElement))
      setDragging(Boolean(body?.hasAttribute("data-dragging")))
    }

    const scheduleCaretIdle = () => {
      clearTimeout(caretTimer)
      caretTimer = setTimeout(() => {
        caretTimer = undefined
        const view = getEditorView(editor)
        if (!view || composingRef.current || !view.state.selection.empty) return
        const focused = Boolean(dom?.contains(doc.activeElement) || view.hasFocus())
        if (!focused) return
        typingHiddenRef.current = false
        setTypingHidden(false)
        setCaretIdleReady(true)
      }, SUGGESTION_CARET_IDLE_MS)
    }

    const suppressOnTyping = () => {
      if (typingHiddenRef.current) return scheduleCaretIdle()
      typingHiddenRef.current = true
      setTypingHidden(true)
      setCaretIdleReady(false)
      setHoveredBlockId(null)
      suppressedPointerPosRef.current = lastPointerPosRef.current
      scheduleCaretIdle()
    }

    const syncSelectionState = () => {
      const view = getEditorView(editor)
      if (!view) return
      const empty = view.state.selection.empty
      setSelectionEmpty(empty)
      setCaretBlockId(caretBlockIdOf(view.state))
      if (!empty) {
        clearTimeout(caretTimer)
        setCaretIdleReady(false)
      }
    }

    syncSelectionState()
    syncOverlays()

    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged && !transaction.selectionSet && transaction.getMeta(FAST_JUSTIFY_PLUGIN_KEY)) return
      syncSelectionState()
      if (transaction.docChanged) {
        clearTimeout(detectTimer)
        const isComposing = Boolean(getEditorView(editor)?.composing || composingRef.current)
        if (!isComposing) {
          const immediate = hasStructuralBlockChange(transaction) || Boolean(transaction.getMeta("history$"))
          if (immediate) {
            pendingTx = null
            detectIncremental(transaction)
          } else {
            // Keep incremental path when single tx debounces; multi-tx batches fall back cleanly to WeakMap-cached detect.
            pendingTx = pendingTx === null && detectedDocRef.current === transaction.before ? transaction : undefined as unknown as Transaction | null
            detectTimer = setTimeout(() => {
              const single = pendingTx
              pendingTx = null
              if (single && detectedDocRef.current === single.before && editor.prosemirrorState.doc === single.doc) {
                detectIncremental(single)
              } else {
                detect()
              }
            }, PILL_DETECT_DEBOUNCE_MS)
          }
        }
        suppressOnTyping()
      } else if (transaction.selectionSet) {
        if (getEditorView(editor)?.state.selection.empty && dom?.contains(doc.activeElement)) {
          setEditorFocused(true)
          scheduleCaretIdle()
        }
        requestAnimationFrame(syncOverlays)
      }
      relayout()
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Meta" || event.key === "Control" || event.key === "Shift" || event.key === "Alt" || event.key === "CapsLock" || event.key === "Tab") {
        return
      }
      suppressOnTyping()
    }

    const onCompositionStart = () => {
      composingRef.current = true
      setComposing(true)
      suppressOnTyping()
    }

    const onCompositionEnd = () => {
      composingRef.current = false
      setComposing(false)
      clearTimeout(detectTimer)
      pendingTx = null
      detectTimer = setTimeout(detect, PILL_DETECT_DEBOUNCE_MS)
      scheduleCaretIdle()
    }

    const onFocusIn = () => {
      setEditorFocused(true)
      syncSelectionState()
      if (getEditorView(editor)?.state.selection.empty) scheduleCaretIdle()
    }

    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget as Node | null
      if (next && (dom?.contains(next) || pillRef.current?.contains(next))) return
      clearTimeout(caretTimer)
      setEditorFocused(false)
      setCaretIdleReady(false)
    }

    const onDocumentPointerMove = (event: PointerEvent) => {
      lastPointerPosRef.current = { x: event.clientX, y: event.clientY }
      if (!body) return
      const inside = event.target instanceof Node && body.contains(event.target)
      if (!inside) {
        setHoveredBlockId(previous => (previous === null ? previous : null))
        return
      }
      if (typingHiddenRef.current && suppressedPointerPosRef.current) {
        const dist = Math.hypot(event.clientX - suppressedPointerPosRef.current.x, event.clientY - suppressedPointerPosRef.current.y)
        if (dist <= SUGGESTION_POINTER_MOVE_PX) return
        typingHiddenRef.current = false
        setTypingHidden(false)
        suppressedPointerPosRef.current = null
      }
      pendingPointer = { target: event.target, clientX: event.clientX, clientY: event.clientY }
      if (pointerFrame) return
      pointerFrame = requestAnimationFrame(() => {
        pointerFrame = 0
        const current = pendingPointer
        pendingPointer = null
        if (!current || !body) return
        const hit = resolveBlockIdAtPointer(body, current.target, current.clientX, current.clientY)
        if (hit === "__KEEP__") return
        setHoveredBlockId(previous => (previous === hit ? previous : hit))
      })
    }

    const onBodyPointerLeave = (event: PointerEvent) => {
      const next = event.relatedTarget as Node | null
      if (next && body?.contains(next)) return
      pendingPointer = null
      setHoveredBlockId(null)
    }

    // Observe overlay mounts/unmounts inside this editor's root and data-dragging on .one-body,
    // ignoring voice panel / live audio meter / toast / pill animations so recording never causes relayouts.
    const ignoredMutationTarget = (target: Node): boolean => {
      if (!(target instanceof Element)) return false
      if (dom?.contains(target)) return true
      return Boolean(
        target.closest("[data-one-side-overlay], .bn-side-menu, .one-voice, .one-voice-collapse, .one-meter, .one-toast-stack, .one-block-format-pill, .one-format-stage, .one-landing"),
      )
    }
    const rootObserver = typeof MutationObserver === "function" && root
      ? new MutationObserver(records => {
        if (records.some(record => record.attributeName === "dir")) geometry.current = null
        if (records.every(record => ignoredMutationTarget(record.target))) return
        syncOverlays()
        relayout()
      })
      : null
    if (root && rootObserver) {
      rootObserver.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-dragging", "hidden", "aria-hidden", "dir"],
      })
      if (doc.documentElement !== root) rootObserver.observe(doc.documentElement, { attributeFilter: ["dir"] })
    }

    const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(relayout) : null
    if (body && resizeObserver) {
      resizeObserver.observe(body)
      const clip = horizontalClip(body)
      // The bar can show the pane's scrollbar until it is moved in the same frame.
      // Only the pane's own width matters here, not the room its scrollbar takes.
      if (clip) resizeObserver.observe(clip, { box: "border-box" })
    }

    tiptap.on("transaction", onTransaction)
    dom?.addEventListener("keydown", onKeyDown, true)
    dom?.addEventListener("compositionstart", onCompositionStart)
    dom?.addEventListener("compositionend", onCompositionEnd)
    dom?.addEventListener("focusin", onFocusIn)
    dom?.addEventListener("focusout", onFocusOut)
    doc.addEventListener("pointermove", onDocumentPointerMove, true)
    body?.addEventListener("pointerleave", onBodyPointerLeave)
    win?.addEventListener("resize", relayout)
    const fonts = doc.fonts
    fonts?.addEventListener?.("loadingdone", relayout)

    return () => {
      tiptap.off("transaction", onTransaction)
      dom?.removeEventListener("keydown", onKeyDown, true)
      dom?.removeEventListener("compositionstart", onCompositionStart)
      dom?.removeEventListener("compositionend", onCompositionEnd)
      dom?.removeEventListener("focusin", onFocusIn)
      dom?.removeEventListener("focusout", onFocusOut)
      doc.removeEventListener("pointermove", onDocumentPointerMove, true)
      body?.removeEventListener("pointerleave", onBodyPointerLeave)
      rootObserver?.disconnect()
      resizeObserver?.disconnect()
      win?.removeEventListener("resize", relayout)
      fonts?.removeEventListener?.("loadingdone", relayout)
      clearTimeout(detectTimer)
      clearTimeout(caretTimer)
      if (frame) cancelAnimationFrame(frame)
      if (pointerFrame) cancelAnimationFrame(pointerFrame)
    }
  }, [editor, detect, detectIncremental, bodyRef])

  // Choose at most 1 active opportunity: active overlays/drags suppress even busy pills cleanly.
  const activeOpportunity = useMemo(() => {
    if (hidden || composing || !selectionEmpty || overlayOpen || surfaceBlocked || dragging) return null
    if (busyBlockId) return opportunities.find(entry => entry.blockId === busyBlockId) ?? null
    if (!typingHidden && hoveredBlockId) {
      const hoveredOpp = opportunities.find(entry => entry.blockId === hoveredBlockId || entry.blockIds.includes(hoveredBlockId))
      if (hoveredOpp) return hoveredOpp
    }
    if ((caretIdleReady && editorFocused) || pillFocused) {
      const id = caretBlockId ?? renderedSlot?.opportunity.blockId ?? null
      if (id) return opportunities.find(entry => entry.blockId === id || entry.blockIds.includes(id)) ?? null
    }
    return null
  }, [
    hidden, busyBlockId, composing, selectionEmpty, overlayOpen, surfaceBlocked, dragging,
    typingHidden, hoveredBlockId, caretIdleReady, editorFocused, pillFocused, caretBlockId, opportunities, renderedSlot?.opportunity.blockId,
  ])

  const renderedSlotRef = useRef<PillSlot | null>(null)
  renderedSlotRef.current = renderedSlot

  const clearRenderedSlot = useCallback((onlyIf?: PillSlot) => {
    setRenderedSlot(current => {
      if (onlyIf && current !== onlyIf) return current
      hasMountedPillRef.current = false
      return null
    })
  }, [])

  // Seat the single suggestion before paint; keep the previous slot mounted briefly while hiding
  // so opacity fades smoothly, but drop off-screen coordinates immediately on narrow resizes.
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!activeOpportunity || !body) {
      setVisible(false)
      const prev = renderedSlotRef.current
      if (prev && (!body || (typeof window !== "undefined" && window.innerWidth < PILL_DESKTOP_MIN_WIDTH) ||
        (prev.left !== undefined && body.getBoundingClientRect().width < prev.left + SUGGESTION_REST_SIZE))) {
        clearRenderedSlot(prev)
      }
      return
    }
    const next = computeSingleSuggestionSlot(body, activeOpportunity, estimatePillWidth(activeOpportunity.label), geometry)
    if (!next) {
      setVisible(false)
      const prev = renderedSlotRef.current
      if (prev && (prefersReducedMotion() || (typeof window !== "undefined" && window.innerWidth < PILL_DESKTOP_MIN_WIDTH) ||
        (prev.left !== undefined && body.getBoundingClientRect().width < prev.left + SUGGESTION_REST_SIZE))) {
        clearRenderedSlot(prev)
      }
      return
    }
    setRenderedSlot(previous => sameSlot(previous, next) ? previous : next)
    if (hasMountedPillRef.current || prefersReducedMotion()) {
      hasMountedPillRef.current = true
      setVisible(true)
    }
  }, [activeOpportunity, layoutVersion, bodyRef, clearRenderedSlot])

  useEffect(() => {
    if (!renderedSlot || hasMountedPillRef.current) return
    hasMountedPillRef.current = true
    if (prefersReducedMotion()) {
      setVisible(true)
      return
    }
    void pillRef.current?.offsetHeight
    const frame = requestAnimationFrame(() => setVisible(true))
    return () => cancelAnimationFrame(frame)
  }, [renderedSlot])

  const shortcutHint = formatShortcut(NOTE_SHORTCUTS.formatSelection)
  const slot = renderedSlot
  const opportunity = slot?.opportunity ?? null
  const busy = Boolean(opportunity && busyBlockId === opportunity.blockId)
  const shown = Boolean(slot && (visible || busy))

  useEffect(() => {
    if (shown || !slot) return
    const timer = setTimeout(() => {
      clearRenderedSlot(slot)
    }, prefersReducedMotion() ? 0 : MOTION.out + 30)
    return () => clearTimeout(timer)
  }, [shown, slot, clearRenderedSlot])

  return <div className="one-format-pills" role="region" aria-label="Formatting suggestions">
    {slot && opportunity && <button
      ref={pillRef}
      type="button"
      className="one-block-format-pill"
      data-block-id={opportunity.blockId}
      data-placement={slot.placement}
      data-compact={slot.compact ? "" : undefined}
      data-reason={opportunity.reason}
      data-state={busy ? "busy" : "idle"}
      data-visible={shown ? "true" : "false"}
      style={{
        top: slot.top,
        ...(slot.left !== undefined ? { left: slot.left } : {}),
        ...(slot.right !== undefined ? { right: slot.right } : {}),
      }}
      tabIndex={shown ? 0 : -1}
      aria-hidden={shown ? undefined : true}
      title={slot.compact ? `${opportunity.label} (${shortcutHint})` : undefined}
      aria-label={pillAccessibleName(opportunity, formatOpportunityExcerpt(editor.prosemirrorState.doc, opportunity.blockId, editor.prosemirrorState.selection.from))}
      aria-description={`${opportunity.tooltip} · ${shortcutHint}`}
      aria-keyshortcuts={ariaKeyshortcuts(NOTE_SHORTCUTS.formatSelection)}
      aria-busy={busy || undefined}
      aria-disabled={busy || undefined}
      onPointerEnter={preloadFormat}
      onFocus={() => { preloadFormat(); setPillFocused(true) }}
      onBlur={() => setPillFocused(false)}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault()
          event.stopPropagation()
          setPillFocused(false)
          setCaretIdleReady(false)
          setHoveredBlockId(null)
          editor.focus()
        }
      }}
      // Keep the caret and selection in the note for pointer users.
      onMouseDown={event => event.preventDefault()}
      onTransitionEnd={event => {
        if (!shown && event.target === event.currentTarget && event.propertyName === "opacity") {
          clearRenderedSlot(slot)
        }
      }}
      onPointerDown={event => { if (!busy && shown) onPillPointerDown(opportunity, event) }}
      onClick={event => { if (!busy && shown) onPillActivate(opportunity, event.currentTarget) }}>
      {/* Busy swaps the sparkle for a same-size spinner; 14px intentional compact icon inside 24px pill circle. */}
      {busy ? <LoaderCircle size={14} className="one-spin" /> : <SparklesIcon size={14} />}
      <span>{opportunity.label}</span>
    </button>}
  </div>
}
