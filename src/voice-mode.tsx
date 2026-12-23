"use client"

import {
  useEffect, useId, useLayoutEffect, useRef, useState,
  type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject,
} from "react"
import { Button } from "@phil8-li/open-design-system/react/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from "@phil8-li/open-design-system/react"
import {
  Check, ChevronDown, CircleAlert, CircleStop, Copy, LoaderCircle, Play, RotateCcw, Sparkles, Trash2, X,
} from "@phil8-li/open-icon-library/react"
import { isSiriWaveStyle, normalizeFormatTransitionStyle } from "./transition-style.ts"
import { loadTransition, runLoadedTransition, siriWave, transitionReady } from "./transition-loader.ts"
import {
  type FormatTransitionDirection, type FormatTransitionHandle, type FormatTransitionOrigin, type FormatTransitionStyleInput,
  type SiriWaveAnticipationHandle, type SiriWaveHandoff,
} from "./format-transition.ts"
import { effectiveJustificationForElement } from "./content-options.ts"
import { prefersReducedMotion } from "./reduced-motion.ts"
import { AI_LABELS, MOTION } from "./editor-ui.ts"
import { applyFastJustifyToElement, type TextJustifyMode } from "./fast-justify.ts"
import { joinVoiceTranscripts, type UseVoiceNoteController, type VoiceReviewTab } from "./use-voice-note.ts"
import { resolveVoiceRecordLiveState, summarizeVoiceCorrections } from "./voice-format.ts"
import type {
  VoiceCorrection, VoiceDetectedLanguage, VoiceEngineStatus, VoiceFormattedBlock, VoiceLanguageMode, VoiceNoteRecord,
} from "./voice.ts"
import { MicrophoneIcon } from "./editor-icons.tsx"
import { shortVoiceModel } from "./voice-model.ts"
export { MicrophoneIcon, type MicrophoneIconProps } from "./editor-icons.tsx"
export { shortVoiceModel } from "./voice-model.ts"

// --- Copy and formatting --------------------------------------------------------------------

export type VoiceSample = {
  id: string
  /** Button label, e.g. "EN + 中文 mixed". */
  label: string
  /** Verbatim ASR-style transcript, fillers and missing punctuation included. */
  text: string
}

const LANGUAGE_OPTIONS: { value: VoiceLanguageMode; label: string; hint?: string }[] = [
  { value: "auto", label: "Auto · EN + 中文", hint: "English and Chinese together" },
  { value: "en", label: "English" },
  { value: "zh", label: "中文" },
]

const plural = /* @__PURE__ */ new Intl.PluralRules("en")
const counted = (count: number, one: string, other: string) => `${count} ${plural.select(count) === "one" ? one : other}`

/** "EN + 中文", "English" or "中文" for the detected languages. */
export function formatVoiceLanguages(languages: readonly VoiceDetectedLanguage[] | undefined): "EN + 中文" | "中文" | "English" | "" {
  const english = Boolean(languages?.includes("en"))
  const chinese = Boolean(languages?.includes("zh"))
  return english && chinese ? "EN + 中文" : chinese ? "中文" : english ? "English" : ""
}

/** m:ss for an elapsed or recorded duration. */
export function formatVoiceClock(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

const polishLabel = (count: number) => counted(count, "polish edit", "polish edits")

const KIND_LABEL: Record<VoiceCorrection["kind"], (count: number) => string> = {
  filler: count => counted(count, "filler removed", "fillers removed"),
  punctuation: count => counted(count, "punctuation fix", "punctuation fixes"),
  spacing: count => counted(count, "spacing fix", "spacing fixes"),
  spelling: count => counted(count, "recognition fix", "recognition fixes"),
  structure: count => counted(count, "structure change", "structure changes"),
}
const KIND_ORDER: VoiceCorrection["kind"][] = ["filler", "spelling", "spacing", "punctuation", "structure"]

type EngineTone = "ready" | "busy" | "fallback" | "offline" | "neutral"

function engineSummary(status: VoiceEngineStatus | null): { label: string; tone: EngineTone; title: string; body: string } {
  if (!status) return { label: "Checking engine", tone: "neutral", title: "Speech engine", body: "Checking for the local speech server." }
  const formatter = status.formatterModel
    ? ` Formatting uses ${status.formatterMode === "local-llm" ? `${shortVoiceModel(status.formatterModel)}, a local language model` : "built-in bilingual rules"}.`
    : ""
  switch (status.kind) {
    case "local-mlx":
      return status.loading
        ? { label: status.label, tone: "busy", title: "Local speech engine", body: `${shortVoiceModel(status.model)} is loading on this device. Recording starts when it is ready.${formatter}` }
        : { label: status.label, tone: "ready", title: "Local speech engine", body: `Runs on this device with ${shortVoiceModel(status.model)}. Audio stays private, at zero cloud cost.${formatter}` }
    case "browser-on-device":
      return { label: status.label, tone: "ready", title: "On-device browser speech", body: "Uses your browser's on-device recognizer. Audio stays local." }
    case "browser-managed":
      return { label: status.label, tone: "fallback", title: "Browser speech fallback", body: "The local speech server is not running, so your browser may send audio to its speech service. Start the server with npm run voice:server." }
    case "external":
      return { label: status.label, tone: "ready", title: "External speech engine", body: `Connected to ${status.label}${status.model ? ` (${shortVoiceModel(status.model)})` : ""}.${formatter}` }
    case "sample":
      return status.label === "Sample audio"
        ? { label: status.label, tone: "neutral", title: "Sample audio", body: "Plays a prepared transcript. No microphone is used." }
        : { label: status.label, tone: "ready", title: "Local speech engine", body: `${status.label} was transcribed on this device.` }
    default:
      return { label: status.label, tone: "offline", title: "Speech engine offline", body: status.error ?? "Start the local voice server with npm run voice:server." }
  }
}

// --- Formatted preview ------------------------------------------------------------------------

type BlockGroup =
  | { kind: "single"; block: VoiceFormattedBlock; index: number }
  | { kind: "bullet" | "numbered" | "check"; items: { block: VoiceFormattedBlock; index: number }[] }

function groupBlocks(blocks: readonly VoiceFormattedBlock[]): BlockGroup[] {
  const groups: BlockGroup[] = []
  blocks.forEach((block, index) => {
    const kind = block.type === "bulletListItem" ? "bullet" : block.type === "numberedListItem" ? "numbered" : block.type === "checkListItem" ? "check" : null
    if (!kind) { groups.push({ kind: "single", block, index }); return }
    const last = groups.at(-1)
    if (last && last.kind === kind) last.items.push({ block, index })
    else groups.push({ kind, items: [{ block, index }] })
  })
  return groups
}

type LinkProps = { linked: number | null; onLink?: (index: number | null) => void; split?: boolean }

function blockAttributes(block: VoiceFormattedBlock, index: number, { linked, onLink, split }: LinkProps) {
  return {
    "data-voice-block-id": block.id,
    "data-voice-block-type": block.type,
    ...(block.type === "heading" ? { "data-level": block.level === 3 ? 3 : 2 } : {}),
    ...(split ? { "data-index": index + 1 } : {}),
    ...(split && linked === index ? { "data-linked": "" } : {}),
    ...(split && onLink ? { onPointerEnter: () => onLink(index), onPointerLeave: () => onLink(null) } : {}),
  }
}

/** Structured voice blocks in the note's own typography. Checklist boxes stay interactive. */
export function VoiceFormattedPreview({
  blocks, docRef, hidden, split, checks, onCheck, linked = null, onLink, id, labelledBy, textJustify = "fast-justify",
}: {
  blocks: readonly VoiceFormattedBlock[]
  docRef?: RefObject<HTMLDivElement | null>
  hidden?: boolean
  split?: boolean
  checks?: Readonly<Record<string, boolean>>
  onCheck?: (blockId: string, checked: boolean) => void
  linked?: number | null
  onLink?: (index: number | null) => void
  id?: string
  labelledBy?: string
  textJustify?: TextJustifyMode
}) {
  const innerRef = useRef<HTMLDivElement | null>(null)
  const assignRef = (element: HTMLDivElement | null) => {
    innerRef.current = element
    if (docRef) docRef.current = element
  }
  useLayoutEffect(() => {
    const el = innerRef.current
    if (!el || hidden || textJustify === "left") return
    let activeCleanup: (() => void) | undefined
    const apply = () => {
      activeCleanup?.()
      activeCleanup = undefined
      const effective = effectiveJustificationForElement(el, textJustify)
      if (effective === "left") return
      const targets = Array.from(el.querySelectorAll<HTMLElement>("p, blockquote"))
      if (!targets.length) return
      const cleanups = targets.map(target => applyFastJustifyToElement(target, effective))
      activeCleanup = () => {
        for (const cleanup of cleanups) cleanup()
      }
    }
    apply()
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply)
    resize?.observe(el)
    return () => {
      resize?.disconnect()
      activeCleanup?.()
    }
  }, [blocks, textJustify, hidden, split])

  const link: LinkProps = { linked, onLink, split }
  return <div ref={assignRef} id={id} className="one-voice-doc" hidden={hidden} data-split={split ? "" : undefined}
    aria-labelledby={labelledBy}>
    {groupBlocks(blocks).map(group => {
      if (group.kind === "single") {
        const { block, index } = group
        const attributes = blockAttributes(block, index, link)
        if (block.type === "heading") return block.level === 3
          ? <h3 key={block.id} {...attributes}>{block.text}</h3>
          : <h2 key={block.id} {...attributes}>{block.text}</h2>
        if (block.type === "quote") return <blockquote key={`${block.id}-${textJustify}`} {...attributes}>{block.text}</blockquote>
        return <p key={`${block.id}-${textJustify}`} {...attributes}>{block.text}</p>
      }
      const items = group.items.map(({ block, index }) => {
        const attributes = blockAttributes(block, index, link)
        if (group.kind !== "check") return <li key={block.id} {...attributes}>{block.text}</li>
        const checked = checks?.[block.id] ?? Boolean(block.checked)
        return <li key={block.id} {...attributes} data-checked={checked ? "true" : undefined}>
          <label>
            <input type="checkbox" checked={checked} onChange={event => onCheck?.(block.id, event.currentTarget.checked)}
              data-voice-marker="" />
            <span>{block.text}</span>
          </label>
        </li>
      })
      const key = group.items[0].block.id
      return group.kind === "numbered" ? <ol key={key}>{items}</ol> : <ul key={key} data-list={group.kind}>{items}</ul>
    })}
  </div>
}

/** The raw transcript cut at each block's source span, so Split view can pair raw and formatted text. */
function rawSegments(raw: string, blocks: readonly VoiceFormattedBlock[]) {
  const spans = blocks.map((block, index) => ({ span: block.sourceSpan, index }))
    .filter((entry): entry is { span: NonNullable<VoiceFormattedBlock["sourceSpan"]>; index: number } => Boolean(entry.span))
    .sort((a, b) => a.span.start - b.span.start)
  if (!spans.length) return null
  const segments: { text: string; index: number | null }[] = []
  let cursor = 0
  for (const { span, index } of spans) {
    if (span.start < cursor || span.end > raw.length || raw.slice(span.start, span.end) !== span.rawText) return null
    if (span.start > cursor) segments.push({ text: raw.slice(cursor, span.start), index: null })
    segments.push({ text: raw.slice(span.start, span.end), index })
    cursor = span.end
  }
  if (cursor < raw.length) segments.push({ text: raw.slice(cursor), index: null })
  return segments
}

// --- Small controls ---------------------------------------------------------------------------

/** Stacks both labels in one grid cell so a label swap never changes the button's width. */
function Swap({ active, children }: { active: number; children: ReactNode[] }) {
  return <span className="one-swap">
    {children.map((child, index) => <span key={index} aria-hidden={index === active ? undefined : true}
      data-active={index === active ? "" : undefined}>{child}</span>)}
  </span>
}

function LevelMeter({ subscribe }: { subscribe: UseVoiceNoteController["subscribeAudioLevel"] }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([])
  useEffect(() => {
    const reduced = typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)") : null
    let last = 0
    return subscribe((level, bands) => {
      const now = performance.now()
      // Reduced motion steps the meter at 4 Hz instead of every frame.
      if (reduced?.matches && now - last < 250 && level > 0) return
      last = now
      bars.current.forEach((bar, index) => {
        if (!bar) return
        const position = index / 19
        const shaped = bands?.[index] ?? level * Math.exp(-Math.pow((position - 0.32) / 0.42, 2))
        const value = Math.max(0, Math.min(1, shaped))
        bar.style.transform = `scaleY(${(0.12 + 0.88 * value).toFixed(3)})`
        bar.toggleAttribute("data-peak", value > 0.85)
      })
    })
  }, [subscribe])
  return <span className="one-meter" aria-hidden="true">
    {Array.from({ length: 20 }, (_, index) => <span key={index} className="corner-round" ref={el => { bars.current[index] = el }} />)}
  </span>
}

function LanguagePicker({ value, onChange, disabled }: { value: VoiceLanguageMode; onChange: (mode: VoiceLanguageMode) => void; disabled?: boolean }) {
  const current = LANGUAGE_OPTIONS.find(option => option.value === value) ?? LANGUAGE_OPTIONS[0]
  return <DropdownMenu>
    <DropdownMenuTrigger asChild disabled={disabled}>
      <Button type="button" variant="ghost" className="one-voice-language" aria-label={`Dictation language: ${current.label}`}>
        <span>{current.label}</span><ChevronDown size={14} />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuRadioGroup value={value} onValueChange={next => onChange(next as VoiceLanguageMode)}>
        {LANGUAGE_OPTIONS.map(option => <DropdownMenuRadioItem key={option.value} value={option.value}>
          <span className="one-menu-option"><span>{option.label}</span>{option.hint && <span className="one-menu-hint">{option.hint}</span>}</span>
        </DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
}

function AutoFormatSwitch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return <Tooltip>
    <TooltipTrigger asChild>
      <button type="button" role="switch" aria-checked={on} className="one-switch" onClick={() => onChange(!on)}>
        <span className="one-switch-track corner-round" aria-hidden="true"><span className="one-switch-thumb corner-round" /></span>
        <span>{AI_LABELS.voiceAuto}</span>
      </button>
    </TooltipTrigger>
    <TooltipContent>Polish and structure automatically when recording stops</TooltipContent>
  </Tooltip>
}

function PolishDetails({ corrections, formatMode, formatModel, inferenceMs, id, hidden }: {
  corrections: readonly VoiceCorrection[]
  formatMode: "local-llm" | "heuristic" | null
  formatModel: string | null
  inferenceMs: number | null
  id: string
  hidden: boolean
}) {
  const [expanded, setExpanded] = useState<Partial<Record<VoiceCorrection["kind"], boolean>>>({})
  const time = inferenceMs === null ? "" : inferenceMs >= 1000 ? ` in ${(inferenceMs / 1000).toFixed(1)} s` : ` in ${Math.round(inferenceMs)} ms`
  const engine = formatMode === "local-llm" ? `${shortVoiceModel(formatModel ?? "") || "the local model"}, on this device` : "built-in bilingual rules"
  return <div id={id} className="one-polish" hidden={hidden}>
    <p className="one-polish-engine">Formatted by {engine}{time}. Your raw transcript is kept word for word.</p>
    {KIND_ORDER.map(kind => {
      const entries = corrections.filter(entry => entry.kind === kind)
      if (!entries.length) return null
      const open = expanded[kind] || entries.length <= 6
      const shown = kind === "structure" ? [] : open ? entries : entries.slice(0, 6)
      return <div key={kind} className="one-polish-kind">
        <p>{KIND_LABEL[kind](entries.length)}</p>
        {shown.length > 0 && <ul>
          {shown.map((entry, index) => <li key={index}>
            {entry.from.trim() && <del>{entry.from.trim()}</del>}
            {entry.from.trim() && entry.to.trim() && <span aria-hidden="true"> → </span>}
            {entry.to.trim() ? <ins>{entry.to.trim()}</ins> : <span className="one-polish-removed">removed</span>}
          </li>)}
        </ul>}
        {kind !== "structure" && !open && <button type="button" className="one-more"
          onClick={() => setExpanded(current => ({ ...current, [kind]: true }))}>{entries.length - 6} more</button>}
      </div>
    })}
  </div>
}

// --- Voice mode -------------------------------------------------------------------------------

export type VoiceModeNotice = { tone: "error" | "info"; message: string }

export type VoiceModeProps = {
  controller: UseVoiceNoteController
  /** Focus goes back here after Discard, Escape on an empty panel, or close. */
  returnFocusRef?: RefObject<HTMLElement | null>
  /** One-click transcripts shown in the empty panel, for demos and quiet rooms. */
  samples?: readonly VoiceSample[]
  sampleMode?: "stream" | "instant"
  /** Name of an audio clip the host is transcribing, shown as progress. */
  pendingClip?: string | null
  notice?: VoiceModeNotice | null
  announce?: (message: string, priority?: "polite" | "assertive") => void
  /** Checklist boxes ticked in the preview, keyed by block ID, so the host can insert them ticked. */
  onCheckedChange?: (checks: Readonly<Record<string, boolean>>) => void
  /** Active format transition style ("siri-wave" | "gemini" | "blueprint"). Default "siri-wave"; legacy "siri" and "waves" run "siri-wave". */
  formatTransition?: FormatTransitionStyleInput
  /** Paragraph justification treatment for the formatted preview. Default "fast-justify". */
  textJustify?: TextJustifyMode
  /** Explicit theme override for transition palettes. */
  theme?: "light" | "dark"
  id?: string
  label?: string
}

const TABS: { value: VoiceReviewTab; label: string }[] = [
  { value: "formatted", label: "Formatted" },
  { value: "raw", label: "Raw" },
  { value: "split", label: "Split" },
]

function originOfElement(el: HTMLElement | null): FormatTransitionOrigin | undefined {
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

/**
 * Voice Mode: capture with a live meter, verbatim raw transcript, local formatting, Formatted /
 * Raw / Split review with the active format transition, and commit into the note. State comes
 * from `useVoiceNote`; the host owns insertion through the hook's callbacks.
 */
export function VoiceMode({
  controller: voice, returnFocusRef, samples, sampleMode = "stream", pendingClip, notice, announce, onCheckedChange,
  formatTransition = "siri-wave", textJustify = "fast-justify", theme,
  id, label = "Voice note",
}: VoiceModeProps) {
  const uid = useId()
  const panelId = id ?? `${uid}-voice`
  const stageId = `${uid}-stage`
  const engineNoteId = `${uid}-engine`
  const polishId = `${uid}-polish`
  const rawLabelId = `${uid}-raw-label`
  const formattedLabelId = `${uid}-formatted-label`
  const panelRef = useRef<HTMLElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const rawRef = useRef<HTMLElement | null>(null)
  const formattedRef = useRef<HTMLDivElement>(null)
  const primaryRef = useRef<HTMLButtonElement>(null)
  const retryRef = useRef<HTMLButtonElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const tabRefs = useRef<Partial<Record<VoiceReviewTab, HTMLButtonElement | null>>>({})
  const runRef = useRef<FormatTransitionHandle | null>(null)
  const anticipationRef = useRef<SiriWaveAnticipationHandle | null>(null)
  const pendingHandoffRef = useRef<SiriWaveHandoff | null>(null)
  const triggerOriginRef = useRef<FormatTransitionOrigin | undefined>(undefined)
  const pendingMorph = useRef<FormatTransitionDirection | null>(null)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [engineOpen, setEngineOpen] = useState(false)
  const [polishOpen, setPolishOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [linked, setLinked] = useState<number | null>(null)
  const [slowFinish, setSlowFinish] = useState(false)
  const [checks, setChecks] = useState<{ blocks: readonly VoiceFormattedBlock[]; map: Record<string, boolean> }>(
    () => ({ blocks: voice.formattedBlocks, map: {} }))

  // Legacy "siri" and "waves" run the content-only "siri-wave" engine.
  const transitionStyle = normalizeFormatTransitionStyle(formatTransition)
  const { phase, reviewTab, formattedBlocks } = voice
  const connecting = phase === "connecting"
  const live = phase === "recording" || phase === "finishing" || connecting
  const transforming = phase === "transforming"
  const reviewing = phase === "review" || transforming
  const ready = !live && !reviewing
  const rawText = voice.rawEdited || voice.rawOriginal
  const hasBlocks = formattedBlocks.length > 0
  const languages = formatVoiceLanguages(voice.detectedLanguages)
  const engine = engineSummary(voice.engineStatus)
  const controlledChecks = voice.checkOverrides
  const checkMap = controlledChecks ?? (checks.blocks === formattedBlocks ? checks.map : {})
  if (!controlledChecks && checks.blocks !== formattedBlocks) setChecks({ blocks: formattedBlocks, map: {} })

  useEffect(() => { onCheckedChange?.(checkMap) }, [checkMap]) // eslint-disable-line react-hooks/exhaustive-deps
  // A take that waits on the microphone or the server for long says so instead of sitting silent.
  useEffect(() => {
    setSlowFinish(false)
    if (phase !== "finishing") return
    const timer = setTimeout(() => setSlowFinish(true), 8000)
    return () => clearTimeout(timer)
  }, [phase])
  useEffect(() => () => {
    clearTimeout(copiedTimer.current)
    anticipationRef.current?.cancel()
    anticipationRef.current = null
    runRef.current?.cancel()
    runRef.current = null
  }, [])
  useEffect(() => {
    void loadTransition(transitionStyle)
    anticipationRef.current?.cancel()
    anticipationRef.current = null
    runRef.current?.settle()
    runRef.current = null
  }, [transitionStyle])
  useEffect(() => {
    const doc = panelRef.current?.ownerDocument ?? document
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      if (!runRef.current && !anticipationRef.current) return
      event.preventDefault()
      settleDraft()
    }
    doc.addEventListener("keydown", onDocumentKeyDown, true)
    return () => { doc.removeEventListener("keydown", onDocumentKeyDown, true) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // --- Format Transition ---
  const settleDraft = () => {
    anticipationRef.current?.cancel()
    anticipationRef.current = null
    const run = runRef.current
    runRef.current = null
    run?.settle()
  }
  const play = (direction: FormatTransitionDirection, durationMs?: number) => {
    const stageEl = stageRef.current
    const rawEl = rawRef.current
    const formattedEl = formattedRef.current
    if (!stageEl || !rawEl || !formattedEl || !voice.formattedBlocks.length) return
    runRef.current?.cancel()
    const handoff = pendingHandoffRef.current
    pendingHandoffRef.current = null
    const origin = triggerOriginRef.current ?? handoff?.origin
    triggerOriginRef.current = undefined
    // Content only: the engine mounts inside the stage and moves the preview's words and markers.
    if (!transitionReady(transitionStyle)) return
    const handle = runLoadedTransition(transitionStyle, {
      stageEl, rawEl, formattedEl, direction,
      rawTranscript: rawText,
      formattedBlocks: voice.formattedBlocks,
      detectedLanguages: voice.detectedLanguages,
      origin,
      pressure: handoff?.pressure,
      siriWaveHandoff: handoff,
      theme,
      ...(durationMs ? { durationMs } : {}),
    })
    runRef.current = handle
    void handle.finished.then(() => { if (runRef.current === handle) runRef.current = null })
  }

  const seenRun = useRef(voice.blueprintRunId)
  useLayoutEffect(() => {
    if (voice.blueprintRunId === seenRun.current) return
    seenRun.current = voice.blueprintRunId
    if (voice.blueprintRunId > 0 && phase === "review") play("raw-to-formatted")
  }, [voice.blueprintRunId]) // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const direction = pendingMorph.current
    pendingMorph.current = null
    if (direction) play(direction)
  }, [reviewTab]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- Focus ---
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement
      if (active && active !== document.body && active !== returnFocusRef?.current) return
      if (voice.phase === "review" || voice.phase === "transforming") {
        (voice.reviewTab === "raw" ? textareaRef.current : tabRefs.current[voice.reviewTab])?.focus()
      } else if (voice.phase === "error") {
        (retryRef.current ?? primaryRef.current)?.focus()
      } else primaryRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const previousPhase = useRef(phase)
  useEffect(() => {
    const before = previousPhase.current
    previousPhase.current = phase
    if (before === phase) return
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement
      const lost = !active || active === document.body
      if (!lost && !(active === primaryRef.current && (before === "recording" || before === "finishing"))) return
      if (phase === "review" || phase === "transforming") {
        (voice.reviewTab === "raw" ? textareaRef.current : tabRefs.current[voice.reviewTab])?.focus()
      } else if (phase === "error") {
        (retryRef.current ?? primaryRef.current)?.focus()
      } else if (phase === "idle") primaryRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [phase]) // eslint-disable-line react-hooks/exhaustive-deps

  const returnFocus = () => requestAnimationFrame(() => returnFocusRef?.current?.focus())

  // --- Actions ---
  const selectTab = (tab: VoiceReviewTab, viaKeyboard = false) => {
    if (tab === reviewTab) return
    settleDraft()
    setLinked(null)
    if (!viaKeyboard && hasBlocks && !voice.isFormatStale && phase === "review") {
      if (reviewTab === "raw" && tab === "formatted") pendingMorph.current = "raw-to-formatted"
      else if (reviewTab === "formatted" && tab === "raw") pendingMorph.current = "formatted-to-raw"
    }
    voice.setReviewTab(tab)
  }

  const onTabKey = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const index = TABS.findIndex(tab => tab.value === reviewTab)
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl"
    const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[event.key]
    let next: number | null = null
    if (step) next = (index + step + TABS.length) % TABS.length
    else if (event.key === "Home") next = 0
    else if (event.key === "End") next = TABS.length - 1
    if (next === null) return
    event.preventDefault()
    const tab = TABS[next].value
    selectTab(tab, true)
    tabRefs.current[tab]?.focus()
  }

  const discard = () => {
    settleDraft()
    voice.discardDraft()
    returnFocus()
  }

  const close = () => {
    settleDraft()
    voice.close()
    returnFocus()
  }

  const commit = (mode: "formatted" | "raw") => {
    settleDraft()
    if (mode === "formatted") voice.commitFormatted()
    else voice.commitRaw()
  }

  const copyRaw = async () => {
    try {
      await navigator.clipboard.writeText(rawText)
      setCopied(true)
      announce?.("Raw transcript copied.")
      clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => setCopied(false), 1600)
    } catch {
      announce?.("Could not copy. Select the raw text and copy it.", "assertive")
    }
  }

  const onPanelKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented) return
    if (runRef.current) {
      settleDraft()
      if (event.key === "Escape") { event.preventDefault(); return }
    }
    if (event.key !== "Escape") return
    if (phase === "recording" || phase === "connecting") { event.preventDefault(); voice.stopRecording(); return }
    if (ready && !pendingClip) { event.preventDefault(); close() }
  }

  const onCheck = (blockId: string, checked: boolean) => {
    if (voice.setCheckOverride) {
      voice.setCheckOverride(blockId, checked)
    } else {
      setChecks(current => ({ blocks: current.blocks, map: { ...current.map, [blockId]: checked } }))
    }
  }

  // --- Render pieces ---
  const segments = reviewTab === "split" && hasBlocks && !voice.isFormatStale ? rawSegments(rawText, formattedBlocks) : null
  const busyPrimary = phase === "finishing" || phase === "connecting" || transforming
  const showDirty = voice.isRawDirty || voice.isFormatStale
  const error = voice.error ?? (notice?.tone === "error" ? { message: notice.message } : null)
  const isUploadRetry = Boolean(voice.error?.recoverable && voice.error.retry === "upload")
  const partialRetryText = voice.longAudioProgress?.finalText.trim() || voice.interimText.trim()
  const keptRetryText = isUploadRetry
    ? (partialRetryText ? joinVoiceTranscripts(rawText, partialRetryText) : rawText.trim())
    : ""
  const hasKeptWork = hasDraftText(voice) || isUploadRetry

  const rawEditor = <>
    <textarea ref={element => { textareaRef.current = element; if (reviewTab === "raw") rawRef.current = element }}
      className="one-voice-raw" value={voice.rawEdited} rows={6} spellCheck={false} aria-labelledby={rawLabelId}
      readOnly={transforming} onChange={event => voice.editRaw(event.currentTarget.value)} />
    {showDirty && !transforming && <div className="one-voice-dirty">
      <span>{voice.isRawDirty ? "Raw transcript edited." : "The formatted note is out of date."}</span>
      <Button type="button" variant="secondary" onClick={() => { settleDraft(); voice.transformNow() }}>
        <Sparkles size={16} />Format again
      </Button>
      {voice.isRawDirty && <Button type="button" variant="ghost" onClick={() => voice.resetRaw()}>
        <RotateCcw size={16} />Reset raw
      </Button>}
    </div>}
  </>

  let stage: ReactNode
  if (pendingClip && !live && !reviewing) {
    stage = <p className="one-voice-progress"><LoaderCircle size={16} className="one-spin" />Transcribing {pendingClip} with the local speech model.</p>
  } else if (ready) {
    stage = <div className="one-voice-ready">
      {error ? <>
        <p className="one-voice-error">
          <CircleAlert size={16} />
          <span>{error.message}</span>
          {voice.error?.recoverable && !isUploadRetry && <Button ref={retryRef} type="button" variant="ghost" onClick={() => voice.resumeRecording()}>Resume</Button>}
        </p>
        {isUploadRetry && <div className="one-voice-samples" role="group" aria-label="Recording recovery">
          <Button ref={retryRef} type="button" variant="secondary" onClick={() => voice.resumeRecording()}>Try again</Button>
          {voice.error?.audio && <Button type="button" variant="ghost"
            onClick={() => saveAudioBlob(voice.error!.audio!, announce)}>
            Save audio
          </Button>}
          {keptRetryText && voice.reviewKeptText && <Button type="button" variant="ghost"
            onClick={() => voice.reviewKeptText?.()}>
            Review text
          </Button>}
        </div>}
        {keptRetryText && <p className="one-voice-pending-raw">{keptRetryText}</p>}
      </>
        : <p className="one-voice-hint">Speak in English, 中文, or both.</p>}
      {!isUploadRetry && samples?.length ? <div className="one-voice-samples" role="group" aria-label="Sample transcripts">
        <span>Try a sample</span>
        {samples.map(sample => <Button key={sample.id} type="button" variant="secondary"
          onClick={() => voice.loadSampleTranscript(sample.text, { mode: sampleMode })}>{sample.label}</Button>)}
      </div> : null}
    </div>
  } else if (live) {
    const final = voice.rawOriginal
    stage = <div className="one-voice-live" aria-live="off">
      {final || voice.interimText ? <p>
        {final && <span>{final}{voice.interimText ? "\n" : ""}</span>}
        {voice.interimText && <span className="one-voice-interim">{voice.interimText}</span>}
      </p> : <p className="one-voice-hint">
        {connecting
          ? "Connecting to microphone…"
          : phase === "finishing" ? "Finishing the transcript." : "Listening. Speak in English, 中文, or both."}
      </p>}
      {(slowFinish || (connecting && voice.isConnectionSlow)) && (
        <p className="one-voice-hint one-voice-slow">
          {connecting
            ? "Waiting for the browser microphone prompt. Allow microphone access or select Cancel."
            : "This is taking longer than usual. Keep waiting, or select Cancel and record again."}
        </p>
      )}
    </div>
  } else if (transforming) {
    stage = <div className="one-voice-transforming">
      <p className="one-voice-progress"><LoaderCircle size={16} className="one-spin" />
        {voice.engineStatus?.formatterMode === "local-llm" && voice.engineStatus.formatterModel
          ? `Structuring with ${shortVoiceModel(voice.engineStatus.formatterModel)} on this device.`
          : "Structuring your transcript."}
      </p>
      <p className="one-voice-pending-raw">{rawText}</p>
    </div>
  } else if (reviewTab === "formatted") {
    stage = <>
      <div ref={element => { rawRef.current = element }} className="one-voice-raw-source" hidden>{rawText}</div>
      {hasBlocks
        ? <VoiceFormattedPreview blocks={formattedBlocks} docRef={formattedRef} checks={checkMap} onCheck={onCheck} textJustify={textJustify} />
        : <p className="one-voice-hint">Nothing to format yet. Select Format to structure the raw transcript.</p>}
    </>
  } else if (reviewTab === "raw") {
    stage = <div className="one-voice-column">
      <span id={rawLabelId} className="one-voice-label">Raw transcript, exactly as recognized</span>
      {rawEditor}
      {hasBlocks && <VoiceFormattedPreview blocks={formattedBlocks} docRef={formattedRef} hidden checks={checkMap} textJustify={textJustify} />}
    </div>
  } else {
    stage = <div className="one-voice-split">
      <div className="one-voice-column">
        <span id={rawLabelId} className="one-voice-label">Raw transcript</span>
        <div ref={element => { rawRef.current = element }} className="one-voice-segments" aria-labelledby={rawLabelId}>
          {segments ? segments.map((segment, index) => segment.index === null
            ? <span key={index} className="one-voice-gap">{segment.text}</span>
            : <span key={index} className="one-voice-segment" data-index={segment.index + 1}
              data-linked={linked === segment.index ? "" : undefined}
              onPointerEnter={() => setLinked(segment.index)} onPointerLeave={() => setLinked(null)}>{segment.text}</span>)
            : rawText}
        </div>
        {showDirty && <div className="one-voice-dirty">
          <span>{voice.isRawDirty ? "Raw transcript edited." : "The formatted note is out of date."}</span>
          <Button type="button" variant="secondary" onClick={() => { settleDraft(); voice.transformNow() }}><Sparkles size={16} />Format again</Button>
        </div>}
      </div>
      <div className="one-voice-column">
        <span id={formattedLabelId} className="one-voice-label">Formatted note</span>
        {hasBlocks
          ? <VoiceFormattedPreview blocks={formattedBlocks} docRef={formattedRef} split checks={checkMap} onCheck={onCheck}
            linked={linked} onLink={segments ? setLinked : undefined} labelledBy={formattedLabelId} textJustify={textJustify} />
          : <p className="one-voice-hint">Nothing to format yet.</p>}
      </div>
    </div>
  }

  let footer: ReactNode
  if (live) {
    footer = <>
      <Button type="button" variant="ghost" onClick={discard}>Cancel</Button>
      <Button type="button" ref={primaryRef} aria-busy={phase === "finishing" || connecting || undefined}
        aria-disabled={phase === "finishing" || connecting || undefined}
        aria-label={phase === "recording" ? undefined : connecting ? "Connecting to microphone" : "Finishing recording"}
        onClick={() => { if (phase === "recording") voice.stopRecording() }}>
        {phase === "finishing" || connecting ? <LoaderCircle size={16} className="one-spin" /> : <CircleStop size={16} />}
        <Swap active={connecting ? 3 : phase === "finishing" ? 2 : voice.autoFormat ? 0 : 1}>{["Stop & format", "Stop", "Finishing", "Connecting…"]}</Swap>
      </Button>
    </>
  } else if (reviewing) {
    const needsTransform = !hasBlocks || voice.isFormatStale
    const formattedDisabled = busyPrimary || voice.isFormatStale
    footer = <>
      <Button type="button" variant="ghost" onClick={discard}>Discard</Button>
      <span className="one-voice-footer-end">
        {hasBlocks && needsTransform && <Button type="button" variant="secondary" aria-disabled={transforming || undefined}
          onClick={() => { if (!transforming) { settleDraft(); voice.transformNow() } }}><Sparkles size={16} />Format again</Button>}
        <Button type="button" variant={hasBlocks && !voice.isFormatStale ? "ghost" : "secondary"} aria-disabled={transforming || undefined}
          onClick={() => { if (!transforming) commit("raw") }}>Insert raw text</Button>
        {hasBlocks
          ? <Button type="button" ref={primaryRef} aria-busy={transforming || undefined} aria-disabled={formattedDisabled || undefined}
            title={voice.isFormatStale ? "Format again to include your raw edits before inserting" : undefined}
            onClick={() => { if (!formattedDisabled) commit("formatted") }}>
            {transforming ? <LoaderCircle size={16} className="one-spin" /> : <Check size={16} />}Insert formatted note
          </Button>
          : <Button type="button" ref={primaryRef} aria-busy={transforming || undefined} aria-disabled={transforming || undefined}
            onClick={() => { if (!transforming) voice.transformNow() }}>
            {transforming ? <LoaderCircle size={16} className="one-spin" /> : <Sparkles size={16} />}
            <Swap active={transforming ? 1 : 0}>{["Format", "Formatting…"]}</Swap>
          </Button>}
      </span>
    </>
  } else {
    footer = <>
      {isUploadRetry ? <Button type="button" variant="ghost" onClick={discard}>Discard</Button> : <span />}
      <Button type="button" ref={primaryRef} aria-disabled={pendingClip ? true : undefined}
        onClick={() => { if (!pendingClip) voice.startRecording() }}>
        <MicrophoneIcon size={16} />{error ? "Record again" : "Record"}
      </Button>
    </>
  }

  const compactErrorStage = Boolean(ready && error && !samples?.length && !pendingClip && !keptRetryText)

  return <TooltipProvider>
    <section ref={panelRef} id={panelId} className="one-voice" aria-label={label} data-voice-phase={phase}
      data-voice-tab={reviewing ? reviewTab : undefined} onKeyDown={onPanelKey}>
      <div className="one-voice-bar">
        <div className="one-voice-bar-start">
          {live ? <span className="one-voice-live-cluster">
            <span className="one-live-dot corner-round" aria-hidden="true"><span className="one-live-halo corner-round" /></span>
            <LevelMeter subscribe={voice.subscribeAudioLevel} />
            <span className="one-timer" aria-label={`Recorded ${formatVoiceClock(voice.elapsedMs)}`}>{formatVoiceClock(voice.elapsedMs)}</span>
            <span className="one-voice-state">{connecting ? "Connecting" : phase === "finishing" ? "Finishing" : "Recording"}</span>
          </span> : reviewing ? <div className="one-tabs" role="tablist" aria-label="Transcript view">
            {TABS.map(tab => <button key={tab.value} type="button" role="tab" id={`${uid}-tab-${tab.value}`}
              ref={element => { tabRefs.current[tab.value] = element }}
              aria-selected={reviewTab === tab.value} aria-controls={stageId} tabIndex={reviewTab === tab.value ? 0 : -1}
              onClick={() => selectTab(tab.value)} onKeyDown={onTabKey}>{tab.label}</button>)}
          </div> : <span className="one-voice-title"><MicrophoneIcon size={16} />{label}</span>}
        </div>
        <div className="one-voice-bar-end">
          <LanguagePicker value={voice.languageMode} onChange={voice.setLanguageMode} disabled={live} />
          <button type="button" className="one-engine corner-round" data-tone={engine.tone} aria-expanded={engineOpen}
            aria-controls={engineNoteId} aria-label={`Speech engine: ${engine.label}. Details`}
            onClick={() => setEngineOpen(open => !open)}>
            <span className="one-engine-dot corner-round" aria-hidden="true" />
            <span>{engine.label}</span>
          </button>
          <AutoFormatSwitch on={voice.autoFormat} onChange={voice.setAutoFormat} />
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button type="button" variant="ghost" size="icon" iconTone="primary" data-icon-button="primary" className="one-voice-close"
              aria-label={hasKeptWork ? "Hide voice draft" : "Close voice note"} onClick={close}>
              <X size={16} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{hasKeptWork ? "Hide voice draft" : "Close"}</TooltipContent>
        </Tooltip>
      </div>
      <p id={engineNoteId} className="one-voice-note" hidden={!engineOpen}>
        <strong>{engine.title}.</strong> {engine.body}
      </p>
      {phase === "review" && <div className="one-voice-summary">
        <button type="button" className="one-voice-meta" aria-expanded={polishOpen} aria-controls={polishId}
          onClick={() => setPolishOpen(open => !open)}>
          <span>{[languages, hasBlocks ? polishLabel(voice.correctionBreakdown.total) : "Not formatted"].filter(Boolean).join(" · ")}</span>
          <ChevronDown size={14} className="one-chevron" />
        </button>
        <span className="one-voice-utilities">
          {hasBlocks && <Button type="button" variant="ghost" data-wave-skip=""
            onPointerDown={event => {
              if (!isSiriWaveStyle(transitionStyle) || event.button !== 0) return
              const stageEl = stageRef.current
              const origin = originOfElement(event.currentTarget)
              if (!stageEl || !origin) return
              anticipationRef.current?.cancel()
              // Word-only breath on the preview inside the stage: nothing on the panel or its frame.
              if (!siriWave) return
              anticipationRef.current = siriWave.startSiriWaveAnticipation({
                stageEl, targetEl: formattedRef.current ?? stageEl, origin, pointerEvent: event.nativeEvent, theme,
              })
            }}
            onPointerMove={event => { anticipationRef.current?.update(event.nativeEvent) }}
            onPointerCancel={() => { anticipationRef.current?.cancel(); anticipationRef.current = null }}
            onPointerLeave={event => {
              if (event.buttons === 0 && anticipationRef.current) {
                anticipationRef.current.cancel()
                anticipationRef.current = null
              }
            }}
            onClick={event => {
              const handoff = anticipationRef.current?.release() ?? null
              anticipationRef.current = null
              pendingHandoffRef.current = handoff
              triggerOriginRef.current = originOfElement(event.currentTarget)
              settleDraft()
              voice.replayBlueprint()
            }}>
            <Play size={16} />Replay formatting
          </Button>}
          <Button type="button" variant="ghost" onClick={() => { void copyRaw() }}>
            {copied ? <Check size={16} /> : <Copy size={16} />}<Swap active={copied ? 1 : 0}>{["Copy raw", "Copied"]}</Swap>
          </Button>
          <Button type="button" variant="ghost" onClick={() => { settleDraft(); voice.startRecording() }}>
            <MicrophoneIcon size={16} />Record more
          </Button>
        </span>
      </div>}
      {phase === "review" && <PolishDetails id={polishId} hidden={!polishOpen} corrections={voice.corrections}
        formatMode={voice.formatMode} formatModel={voice.formatModel} inferenceMs={voice.inferenceMs} />}
      {reviewing && error && <p className="one-voice-error one-voice-inline-error">
        <CircleAlert size={16} />
        <span>{error.message}</span>
        {voice.needsReanchor && <Button type="button" variant="ghost" onClick={() => voice.reanchor()}>Use current cursor</Button>}
      </p>}
      <div ref={stageRef} id={stageId} className="one-voice-stage one-bp-stage"
        data-stage-compact={compactErrorStage ? "true" : undefined}
        role={reviewing ? "tabpanel" : undefined}
        aria-labelledby={reviewing ? `${uid}-tab-${reviewTab}` : undefined}
        tabIndex={reviewing && reviewTab === "formatted" ? 0 : undefined}>
        {stage}
      </div>
      <div className="one-voice-footer">{footer}</div>
    </section>
  </TooltipProvider>
}

function hasDraftText(voice: UseVoiceNoteController) {
  return Boolean(voice.rawOriginal.trim() || voice.interimText.trim())
}

function audioFileExtension(type: string) {
  if (/mp4|m4a|aac/u.test(type)) return "mp4"
  if (/ogg/u.test(type)) return "ogg"
  if (/wav/u.test(type)) return "wav"
  if (/mpeg|mp3/u.test(type)) return "mp3"
  if (/flac/u.test(type)) return "flac"
  return "webm"
}

function saveAudioBlob(blob: Blob, announce?: (message: string, priority?: "polite" | "assertive") => void) {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function" || typeof document === "undefined") return
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = `voice-recording.${audioFileExtension(blob.type)}`
  link.style.display = "none"
  document.body.appendChild(link)
  try {
    link.click()
    announce?.("Saved audio recording.")
  } finally {
    link.remove()
    queueMicrotask(() => URL.revokeObjectURL(url))
  }
}

// --- Saved raw transcripts ---------------------------------------------------------------------

export type VoiceTranscriptViewProps = {
  records: readonly VoiceNoteRecord[]
  editable?: boolean
  /** Whether any of the given block IDs is still in the note. */
  hasBlocks?: (blockIds: readonly string[]) => boolean
  onCopy?: (record: VoiceNoteRecord) => void
  onToggleMode?: (record: VoiceNoteRecord) => void
  onReopen?: (record: VoiceNoteRecord) => void
  onDelete?: (record: VoiceNoteRecord) => void
  id?: string
}

function recordTime(createdAt: number) {
  const date = new Date(createdAt)
  const today = new Date().toDateString() === date.toDateString()
  return new Intl.DateTimeFormat(undefined, today
    ? { hour: "numeric", minute: "2-digit" }
    : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date)
}

/** Every verbatim raw transcript saved with the note, with copy, compare and swap actions. */
export function VoiceTranscriptView({ records, editable = true, hasBlocks, onCopy, onToggleMode, onReopen, onDelete, id }: VoiceTranscriptViewProps) {
  const uid = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const remove = (record: VoiceNoteRecord, index: number) => {
    onDelete?.(record)
    requestAnimationFrame(() => {
      const items = listRef.current?.querySelectorAll<HTMLElement>("[data-record-actions] button")
      const next = listRef.current?.children[Math.min(index, (listRef.current?.children.length ?? 1) - 1)]
      const target = next?.querySelector<HTMLElement>("[data-record-actions] button") ?? items?.[0] ?? headingRef.current
      target?.focus()
    })
  }
  return <section id={id} className="one-transcripts" aria-labelledby={`${uid}-title`}>
    <header>
      <h2 id={`${uid}-title`} ref={headingRef} tabIndex={-1}>Raw voice transcripts</h2>
      <p>Exact words as recognized. Formatting and note edits never change them.</p>
    </header>
    {records.length ? <ol ref={listRef}>
      {records.map((record, index) => {
        const time = recordTime(record.createdAt)
        const raw = record.editedRawTranscript ?? record.rawTranscript
        // Read the live note, not the saved mode: note Undo can bring the other version back.
        const live = hasBlocks ? resolveVoiceRecordLiveState(record, blockId => hasBlocks([blockId])) : { mode: null }
        const present = live.mode !== null
        const inRaw = (live.mode ?? record.activeMode) === "raw"
        const toggleLabel = inRaw
          ? present ? "Restore formatted" : "Insert formatted copy"
          : present ? "Revert to raw" : "Insert raw copy"
        const meta = [
          time,
          record.durationMs ? formatVoiceClock(record.durationMs) : "",
          formatVoiceLanguages(record.detectedLanguages),
          record.engine === "sample" ? "Sample audio" : shortVoiceModel(record.engine),
          record.corrections.length ? polishLabel(summarizeVoiceCorrections(record.corrections).total) : "",
          present ? (inRaw ? "Raw text in note" : "Formatted in note") : "Not in note",
        ].filter(Boolean)
        return <li key={record.id}>
          <article aria-labelledby={`${uid}-${record.id}`}>
            <p id={`${uid}-${record.id}`} className="one-transcript-meta">{meta.join(" · ")}</p>
            <p className="one-transcript-raw">{raw}</p>
            {record.editedRawTranscript && record.editedRawTranscript !== record.rawTranscript && <details className="one-transcript-original">
              <summary>Original recognition before edits</summary>
              <p className="one-transcript-raw">{record.rawTranscript}</p>
            </details>}
            <div className="one-transcript-actions" data-record-actions="">
              <Button type="button" variant="ghost" onClick={() => onCopy?.(record)} aria-label={`Copy raw transcript from ${time}`}>
                <Copy size={16} />Copy raw
              </Button>
              {editable && <>
                <Button type="button" variant="ghost" onClick={() => onToggleMode?.(record)}
                  aria-label={`${toggleLabel}, transcript from ${time}`}>
                  <RotateCcw size={16} />{toggleLabel}
                </Button>
                <Button type="button" variant="ghost" onClick={() => onReopen?.(record)}
                  aria-label={`Re-open transcript from ${time} in voice`}>
                  <MicrophoneIcon size={16} />Re-open in voice
                </Button>
                <Button type="button" variant="destructive-ghost" onClick={() => remove(record, index)}
                  aria-label={`Delete voice transcript from ${time}`}>
                  <Trash2 size={16} />Delete
                </Button>
              </>}
            </div>
          </article>
        </li>
      })}
    </ol> : <p className="one-transcripts-empty">No raw transcripts saved with this note.</p>}
  </section>
}

// --- View switch and toast ----------------------------------------------------------------------

/** Formatted | Raw transcript switch for a note that has saved voice transcripts. */
export function NoteViewSwitch({ view, count, onChange, controls }: {
  view: "formatted" | "raw"
  count: number
  onChange: (view: "formatted" | "raw") => void
  controls?: string
}) {
  return <div className="one-view-switch" role="group" aria-label="Note view">
    <button type="button" aria-pressed={view === "formatted"} aria-controls={controls} onClick={() => onChange("formatted")}>Formatted</button>
    <button type="button" aria-pressed={view === "raw"} aria-controls={controls} onClick={() => onChange("raw")}
      aria-label={`Raw transcript, ${counted(count, "recording", "recordings")}`}>
      Raw transcript<span className="one-view-count" aria-hidden="true">{count}</span>
    </button>
  </div>
}

/** A short-lived message with one action. Waits at least 6 s, pauses on hover, focus and hidden tabs. */
export function VoiceUndoToast({ message, actionLabel = "Undo", open = true, onAction, onDismiss, durationMs = 6000 }: {
  message: string
  actionLabel?: string
  open?: boolean
  onAction: () => void
  onDismiss: () => void
  durationMs?: number
}) {
  const [hover, setHover] = useState(false)
  const [focus, setFocus] = useState(false)
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.visibilityState === "hidden")
  const [closing, setClosing] = useState(false)
  const closingRef = useRef(false)
  const exitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const remaining = useRef(Math.max(6000, durationMs))
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss

  const finishDismiss = () => {
    clearTimeout(exitTimer.current)
    exitTimer.current = undefined
    dismiss.current()
  }

  const beginClose = () => {
    if (closingRef.current) return
    closingRef.current = true
    setClosing(true)
    const wait = prefersReducedMotion() ? MOTION.out + 20 : MOTION.exit + 30
    clearTimeout(exitTimer.current)
    exitTimer.current = setTimeout(finishDismiss, wait)
  }

  useEffect(() => {
    if (!open) beginClose()
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => clearTimeout(exitTimer.current), [])

  useEffect(() => {
    const onVisibility = () => setHidden(document.visibilityState === "hidden")
    document.addEventListener("visibilitychange", onVisibility)
    return () => document.removeEventListener("visibilitychange", onVisibility)
  }, [])
  const paused = closing || hover || focus || hidden
  useEffect(() => {
    if (paused) return
    const started = Date.now()
    const timer = setTimeout(beginClose, remaining.current)
    return () => {
      clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (Date.now() - started))
    }
  }, [paused]) // eslint-disable-line react-hooks/exhaustive-deps

  return <div className="one-toast" role="group" aria-label="Notification"
    data-state={closing ? "closed" : "open"} aria-hidden={closing || undefined}
    onAnimationEnd={event => {
      if (closingRef.current && event.target === event.currentTarget && event.animationName.includes("out")) finishDismiss()
    }}
    onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}
    onFocus={() => setFocus(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocus(false) }}>
    <span>{message}</span>
    <Button type="button" variant="ghost" onClick={() => { if (!closingRef.current) onAction() }}>{actionLabel}</Button>
    <Button type="button" variant="ghost" size="icon" iconTone="primary" data-icon-button="primary" aria-label="Dismiss" onClick={beginClose}>
      <X size={16} />
    </Button>
  </div>
}
