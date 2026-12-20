"use client";
import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useId, useLayoutEffect, useRef, useState, } from "react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, } from "@phil8-li/open-design-system/react";
import { Check, ChevronDown, CircleAlert, CircleStop, Copy, LoaderCircle, Play, RotateCcw, Sparkles, Trash2, X, } from "@phil8-li/open-icon-library/react";
import { isSiriWaveStyle, normalizeFormatTransitionStyle, runFormatTransition, startSiriWaveAnticipation, } from "./format-transition.js";
import { effectiveJustificationForElement } from "./content-options.js";
import { prefersReducedMotion } from "./content-transform.js";
import { AI_LABELS, MOTION } from "./editor-ui.js";
import { applyFastJustifyToElement } from "./fast-justify.js";
import { resolveVoiceRecordLiveState, summarizeVoiceCorrections } from "./voice-format.js";
/**
 * Open Icon Library ships `svg/microphone.svg` but no React export, so this wraps the same
 * 24x24 Lucide geometry with the library's stroke rules, so it matches its neighbors.
 */
export function MicrophoneIcon({ size = 24, strokeWidth = 2, absoluteStrokeWidth = false, ...props }) {
    const stroke = absoluteStrokeWidth && Number(size) > 0 ? Number(strokeWidth) * 24 / Number(size) : strokeWidth;
    const named = Object.keys(props).some(key => key.startsWith("aria-") || key === "role");
    return _jsxs("svg", { xmlns: "http://www.w3.org/2000/svg", width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: stroke, strokeLinecap: "round", strokeLinejoin: "round", focusable: "false", ...(named ? {} : { "aria-hidden": true }), ...props, children: [_jsx("path", { d: "M12 19v3" }), _jsx("path", { d: "M19 10v2a7 7 0 0 1-14 0v-2" }), _jsx("rect", { x: "9", y: "2", width: "6", height: "13", rx: "3" })] });
}
const LANGUAGE_OPTIONS = [
    { value: "auto", label: "Auto · EN + 中文", hint: "English and Chinese together" },
    { value: "en", label: "English" },
    { value: "zh", label: "中文" },
];
const plural = new Intl.PluralRules("en");
const counted = (count, one, other) => `${count} ${plural.select(count) === "one" ? one : other}`;
/** "EN + 中文", "English" or "中文" for the detected languages. */
export function formatVoiceLanguages(languages) {
    const english = Boolean(languages?.includes("en"));
    const chinese = Boolean(languages?.includes("zh"));
    return english && chinese ? "EN + 中文" : chinese ? "中文" : english ? "English" : "";
}
/** m:ss for an elapsed or recorded duration. */
export function formatVoiceClock(ms) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
/** The model name without its organization and quantization suffix. */
export function shortVoiceModel(model) {
    if (!model)
        return "";
    const name = model.split("/").at(-1) ?? model;
    return name.replace(/-(?:\d+bit|fp16|bf16|mlx|asr-fp16)$/iu, "") || name;
}
const polishLabel = (count) => counted(count, "polish edit", "polish edits");
const KIND_LABEL = {
    filler: count => counted(count, "filler removed", "fillers removed"),
    punctuation: count => counted(count, "punctuation fix", "punctuation fixes"),
    spacing: count => counted(count, "spacing fix", "spacing fixes"),
    spelling: count => counted(count, "recognition fix", "recognition fixes"),
    structure: count => counted(count, "structure change", "structure changes"),
};
const KIND_ORDER = ["filler", "spelling", "spacing", "punctuation", "structure"];
function engineSummary(status) {
    if (!status)
        return { label: "Checking engine", tone: "neutral", title: "Speech engine", body: "Checking for the local speech server." };
    const formatter = status.formatterModel
        ? ` Formatting uses ${status.formatterMode === "local-llm" ? `${shortVoiceModel(status.formatterModel)}, a local language model` : "built-in bilingual rules"}.`
        : "";
    switch (status.kind) {
        case "local-mlx":
            return status.loading
                ? { label: status.label, tone: "busy", title: "Local speech engine", body: `${shortVoiceModel(status.model)} is loading on this device. Recording starts when it is ready.${formatter}` }
                : { label: status.label, tone: "ready", title: "Local speech engine", body: `Runs on this device with ${shortVoiceModel(status.model)}. Audio stays private, at zero cloud cost.${formatter}` };
        case "browser-on-device":
            return { label: status.label, tone: "ready", title: "On-device browser speech", body: "Uses your browser's on-device recognizer. Audio stays local." };
        case "browser-managed":
            return { label: status.label, tone: "fallback", title: "Browser speech fallback", body: "The local speech server is not running, so your browser may send audio to its speech service. Start the server with npm run voice:server." };
        case "sample":
            return status.label === "Sample audio"
                ? { label: status.label, tone: "neutral", title: "Sample audio", body: "Plays a prepared transcript. No microphone is used." }
                : { label: status.label, tone: "ready", title: "Local speech engine", body: `${status.label} was transcribed on this device.` };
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
        if (last && last.kind === kind)
            last.items.push({ block, index });
        else
            groups.push({ kind, items: [{ block, index }] });
    });
    return groups;
}
function blockAttributes(block, index, { linked, onLink, split }) {
    return {
        "data-voice-block-id": block.id,
        "data-voice-block-type": block.type,
        ...(block.type === "heading" ? { "data-level": block.level === 3 ? 3 : 2 } : {}),
        ...(split ? { "data-index": index + 1 } : {}),
        ...(split && linked === index ? { "data-linked": "" } : {}),
        ...(split && onLink ? { onPointerEnter: () => onLink(index), onPointerLeave: () => onLink(null) } : {}),
    };
}
/** Structured voice blocks in the note's own typography. Checklist boxes stay interactive. */
export function VoiceFormattedPreview({ blocks, docRef, hidden, split, checks, onCheck, linked = null, onLink, id, labelledBy, textJustify = "fast-justify", }) {
    const innerRef = useRef(null);
    const assignRef = (element) => {
        innerRef.current = element;
        if (docRef)
            docRef.current = element;
    };
    useLayoutEffect(() => {
        const el = innerRef.current;
        if (!el || hidden || textJustify === "left")
            return;
        let activeCleanup;
        const apply = () => {
            activeCleanup?.();
            activeCleanup = undefined;
            const effective = effectiveJustificationForElement(el, textJustify);
            if (effective === "left")
                return;
            const targets = Array.from(el.querySelectorAll("p, blockquote"));
            if (!targets.length)
                return;
            const cleanups = targets.map(target => applyFastJustifyToElement(target, effective));
            activeCleanup = () => {
                for (const cleanup of cleanups)
                    cleanup();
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
    return _jsx("div", { ref: assignRef, id: id, className: "one-voice-doc", hidden: hidden, "data-split": split ? "" : undefined, "aria-labelledby": labelledBy, children: groupBlocks(blocks).map(group => {
            if (group.kind === "single") {
                const { block, index } = group;
                const attributes = blockAttributes(block, index, link);
                if (block.type === "heading")
                    return block.level === 3
                        ? _jsx("h3", { ...attributes, children: block.text }, block.id)
                        : _jsx("h2", { ...attributes, children: block.text }, block.id);
                if (block.type === "quote")
                    return _jsx("blockquote", { ...attributes, children: block.text }, `${block.id}-${textJustify}`);
                return _jsx("p", { ...attributes, children: block.text }, `${block.id}-${textJustify}`);
            }
            const items = group.items.map(({ block, index }) => {
                const attributes = blockAttributes(block, index, link);
                if (group.kind !== "check")
                    return _jsx("li", { ...attributes, children: block.text }, block.id);
                const checked = checks?.[block.id] ?? Boolean(block.checked);
                return _jsx("li", { ...attributes, "data-checked": checked ? "true" : undefined, children: _jsxs("label", { children: [_jsx("input", { type: "checkbox", checked: checked, onChange: event => onCheck?.(block.id, event.currentTarget.checked), "data-voice-marker": "" }), _jsx("span", { children: block.text })] }) }, block.id);
            });
            const key = group.items[0].block.id;
            return group.kind === "numbered" ? _jsx("ol", { children: items }, key) : _jsx("ul", { "data-list": group.kind, children: items }, key);
        }) });
}
/** The raw transcript cut at each block's source span, so Split view can pair raw and formatted text. */
function rawSegments(raw, blocks) {
    const spans = blocks.map((block, index) => ({ span: block.sourceSpan, index }))
        .filter((entry) => Boolean(entry.span))
        .sort((a, b) => a.span.start - b.span.start);
    if (!spans.length)
        return null;
    const segments = [];
    let cursor = 0;
    for (const { span, index } of spans) {
        if (span.start < cursor || span.end > raw.length || raw.slice(span.start, span.end) !== span.rawText)
            return null;
        if (span.start > cursor)
            segments.push({ text: raw.slice(cursor, span.start), index: null });
        segments.push({ text: raw.slice(span.start, span.end), index });
        cursor = span.end;
    }
    if (cursor < raw.length)
        segments.push({ text: raw.slice(cursor), index: null });
    return segments;
}
// --- Small controls ---------------------------------------------------------------------------
/** Stacks both labels in one grid cell so a label swap never changes the button's width. */
function Swap({ active, children }) {
    return _jsx("span", { className: "one-swap", children: children.map((child, index) => _jsx("span", { "aria-hidden": index === active ? undefined : true, "data-active": index === active ? "" : undefined, children: child }, index)) });
}
function LevelMeter({ subscribe }) {
    const bars = useRef([]);
    useEffect(() => {
        const reduced = typeof window !== "undefined" && typeof window.matchMedia === "function"
            ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
        let last = 0;
        return subscribe((level, bands) => {
            const now = performance.now();
            // Reduced motion steps the meter at 4 Hz instead of every frame.
            if (reduced?.matches && now - last < 250 && level > 0)
                return;
            last = now;
            bars.current.forEach((bar, index) => {
                if (!bar)
                    return;
                const position = index / 19;
                const shaped = bands?.[index] ?? level * Math.exp(-Math.pow((position - 0.32) / 0.42, 2));
                const value = Math.max(0, Math.min(1, shaped));
                bar.style.transform = `scaleY(${(0.12 + 0.88 * value).toFixed(3)})`;
                bar.toggleAttribute("data-peak", value > 0.85);
            });
        });
    }, [subscribe]);
    return _jsx("span", { className: "one-meter", "aria-hidden": "true", children: Array.from({ length: 20 }, (_, index) => _jsx("span", { className: "corner-round", ref: el => { bars.current[index] = el; } }, index)) });
}
function LanguagePicker({ value, onChange, disabled }) {
    const current = LANGUAGE_OPTIONS.find(option => option.value === value) ?? LANGUAGE_OPTIONS[0];
    return _jsxs(DropdownMenu, { children: [_jsx(DropdownMenuTrigger, { asChild: true, disabled: disabled, children: _jsxs(Button, { type: "button", variant: "ghost", className: "one-voice-language", "aria-label": `Dictation language: ${current.label}`, children: [_jsx("span", { children: current.label }), _jsx(ChevronDown, { size: 14 })] }) }), _jsx(DropdownMenuContent, { align: "end", children: _jsx(DropdownMenuRadioGroup, { value: value, onValueChange: next => onChange(next), children: LANGUAGE_OPTIONS.map(option => _jsx(DropdownMenuRadioItem, { value: option.value, children: _jsxs("span", { className: "one-menu-option", children: [_jsx("span", { children: option.label }), option.hint && _jsx("span", { className: "one-menu-hint", children: option.hint })] }) }, option.value)) }) })] });
}
function AutoFormatSwitch({ on, onChange }) {
    return _jsxs(Tooltip, { children: [_jsx(TooltipTrigger, { asChild: true, children: _jsxs("button", { type: "button", role: "switch", "aria-checked": on, className: "one-switch", onClick: () => onChange(!on), children: [_jsx("span", { className: "one-switch-track corner-round", "aria-hidden": "true", children: _jsx("span", { className: "one-switch-thumb corner-round" }) }), _jsx("span", { children: AI_LABELS.voiceAuto })] }) }), _jsx(TooltipContent, { children: "Polish and structure automatically when recording stops" })] });
}
function PolishDetails({ corrections, formatMode, formatModel, inferenceMs, id, hidden }) {
    const [expanded, setExpanded] = useState({});
    const time = inferenceMs === null ? "" : inferenceMs >= 1000 ? ` in ${(inferenceMs / 1000).toFixed(1)} s` : ` in ${Math.round(inferenceMs)} ms`;
    const engine = formatMode === "local-llm" ? `${shortVoiceModel(formatModel ?? "") || "the local model"}, on this device` : "built-in bilingual rules";
    return _jsxs("div", { id: id, className: "one-polish", hidden: hidden, children: [_jsxs("p", { className: "one-polish-engine", children: ["Formatted by ", engine, time, ". Your raw transcript is kept word for word."] }), KIND_ORDER.map(kind => {
                const entries = corrections.filter(entry => entry.kind === kind);
                if (!entries.length)
                    return null;
                const open = expanded[kind] || entries.length <= 6;
                const shown = kind === "structure" ? [] : open ? entries : entries.slice(0, 6);
                return _jsxs("div", { className: "one-polish-kind", children: [_jsx("p", { children: KIND_LABEL[kind](entries.length) }), shown.length > 0 && _jsx("ul", { children: shown.map((entry, index) => _jsxs("li", { children: [entry.from.trim() && _jsx("del", { children: entry.from.trim() }), entry.from.trim() && entry.to.trim() && _jsx("span", { "aria-hidden": "true", children: " \u2192 " }), entry.to.trim() ? _jsx("ins", { children: entry.to.trim() }) : _jsx("span", { className: "one-polish-removed", children: "removed" })] }, index)) }), kind !== "structure" && !open && _jsxs("button", { type: "button", className: "one-more", onClick: () => setExpanded(current => ({ ...current, [kind]: true })), children: [entries.length - 6, " more"] })] }, kind);
            })] });
}
const TABS = [
    { value: "formatted", label: "Formatted" },
    { value: "raw", label: "Raw" },
    { value: "split", label: "Split" },
];
function originOfElement(el) {
    if (!el)
        return undefined;
    const rect = el.getBoundingClientRect();
    if (!rect.width && !rect.height)
        return undefined;
    return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        width: rect.width,
        height: rect.height,
        coordinateSpace: "viewport",
    };
}
/**
 * Voice Mode: capture with a live meter, verbatim raw transcript, local formatting, Formatted /
 * Raw / Split review with the active format transition, and commit into the note. State comes
 * from `useVoiceNote`; the host owns insertion through the hook's callbacks.
 */
export function VoiceMode({ controller: voice, returnFocusRef, samples, sampleMode = "stream", pendingClip, notice, announce, onCheckedChange, formatTransition = "siri-wave", textJustify = "fast-justify", theme, id, label = "Voice note", }) {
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
    const textareaRef = useRef(null);
    const tabRefs = useRef({});
    const runRef = useRef(null);
    const anticipationRef = useRef(null);
    const pendingHandoffRef = useRef(null);
    const triggerOriginRef = useRef(undefined);
    const pendingMorph = useRef(null);
    const copiedTimer = useRef(undefined);
    const [engineOpen, setEngineOpen] = useState(false);
    const [polishOpen, setPolishOpen] = useState(false);
    const [copied, setCopied] = useState(false);
    const [linked, setLinked] = useState(null);
    const [slowFinish, setSlowFinish] = useState(false);
    const [checks, setChecks] = useState(() => ({ blocks: voice.formattedBlocks, map: {} }));
    // Legacy "siri" and "waves" run the content-only "siri-wave" engine.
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
    if (!controlledChecks && checks.blocks !== formattedBlocks)
        setChecks({ blocks: formattedBlocks, map: {} });
    useEffect(() => { onCheckedChange?.(checkMap); }, [checkMap]); // eslint-disable-line react-hooks/exhaustive-deps
    // A take that waits on the microphone or the server for long says so instead of sitting silent.
    useEffect(() => {
        setSlowFinish(false);
        if (phase !== "finishing")
            return;
        const timer = setTimeout(() => setSlowFinish(true), 8000);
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
        anticipationRef.current?.cancel();
        anticipationRef.current = null;
        runRef.current?.settle();
        runRef.current = null;
    }, [transitionStyle]);
    useEffect(() => {
        const doc = panelRef.current?.ownerDocument ?? document;
        const onDocumentKeyDown = (event) => {
            if (event.key !== "Escape")
                return;
            if (!runRef.current && !anticipationRef.current)
                return;
            event.preventDefault();
            settleDraft();
        };
        doc.addEventListener("keydown", onDocumentKeyDown, true);
        return () => { doc.removeEventListener("keydown", onDocumentKeyDown, true); };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    // --- Format Transition ---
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
        if (!stageEl || !rawEl || !formattedEl || !voice.formattedBlocks.length)
            return;
        runRef.current?.cancel();
        const handoff = pendingHandoffRef.current;
        pendingHandoffRef.current = null;
        const origin = triggerOriginRef.current ?? handoff?.origin;
        triggerOriginRef.current = undefined;
        // Content only: the engine mounts inside the stage and moves the preview's words and markers.
        const handle = runFormatTransition(transitionStyle, {
            stageEl, rawEl, formattedEl, direction,
            rawTranscript: rawText,
            formattedBlocks: voice.formattedBlocks,
            detectedLanguages: voice.detectedLanguages,
            origin,
            pressure: handoff?.pressure,
            siriWaveHandoff: handoff,
            theme,
            ...(durationMs ? { durationMs } : {}),
        });
        runRef.current = handle;
        void handle.finished.then(() => { if (runRef.current === handle)
            runRef.current = null; });
    };
    const seenRun = useRef(voice.blueprintRunId);
    useLayoutEffect(() => {
        if (voice.blueprintRunId === seenRun.current)
            return;
        seenRun.current = voice.blueprintRunId;
        if (voice.blueprintRunId > 0 && phase === "review")
            play("raw-to-formatted");
    }, [voice.blueprintRunId]); // eslint-disable-line react-hooks/exhaustive-deps
    useLayoutEffect(() => {
        const direction = pendingMorph.current;
        pendingMorph.current = null;
        if (direction)
            play(direction);
    }, [reviewTab]); // eslint-disable-line react-hooks/exhaustive-deps
    // --- Focus ---
    useEffect(() => {
        const frame = requestAnimationFrame(() => {
            const active = document.activeElement;
            if (active && active !== document.body && active !== returnFocusRef?.current)
                return;
            if (voice.phase === "review" || voice.phase === "transforming") {
                (voice.reviewTab === "raw" ? textareaRef.current : tabRefs.current[voice.reviewTab])?.focus();
            }
            else
                primaryRef.current?.focus();
        });
        return () => cancelAnimationFrame(frame);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    const previousPhase = useRef(phase);
    useEffect(() => {
        const before = previousPhase.current;
        previousPhase.current = phase;
        if (before === phase)
            return;
        const frame = requestAnimationFrame(() => {
            const active = document.activeElement;
            const lost = !active || active === document.body;
            if (!lost && !(active === primaryRef.current && (before === "recording" || before === "finishing")))
                return;
            if (phase === "review" || phase === "transforming") {
                (voice.reviewTab === "raw" ? textareaRef.current : tabRefs.current[voice.reviewTab])?.focus();
            }
            else if (phase === "idle" || phase === "error")
                primaryRef.current?.focus();
        });
        return () => cancelAnimationFrame(frame);
    }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps
    const returnFocus = () => requestAnimationFrame(() => returnFocusRef?.current?.focus());
    // --- Actions ---
    const selectTab = (tab, viaKeyboard = false) => {
        if (tab === reviewTab)
            return;
        settleDraft();
        setLinked(null);
        if (!viaKeyboard && hasBlocks && !voice.isFormatStale && phase === "review") {
            if (reviewTab === "raw" && tab === "formatted")
                pendingMorph.current = "raw-to-formatted";
            else if (reviewTab === "formatted" && tab === "raw")
                pendingMorph.current = "formatted-to-raw";
        }
        voice.setReviewTab(tab);
    };
    const onTabKey = (event) => {
        const index = TABS.findIndex(tab => tab.value === reviewTab);
        const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
        const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[event.key];
        let next = null;
        if (step)
            next = (index + step + TABS.length) % TABS.length;
        else if (event.key === "Home")
            next = 0;
        else if (event.key === "End")
            next = TABS.length - 1;
        if (next === null)
            return;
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
        if (mode === "formatted")
            voice.commitFormatted();
        else
            voice.commitRaw();
    };
    const copyRaw = async () => {
        try {
            await navigator.clipboard.writeText(rawText);
            setCopied(true);
            announce?.("Raw transcript copied.");
            clearTimeout(copiedTimer.current);
            copiedTimer.current = setTimeout(() => setCopied(false), 1600);
        }
        catch {
            announce?.("Could not copy. Select the raw text and copy it.", "assertive");
        }
    };
    const onPanelKey = (event) => {
        if (event.defaultPrevented)
            return;
        if (runRef.current) {
            settleDraft();
            if (event.key === "Escape") {
                event.preventDefault();
                return;
            }
        }
        if (event.key !== "Escape")
            return;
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
        }
        else {
            setChecks(current => ({ blocks: current.blocks, map: { ...current.map, [blockId]: checked } }));
        }
    };
    // --- Render pieces ---
    const segments = reviewTab === "split" && hasBlocks && !voice.isFormatStale ? rawSegments(rawText, formattedBlocks) : null;
    const busyPrimary = phase === "finishing" || phase === "connecting" || transforming;
    const showDirty = voice.isRawDirty || voice.isFormatStale;
    const error = voice.error ?? (notice?.tone === "error" ? { message: notice.message } : null);
    const rawEditor = _jsxs(_Fragment, { children: [_jsx("textarea", { ref: element => { textareaRef.current = element; if (reviewTab === "raw")
                    rawRef.current = element; }, className: "one-voice-raw", value: voice.rawEdited, rows: 6, spellCheck: false, "aria-labelledby": rawLabelId, readOnly: transforming, onChange: event => voice.editRaw(event.currentTarget.value) }), showDirty && !transforming && _jsxs("div", { className: "one-voice-dirty", children: [_jsx("span", { children: voice.isRawDirty ? "Raw transcript edited." : "The formatted note is out of date." }), _jsxs(Button, { type: "button", variant: "secondary", onClick: () => { settleDraft(); voice.transformNow(); }, children: [_jsx(Sparkles, { size: 16 }), "Format again"] }), voice.isRawDirty && _jsxs(Button, { type: "button", variant: "ghost", onClick: () => voice.resetRaw(), children: [_jsx(RotateCcw, { size: 16 }), "Reset raw"] })] })] });
    let stage;
    if (pendingClip && !live && !reviewing) {
        stage = _jsxs("p", { className: "one-voice-progress", children: [_jsx(LoaderCircle, { size: 16, className: "one-spin" }), "Transcribing ", pendingClip, " with the local speech model."] });
    }
    else if (ready) {
        stage = _jsxs("div", { className: "one-voice-ready", children: [error ? _jsxs("p", { className: "one-voice-error", children: [_jsx(CircleAlert, { size: 16 }), error.message] })
                    : _jsx("p", { className: "one-voice-hint", children: "Speak in English, \u4E2D\u6587, or both." }), samples?.length ? _jsxs("div", { className: "one-voice-samples", role: "group", "aria-label": "Sample transcripts", children: [_jsx("span", { children: "Try a sample" }), samples.map(sample => _jsx(Button, { type: "button", variant: "secondary", onClick: () => voice.loadSampleTranscript(sample.text, { mode: sampleMode }), children: sample.label }, sample.id))] }) : null] });
    }
    else if (live) {
        const final = voice.rawOriginal;
        stage = _jsxs("div", { className: "one-voice-live", "aria-live": "off", children: [final || voice.interimText ? _jsxs("p", { children: [final && _jsxs("span", { children: [final, voice.interimText ? "\n" : ""] }), voice.interimText && _jsx("span", { className: "one-voice-interim", children: voice.interimText })] }) : _jsx("p", { className: "one-voice-hint", children: connecting
                        ? "Connecting to microphone…"
                        : phase === "finishing" ? "Finishing the transcript." : "Listening. Speak in English, 中文, or both." }), (slowFinish || (connecting && voice.isConnectionSlow)) && (_jsx("p", { className: "one-voice-hint one-voice-slow", children: connecting
                        ? "Waiting for the browser microphone prompt. Allow microphone access or select Cancel."
                        : "This is taking longer than usual. Keep waiting, or select Cancel and record again." }))] });
    }
    else if (transforming) {
        stage = _jsxs("div", { className: "one-voice-transforming", children: [_jsxs("p", { className: "one-voice-progress", children: [_jsx(LoaderCircle, { size: 16, className: "one-spin" }), voice.engineStatus?.formatterMode === "local-llm" && voice.engineStatus.formatterModel
                            ? `Structuring with ${shortVoiceModel(voice.engineStatus.formatterModel)} on this device.`
                            : "Structuring your transcript."] }), _jsx("p", { className: "one-voice-pending-raw", children: rawText })] });
    }
    else if (reviewTab === "formatted") {
        stage = _jsxs(_Fragment, { children: [_jsx("div", { ref: element => { rawRef.current = element; }, className: "one-voice-raw-source", hidden: true, children: rawText }), hasBlocks
                    ? _jsx(VoiceFormattedPreview, { blocks: formattedBlocks, docRef: formattedRef, checks: checkMap, onCheck: onCheck, textJustify: textJustify })
                    : _jsx("p", { className: "one-voice-hint", children: "Nothing to format yet. Select Format to structure the raw transcript." })] });
    }
    else if (reviewTab === "raw") {
        stage = _jsxs("div", { className: "one-voice-column", children: [_jsx("span", { id: rawLabelId, className: "one-voice-label", children: "Raw transcript, exactly as recognized" }), rawEditor, hasBlocks && _jsx(VoiceFormattedPreview, { blocks: formattedBlocks, docRef: formattedRef, hidden: true, checks: checkMap, textJustify: textJustify })] });
    }
    else {
        stage = _jsxs("div", { className: "one-voice-split", children: [_jsxs("div", { className: "one-voice-column", children: [_jsx("span", { id: rawLabelId, className: "one-voice-label", children: "Raw transcript" }), _jsx("div", { ref: element => { rawRef.current = element; }, className: "one-voice-segments", "aria-labelledby": rawLabelId, children: segments ? segments.map((segment, index) => segment.index === null
                                ? _jsx("span", { className: "one-voice-gap", children: segment.text }, index)
                                : _jsx("span", { className: "one-voice-segment", "data-index": segment.index + 1, "data-linked": linked === segment.index ? "" : undefined, onPointerEnter: () => setLinked(segment.index), onPointerLeave: () => setLinked(null), children: segment.text }, index))
                                : rawText }), showDirty && _jsxs("div", { className: "one-voice-dirty", children: [_jsx("span", { children: voice.isRawDirty ? "Raw transcript edited." : "The formatted note is out of date." }), _jsxs(Button, { type: "button", variant: "secondary", onClick: () => { settleDraft(); voice.transformNow(); }, children: [_jsx(Sparkles, { size: 16 }), "Format again"] })] })] }), _jsxs("div", { className: "one-voice-column", children: [_jsx("span", { id: formattedLabelId, className: "one-voice-label", children: "Formatted note" }), hasBlocks
                            ? _jsx(VoiceFormattedPreview, { blocks: formattedBlocks, docRef: formattedRef, split: true, checks: checkMap, onCheck: onCheck, linked: linked, onLink: segments ? setLinked : undefined, labelledBy: formattedLabelId, textJustify: textJustify })
                            : _jsx("p", { className: "one-voice-hint", children: "Nothing to format yet." })] })] });
    }
    let footer;
    if (live) {
        footer = _jsxs(_Fragment, { children: [_jsx(Button, { type: "button", variant: "ghost", onClick: discard, children: "Cancel" }), _jsxs(Button, { type: "button", ref: primaryRef, "aria-busy": phase === "finishing" || connecting || undefined, "aria-disabled": phase === "finishing" || connecting || undefined, "aria-label": phase === "recording" ? undefined : connecting ? "Connecting to microphone" : "Finishing recording", onClick: () => { if (phase === "recording")
                        voice.stopRecording(); }, children: [phase === "finishing" || connecting ? _jsx(LoaderCircle, { size: 16, className: "one-spin" }) : _jsx(CircleStop, { size: 16 }), _jsx(Swap, { active: connecting ? 3 : phase === "finishing" ? 2 : voice.autoFormat ? 0 : 1, children: ["Stop & format", "Stop", "Finishing", "Connecting…"] })] })] });
    }
    else if (reviewing) {
        const needsTransform = !hasBlocks || voice.isFormatStale;
        const formattedDisabled = busyPrimary || voice.isFormatStale;
        footer = _jsxs(_Fragment, { children: [_jsx(Button, { type: "button", variant: "ghost", onClick: discard, children: "Discard" }), _jsxs("span", { className: "one-voice-footer-end", children: [hasBlocks && needsTransform && _jsxs(Button, { type: "button", variant: "secondary", "aria-disabled": transforming || undefined, onClick: () => { if (!transforming) {
                                settleDraft();
                                voice.transformNow();
                            } }, children: [_jsx(Sparkles, { size: 16 }), "Format again"] }), _jsx(Button, { type: "button", variant: hasBlocks && !voice.isFormatStale ? "ghost" : "secondary", "aria-disabled": transforming || undefined, onClick: () => { if (!transforming)
                                commit("raw"); }, children: "Insert raw text" }), hasBlocks
                            ? _jsxs(Button, { type: "button", ref: primaryRef, "aria-busy": transforming || undefined, "aria-disabled": formattedDisabled || undefined, title: voice.isFormatStale ? "Format again to include your raw edits before inserting" : undefined, onClick: () => { if (!formattedDisabled)
                                    commit("formatted"); }, children: [transforming ? _jsx(LoaderCircle, { size: 16, className: "one-spin" }) : _jsx(Check, { size: 16 }), "Insert formatted note"] })
                            : _jsxs(Button, { type: "button", ref: primaryRef, "aria-busy": transforming || undefined, "aria-disabled": transforming || undefined, onClick: () => { if (!transforming)
                                    voice.transformNow(); }, children: [transforming ? _jsx(LoaderCircle, { size: 16, className: "one-spin" }) : _jsx(Sparkles, { size: 16 }), _jsx(Swap, { active: transforming ? 1 : 0, children: ["Format", "Formatting…"] })] })] })] });
    }
    else {
        footer = _jsxs(_Fragment, { children: [_jsx("span", {}), _jsxs(Button, { type: "button", ref: primaryRef, "aria-disabled": pendingClip ? true : undefined, onClick: () => { if (!pendingClip)
                        voice.startRecording(); }, children: [_jsx(MicrophoneIcon, { size: 16 }), error ? "Record again" : "Record"] })] });
    }
    const compactErrorStage = Boolean(ready && error && !samples?.length && !pendingClip);
    return _jsx(TooltipProvider, { children: _jsxs("section", { ref: panelRef, id: panelId, className: "one-voice", "aria-label": label, "data-voice-phase": phase, "data-voice-tab": reviewing ? reviewTab : undefined, onKeyDown: onPanelKey, children: [_jsxs("div", { className: "one-voice-bar", children: [_jsx("div", { className: "one-voice-bar-start", children: live ? _jsxs("span", { className: "one-voice-live-cluster", children: [_jsx("span", { className: "one-live-dot corner-round", "aria-hidden": "true", children: _jsx("span", { className: "one-live-halo corner-round" }) }), _jsx(LevelMeter, { subscribe: voice.subscribeAudioLevel }), _jsx("span", { className: "one-timer", "aria-label": `Recorded ${formatVoiceClock(voice.elapsedMs)}`, children: formatVoiceClock(voice.elapsedMs) }), _jsx("span", { className: "one-voice-state", children: connecting ? "Connecting" : phase === "finishing" ? "Finishing" : "Recording" })] }) : reviewing ? _jsx("div", { className: "one-tabs", role: "tablist", "aria-label": "Transcript view", children: TABS.map(tab => _jsx("button", { type: "button", role: "tab", id: `${uid}-tab-${tab.value}`, ref: element => { tabRefs.current[tab.value] = element; }, "aria-selected": reviewTab === tab.value, "aria-controls": stageId, tabIndex: reviewTab === tab.value ? 0 : -1, onClick: () => selectTab(tab.value), onKeyDown: onTabKey, children: tab.label }, tab.value)) }) : _jsxs("span", { className: "one-voice-title", children: [_jsx(MicrophoneIcon, { size: 16 }), label] }) }), _jsxs("div", { className: "one-voice-bar-end", children: [_jsx(LanguagePicker, { value: voice.languageMode, onChange: voice.setLanguageMode, disabled: live }), _jsxs("button", { type: "button", className: "one-engine corner-round", "data-tone": engine.tone, "aria-expanded": engineOpen, "aria-controls": engineNoteId, "aria-label": `Speech engine: ${engine.label}. Details`, onClick: () => setEngineOpen(open => !open), children: [_jsx("span", { className: "one-engine-dot corner-round", "aria-hidden": "true" }), _jsx("span", { children: engine.label })] }), _jsx(AutoFormatSwitch, { on: voice.autoFormat, onChange: voice.setAutoFormat })] }), _jsxs(Tooltip, { children: [_jsx(TooltipTrigger, { asChild: true, children: _jsx(Button, { type: "button", variant: "ghost", size: "icon", iconTone: "primary", "data-icon-button": "primary", className: "one-voice-close", "aria-label": hasDraftText(voice) ? "Hide voice draft" : "Close voice note", onClick: close, children: _jsx(X, { size: 16 }) }) }), _jsx(TooltipContent, { children: hasDraftText(voice) ? "Hide voice draft" : "Close" })] })] }), _jsxs("p", { id: engineNoteId, className: "one-voice-note", hidden: !engineOpen, children: [_jsxs("strong", { children: [engine.title, "."] }), " ", engine.body] }), phase === "review" && _jsxs("div", { className: "one-voice-summary", children: [_jsxs("button", { type: "button", className: "one-voice-meta", "aria-expanded": polishOpen, "aria-controls": polishId, onClick: () => setPolishOpen(open => !open), children: [_jsx("span", { children: [languages, hasBlocks ? polishLabel(voice.correctionBreakdown.total) : "Not formatted"].filter(Boolean).join(" · ") }), _jsx(ChevronDown, { size: 14, className: "one-chevron" })] }), _jsxs("span", { className: "one-voice-utilities", children: [hasBlocks && _jsxs(Button, { type: "button", variant: "ghost", "data-wave-skip": "", onPointerDown: event => {
                                        if (!isSiriWaveStyle(transitionStyle) || event.button !== 0)
                                            return;
                                        const stageEl = stageRef.current;
                                        const origin = originOfElement(event.currentTarget);
                                        if (!stageEl || !origin)
                                            return;
                                        anticipationRef.current?.cancel();
                                        // Word-only breath on the preview inside the stage: nothing on the panel or its frame.
                                        anticipationRef.current = startSiriWaveAnticipation({
                                            stageEl, targetEl: formattedRef.current ?? stageEl, origin, pointerEvent: event.nativeEvent, theme,
                                        });
                                    }, onPointerMove: event => { anticipationRef.current?.update(event.nativeEvent); }, onPointerCancel: () => { anticipationRef.current?.cancel(); anticipationRef.current = null; }, onPointerLeave: event => {
                                        if (event.buttons === 0 && anticipationRef.current) {
                                            anticipationRef.current.cancel();
                                            anticipationRef.current = null;
                                        }
                                    }, onClick: event => {
                                        const handoff = anticipationRef.current?.release() ?? null;
                                        anticipationRef.current = null;
                                        pendingHandoffRef.current = handoff;
                                        triggerOriginRef.current = originOfElement(event.currentTarget);
                                        settleDraft();
                                        voice.replayBlueprint();
                                    }, children: [_jsx(Play, { size: 16 }), "Replay formatting"] }), _jsxs(Button, { type: "button", variant: "ghost", onClick: () => { void copyRaw(); }, children: [copied ? _jsx(Check, { size: 16 }) : _jsx(Copy, { size: 16 }), _jsx(Swap, { active: copied ? 1 : 0, children: ["Copy raw", "Copied"] })] }), _jsxs(Button, { type: "button", variant: "ghost", onClick: () => { settleDraft(); voice.startRecording(); }, children: [_jsx(MicrophoneIcon, { size: 16 }), "Record more"] })] })] }), phase === "review" && _jsx(PolishDetails, { id: polishId, hidden: !polishOpen, corrections: voice.corrections, formatMode: voice.formatMode, formatModel: voice.formatModel, inferenceMs: voice.inferenceMs }), reviewing && error && _jsxs("p", { className: "one-voice-error one-voice-inline-error", children: [_jsx(CircleAlert, { size: 16 }), error.message] }), _jsx("div", { ref: stageRef, id: stageId, className: "one-voice-stage one-bp-stage", "data-stage-compact": compactErrorStage ? "true" : undefined, role: reviewing ? "tabpanel" : undefined, "aria-labelledby": reviewing ? `${uid}-tab-${reviewTab}` : undefined, tabIndex: reviewing && reviewTab === "formatted" ? 0 : undefined, children: stage }), _jsx("div", { className: "one-voice-footer", children: footer })] }) });
}
function hasDraftText(voice) {
    return Boolean(voice.rawOriginal.trim() || voice.interimText.trim());
}
function recordTime(createdAt) {
    const date = new Date(createdAt);
    const today = new Date().toDateString() === date.toDateString();
    return new Intl.DateTimeFormat(undefined, today
        ? { hour: "numeric", minute: "2-digit" }
        : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}
/** Every verbatim raw transcript saved with the note, with copy, compare and swap actions. */
export function VoiceTranscriptView({ records, editable = true, hasBlocks, onCopy, onToggleMode, onReopen, onDelete, id }) {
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
    return _jsxs("section", { id: id, className: "one-transcripts", "aria-labelledby": `${uid}-title`, children: [_jsxs("header", { children: [_jsx("h2", { id: `${uid}-title`, ref: headingRef, tabIndex: -1, children: "Raw voice transcripts" }), _jsx("p", { children: "Exact words as recognized. Formatting and note edits never change them." })] }), records.length ? _jsx("ol", { ref: listRef, children: records.map((record, index) => {
                    const time = recordTime(record.createdAt);
                    const raw = record.editedRawTranscript ?? record.rawTranscript;
                    // Read the live note, not the saved mode: note Undo can bring the other version back.
                    const live = hasBlocks ? resolveVoiceRecordLiveState(record, blockId => hasBlocks([blockId])) : { mode: null };
                    const present = live.mode !== null;
                    const inRaw = (live.mode ?? record.activeMode) === "raw";
                    const toggleLabel = inRaw
                        ? present ? "Restore formatted" : "Insert formatted copy"
                        : present ? "Revert to raw" : "Insert raw copy";
                    const meta = [
                        time,
                        record.durationMs ? formatVoiceClock(record.durationMs) : "",
                        formatVoiceLanguages(record.detectedLanguages),
                        record.engine === "sample" ? "Sample audio" : shortVoiceModel(record.engine),
                        record.corrections.length ? polishLabel(summarizeVoiceCorrections(record.corrections).total) : "",
                        present ? (inRaw ? "Raw text in note" : "Formatted in note") : "Not in note",
                    ].filter(Boolean);
                    return _jsx("li", { children: _jsxs("article", { "aria-labelledby": `${uid}-${record.id}`, children: [_jsx("p", { id: `${uid}-${record.id}`, className: "one-transcript-meta", children: meta.join(" · ") }), _jsx("p", { className: "one-transcript-raw", children: raw }), record.editedRawTranscript && record.editedRawTranscript !== record.rawTranscript && _jsxs("details", { className: "one-transcript-original", children: [_jsx("summary", { children: "Original recognition before edits" }), _jsx("p", { className: "one-transcript-raw", children: record.rawTranscript })] }), _jsxs("div", { className: "one-transcript-actions", "data-record-actions": "", children: [_jsxs(Button, { type: "button", variant: "ghost", onClick: () => onCopy?.(record), "aria-label": `Copy raw transcript from ${time}`, children: [_jsx(Copy, { size: 16 }), "Copy raw"] }), editable && _jsxs(_Fragment, { children: [_jsxs(Button, { type: "button", variant: "ghost", onClick: () => onToggleMode?.(record), "aria-label": `${toggleLabel}, transcript from ${time}`, children: [_jsx(RotateCcw, { size: 16 }), toggleLabel] }), _jsxs(Button, { type: "button", variant: "ghost", onClick: () => onReopen?.(record), "aria-label": `Re-open transcript from ${time} in voice`, children: [_jsx(MicrophoneIcon, { size: 16 }), "Re-open in voice"] }), _jsxs(Button, { type: "button", variant: "destructive-ghost", onClick: () => remove(record, index), "aria-label": `Delete voice transcript from ${time}`, children: [_jsx(Trash2, { size: 16 }), "Delete"] })] })] })] }) }, record.id);
                }) }) : _jsx("p", { className: "one-transcripts-empty", children: "No raw transcripts saved with this note." })] });
}
// --- View switch and toast ----------------------------------------------------------------------
/** Formatted | Raw transcript switch for a note that has saved voice transcripts. */
export function NoteViewSwitch({ view, count, onChange, controls }) {
    return _jsxs("div", { className: "one-view-switch", role: "group", "aria-label": "Note view", children: [_jsx("button", { type: "button", "aria-pressed": view === "formatted", "aria-controls": controls, onClick: () => onChange("formatted"), children: "Formatted" }), _jsxs("button", { type: "button", "aria-pressed": view === "raw", "aria-controls": controls, onClick: () => onChange("raw"), "aria-label": `Raw transcript, ${counted(count, "recording", "recordings")}`, children: ["Raw transcript", _jsx("span", { className: "one-view-count", "aria-hidden": "true", children: count })] })] });
}
/** A short-lived message with one action. Waits at least 6 s, pauses on hover, focus and hidden tabs. */
export function VoiceUndoToast({ message, actionLabel = "Undo", open = true, onAction, onDismiss, durationMs = 6000 }) {
    const [hover, setHover] = useState(false);
    const [focus, setFocus] = useState(false);
    const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.visibilityState === "hidden");
    const [closing, setClosing] = useState(false);
    const closingRef = useRef(false);
    const exitTimer = useRef(undefined);
    const remaining = useRef(Math.max(6000, durationMs));
    const dismiss = useRef(onDismiss);
    dismiss.current = onDismiss;
    const finishDismiss = () => {
        clearTimeout(exitTimer.current);
        exitTimer.current = undefined;
        dismiss.current();
    };
    const beginClose = () => {
        if (closingRef.current)
            return;
        closingRef.current = true;
        setClosing(true);
        const wait = prefersReducedMotion() ? MOTION.out + 20 : MOTION.exit + 30;
        clearTimeout(exitTimer.current);
        exitTimer.current = setTimeout(finishDismiss, wait);
    };
    useEffect(() => {
        if (!open)
            beginClose();
    }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => () => clearTimeout(exitTimer.current), []);
    useEffect(() => {
        const onVisibility = () => setHidden(document.visibilityState === "hidden");
        document.addEventListener("visibilitychange", onVisibility);
        return () => document.removeEventListener("visibilitychange", onVisibility);
    }, []);
    const paused = closing || hover || focus || hidden;
    useEffect(() => {
        if (paused)
            return;
        const started = Date.now();
        const timer = setTimeout(beginClose, remaining.current);
        return () => {
            clearTimeout(timer);
            remaining.current = Math.max(0, remaining.current - (Date.now() - started));
        };
    }, [paused]); // eslint-disable-line react-hooks/exhaustive-deps
    return _jsxs("div", { className: "one-toast", role: "group", "aria-label": "Notification", "data-state": closing ? "closed" : "open", "aria-hidden": closing || undefined, onAnimationEnd: event => {
            if (closingRef.current && event.target === event.currentTarget && event.animationName.includes("out"))
                finishDismiss();
        }, onPointerEnter: () => setHover(true), onPointerLeave: () => setHover(false), onFocus: () => setFocus(true), onBlur: event => { if (!event.currentTarget.contains(event.relatedTarget))
            setFocus(false); }, children: [_jsx("span", { children: message }), _jsx(Button, { type: "button", variant: "ghost", onClick: () => { if (!closingRef.current)
                    onAction(); }, children: actionLabel }), _jsx(Button, { type: "button", variant: "ghost", size: "icon", iconTone: "primary", "data-icon-button": "primary", "aria-label": "Dismiss", onClick: beginClose, children: _jsx(X, { size: 16 }) })] });
}
