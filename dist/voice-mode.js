"use client";

// src/voice-mode.tsx
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState
} from "react";
import { Button } from "@phil8-li/open-design-system/react/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from "@phil8-li/open-design-system/react";
import {
  Check,
  ChevronDown,
  CircleAlert,
  CircleStop,
  Copy,
  LoaderCircle,
  Play,
  RotateCcw,
  Sparkles,
  Trash2,
  X
} from "@phil8-li/open-icon-library/react";
import { isSiriWaveStyle, normalizeFormatTransitionStyle } from "./transition-style.js";
import { loadTransition, runLoadedTransition, siriWave, transitionReady } from "./transition-loader.js";
import { effectiveJustificationForElement } from "./content-options.js";
import { prefersReducedMotion } from "./reduced-motion.js";
import { AI_LABELS, MOTION } from "./editor-ui.js";
import { applyFastJustifyToElement } from "./fast-justify.js";
import { joinVoiceTranscripts } from "./use-voice-note.js";
import { resolveVoiceRecordLiveState, summarizeVoiceCorrections } from "./voice-format.js";
import { MicrophoneIcon } from "./editor-icons.js";
import { shortVoiceModel } from "./voice-model.js";
import { MicrophoneIcon as MicrophoneIcon2 } from "./editor-icons.js";
import { shortVoiceModel as shortVoiceModel2 } from "./voice-model.js";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
var LANGUAGE_OPTIONS = [
  { value: "auto", label: "Auto \xB7 EN + \u4E2D\u6587", hint: "English and Chinese together" },
  { value: "en", label: "English" },
  { value: "zh", label: "\u4E2D\u6587" }
];
var plural = /* @__PURE__ */ new Intl.PluralRules("en");
var counted = (count, one, other) => `${count} ${plural.select(count) === "one" ? one : other}`;
function formatVoiceLanguages(languages) {
  const english = Boolean(languages?.includes("en"));
  const chinese = Boolean(languages?.includes("zh"));
  return english && chinese ? "EN + \u4E2D\u6587" : chinese ? "\u4E2D\u6587" : english ? "English" : "";
}
function formatVoiceClock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1e3));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
var polishLabel = (count) => counted(count, "polish edit", "polish edits");
var KIND_LABEL = {
  filler: (count) => counted(count, "filler removed", "fillers removed"),
  punctuation: (count) => counted(count, "punctuation fix", "punctuation fixes"),
  spacing: (count) => counted(count, "spacing fix", "spacing fixes"),
  spelling: (count) => counted(count, "recognition fix", "recognition fixes"),
  structure: (count) => counted(count, "structure change", "structure changes")
};
var KIND_ORDER = ["filler", "spelling", "spacing", "punctuation", "structure"];
function engineSummary(status) {
  if (!status) return { label: "Checking engine", tone: "neutral", title: "Speech engine", body: "Checking for the local speech server." };
  const formatter = status.formatterModel ? ` Formatting uses ${status.formatterMode === "local-llm" ? `${shortVoiceModel(status.formatterModel)}, a local language model` : "built-in bilingual rules"}.` : "";
  switch (status.kind) {
    case "local-mlx":
      return status.loading ? { label: status.label, tone: "busy", title: "Local speech engine", body: `${shortVoiceModel(status.model)} is loading on this device. Recording starts when it is ready.${formatter}` } : { label: status.label, tone: "ready", title: "Local speech engine", body: `Runs on this device with ${shortVoiceModel(status.model)}. Audio stays private, at zero cloud cost.${formatter}` };
    case "browser-on-device":
      return { label: status.label, tone: "ready", title: "On-device browser speech", body: "Uses your browser's on-device recognizer. Audio stays local." };
    case "browser-managed":
      return { label: status.label, tone: "fallback", title: "Browser speech fallback", body: "The local speech server is not running, so your browser may send audio to its speech service. Start the server with npm run voice:server." };
    case "external":
      return { label: status.label, tone: "ready", title: "External speech engine", body: `Connected to ${status.label}${status.model ? ` (${shortVoiceModel(status.model)})` : ""}.${formatter}` };
    case "sample":
      return status.label === "Sample audio" ? { label: status.label, tone: "neutral", title: "Sample audio", body: "Plays a prepared transcript. No microphone is used." } : { label: status.label, tone: "ready", title: "Local speech engine", body: `${status.label} was transcribed on this device.` };
    default:
      return { label: status.label, tone: "offline", title: "Speech engine offline", body: status.error ?? "Start the local voice server with npm run voice:server." };
  }
}
function groupBlocks(blocks) {
  const groups = [];
  blocks.forEach((block, index) => {
    const kind = block.type === "bulletListItem" ? "bullet" : block.type === "numberedListItem" ? "numbered" : block.type === "checkListItem" ? "check" : null;
    if (!kind) {
      groups.push({ kind: "single", block, index });
      return;
    }
    const last = groups.at(-1);
    if (last && last.kind === kind) last.items.push({ block, index });
    else groups.push({ kind, items: [{ block, index }] });
  });
  return groups;
}
function blockAttributes(block, index, { linked, onLink, split }) {
  return {
    "data-voice-block-id": block.id,
    "data-voice-block-type": block.type,
    ...block.type === "heading" ? { "data-level": block.level === 3 ? 3 : 2 } : {},
    ...split ? { "data-index": index + 1 } : {},
    ...split && linked === index ? { "data-linked": "" } : {},
    ...split && onLink ? { onPointerEnter: () => onLink(index), onPointerLeave: () => onLink(null) } : {}
  };
}
function VoiceFormattedPreview({
  blocks,
  docRef,
  hidden,
  split,
  checks,
  onCheck,
  linked = null,
  onLink,
  id,
  labelledBy,
  textJustify = "fast-justify"
}) {
  const innerRef = useRef(null);
  const assignRef = (element) => {
    innerRef.current = element;
    if (docRef) docRef.current = element;
  };
  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el || hidden || textJustify === "left") return;
    let activeCleanup;
    const apply = () => {
      activeCleanup?.();
      activeCleanup = void 0;
      const effective = effectiveJustificationForElement(el, textJustify);
      if (effective === "left") return;
      const targets = Array.from(el.querySelectorAll("p, blockquote"));
      if (!targets.length) return;
      const cleanups = targets.map((target) => applyFastJustifyToElement(target, effective));
      activeCleanup = () => {
        for (const cleanup of cleanups) cleanup();
      };
    };
    apply();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
    resize?.observe(el);
    return () => {
      resize?.disconnect();
      activeCleanup?.();
    };
  }, [blocks, textJustify, hidden, split]);
  const link = { linked, onLink, split };
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: assignRef,
      id,
      className: "one-voice-doc",
      hidden,
      "data-split": split ? "" : void 0,
      "aria-labelledby": labelledBy,
      children: groupBlocks(blocks).map((group) => {
        if (group.kind === "single") {
          const { block, index } = group;
          const attributes = blockAttributes(block, index, link);
          if (block.type === "heading") return block.level === 3 ? /* @__PURE__ */ jsx("h3", { ...attributes, children: block.text }, block.id) : /* @__PURE__ */ jsx("h2", { ...attributes, children: block.text }, block.id);
          if (block.type === "quote") return /* @__PURE__ */ jsx("blockquote", { ...attributes, children: block.text }, `${block.id}-${textJustify}`);
          return /* @__PURE__ */ jsx("p", { ...attributes, children: block.text }, `${block.id}-${textJustify}`);
        }
        const items = group.items.map(({ block, index }) => {
          const attributes = blockAttributes(block, index, link);
          if (group.kind !== "check") return /* @__PURE__ */ jsx("li", { ...attributes, children: block.text }, block.id);
          const checked = checks?.[block.id] ?? Boolean(block.checked);
          return /* @__PURE__ */ jsx("li", { ...attributes, "data-checked": checked ? "true" : void 0, children: /* @__PURE__ */ jsxs("label", { children: [
            /* @__PURE__ */ jsx(
              "input",
              {
                type: "checkbox",
                checked,
                onChange: (event) => onCheck?.(block.id, event.currentTarget.checked),
                "data-voice-marker": ""
              }
            ),
            /* @__PURE__ */ jsx("span", { children: block.text })
          ] }) }, block.id);
        });
        const key = group.items[0].block.id;
        return group.kind === "numbered" ? /* @__PURE__ */ jsx("ol", { children: items }, key) : /* @__PURE__ */ jsx("ul", { "data-list": group.kind, children: items }, key);
      })
    }
  );
}
function rawSegments(raw, blocks) {
  const spans = blocks.map((block, index) => ({ span: block.sourceSpan, index })).filter((entry) => Boolean(entry.span)).sort((a, b) => a.span.start - b.span.start);
  if (!spans.length) return null;
  const segments = [];
  let cursor = 0;
  for (const { span, index } of spans) {
    if (span.start < cursor || span.end > raw.length || raw.slice(span.start, span.end) !== span.rawText) return null;
    if (span.start > cursor) segments.push({ text: raw.slice(cursor, span.start), index: null });
    segments.push({ text: raw.slice(span.start, span.end), index });
    cursor = span.end;
  }
  if (cursor < raw.length) segments.push({ text: raw.slice(cursor), index: null });
  return segments;
}
function Swap({ active, children }) {
  return /* @__PURE__ */ jsx("span", { className: "one-swap", children: children.map((child, index) => /* @__PURE__ */ jsx(
    "span",
    {
      "aria-hidden": index === active ? void 0 : true,
      "data-active": index === active ? "" : void 0,
      children: child
    },
    index
  )) });
}
function LevelMeter({ subscribe }) {
  const bars = useRef([]);
  useEffect(() => {
    const reduced = typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    let last = 0;
    return subscribe((level, bands) => {
      const now = performance.now();
      if (reduced?.matches && now - last < 250 && level > 0) return;
      last = now;
      bars.current.forEach((bar, index) => {
        if (!bar) return;
        const position = index / 19;
        const shaped = bands?.[index] ?? level * Math.exp(-Math.pow((position - 0.32) / 0.42, 2));
        const value = Math.max(0, Math.min(1, shaped));
        bar.style.transform = `scaleY(${(0.12 + 0.88 * value).toFixed(3)})`;
        bar.toggleAttribute("data-peak", value > 0.85);
      });
    });
  }, [subscribe]);
  return /* @__PURE__ */ jsx("span", { className: "one-meter", "aria-hidden": "true", children: Array.from({ length: 20 }, (_, index) => /* @__PURE__ */ jsx("span", { className: "corner-round", ref: (el) => {
    bars.current[index] = el;
  } }, index)) });
}
function LanguagePicker({ value, onChange, disabled }) {
  const current = LANGUAGE_OPTIONS.find((option) => option.value === value) ?? LANGUAGE_OPTIONS[0];
  return /* @__PURE__ */ jsxs(DropdownMenu, { children: [
    /* @__PURE__ */ jsx(DropdownMenuTrigger, { asChild: true, disabled, children: /* @__PURE__ */ jsxs(Button, { type: "button", variant: "ghost", className: "one-voice-language", "aria-label": `Dictation language: ${current.label}`, children: [
      /* @__PURE__ */ jsx("span", { children: current.label }),
      /* @__PURE__ */ jsx(ChevronDown, { size: 14 })
    ] }) }),
    /* @__PURE__ */ jsx(DropdownMenuContent, { align: "end", children: /* @__PURE__ */ jsx(DropdownMenuRadioGroup, { value, onValueChange: (next) => onChange(next), children: LANGUAGE_OPTIONS.map((option) => /* @__PURE__ */ jsx(DropdownMenuRadioItem, { value: option.value, children: /* @__PURE__ */ jsxs("span", { className: "one-menu-option", children: [
      /* @__PURE__ */ jsx("span", { children: option.label }),
      option.hint && /* @__PURE__ */ jsx("span", { className: "one-menu-hint", children: option.hint })
    ] }) }, option.value)) }) })
  ] });
}
function AutoFormatSwitch({ on, onChange }) {
  return /* @__PURE__ */ jsxs(Tooltip, { children: [
    /* @__PURE__ */ jsx(TooltipTrigger, { asChild: true, children: /* @__PURE__ */ jsxs("button", { type: "button", role: "switch", "aria-checked": on, className: "one-switch", onClick: () => onChange(!on), children: [
      /* @__PURE__ */ jsx("span", { className: "one-switch-track corner-round", "aria-hidden": "true", children: /* @__PURE__ */ jsx("span", { className: "one-switch-thumb corner-round" }) }),
      /* @__PURE__ */ jsx("span", { children: AI_LABELS.voiceAuto })
    ] }) }),
    /* @__PURE__ */ jsx(TooltipContent, { children: "Polish and structure automatically when recording stops" })
  ] });
}
function PolishDetails({ corrections, formatMode, formatModel, inferenceMs, id, hidden }) {
  const [expanded, setExpanded] = useState({});
  const time = inferenceMs === null ? "" : inferenceMs >= 1e3 ? ` in ${(inferenceMs / 1e3).toFixed(1)} s` : ` in ${Math.round(inferenceMs)} ms`;
  const engine = formatMode === "local-llm" ? `${shortVoiceModel(formatModel ?? "") || "the local model"}, on this device` : "built-in bilingual rules";
  return /* @__PURE__ */ jsxs("div", { id, className: "one-polish", hidden, children: [
    /* @__PURE__ */ jsxs("p", { className: "one-polish-engine", children: [
      "Formatted by ",
      engine,
      time,
      ". Your raw transcript is kept word for word."
    ] }),
    KIND_ORDER.map((kind) => {
      const entries = corrections.filter((entry) => entry.kind === kind);
      if (!entries.length) return null;
      const open = expanded[kind] || entries.length <= 6;
      const shown = kind === "structure" ? [] : open ? entries : entries.slice(0, 6);
      return /* @__PURE__ */ jsxs("div", { className: "one-polish-kind", children: [
        /* @__PURE__ */ jsx("p", { children: KIND_LABEL[kind](entries.length) }),
        shown.length > 0 && /* @__PURE__ */ jsx("ul", { children: shown.map((entry, index) => /* @__PURE__ */ jsxs("li", { children: [
          entry.from.trim() && /* @__PURE__ */ jsx("del", { children: entry.from.trim() }),
          entry.from.trim() && entry.to.trim() && /* @__PURE__ */ jsx("span", { "aria-hidden": "true", children: " \u2192 " }),
          entry.to.trim() ? /* @__PURE__ */ jsx("ins", { children: entry.to.trim() }) : /* @__PURE__ */ jsx("span", { className: "one-polish-removed", children: "removed" })
        ] }, index)) }),
        kind !== "structure" && !open && /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "one-more",
            onClick: () => setExpanded((current) => ({ ...current, [kind]: true })),
            children: [
              entries.length - 6,
              " more"
            ]
          }
        )
      ] }, kind);
    })
  ] });
}
var TABS = [
  { value: "formatted", label: "Formatted" },
  { value: "raw", label: "Raw" },
  { value: "split", label: "Split" }
];
function originOfElement(el) {
  if (!el) return void 0;
  const rect = el.getBoundingClientRect();
  if (!rect.width && !rect.height) return void 0;
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    width: rect.width,
    height: rect.height,
    coordinateSpace: "viewport"
  };
}
function VoiceMode({
  controller: voice,
  returnFocusRef,
  samples,
  sampleMode = "stream",
  pendingClip,
  notice,
  announce,
  onCheckedChange,
  formatTransition = "siri-wave",
  textJustify = "fast-justify",
  theme,
  id,
  label = "Voice note"
}) {
  const uid = useId();
  const panelId = id ?? `${uid}-voice`;
  const stageId = `${uid}-stage`;
  const engineNoteId = `${uid}-engine`;
  const polishId = `${uid}-polish`;
  const rawLabelId = `${uid}-raw-label`;
  const formattedLabelId = `${uid}-formatted-label`;
  const panelRef = useRef(null);
  const stageRef = useRef(null);
  const rawRef = useRef(null);
  const formattedRef = useRef(null);
  const primaryRef = useRef(null);
  const retryRef = useRef(null);
  const textareaRef = useRef(null);
  const tabRefs = useRef({});
  const runRef = useRef(null);
  const anticipationRef = useRef(null);
  const pendingHandoffRef = useRef(null);
  const triggerOriginRef = useRef(void 0);
  const pendingMorph = useRef(null);
  const copiedTimer = useRef(void 0);
  const [engineOpen, setEngineOpen] = useState(false);
  const [polishOpen, setPolishOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [linked, setLinked] = useState(null);
  const [slowFinish, setSlowFinish] = useState(false);
  const [checks, setChecks] = useState(
    () => ({ blocks: voice.formattedBlocks, map: {} })
  );
  const transitionStyle = normalizeFormatTransitionStyle(formatTransition);
  const { phase, reviewTab, formattedBlocks } = voice;
  const connecting = phase === "connecting";
  const live = phase === "recording" || phase === "finishing" || connecting;
  const transforming = phase === "transforming";
  const reviewing = phase === "review" || transforming;
  const ready = !live && !reviewing;
  const rawText = voice.rawEdited || voice.rawOriginal;
  const hasBlocks = formattedBlocks.length > 0;
  const languages = formatVoiceLanguages(voice.detectedLanguages);
  const engine = engineSummary(voice.engineStatus);
  const controlledChecks = voice.checkOverrides;
  const checkMap = controlledChecks ?? (checks.blocks === formattedBlocks ? checks.map : {});
  if (!controlledChecks && checks.blocks !== formattedBlocks) setChecks({ blocks: formattedBlocks, map: {} });
  useEffect(() => {
    onCheckedChange?.(checkMap);
  }, [checkMap]);
  useEffect(() => {
    setSlowFinish(false);
    if (phase !== "finishing") return;
    const timer = setTimeout(() => setSlowFinish(true), 8e3);
    return () => clearTimeout(timer);
  }, [phase]);
  useEffect(() => () => {
    clearTimeout(copiedTimer.current);
    anticipationRef.current?.cancel();
    anticipationRef.current = null;
    runRef.current?.cancel();
    runRef.current = null;
  }, []);
  useEffect(() => {
    void loadTransition(transitionStyle);
    anticipationRef.current?.cancel();
    anticipationRef.current = null;
    runRef.current?.settle();
    runRef.current = null;
  }, [transitionStyle]);
  useEffect(() => {
    const doc = panelRef.current?.ownerDocument ?? document;
    const onDocumentKeyDown = (event) => {
      if (event.key !== "Escape") return;
      if (!runRef.current && !anticipationRef.current) return;
      event.preventDefault();
      settleDraft();
    };
    doc.addEventListener("keydown", onDocumentKeyDown, true);
    return () => {
      doc.removeEventListener("keydown", onDocumentKeyDown, true);
    };
  }, []);
  const settleDraft = () => {
    anticipationRef.current?.cancel();
    anticipationRef.current = null;
    const run = runRef.current;
    runRef.current = null;
    run?.settle();
  };
  const play = (direction, durationMs) => {
    const stageEl = stageRef.current;
    const rawEl = rawRef.current;
    const formattedEl = formattedRef.current;
    if (!stageEl || !rawEl || !formattedEl || !voice.formattedBlocks.length) return;
    runRef.current?.cancel();
    const handoff = pendingHandoffRef.current;
    pendingHandoffRef.current = null;
    const origin = triggerOriginRef.current ?? handoff?.origin;
    triggerOriginRef.current = void 0;
    if (!transitionReady(transitionStyle)) return;
    const handle = runLoadedTransition(transitionStyle, {
      stageEl,
      rawEl,
      formattedEl,
      direction,
      rawTranscript: rawText,
      formattedBlocks: voice.formattedBlocks,
      detectedLanguages: voice.detectedLanguages,
      origin,
      pressure: handoff?.pressure,
      siriWaveHandoff: handoff,
      theme,
      ...durationMs ? { durationMs } : {}
    });
    runRef.current = handle;
    void handle.finished.then(() => {
      if (runRef.current === handle) runRef.current = null;
    });
  };
  const seenRun = useRef(voice.blueprintRunId);
  useLayoutEffect(() => {
    if (voice.blueprintRunId === seenRun.current) return;
    seenRun.current = voice.blueprintRunId;
    if (voice.blueprintRunId > 0 && phase === "review") play("raw-to-formatted");
  }, [voice.blueprintRunId]);
  useLayoutEffect(() => {
    const direction = pendingMorph.current;
    pendingMorph.current = null;
    if (direction) play(direction);
  }, [reviewTab]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active !== returnFocusRef?.current) return;
      if (voice.phase === "review" || voice.phase === "transforming") {
        (voice.reviewTab === "raw" ? textareaRef.current : tabRefs.current[voice.reviewTab])?.focus();
      } else if (voice.phase === "error") {
        (retryRef.current ?? primaryRef.current)?.focus();
      } else primaryRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const previousPhase = useRef(phase);
  useEffect(() => {
    const before = previousPhase.current;
    previousPhase.current = phase;
    if (before === phase) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      const lost = !active || active === document.body;
      if (!lost && !(active === primaryRef.current && (before === "recording" || before === "finishing"))) return;
      if (phase === "review" || phase === "transforming") {
        (voice.reviewTab === "raw" ? textareaRef.current : tabRefs.current[voice.reviewTab])?.focus();
      } else if (phase === "error") {
        (retryRef.current ?? primaryRef.current)?.focus();
      } else if (phase === "idle") primaryRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [phase]);
  const returnFocus = () => requestAnimationFrame(() => returnFocusRef?.current?.focus());
  const selectTab = (tab, viaKeyboard = false) => {
    if (tab === reviewTab) return;
    settleDraft();
    setLinked(null);
    if (!viaKeyboard && hasBlocks && !voice.isFormatStale && phase === "review") {
      if (reviewTab === "raw" && tab === "formatted") pendingMorph.current = "raw-to-formatted";
      else if (reviewTab === "formatted" && tab === "raw") pendingMorph.current = "formatted-to-raw";
    }
    voice.setReviewTab(tab);
  };
  const onTabKey = (event) => {
    const index = TABS.findIndex((tab2) => tab2.value === reviewTab);
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[event.key];
    let next = null;
    if (step) next = (index + step + TABS.length) % TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = TABS.length - 1;
    if (next === null) return;
    event.preventDefault();
    const tab = TABS[next].value;
    selectTab(tab, true);
    tabRefs.current[tab]?.focus();
  };
  const discard = () => {
    settleDraft();
    voice.discardDraft();
    returnFocus();
  };
  const close = () => {
    settleDraft();
    voice.close();
    returnFocus();
  };
  const commit = (mode) => {
    settleDraft();
    if (mode === "formatted") voice.commitFormatted();
    else voice.commitRaw();
  };
  const copyRaw = async () => {
    try {
      await navigator.clipboard.writeText(rawText);
      setCopied(true);
      announce?.("Raw transcript copied.");
      clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 1600);
    } catch {
      announce?.("Could not copy. Select the raw text and copy it.", "assertive");
    }
  };
  const onPanelKey = (event) => {
    if (event.defaultPrevented) return;
    if (runRef.current) {
      settleDraft();
      if (event.key === "Escape") {
        event.preventDefault();
        return;
      }
    }
    if (event.key !== "Escape") return;
    if (phase === "recording" || phase === "connecting") {
      event.preventDefault();
      voice.stopRecording();
      return;
    }
    if (ready && !pendingClip) {
      event.preventDefault();
      close();
    }
  };
  const onCheck = (blockId, checked) => {
    if (voice.setCheckOverride) {
      voice.setCheckOverride(blockId, checked);
    } else {
      setChecks((current) => ({ blocks: current.blocks, map: { ...current.map, [blockId]: checked } }));
    }
  };
  const segments = reviewTab === "split" && hasBlocks && !voice.isFormatStale ? rawSegments(rawText, formattedBlocks) : null;
  const busyPrimary = phase === "finishing" || phase === "connecting" || transforming;
  const showDirty = voice.isRawDirty || voice.isFormatStale;
  const error = voice.error ?? (notice?.tone === "error" ? { message: notice.message } : null);
  const isUploadRetry = Boolean(voice.error?.recoverable && voice.error.retry === "upload");
  const partialRetryText = voice.longAudioProgress?.finalText.trim() || voice.interimText.trim();
  const keptRetryText = isUploadRetry ? partialRetryText ? joinVoiceTranscripts(rawText, partialRetryText) : rawText.trim() : "";
  const hasKeptWork = hasDraftText(voice) || isUploadRetry;
  const rawEditor = /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx(
      "textarea",
      {
        ref: (element) => {
          textareaRef.current = element;
          if (reviewTab === "raw") rawRef.current = element;
        },
        className: "one-voice-raw",
        value: voice.rawEdited,
        rows: 6,
        spellCheck: false,
        "aria-labelledby": rawLabelId,
        readOnly: transforming,
        onChange: (event) => voice.editRaw(event.currentTarget.value)
      }
    ),
    showDirty && !transforming && /* @__PURE__ */ jsxs("div", { className: "one-voice-dirty", children: [
      /* @__PURE__ */ jsx("span", { children: voice.isRawDirty ? "Raw transcript edited." : "The formatted note is out of date." }),
      /* @__PURE__ */ jsxs(Button, { type: "button", variant: "secondary", onClick: () => {
        settleDraft();
        voice.transformNow();
      }, children: [
        /* @__PURE__ */ jsx(Sparkles, { size: 16 }),
        "Format again"
      ] }),
      voice.isRawDirty && /* @__PURE__ */ jsxs(Button, { type: "button", variant: "ghost", onClick: () => voice.resetRaw(), children: [
        /* @__PURE__ */ jsx(RotateCcw, { size: 16 }),
        "Reset raw"
      ] })
    ] })
  ] });
  let stage;
  if (pendingClip && !live && !reviewing) {
    stage = /* @__PURE__ */ jsxs("p", { className: "one-voice-progress", children: [
      /* @__PURE__ */ jsx(LoaderCircle, { size: 16, className: "one-spin" }),
      "Transcribing ",
      pendingClip,
      " with the local speech model."
    ] });
  } else if (ready) {
    stage = /* @__PURE__ */ jsxs("div", { className: "one-voice-ready", children: [
      error ? /* @__PURE__ */ jsxs(Fragment, { children: [
        /* @__PURE__ */ jsxs("p", { className: "one-voice-error", children: [
          /* @__PURE__ */ jsx(CircleAlert, { size: 16 }),
          /* @__PURE__ */ jsx("span", { children: error.message }),
          voice.error?.recoverable && !isUploadRetry && /* @__PURE__ */ jsx(Button, { ref: retryRef, type: "button", variant: "ghost", onClick: () => voice.resumeRecording(), children: "Resume" })
        ] }),
        isUploadRetry && /* @__PURE__ */ jsxs("div", { className: "one-voice-samples", role: "group", "aria-label": "Recording recovery", children: [
          /* @__PURE__ */ jsx(Button, { ref: retryRef, type: "button", variant: "secondary", onClick: () => voice.resumeRecording(), children: "Try again" }),
          voice.error?.audio && /* @__PURE__ */ jsx(
            Button,
            {
              type: "button",
              variant: "ghost",
              onClick: () => saveAudioBlob(voice.error.audio, announce),
              children: "Save audio"
            }
          ),
          keptRetryText && voice.reviewKeptText && /* @__PURE__ */ jsx(
            Button,
            {
              type: "button",
              variant: "ghost",
              onClick: () => voice.reviewKeptText?.(),
              children: "Review text"
            }
          )
        ] }),
        keptRetryText && /* @__PURE__ */ jsx("p", { className: "one-voice-pending-raw", children: keptRetryText })
      ] }) : /* @__PURE__ */ jsx("p", { className: "one-voice-hint", children: "Speak in English, \u4E2D\u6587, or both." }),
      !isUploadRetry && samples?.length ? /* @__PURE__ */ jsxs("div", { className: "one-voice-samples", role: "group", "aria-label": "Sample transcripts", children: [
        /* @__PURE__ */ jsx("span", { children: "Try a sample" }),
        samples.map((sample) => /* @__PURE__ */ jsx(
          Button,
          {
            type: "button",
            variant: "secondary",
            onClick: () => voice.loadSampleTranscript(sample.text, { mode: sampleMode }),
            children: sample.label
          },
          sample.id
        ))
      ] }) : null
    ] });
  } else if (live) {
    const final = voice.rawOriginal;
    stage = /* @__PURE__ */ jsxs("div", { className: "one-voice-live", "aria-live": "off", children: [
      final || voice.interimText ? /* @__PURE__ */ jsxs("p", { children: [
        final && /* @__PURE__ */ jsxs("span", { children: [
          final,
          voice.interimText ? "\n" : ""
        ] }),
        voice.interimText && /* @__PURE__ */ jsx("span", { className: "one-voice-interim", children: voice.interimText })
      ] }) : /* @__PURE__ */ jsx("p", { className: "one-voice-hint", children: connecting ? "Connecting to microphone\u2026" : phase === "finishing" ? "Finishing the transcript." : "Listening. Speak in English, \u4E2D\u6587, or both." }),
      (slowFinish || connecting && voice.isConnectionSlow) && /* @__PURE__ */ jsx("p", { className: "one-voice-hint one-voice-slow", children: connecting ? "Waiting for the browser microphone prompt. Allow microphone access or select Cancel." : "This is taking longer than usual. Keep waiting, or select Cancel and record again." })
    ] });
  } else if (transforming) {
    stage = /* @__PURE__ */ jsxs("div", { className: "one-voice-transforming", children: [
      /* @__PURE__ */ jsxs("p", { className: "one-voice-progress", children: [
        /* @__PURE__ */ jsx(LoaderCircle, { size: 16, className: "one-spin" }),
        voice.engineStatus?.formatterMode === "local-llm" && voice.engineStatus.formatterModel ? `Structuring with ${shortVoiceModel(voice.engineStatus.formatterModel)} on this device.` : "Structuring your transcript."
      ] }),
      /* @__PURE__ */ jsx("p", { className: "one-voice-pending-raw", children: rawText })
    ] });
  } else if (reviewTab === "formatted") {
    stage = /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx("div", { ref: (element) => {
        rawRef.current = element;
      }, className: "one-voice-raw-source", hidden: true, children: rawText }),
      hasBlocks ? /* @__PURE__ */ jsx(VoiceFormattedPreview, { blocks: formattedBlocks, docRef: formattedRef, checks: checkMap, onCheck, textJustify }) : /* @__PURE__ */ jsx("p", { className: "one-voice-hint", children: "Nothing to format yet. Select Format to structure the raw transcript." })
    ] });
  } else if (reviewTab === "raw") {
    stage = /* @__PURE__ */ jsxs("div", { className: "one-voice-column", children: [
      /* @__PURE__ */ jsx("span", { id: rawLabelId, className: "one-voice-label", children: "Raw transcript, exactly as recognized" }),
      rawEditor,
      hasBlocks && /* @__PURE__ */ jsx(VoiceFormattedPreview, { blocks: formattedBlocks, docRef: formattedRef, hidden: true, checks: checkMap, textJustify })
    ] });
  } else {
    stage = /* @__PURE__ */ jsxs("div", { className: "one-voice-split", children: [
      /* @__PURE__ */ jsxs("div", { className: "one-voice-column", children: [
        /* @__PURE__ */ jsx("span", { id: rawLabelId, className: "one-voice-label", children: "Raw transcript" }),
        /* @__PURE__ */ jsx("div", { ref: (element) => {
          rawRef.current = element;
        }, className: "one-voice-segments", "aria-labelledby": rawLabelId, children: segments ? segments.map((segment, index) => segment.index === null ? /* @__PURE__ */ jsx("span", { className: "one-voice-gap", children: segment.text }, index) : /* @__PURE__ */ jsx(
          "span",
          {
            className: "one-voice-segment",
            "data-index": segment.index + 1,
            "data-linked": linked === segment.index ? "" : void 0,
            onPointerEnter: () => setLinked(segment.index),
            onPointerLeave: () => setLinked(null),
            children: segment.text
          },
          index
        )) : rawText }),
        showDirty && /* @__PURE__ */ jsxs("div", { className: "one-voice-dirty", children: [
          /* @__PURE__ */ jsx("span", { children: voice.isRawDirty ? "Raw transcript edited." : "The formatted note is out of date." }),
          /* @__PURE__ */ jsxs(Button, { type: "button", variant: "secondary", onClick: () => {
            settleDraft();
            voice.transformNow();
          }, children: [
            /* @__PURE__ */ jsx(Sparkles, { size: 16 }),
            "Format again"
          ] })
        ] })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "one-voice-column", children: [
        /* @__PURE__ */ jsx("span", { id: formattedLabelId, className: "one-voice-label", children: "Formatted note" }),
        hasBlocks ? /* @__PURE__ */ jsx(
          VoiceFormattedPreview,
          {
            blocks: formattedBlocks,
            docRef: formattedRef,
            split: true,
            checks: checkMap,
            onCheck,
            linked,
            onLink: segments ? setLinked : void 0,
            labelledBy: formattedLabelId,
            textJustify
          }
        ) : /* @__PURE__ */ jsx("p", { className: "one-voice-hint", children: "Nothing to format yet." })
      ] })
    ] });
  }
  let footer;
  if (live) {
    footer = /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx(Button, { type: "button", variant: "ghost", onClick: discard, children: "Cancel" }),
      /* @__PURE__ */ jsxs(
        Button,
        {
          type: "button",
          ref: primaryRef,
          "aria-busy": phase === "finishing" || connecting || void 0,
          "aria-disabled": phase === "finishing" || connecting || void 0,
          "aria-label": phase === "recording" ? void 0 : connecting ? "Connecting to microphone" : "Finishing recording",
          onClick: () => {
            if (phase === "recording") voice.stopRecording();
          },
          children: [
            phase === "finishing" || connecting ? /* @__PURE__ */ jsx(LoaderCircle, { size: 16, className: "one-spin" }) : /* @__PURE__ */ jsx(CircleStop, { size: 16 }),
            /* @__PURE__ */ jsx(Swap, { active: connecting ? 3 : phase === "finishing" ? 2 : voice.autoFormat ? 0 : 1, children: ["Stop & format", "Stop", "Finishing", "Connecting\u2026"] })
          ]
        }
      )
    ] });
  } else if (reviewing) {
    const needsTransform = !hasBlocks || voice.isFormatStale;
    const formattedDisabled = busyPrimary || voice.isFormatStale;
    footer = /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx(Button, { type: "button", variant: "ghost", onClick: discard, children: "Discard" }),
      /* @__PURE__ */ jsxs("span", { className: "one-voice-footer-end", children: [
        hasBlocks && needsTransform && /* @__PURE__ */ jsxs(
          Button,
          {
            type: "button",
            variant: "secondary",
            "aria-disabled": transforming || void 0,
            onClick: () => {
              if (!transforming) {
                settleDraft();
                voice.transformNow();
              }
            },
            children: [
              /* @__PURE__ */ jsx(Sparkles, { size: 16 }),
              "Format again"
            ]
          }
        ),
        /* @__PURE__ */ jsx(
          Button,
          {
            type: "button",
            variant: hasBlocks && !voice.isFormatStale ? "ghost" : "secondary",
            "aria-disabled": transforming || void 0,
            onClick: () => {
              if (!transforming) commit("raw");
            },
            children: "Insert raw text"
          }
        ),
        hasBlocks ? /* @__PURE__ */ jsxs(
          Button,
          {
            type: "button",
            ref: primaryRef,
            "aria-busy": transforming || void 0,
            "aria-disabled": formattedDisabled || void 0,
            title: voice.isFormatStale ? "Format again to include your raw edits before inserting" : void 0,
            onClick: () => {
              if (!formattedDisabled) commit("formatted");
            },
            children: [
              transforming ? /* @__PURE__ */ jsx(LoaderCircle, { size: 16, className: "one-spin" }) : /* @__PURE__ */ jsx(Check, { size: 16 }),
              "Insert formatted note"
            ]
          }
        ) : /* @__PURE__ */ jsxs(
          Button,
          {
            type: "button",
            ref: primaryRef,
            "aria-busy": transforming || void 0,
            "aria-disabled": transforming || void 0,
            onClick: () => {
              if (!transforming) voice.transformNow();
            },
            children: [
              transforming ? /* @__PURE__ */ jsx(LoaderCircle, { size: 16, className: "one-spin" }) : /* @__PURE__ */ jsx(Sparkles, { size: 16 }),
              /* @__PURE__ */ jsx(Swap, { active: transforming ? 1 : 0, children: ["Format", "Formatting\u2026"] })
            ]
          }
        )
      ] })
    ] });
  } else {
    footer = /* @__PURE__ */ jsxs(Fragment, { children: [
      isUploadRetry ? /* @__PURE__ */ jsx(Button, { type: "button", variant: "ghost", onClick: discard, children: "Discard" }) : /* @__PURE__ */ jsx("span", {}),
      /* @__PURE__ */ jsxs(
        Button,
        {
          type: "button",
          ref: primaryRef,
          "aria-disabled": pendingClip ? true : void 0,
          onClick: () => {
            if (!pendingClip) voice.startRecording();
          },
          children: [
            /* @__PURE__ */ jsx(MicrophoneIcon, { size: 16 }),
            error ? "Record again" : "Record"
          ]
        }
      )
    ] });
  }
  const compactErrorStage = Boolean(ready && error && !samples?.length && !pendingClip && !keptRetryText);
  return /* @__PURE__ */ jsx(TooltipProvider, { children: /* @__PURE__ */ jsxs(
    "section",
    {
      ref: panelRef,
      id: panelId,
      className: "one-voice",
      "aria-label": label,
      "data-voice-phase": phase,
      "data-voice-tab": reviewing ? reviewTab : void 0,
      onKeyDown: onPanelKey,
      children: [
        /* @__PURE__ */ jsxs("div", { className: "one-voice-bar", children: [
          /* @__PURE__ */ jsx("div", { className: "one-voice-bar-start", children: live ? /* @__PURE__ */ jsxs("span", { className: "one-voice-live-cluster", children: [
            /* @__PURE__ */ jsx("span", { className: "one-live-dot corner-round", "aria-hidden": "true", children: /* @__PURE__ */ jsx("span", { className: "one-live-halo corner-round" }) }),
            /* @__PURE__ */ jsx(LevelMeter, { subscribe: voice.subscribeAudioLevel }),
            /* @__PURE__ */ jsx("span", { className: "one-timer", "aria-label": `Recorded ${formatVoiceClock(voice.elapsedMs)}`, children: formatVoiceClock(voice.elapsedMs) }),
            /* @__PURE__ */ jsx("span", { className: "one-voice-state", children: connecting ? "Connecting" : phase === "finishing" ? "Finishing" : "Recording" })
          ] }) : reviewing ? /* @__PURE__ */ jsx("div", { className: "one-tabs", role: "tablist", "aria-label": "Transcript view", children: TABS.map((tab) => /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              role: "tab",
              id: `${uid}-tab-${tab.value}`,
              ref: (element) => {
                tabRefs.current[tab.value] = element;
              },
              "aria-selected": reviewTab === tab.value,
              "aria-controls": stageId,
              tabIndex: reviewTab === tab.value ? 0 : -1,
              onClick: () => selectTab(tab.value),
              onKeyDown: onTabKey,
              children: tab.label
            },
            tab.value
          )) }) : /* @__PURE__ */ jsxs("span", { className: "one-voice-title", children: [
            /* @__PURE__ */ jsx(MicrophoneIcon, { size: 16 }),
            label
          ] }) }),
          /* @__PURE__ */ jsxs("div", { className: "one-voice-bar-end", children: [
            /* @__PURE__ */ jsx(LanguagePicker, { value: voice.languageMode, onChange: voice.setLanguageMode, disabled: live }),
            /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "one-engine corner-round",
                "data-tone": engine.tone,
                "aria-expanded": engineOpen,
                "aria-controls": engineNoteId,
                "aria-label": `Speech engine: ${engine.label}. Details`,
                onClick: () => setEngineOpen((open) => !open),
                children: [
                  /* @__PURE__ */ jsx("span", { className: "one-engine-dot corner-round", "aria-hidden": "true" }),
                  /* @__PURE__ */ jsx("span", { children: engine.label })
                ]
              }
            ),
            /* @__PURE__ */ jsx(AutoFormatSwitch, { on: voice.autoFormat, onChange: voice.setAutoFormat })
          ] }),
          /* @__PURE__ */ jsxs(Tooltip, { children: [
            /* @__PURE__ */ jsx(TooltipTrigger, { asChild: true, children: /* @__PURE__ */ jsx(
              Button,
              {
                type: "button",
                variant: "ghost",
                size: "icon",
                iconTone: "primary",
                "data-icon-button": "primary",
                className: "one-voice-close",
                "aria-label": hasKeptWork ? "Hide voice draft" : "Close voice note",
                onClick: close,
                children: /* @__PURE__ */ jsx(X, { size: 16 })
              }
            ) }),
            /* @__PURE__ */ jsx(TooltipContent, { children: hasKeptWork ? "Hide voice draft" : "Close" })
          ] })
        ] }),
        /* @__PURE__ */ jsxs("p", { id: engineNoteId, className: "one-voice-note", hidden: !engineOpen, children: [
          /* @__PURE__ */ jsxs("strong", { children: [
            engine.title,
            "."
          ] }),
          " ",
          engine.body
        ] }),
        phase === "review" && /* @__PURE__ */ jsxs("div", { className: "one-voice-summary", children: [
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              className: "one-voice-meta",
              "aria-expanded": polishOpen,
              "aria-controls": polishId,
              onClick: () => setPolishOpen((open) => !open),
              children: [
                /* @__PURE__ */ jsx("span", { children: [languages, hasBlocks ? polishLabel(voice.correctionBreakdown.total) : "Not formatted"].filter(Boolean).join(" \xB7 ") }),
                /* @__PURE__ */ jsx(ChevronDown, { size: 14, className: "one-chevron" })
              ]
            }
          ),
          /* @__PURE__ */ jsxs("span", { className: "one-voice-utilities", children: [
            hasBlocks && /* @__PURE__ */ jsxs(
              Button,
              {
                type: "button",
                variant: "ghost",
                "data-wave-skip": "",
                onPointerDown: (event) => {
                  if (!isSiriWaveStyle(transitionStyle) || event.button !== 0) return;
                  const stageEl = stageRef.current;
                  const origin = originOfElement(event.currentTarget);
                  if (!stageEl || !origin) return;
                  anticipationRef.current?.cancel();
                  if (!siriWave) return;
                  anticipationRef.current = siriWave.startSiriWaveAnticipation({
                    stageEl,
                    targetEl: formattedRef.current ?? stageEl,
                    origin,
                    pointerEvent: event.nativeEvent,
                    theme
                  });
                },
                onPointerMove: (event) => {
                  anticipationRef.current?.update(event.nativeEvent);
                },
                onPointerCancel: () => {
                  anticipationRef.current?.cancel();
                  anticipationRef.current = null;
                },
                onPointerLeave: (event) => {
                  if (event.buttons === 0 && anticipationRef.current) {
                    anticipationRef.current.cancel();
                    anticipationRef.current = null;
                  }
                },
                onClick: (event) => {
                  const handoff = anticipationRef.current?.release() ?? null;
                  anticipationRef.current = null;
                  pendingHandoffRef.current = handoff;
                  triggerOriginRef.current = originOfElement(event.currentTarget);
                  settleDraft();
                  voice.replayBlueprint();
                },
                children: [
                  /* @__PURE__ */ jsx(Play, { size: 16 }),
                  "Replay formatting"
                ]
              }
            ),
            /* @__PURE__ */ jsxs(Button, { type: "button", variant: "ghost", onClick: () => {
              void copyRaw();
            }, children: [
              copied ? /* @__PURE__ */ jsx(Check, { size: 16 }) : /* @__PURE__ */ jsx(Copy, { size: 16 }),
              /* @__PURE__ */ jsx(Swap, { active: copied ? 1 : 0, children: ["Copy raw", "Copied"] })
            ] }),
            /* @__PURE__ */ jsxs(Button, { type: "button", variant: "ghost", onClick: () => {
              settleDraft();
              voice.startRecording();
            }, children: [
              /* @__PURE__ */ jsx(MicrophoneIcon, { size: 16 }),
              "Record more"
            ] })
          ] })
        ] }),
        phase === "review" && /* @__PURE__ */ jsx(
          PolishDetails,
          {
            id: polishId,
            hidden: !polishOpen,
            corrections: voice.corrections,
            formatMode: voice.formatMode,
            formatModel: voice.formatModel,
            inferenceMs: voice.inferenceMs
          }
        ),
        reviewing && error && /* @__PURE__ */ jsxs("p", { className: "one-voice-error one-voice-inline-error", children: [
          /* @__PURE__ */ jsx(CircleAlert, { size: 16 }),
          /* @__PURE__ */ jsx("span", { children: error.message }),
          voice.needsReanchor && /* @__PURE__ */ jsx(Button, { type: "button", variant: "ghost", onClick: () => voice.reanchor(), children: "Use current cursor" })
        ] }),
        /* @__PURE__ */ jsx(
          "div",
          {
            ref: stageRef,
            id: stageId,
            className: "one-voice-stage one-bp-stage",
            "data-stage-compact": compactErrorStage ? "true" : void 0,
            role: reviewing ? "tabpanel" : void 0,
            "aria-labelledby": reviewing ? `${uid}-tab-${reviewTab}` : void 0,
            tabIndex: reviewing && reviewTab === "formatted" ? 0 : void 0,
            children: stage
          }
        ),
        /* @__PURE__ */ jsx("div", { className: "one-voice-footer", children: footer })
      ]
    }
  ) });
}
function hasDraftText(voice) {
  return Boolean(voice.rawOriginal.trim() || voice.interimText.trim());
}
function audioFileExtension(type) {
  if (/mp4|m4a|aac/u.test(type)) return "mp4";
  if (/ogg/u.test(type)) return "ogg";
  if (/wav/u.test(type)) return "wav";
  if (/mpeg|mp3/u.test(type)) return "mp3";
  if (/flac/u.test(type)) return "flac";
  return "webm";
}
function saveAudioBlob(blob, announce) {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function" || typeof document === "undefined") return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `voice-recording.${audioFileExtension(blob.type)}`;
  link.style.display = "none";
  document.body.appendChild(link);
  try {
    link.click();
    announce?.("Saved audio recording.");
  } finally {
    link.remove();
    queueMicrotask(() => URL.revokeObjectURL(url));
  }
}
function recordTime(createdAt) {
  const date = new Date(createdAt);
  const today = (/* @__PURE__ */ new Date()).toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(void 0, today ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}
function VoiceTranscriptView({ records, editable = true, hasBlocks, onCopy, onToggleMode, onReopen, onDelete, id }) {
  const uid = useId();
  const headingRef = useRef(null);
  const listRef = useRef(null);
  const remove = (record, index) => {
    onDelete?.(record);
    requestAnimationFrame(() => {
      const items = listRef.current?.querySelectorAll("[data-record-actions] button");
      const next = listRef.current?.children[Math.min(index, (listRef.current?.children.length ?? 1) - 1)];
      const target = next?.querySelector("[data-record-actions] button") ?? items?.[0] ?? headingRef.current;
      target?.focus();
    });
  };
  return /* @__PURE__ */ jsxs("section", { id, className: "one-transcripts", "aria-labelledby": `${uid}-title`, children: [
    /* @__PURE__ */ jsxs("header", { children: [
      /* @__PURE__ */ jsx("h2", { id: `${uid}-title`, ref: headingRef, tabIndex: -1, children: "Raw voice transcripts" }),
      /* @__PURE__ */ jsx("p", { children: "Exact words as recognized. Formatting and note edits never change them." })
    ] }),
    records.length ? /* @__PURE__ */ jsx("ol", { ref: listRef, children: records.map((record, index) => {
      const time = recordTime(record.createdAt);
      const raw = record.editedRawTranscript ?? record.rawTranscript;
      const live = hasBlocks ? resolveVoiceRecordLiveState(record, (blockId) => hasBlocks([blockId])) : { mode: null };
      const present = live.mode !== null;
      const inRaw = (live.mode ?? record.activeMode) === "raw";
      const toggleLabel = inRaw ? present ? "Restore formatted" : "Insert formatted copy" : present ? "Revert to raw" : "Insert raw copy";
      const meta = [
        time,
        record.durationMs ? formatVoiceClock(record.durationMs) : "",
        formatVoiceLanguages(record.detectedLanguages),
        record.engine === "sample" ? "Sample audio" : shortVoiceModel(record.engine),
        record.corrections.length ? polishLabel(summarizeVoiceCorrections(record.corrections).total) : "",
        present ? inRaw ? "Raw text in note" : "Formatted in note" : "Not in note"
      ].filter(Boolean);
      return /* @__PURE__ */ jsx("li", { children: /* @__PURE__ */ jsxs("article", { "aria-labelledby": `${uid}-${record.id}`, children: [
        /* @__PURE__ */ jsx("p", { id: `${uid}-${record.id}`, className: "one-transcript-meta", children: meta.join(" \xB7 ") }),
        /* @__PURE__ */ jsx("p", { className: "one-transcript-raw", children: raw }),
        record.editedRawTranscript && record.editedRawTranscript !== record.rawTranscript && /* @__PURE__ */ jsxs("details", { className: "one-transcript-original", children: [
          /* @__PURE__ */ jsx("summary", { children: "Original recognition before edits" }),
          /* @__PURE__ */ jsx("p", { className: "one-transcript-raw", children: record.rawTranscript })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "one-transcript-actions", "data-record-actions": "", children: [
          /* @__PURE__ */ jsxs(Button, { type: "button", variant: "ghost", onClick: () => onCopy?.(record), "aria-label": `Copy raw transcript from ${time}`, children: [
            /* @__PURE__ */ jsx(Copy, { size: 16 }),
            "Copy raw"
          ] }),
          editable && /* @__PURE__ */ jsxs(Fragment, { children: [
            /* @__PURE__ */ jsxs(
              Button,
              {
                type: "button",
                variant: "ghost",
                onClick: () => onToggleMode?.(record),
                "aria-label": `${toggleLabel}, transcript from ${time}`,
                children: [
                  /* @__PURE__ */ jsx(RotateCcw, { size: 16 }),
                  toggleLabel
                ]
              }
            ),
            /* @__PURE__ */ jsxs(
              Button,
              {
                type: "button",
                variant: "ghost",
                onClick: () => onReopen?.(record),
                "aria-label": `Re-open transcript from ${time} in voice`,
                children: [
                  /* @__PURE__ */ jsx(MicrophoneIcon, { size: 16 }),
                  "Re-open in voice"
                ]
              }
            ),
            /* @__PURE__ */ jsxs(
              Button,
              {
                type: "button",
                variant: "destructive-ghost",
                onClick: () => remove(record, index),
                "aria-label": `Delete voice transcript from ${time}`,
                children: [
                  /* @__PURE__ */ jsx(Trash2, { size: 16 }),
                  "Delete"
                ]
              }
            )
          ] })
        ] })
      ] }) }, record.id);
    }) }) : /* @__PURE__ */ jsx("p", { className: "one-transcripts-empty", children: "No raw transcripts saved with this note." })
  ] });
}
function NoteViewSwitch({ view, count, onChange, controls }) {
  return /* @__PURE__ */ jsxs("div", { className: "one-view-switch", role: "group", "aria-label": "Note view", children: [
    /* @__PURE__ */ jsx("button", { type: "button", "aria-pressed": view === "formatted", "aria-controls": controls, onClick: () => onChange("formatted"), children: "Formatted" }),
    /* @__PURE__ */ jsxs(
      "button",
      {
        type: "button",
        "aria-pressed": view === "raw",
        "aria-controls": controls,
        onClick: () => onChange("raw"),
        "aria-label": `Raw transcript, ${counted(count, "recording", "recordings")}`,
        children: [
          "Raw transcript",
          /* @__PURE__ */ jsx("span", { className: "one-view-count", "aria-hidden": "true", children: count })
        ]
      }
    )
  ] });
}
function VoiceUndoToast({ message, actionLabel = "Undo", open = true, onAction, onDismiss, durationMs = 6e3 }) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.visibilityState === "hidden");
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const exitTimer = useRef(void 0);
  const remaining = useRef(Math.max(6e3, durationMs));
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const finishDismiss = () => {
    clearTimeout(exitTimer.current);
    exitTimer.current = void 0;
    dismiss.current();
  };
  const beginClose = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    const wait = prefersReducedMotion() ? MOTION.out + 20 : MOTION.exit + 30;
    clearTimeout(exitTimer.current);
    exitTimer.current = setTimeout(finishDismiss, wait);
  };
  useEffect(() => {
    if (!open) beginClose();
  }, [open]);
  useEffect(() => () => clearTimeout(exitTimer.current), []);
  useEffect(() => {
    const onVisibility = () => setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  const paused = closing || hover || focus || hidden;
  useEffect(() => {
    if (paused) return;
    const started = Date.now();
    const timer = setTimeout(beginClose, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - started));
    };
  }, [paused]);
  return /* @__PURE__ */ jsxs(
    "div",
    {
      className: "one-toast",
      role: "group",
      "aria-label": "Notification",
      "data-state": closing ? "closed" : "open",
      "aria-hidden": closing || void 0,
      onAnimationEnd: (event) => {
        if (closingRef.current && event.target === event.currentTarget && event.animationName.includes("out")) finishDismiss();
      },
      onPointerEnter: () => setHover(true),
      onPointerLeave: () => setHover(false),
      onFocus: () => setFocus(true),
      onBlur: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocus(false);
      },
      children: [
        /* @__PURE__ */ jsx("span", { children: message }),
        /* @__PURE__ */ jsx(Button, { type: "button", variant: "ghost", onClick: () => {
          if (!closingRef.current) onAction();
        }, children: actionLabel }),
        /* @__PURE__ */ jsx(Button, { type: "button", variant: "ghost", size: "icon", iconTone: "primary", "data-icon-button": "primary", "aria-label": "Dismiss", onClick: beginClose, children: /* @__PURE__ */ jsx(X, { size: 16 }) })
      ]
    }
  );
}
export {
  MicrophoneIcon2 as MicrophoneIcon,
  NoteViewSwitch,
  VoiceFormattedPreview,
  VoiceMode,
  VoiceTranscriptView,
  VoiceUndoToast,
  formatVoiceClock,
  formatVoiceLanguages,
  shortVoiceModel2 as shortVoiceModel
};
