"use client";

// src/note-editor.tsx
import { createExtension, docToBlocks } from "@blocknote/core";
import { NoteEditorSurface, useCreateNoteEditor } from "./surface.js";
import { NOTE_DROP_CURSOR, NoteSideMenuController, NoteTableHandlesController } from "./block-controls.js";
import { NoteBlockMenuHost, NoteSlashMenuController, NoteLinkToolbarController, NoteFormattingToolbarController } from "./menu-controllers.js";
import { getNoteBlockSchema } from "./block-actions.js";
import { BLOCK_WINDOW_KEY, compositionSettled, createBlockWindowPlugin } from "./block-window.js";
import { createTableWindowPlugin, TABLE_WINDOW_KEY } from "./table-window.js";
import { windowedNoteSchema } from "./window-schema.js";
import { effectiveJustificationForElement, noteContentOptions, useContentSemantics } from "./content-options.js";
import { measureFirstLine } from "./first-line.js";
import { getEditorSurfaceStore, getCachedFormatOpportunities, isSurfaceBlockingAiForEditor, resolveSafeSelectionBookmark, useEditorSurfaceState } from "./editor-surface-state.js";
import { noteKeyboardExtension } from "./keyboard.js";
import { NoteActionsContext } from "./note-actions.js";
import { Button } from "@phil8-li/open-design-system/react/button";
import { lastNoteBlocks, noteSnapshot } from "./note-snapshot.js";
import { directBlocks, freshNoteState } from "./note-state.js";
import { LoaderCircle, SparklesIcon, X } from "@phil8-li/open-icon-library/react";
import { undo } from "@tiptap/pm/history";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from "react";
import {
  noteFormatSources,
  noteSelectionFormatSources,
  readNoteFormatPlan,
  readNoteFormatSources
} from "./auto-format.js";
import { createApprovedNoteFormat, leftBlocksMessage } from "./approved-format.js";
import { prefersReducedMotion } from "./reduced-motion.js";
import { AI_LABELS, ariaKeyshortcuts, formatShortcut, isApplePlatform, MOTION, NOTE_SHORTCUTS } from "./editor-ui.js";
import { isFormatUndoEligible, reconcileFormatUndoDoc } from "./format-undo.js";
import {
  createFastJustifyPlugin,
  FAST_JUSTIFY_PLUGIN_KEY,
  isFastJustifyCurrent,
  refreshFastJustify,
  setFastJustifyMode
} from "./fast-justify.js";
import {
  detectExecutableSelectionFormat,
  detectFormatOpportunities,
  formatOpportunityExcerpt,
  hasStructuralBlockChange,
  updateFormatOpportunities
} from "./format-detector.js";
import { isSiriWaveStyle, normalizeFormatTransitionStyle } from "./transition-style.js";
import { buildInertEditorShell, ink, loadTransition, runLoadedTransition, siriWave, transitionReady } from "./transition-loader.js";
import { DEFAULT_LOCAL_VOICE_SERVER_URL } from "./voice-health.js";
import {
  captureVoiceInsertionAnchor as captureVoiceAnchor,
  createNoteTranscriptTransaction,
  createVoiceInsertAtAnchorTransaction,
  createVoiceReplaceBlocksTransaction,
  dispatchWithCollabIsolation,
  finalizeCollabHistoryBoundary,
  findAppliedBlockIds,
  mapVoiceInsertionAnchor
} from "./transactions.js";
import { detectVoiceLanguages } from "./voice-languages.js";
import { MicrophoneIcon } from "./editor-icons.js";
import { shortVoiceModel } from "./voice-model.js";
import { lazyComponent } from "./lazy-component.js";
import { Fragment as Fragment2, jsx, jsxs } from "react/jsx-runtime";
var loadVoiceUI = () => import("./voice-mode.js");
var VoiceRuntimeHost = /* @__PURE__ */ lazyComponent(() => import("./voice-runtime.js").then((m) => m.default));
var VoiceDraft = /* @__PURE__ */ lazyComponent(() => import("./voice-draft.js").then((m) => m.VoiceDraft));
var VoiceMode = /* @__PURE__ */ lazyComponent(() => loadVoiceUI().then((m) => m.VoiceMode));
var VoiceTranscriptView = /* @__PURE__ */ lazyComponent(() => loadVoiceUI().then((m) => m.VoiceTranscriptView));
var VoiceUndoToast = /* @__PURE__ */ lazyComponent(() => loadVoiceUI().then((m) => m.VoiceUndoToast));
var NoteViewSwitch = /* @__PURE__ */ lazyComponent(() => loadVoiceUI().then((m) => m.NoteViewSwitch));
function preloadVoice() {
  VoiceRuntimeHost.preload();
  VoiceMode.preload();
}
var FIRST_FRAME_LIMIT_MS = 250;
var subscribe = () => () => {
};
var clientSnapshot = () => true;
var serverSnapshot = () => false;
function isVoiceProvider(value) {
  return Boolean(value && typeof value === "object" && typeof value.startCapture === "function");
}
function voiceIsOn(props) {
  return Boolean(props.voice || props.voiceCapture || props.voiceServerUrl || props.formatVoice || props.voiceSamples?.length);
}
function originFromElement(el) {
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
function blockTransitionType(body) {
  const name = body.type.name;
  if (name === "heading") return "heading";
  if (name === "bulletListItem") return "bulletListItem";
  if (name === "numberedListItem") return "numberedListItem";
  if (name === "checkListItem") return "checkListItem";
  if (name === "quote" || name === "blockquote") return "quote";
  return "paragraph";
}
function hasVisibleBlockText(body) {
  let visible = false;
  body.forEach((inline) => {
    if (visible) return;
    if (inline.isText && inline.text && inline.text.trim()) visible = true;
  });
  return visible;
}
function extractFormatTransitionBlocks(doc, filterIds) {
  const blocks = [];
  let remaining = filterIds ? filterIds.size : Infinity;
  if (filterIds && remaining === 0) return blocks;
  doc.descendants((node) => {
    if (remaining === 0) return false;
    if (node.type.name !== "blockContainer") return;
    const body = node.firstChild;
    if (!body) return false;
    const id = typeof node.attrs.id === "string" ? node.attrs.id : `b-${blocks.length}`;
    if (filterIds && !filterIds.has(id)) return false;
    let text = "";
    body.forEach((inline) => {
      if (inline.isText) text += inline.text;
      else if (inline.type.name === "hardBreak") text += "\n";
    });
    if (!text.trim()) return false;
    const type = blockTransitionType(body);
    const level = type === "heading" ? body.attrs.level === 3 ? 3 : 2 : void 0;
    const checked = type === "checkListItem" ? Boolean(body.attrs.checked) : void 0;
    blocks.push({
      id,
      type,
      ...level ? { level } : {},
      ...checked !== void 0 ? { checked } : {},
      text
    });
    if (filterIds) remaining--;
    return false;
  });
  return blocks;
}
function sanitizeEditorClone(container, theme) {
  const clone = container.cloneNode(true);
  for (const floating of Array.from(clone.querySelectorAll(".bn-side-menu, .bn-formatting-toolbar, .bn-suggestion-menu"))) {
    floating.remove();
  }
  for (const node of [clone, ...Array.from(clone.querySelectorAll("*"))]) {
    node.removeAttribute("contenteditable");
    node.removeAttribute("id");
    node.classList?.remove("ProseMirror-focused", "ProseMirror-selectednode");
    if (theme && node.hasAttribute("data-color-scheme")) {
      node.setAttribute("data-color-scheme", theme);
    }
  }
  return clone;
}
function cloneEditorContainer(body, theme) {
  if (!body) return null;
  const container = body.querySelector(".one-note-live .bn-container") ?? body.querySelector(".bn-container");
  if (!container) return null;
  return sanitizeEditorClone(container, theme);
}
function getEditorView(editor) {
  try {
    return editor.prosemirrorView ?? null;
  } catch {
    return null;
  }
}
function blockOuterOf(root, id) {
  if (!root || !id) return null;
  return root.querySelector(`[data-node-type="blockOuter"][data-id="${CSS.escape(id)}"]:not([data-one-far])`);
}
function sanitizeBlockClone(outer, theme) {
  const clone = outer.cloneNode(true);
  for (const floating of Array.from(clone.querySelectorAll(".bn-side-menu, .bn-formatting-toolbar, .bn-suggestion-menu"))) {
    floating.remove();
  }
  for (const node of [clone, ...Array.from(clone.querySelectorAll("*"))]) {
    node.removeAttribute("contenteditable");
    node.removeAttribute("id");
    node.classList?.remove("ProseMirror-focused", "ProseMirror-selectednode");
    if (theme && node.hasAttribute("data-color-scheme")) node.setAttribute("data-color-scheme", theme);
  }
  return clone;
}
function captureBlocks(body, ids, theme) {
  const live = body.querySelector(".one-note-live");
  const bodyBox = body.getBoundingClientRect();
  const captured = [];
  for (const id of ids) {
    const outer = blockOuterOf(live, id);
    if (!outer) continue;
    const box = outer.getBoundingClientRect();
    captured.push({
      id,
      clone: sanitizeBlockClone(outer, theme),
      left: box.left - bodyBox.left,
      top: box.top - bodyBox.top,
      width: box.width,
      height: box.height
    });
  }
  return captured;
}
function selectionBlockIds(state) {
  const { selection, doc } = state;
  if (selection.empty) return [];
  const ids = [];
  doc.firstChild?.forEach((child, offset) => {
    const from = 1 + offset;
    const to = from + child.nodeSize;
    if (from < selection.to && to > selection.from && typeof child.attrs.id === "string") ids.push(child.attrs.id);
  });
  return ids;
}
function plainBlockText(node) {
  let text = "";
  node?.forEach((inline) => {
    if (inline.isText) text += inline.text;
    else if (inline.type.name === "hardBreak") text += "\n";
  });
  return text;
}
function precedingHeadingContext(doc, blockId) {
  if (!blockId) return {};
  let previous = null;
  let found = null;
  doc.firstChild?.forEach((child) => {
    if (found) return;
    if (child.attrs.id === blockId) found = previous;
    else previous = child;
  });
  const body = found?.firstChild;
  if (!body) return {};
  const text = plainBlockText(body).trim();
  if (!text) return {};
  if (body.type.name === "heading") return { precedingHeading: text };
  if (body.type.name === "paragraph" && text.length <= 48 && !/[\r\n.!?。！？]/u.test(text)) return { precedingHeading: text };
  return {};
}
function isWindowed(state) {
  return Boolean(BLOCK_WINDOW_KEY.getState(state)?.on || TABLE_WINDOW_KEY.getState(state)?.tables.length);
}
function canReplay(snapshot, state) {
  return isSnapshotReplayable(snapshot, state.doc) && Boolean(snapshot?.scope || !isWindowed(state));
}
var FINISH_WORD = "Finish the current word, then format.";
function refreshJustify(view) {
  if (!view) return;
  try {
    if (FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)?.mode !== "left") refreshFastJustify(view);
  } catch {
  }
}
function isSnapshotReplayable(snapshot, doc) {
  if (!snapshot || !snapshot.formattedBlocks.length) return false;
  const cache = snapshot.replayCache ?? (snapshot.replayCache = /* @__PURE__ */ new WeakMap());
  const cached = cache.get(doc);
  if (cached !== void 0) return cached;
  const group = doc.firstChild;
  const wantedBlocks = snapshot.formattedBlocks;
  if (group && group.type.name === "blockGroup") {
    const hints = snapshot.hintIndices ?? (snapshot.hintIndices = /* @__PURE__ */ new Map());
    let allMatchedViaHints = hints.size >= wantedBlocks.length;
    if (allMatchedViaHints) {
      for (const expected of wantedBlocks) {
        const idx = hints.get(expected.id);
        if (idx === void 0) {
          allMatchedViaHints = false;
          break;
        }
        let hitIdx = -1;
        for (const delta of [0, 1, -1, 2, -2]) {
          const probe = idx + delta;
          if (probe < 0 || probe >= group.childCount) continue;
          const child = group.child(probe);
          if (child.type.name === "blockContainer" && child.attrs.id === expected.id) {
            hitIdx = probe;
            break;
          }
        }
        if (hitIdx < 0) {
          allMatchedViaHints = false;
          break;
        }
        const body = group.child(hitIdx).firstChild;
        if (!body || blockTransitionType(body) !== expected.type || !hasVisibleBlockText(body)) {
          cache.set(doc, false);
          return false;
        }
        if (hitIdx !== idx) hints.set(expected.id, hitIdx);
      }
      if (allMatchedViaHints) {
        cache.set(doc, true);
        return true;
      }
    }
    const wanted = new Map(wantedBlocks.map((block) => [block.id, block.type]));
    let remaining = wanted.size;
    for (let i = 0; i < group.childCount && remaining > 0; i++) {
      const child = group.child(i);
      if (child.type.name !== "blockContainer") continue;
      const id = typeof child.attrs.id === "string" ? child.attrs.id : "";
      if (!id) continue;
      const expectedType = wanted.get(id);
      if (expectedType === void 0) continue;
      const body = child.firstChild;
      if (!body || blockTransitionType(body) !== expectedType || !hasVisibleBlockText(body)) {
        cache.set(doc, false);
        return false;
      }
      hints.set(id, i);
      wanted.delete(id);
      remaining--;
    }
    const ok2 = remaining === 0;
    cache.set(doc, ok2);
    return ok2;
  }
  const wantedIds = new Set(wantedBlocks.map((block) => block.id));
  const current = new Map(extractFormatTransitionBlocks(doc, wantedIds).map((block) => [block.id, block.type]));
  const ok = wantedBlocks.every((block) => current.get(block.id) === block.type);
  cache.set(doc, ok);
  return ok;
}
function caretBlockIdOf(state) {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth >= 1; depth--) {
    const node = $from.node(depth);
    if (node.type.name === "blockContainer" && typeof node.attrs.id === "string") return node.attrs.id;
  }
  return null;
}
function selectionOrigin(view) {
  try {
    const selection = view?.dom.ownerDocument.getSelection();
    if (selection && selection.rangeCount > 0) {
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      if (rect.width || rect.height) {
        return {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          width: rect.width,
          height: rect.height,
          coordinateSpace: "viewport"
        };
      }
    }
    if (view) {
      const start = view.coordsAtPos(view.state.selection.from);
      return { x: start.left, y: (start.top + start.bottom) / 2, coordinateSpace: "viewport" };
    }
  } catch {
  }
  return void 0;
}
function NoteEditor(props) {
  const mounted = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot);
  const voiceOn = voiceIsOn(props);
  const editorRootRef = useRef(null);
  return /* @__PURE__ */ jsx(
    "section",
    {
      ref: editorRootRef,
      className: "one-editor",
      "data-editor-phase": mounted ? "ready" : "loading",
      "data-color-scheme": props.theme ?? "light",
      "data-editable": props.editable !== false ? "true" : "false",
      "aria-label": props.label ?? "Note",
      children: mounted ? /* @__PURE__ */ jsx(EditorSession, { ...props, editorRootRef }) : /* @__PURE__ */ jsxs(Fragment2, { children: [
        props.editable !== false && (props.requestFormat || props.dictation || voiceOn) && /* @__PURE__ */ jsxs("div", { className: "one-toolbar", children: [
          voiceOn ? /* @__PURE__ */ jsxs(Button, { type: "button", variant: "ghost", disabled: true, children: [
            /* @__PURE__ */ jsx(MicrophoneIcon, { size: 16 }),
            /* @__PURE__ */ jsx("span", { className: "one-toolbar-label", children: "Record voice" })
          ] }) : props.dictation && /* @__PURE__ */ jsx(Button, { type: "button", variant: "ghost", disabled: true, children: "Start dictation" }),
          props.requestFormat && /* @__PURE__ */ jsxs(Button, { type: "button", variant: "ghost", className: "one-format-btn", disabled: true, children: [
            /* @__PURE__ */ jsx(SparklesIcon, { size: 16, className: "one-ai-sparkle" }),
            /* @__PURE__ */ jsx("span", { className: "one-toolbar-label", children: AI_LABELS.note })
          ] })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "one-body one-loading", role: "status", "aria-label": "Loading note", children: [
          /* @__PURE__ */ jsx("span", {}),
          /* @__PURE__ */ jsx("span", {}),
          /* @__PURE__ */ jsx("span", {})
        ] })
      ] })
    }
  );
}
function FormatButtonTooltip({ children, label, style, button }) {
  const [tooltip, setTooltip] = useState();
  const restoreFocus = useRef(false);
  const open = useRef(false);
  useLayoutEffect(() => {
    const trigger = button.current;
    if (!trigger) return;
    if (tooltip && restoreFocus.current) trigger.focus({ preventScroll: true });
    restoreFocus.current = false;
    let alive = true;
    const prepare = async () => {
      void loadTransition(style);
      if (tooltip) return;
      const module = await import("./format-tooltip.js").catch(() => null);
      if (!module || !alive || trigger.matches(":active")) return;
      restoreFocus.current = trigger === trigger.ownerDocument.activeElement;
      open.current = trigger.matches(":hover, :focus-visible");
      setTooltip(module);
    };
    trigger.addEventListener("pointerenter", prepare);
    trigger.addEventListener("focus", prepare);
    return () => {
      alive = false;
      trigger.removeEventListener("pointerenter", prepare);
      trigger.removeEventListener("focus", prepare);
    };
  }, [style, button, tooltip]);
  if (!tooltip) return children;
  const Tooltip = tooltip.default;
  return /* @__PURE__ */ jsx(Tooltip, { label, defaultOpen: open.current, children });
}
function EditorSession(props) {
  const {
    noteId,
    label = "Note",
    initialBlocks,
    initialMarkdown,
    editable = true,
    theme = "light",
    onChange,
    requestFormat,
    onFormatOutcomes,
    dictation,
    formatTransition = "siri-wave",
    textJustify = "fast-justify",
    formatReviewMode = "inline",
    formatHandleRef,
    onCanReplayChange,
    voice,
    voiceCapture,
    formatVoice,
    voiceServerUrl,
    voiceSamples,
    initialVoiceRecords,
    onVoiceRecordSave,
    voiceLanding = true,
    voiceHandleRef,
    editorRootRef,
    editorRef,
    collabHistory,
    windowing = "auto",
    extensions,
    uploadFile
  } = props;
  const transitionStyle = normalizeFormatTransitionStyle(formatTransition);
  const [windowed] = useState(windowing !== "off");
  const noteSchema = useMemo(() => windowed ? windowedNoteSchema(getNoteBlockSchema()) : getNoteBlockSchema(), [windowed]);
  const fastJustifyExtension = useMemo(
    () => createExtension({
      key: "one-fast-justify",
      prosemirrorPlugins: [createFastJustifyPlugin({ initialMode: textJustify, options: { hangPunctuation: 0 } })]
    }),
    []
    // eslint-disable-line react-hooks/exhaustive-deps -- mode updates live via setFastJustifyMode
  );
  const windowExtension = useMemo(
    () => createExtension({ key: "one-block-window", prosemirrorPlugins: [createBlockWindowPlugin(), createTableWindowPlugin()] }),
    []
  );
  const [direct] = useState(() => directBlocks(initialBlocks));
  const uploadRef = useRef({ upload: uploadFile, fail: () => {
  } });
  uploadRef.current.upload = uploadFile ?? uploadRef.current.upload;
  const [upload] = useState(() => uploadFile && (async (file, blockId) => {
    try {
      return await uploadRef.current.upload(file, blockId);
    } catch (error) {
      uploadRef.current.fail();
      throw error;
    }
  }));
  const editor = useCreateNoteEditor({
    schema: noteSchema,
    // eslint-disable-line @typescript-eslint/no-explicit-any
    initialContent: direct,
    ...upload ? { uploadFile: upload } : {},
    ...noteContentOptions({ label, editable }),
    ...NOTE_DROP_CURSOR ? { dropCursor: NOTE_DROP_CURSOR } : {},
    extensions: [...windowed ? [windowExtension] : [], fastJustifyExtension, noteKeyboardExtension, ...extensions ?? []]
  });
  useContentSemantics(editor, { editable, textJustify });
  const uid = useId();
  const voiceOn = editable && voiceIsOn(props);
  const voiceOptions = voice && typeof voice === "object" && !isVoiceProvider(voice) ? voice : {};
  const serverUrl = voiceServerUrl ?? voiceOptions.serverUrl;
  const recordsRef = useMemo(() => ({ current: [...initialVoiceRecords ?? voiceOptions.initialRecords ?? []] }), [noteId]);
  const callbacks = useRef({ onChange, onVoiceRecordSave, onCanReplayChange, onFormatOutcomes });
  callbacks.current = { onChange, onVoiceRecordSave, onCanReplayChange, onFormatOutcomes };
  const reportSkippedFormat = (error) => {
    if (error instanceof Error && "outcomes" in error && Array.isArray(error.outcomes)) {
      callbacks.current.onFormatOutcomes?.(error.outcomes);
    }
  };
  const keepsRecords = voiceOn || recordsRef.current.length > 0;
  const selectionFormatOn = editable && Boolean(requestFormat);
  const lastDocument = useRef(editor.prosemirrorState.doc);
  const postFormatDocRef = useRef(null);
  const lastFormatSnapshotRef = useRef(null);
  const canReplayRef = useRef(false);
  const reportCanReplay = (value) => {
    if (canReplayRef.current === value) return;
    canReplayRef.current = value;
    callbacks.current.onCanReplayChange?.(value);
  };
  const snapshot = () => noteSnapshot(editor, keepsRecords ? recordsRef.current : void 0);
  const closeFormatChip = () => {
    pendingUndoAnchorRef.current = null;
    setFormatChip((current) => current && !current.closing ? { ...current, closing: true } : current);
  };
  const closeVoiceToast = (kind) => {
    setToast((current) => current && (!kind || current.kind === kind) && current.open ? { ...current, open: false } : current);
  };
  const reportChange = useCallback(() => {
    const document2 = editor.prosemirrorState.doc;
    const previous = lastDocument.current;
    lastDocument.current = document2;
    if (document2.eq(previous)) return;
    const reconciled = reconcileFormatUndoDoc(postFormatDocRef.current, document2);
    if (reconciled.invalidated) {
      postFormatDocRef.current = null;
      closeFormatChip();
    }
    if (lastFormatSnapshotRef.current) {
      reportCanReplay(canReplay(lastFormatSnapshotRef.current, editor.prosemirrorState));
    }
    if (editable && editor.isEditable) callbacks.current.onChange?.(snapshot());
  }, [editor, editable, recordsRef, keepsRecords]);
  const [phase, setPhase] = useState({ kind: "idle" });
  const [notice, setNotice] = useState(null);
  const noticeTimer = useRef(void 0);
  const pending = useRef(null);
  const scopedPending = useRef(null);
  const formatButton = useRef(null);
  const voiceButton = useRef(null);
  const bodyRef = useRef(null);
  const voiceCollapseRef = useRef(null);
  const lastEditorBookmarkRef = useRef(null);
  const voiceAnchorBookmarkRef = useRef(null);
  const lastEditorAnchorRef = useRef(null);
  const voiceAnchorRef = useRef(null);
  const collabHistoryRef = useRef(collabHistory);
  collabHistoryRef.current = collabHistory;
  const pendingLanding = useRef(null);
  const landingRun = useRef(null);
  const pendingFormatRun = useRef(null);
  const pendingReplay = useRef(null);
  const formatRun = useRef(null);
  const pendingUndoAnchorRef = useRef(null);
  const anticipationRef = useRef(null);
  const anticipationCleanupRef = useRef(null);
  const releasedHandoffRef = useRef(null);
  const selectionShortcutRef = useRef(() => false);
  const noteShortcutRef = useRef(() => false);
  const dialogContextRef = useRef(null);
  const clipRequest = useRef(null);
  const announceTimer = useRef(void 0);
  const formatChipExitTimer = useRef(void 0);
  const voiceCollapseTimer = useRef(void 0);
  const [landingTick, setLandingTick] = useState(0);
  const [formatRunTick, setFormatRunTick] = useState(0);
  const [runActive, setRunActive] = useState(false);
  const [scopedBusy, setScopedBusy] = useState(null);
  const [noteView, setNoteView] = useState("formatted");
  const [voiceStatus, setVoiceStatus] = useState("");
  const [voiceAlert, setVoiceAlert] = useState("");
  const [toast, setToast] = useState(null);
  const [formatChip, setFormatChip] = useState(null);
  const [pendingClip, setPendingClip] = useState(null);
  const [clipNotice, setClipNotice] = useState(null);
  const clearAnticipation = () => {
    anticipationCleanupRef.current?.();
    anticipationCleanupRef.current = null;
    anticipationRef.current?.cancel();
    anticipationRef.current = null;
  };
  const clearReleasedHandoff = () => {
    if (releasedHandoffRef.current) {
      clearTimeout(releasedHandoffRef.current.timer);
      releasedHandoffRef.current = null;
    }
  };
  const takeHandoff = () => {
    if (releasedHandoffRef.current) {
      const { handoff } = releasedHandoffRef.current;
      clearReleasedHandoff();
      return handoff;
    }
    if (anticipationRef.current) {
      anticipationCleanupRef.current?.();
      anticipationCleanupRef.current = null;
      const handoff = anticipationRef.current.release();
      anticipationRef.current = null;
      return handoff;
    }
    return void 0;
  };
  const clearPendingShield = () => {
    pendingReplay.current = null;
    const queued = pendingFormatRun.current;
    if (!queued) return;
    pendingFormatRun.current = null;
    queued.premounted?.teardown();
  };
  const settleActiveRuns = () => {
    clearPendingShield();
    const landing = landingRun.current;
    landingRun.current = null;
    landing?.handle.settle();
    const fmt = formatRun.current;
    formatRun.current = null;
    fmt?.handle.settle();
  };
  const watchRun = (run) => {
    setRunActive(Boolean(formatRun.current || landingRun.current));
    if (!run) return;
    void run.handle.finished.then(() => {
      if (formatRun.current === run) formatRun.current = null;
      if (landingRun.current === run) landingRun.current = null;
      setRunActive(Boolean(formatRun.current || landingRun.current));
    }, () => {
    });
  };
  const installedNote = useRef(direct || initialBlocks === void 0 && initialMarkdown === void 0 ? noteId : null);
  useLayoutEffect(() => {
    const view = getEditorView(editor);
    if (!view || view.isDestroyed) return;
    view.dom.setAttribute("aria-label", `${label} body`);
    if (installedNote.current === noteId) return;
    const blocks = initialMarkdown === void 0 ? initialBlocks : editor.tryParseMarkdownToBlocks(initialMarkdown);
    const state = freshNoteState(view.state, blocks);
    installedNote.current = noteId;
    pending.current?.abort();
    pending.current = scopedPending.current = null;
    clipRequest.current?.abort();
    clipRequest.current = null;
    clearTimeout(noticeTimer.current);
    clearTimeout(announceTimer.current);
    clearTimeout(voiceCollapseTimer.current);
    clearTimeout(formatChipExitTimer.current);
    clearAnticipation();
    clearReleasedHandoff();
    settleActiveRuns();
    siriWave?.disposeSiriWaveGlPool();
    pendingLanding.current = pendingUndoAnchorRef.current = dialogContextRef.current = null;
    lastEditorBookmarkRef.current = voiceAnchorBookmarkRef.current = null;
    lastEditorAnchorRef.current = voiceAnchorRef.current = null;
    postFormatDocRef.current = lastFormatSnapshotRef.current = null;
    canReplayRef.current = false;
    setRunActive(false);
    setPhase({ kind: "idle" });
    setScopedBusy(null);
    setFormatChip(null);
    setToast(null);
    setNotice(null);
    setPendingClip(null);
    setClipNotice(null);
    setVoiceStatus("");
    setVoiceAlert("");
    setNoteView("formatted");
    setVoiceClosing(false);
    setActivated(void 0);
    setRuntime((current) => current?.owner === recordsRef ? current : void 0);
    voiceOpenRef.current = false;
    getEditorSurfaceStore(editor).reset();
    lastDocument.current = state.doc;
    view.updateState(state);
    const mode = effectiveJustificationForElement(view.dom, textJustify);
    if (FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)?.mode !== mode) setFastJustifyMode(view, mode);
    else if (mode !== "left" && !isFastJustifyCurrent(view)) refreshFastJustify(view);
  }, [editor, noteId, label]);
  useImperativeHandle(editorRef, () => editor, [editor]);
  useLayoutEffect(() => {
    let cancelled = false;
    const applyJustifyMode = () => {
      if (cancelled) return false;
      try {
        const view = getEditorView(editor);
        if (!view?.dom?.isConnected) return false;
        const targetMode = effectiveJustificationForElement(view.dom, textJustify);
        const currentMode = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)?.mode;
        if (currentMode !== targetMode) setFastJustifyMode(view, targetMode);
        else if (targetMode !== "left" && !isFastJustifyCurrent(view)) refreshFastJustify(view);
        return true;
      } catch {
        return false;
      }
    };
    if (!applyJustifyMode()) {
      const frame = requestAnimationFrame(() => {
        applyJustifyMode();
      });
      return () => {
        cancelled = true;
        cancelAnimationFrame(frame);
      };
    }
    return () => {
      cancelled = true;
    };
  }, [editor, textJustify]);
  useEffect(() => {
    canReplayRef.current = false;
    onCanReplayChange?.(false);
    return () => {
      onCanReplayChange?.(false);
    };
  }, [noteId]);
  useLayoutEffect(() => () => {
    clearTimeout(noticeTimer.current);
    clearTimeout(announceTimer.current);
    clearTimeout(formatChipExitTimer.current);
    clearTimeout(voiceCollapseTimer.current);
    clearAnticipation();
    clearReleasedHandoff();
    clearPendingShield();
    clipRequest.current?.abort();
    landingRun.current?.handle.cancel();
    landingRun.current = null;
    formatRun.current?.handle.cancel();
    formatRun.current = null;
    pendingUndoAnchorRef.current = null;
    siriWave?.disposeSiriWaveGlPool();
  }, []);
  useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
    scopedPending.current = null;
  }, [editor]);
  useEffect(() => {
    clearAnticipation();
    clearReleasedHandoff();
    settleActiveRuns();
  }, [transitionStyle]);
  useEffect(() => {
    if (editable && requestFormat) return;
    pending.current?.abort();
    pending.current = null;
    scopedPending.current = null;
    postFormatDocRef.current = null;
    pendingUndoAnchorRef.current = null;
    clearAnticipation();
    clearReleasedHandoff();
    setPhase({ kind: "idle" });
    setScopedBusy(null);
    setFormatChip(null);
    setNotice((current) => current?.source === "format" ? null : current);
  }, [editable, requestFormat]);
  const announce = (message, source = "format") => {
    clearTimeout(noticeTimer.current);
    setNotice({ source, message });
    noticeTimer.current = setTimeout(() => setNotice(null), 4500);
  };
  uploadRef.current.fail = () => announce("The file was not uploaded. Try again from its block.", "file");
  const refuseFile = useRef(announce);
  refuseFile.current = announce;
  useEffect(() => {
    const dom = getEditorView(editor)?.dom;
    if (!dom) return;
    const onFile = (event) => {
      const types = [...("clipboardData" in event ? event.clipboardData : event.dataTransfer)?.types ?? []];
      if (!editor.isEditable || editor.uploadFile || !types.includes("Files") || types.some((type) => type.startsWith("text/") || type.startsWith("blocknote/"))) return;
      event.preventDefault();
      event.stopPropagation();
      refuseFile.current("This note cannot take files. Add a link to the file instead.", "file");
    };
    dom.addEventListener("paste", onFile, true);
    dom.addEventListener("drop", onFile, true);
    return () => {
      dom.removeEventListener("paste", onFile, true);
      dom.removeEventListener("drop", onFile, true);
    };
  }, [editor]);
  const announceVoice = (message, priority = "polite") => {
    const text = message.replace("Raw transcript saved below.", "Raw transcript kept in the Raw transcript view.");
    const set = priority === "assertive" ? setVoiceAlert : setVoiceStatus;
    clearTimeout(announceTimer.current);
    set("");
    announceTimer.current = setTimeout(() => set(text), 40);
  };
  const dispatchVoice = (result) => {
    if (!result) return null;
    const view = editor.prosemirrorView;
    const { applied, docAfter } = dispatchWithCollabIsolation(view, result.transaction, collabHistoryRef.current);
    if (!applied) return [];
    return findAppliedBlockIds(docAfter, result.insertedBlockIds, view.state.selection.from);
  };
  const rawParagraphs = (raw) => raw.split(/\r?\n/u).map((text) => text.trim()).filter(Boolean).map((text) => ({ id: "", type: "paragraph", text }));
  const insertVoiceBlocks = (blocks) => {
    if (!editable || !editor.isEditable) throw new Error("The note is read-only.");
    const state = editor.prosemirrorView.state;
    const stableAnchor = voiceAnchorRef.current ?? lastEditorAnchorRef.current;
    const anchorArg = stableAnchor ?? resolveSafeSelectionBookmark(state.doc, voiceAnchorBookmarkRef.current ?? lastEditorBookmarkRef.current)?.$from.pos;
    const tx = createVoiceInsertAtAnchorTransaction(state, blocks, anchorArg);
    const ids = dispatchVoice(tx) ?? [];
    if (ids.length > 0) {
      voiceAnchorRef.current = null;
      voiceAnchorBookmarkRef.current = null;
    }
    return ids;
  };
  const queueLanding = (landing) => {
    pendingLanding.current = landing;
    setLandingTick((tick) => tick + 1);
  };
  useEffect(() => {
    return editor.onSelectionChange(() => {
      const focused = typeof editor.isFocused === "function" ? editor.isFocused() : Boolean(editor.isFocused);
      if (!focused) return;
      try {
        lastEditorBookmarkRef.current = editor.prosemirrorState.selection.getBookmark();
        lastEditorAnchorRef.current = captureVoiceAnchor(editor.prosemirrorState);
      } catch {
      }
    });
  }, [editor]);
  useEffect(() => {
    const tiptap = editor._tiptapEditor;
    const onTransaction = ({ transaction, appendedTransactions = [] }) => {
      if (transaction.docChanged || appendedTransactions.some((tr) => tr.docChanged)) settleActiveRuns();
      for (const tr of [transaction, ...appendedTransactions]) {
        voiceAnchorRef.current = mapVoiceInsertionAnchor(voiceAnchorRef.current, tr);
        lastEditorAnchorRef.current = mapVoiceInsertionAnchor(lastEditorAnchorRef.current, tr);
      }
    };
    tiptap.on("transaction", onTransaction);
    return () => {
      tiptap.off("transaction", onTransaction);
    };
  }, [editor]);
  useEffect(() => {
    if (voiceOn) return;
    clipRequest.current?.abort();
    clipRequest.current = null;
    setPendingClip(null);
  }, [voiceOn]);
  const captureVoiceInsertionAnchor = () => {
    if (lastEditorAnchorRef.current) {
      voiceAnchorRef.current = lastEditorAnchorRef.current;
    } else {
      try {
        voiceAnchorRef.current = captureVoiceAnchor(editor.prosemirrorState);
      } catch {
        voiceAnchorRef.current = null;
      }
    }
    if (lastEditorBookmarkRef.current) {
      voiceAnchorBookmarkRef.current = lastEditorBookmarkRef.current;
      return;
    }
    try {
      voiceAnchorBookmarkRef.current = editor.prosemirrorState.selection.getBookmark();
    } catch {
      voiceAnchorBookmarkRef.current = null;
    }
  };
  const reanchorVoiceInsertion = () => {
    try {
      const fresh = captureVoiceAnchor(editor.prosemirrorState);
      voiceAnchorRef.current = fresh;
      lastEditorAnchorRef.current = fresh;
      voiceAnchorBookmarkRef.current = editor.prosemirrorState.selection.getBookmark();
      lastEditorBookmarkRef.current = voiceAnchorBookmarkRef.current;
    } catch {
      voiceAnchorRef.current = null;
      voiceAnchorBookmarkRef.current = null;
    }
  };
  const runtimeOptions = useMemo(() => ({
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
      const ids = insertVoiceBlocks(blocks);
      if (ids.length > 0) {
        queueLanding({
          ids,
          blocks: voiceLanding ? blocks : [],
          raw: record.editedRawTranscript ?? record.rawTranscript,
          languages: record.detectedLanguages
        });
      }
      return ids;
    },
    onInsertRaw: (raw) => {
      const ids = insertVoiceBlocks(rawParagraphs(raw));
      if (ids.length > 0) {
        queueLanding({ ids, blocks: [], raw: "", languages: [] });
      }
      return ids;
    },
    hasBlock: (id) => {
      try {
        return Boolean(editor.getBlock(id));
      } catch {
        return false;
      }
    },
    onReplaceBlocks: (ids, next, context) => {
      if (!editable || !editor.isEditable) return null;
      const change = createVoiceReplaceBlocksTransaction(editor.prosemirrorView.state, ids, next, void 0, { expected: context?.expected });
      const applied = dispatchVoice(change);
      return applied && applied.length > 0 ? { blockIds: applied, keptBlockIds: change?.keptBlockIds ?? [] } : null;
    },
    onRecordsChange: (next) => {
      const previous = recordsRef.current;
      recordsRef.current = next;
      for (const record of next) {
        if (previous.find((entry) => entry.id === record.id) !== record) callbacks.current.onVoiceRecordSave?.(record, next);
      }
      if (editable) callbacks.current.onChange?.(snapshot());
      if (!next.length) setNoteView("formatted");
    },
    onAnnounce: announceVoice
  }), [recordsRef, voiceOn, serverUrl, voice, voiceLanding, editable, editor]);
  const [runtime, setRuntime] = useState();
  const [activated, setActivated] = useState();
  const publish = useCallback((controller) => {
    setRuntime({ owner: recordsRef, controller });
  }, [recordsRef]);
  const voiceNote = runtime?.owner === recordsRef ? runtime.controller : void 0;
  const records = voiceNote?.records ?? recordsRef.current;
  const voiceQueue = useMemo(() => /* @__PURE__ */ new Set(), [recordsRef]);
  useLayoutEffect(() => () => {
    for (const call of voiceQueue) call(null);
    voiceQueue.clear();
  }, [voiceQueue]);
  useEffect(() => {
    if (voiceNote?.isOpen) void loadTransition(transitionStyle);
  }, [voiceNote?.isOpen, transitionStyle]);
  const discardable = useRef(voiceNote?.canUndoDiscard);
  useEffect(() => {
    if (voiceNote?.canUndoDiscard && !discardable.current) setToast({ key: Date.now(), kind: "discard", open: true });
    if (!voiceNote?.canUndoDiscard) closeVoiceToast("discard");
    discardable.current = voiceNote?.canUndoDiscard;
  }, [voiceNote?.canUndoDiscard]);
  const [voiceAnimState, setVoiceAnimState] = useState("closed");
  const [voiceClosing, setVoiceClosing] = useState(false);
  const voiceOpenRef = useRef(voiceNote?.isOpen);
  const voiceRendered = Boolean(voiceOn && (voiceNote?.isOpen || voiceClosing || voiceOpenRef.current));
  useLayoutEffect(() => {
    clearTimeout(voiceCollapseTimer.current);
    voiceCollapseTimer.current = void 0;
    if (!voiceOn) {
      voiceOpenRef.current = false;
      setVoiceClosing(false);
      setVoiceAnimState("closed");
      return;
    }
    if (voiceNote?.isOpen) {
      const wasOpen = voiceOpenRef.current;
      voiceOpenRef.current = true;
      setVoiceClosing(false);
      if (prefersReducedMotion()) {
        setVoiceAnimState("open");
        return;
      }
      if (!wasOpen) {
        setVoiceAnimState("closed");
        void voiceCollapseRef.current?.offsetHeight;
        const frame = requestAnimationFrame(() => setVoiceAnimState("open"));
        return () => cancelAnimationFrame(frame);
      }
      setVoiceAnimState("open");
      return;
    }
    if (!voiceOpenRef.current) return;
    voiceOpenRef.current = false;
    setVoiceAnimState("closed");
    if (prefersReducedMotion()) {
      setVoiceClosing(false);
      return;
    }
    setVoiceClosing(true);
    voiceCollapseTimer.current = setTimeout(() => {
      voiceCollapseTimer.current = void 0;
      setVoiceClosing(false);
    }, MOTION.exit + 32);
  }, [voiceOn, voiceNote?.isOpen]);
  const revealFormatChip = useCallback((anchor) => {
    const view = getEditorView(editor);
    if (!view || !isFormatUndoEligible(postFormatDocRef.current, view.state.doc)) return;
    setFormatChip({ key: Date.now(), scope: anchor.scope, blockIds: anchor.blockIds, closing: false });
    const message = anchor.scope === "note" ? "Note formatted. Use Undo to restore the previous layout." : anchor.scope === "selection" ? "Selection formatted. Use Undo to restore the previous text." : "Block formatted. Use Undo to restore the previous text.";
    announceVoice(message);
  }, [editor]);
  useEffect(() => {
    clearTimeout(formatChipExitTimer.current);
    formatChipExitTimer.current = void 0;
    if (!formatChip?.closing) return;
    const key = formatChip.key;
    const wait = prefersReducedMotion() ? MOTION.out + 20 : MOTION.exit + 30;
    formatChipExitTimer.current = setTimeout(() => {
      formatChipExitTimer.current = void 0;
      setFormatChip((current) => current?.key === key && current.closing ? null : current);
    }, wait);
  }, [formatChip]);
  const focusNote = () => requestAnimationFrame(() => {
    if (editor.domElement?.isConnected) editor.focus();
  });
  useLayoutEffect(() => {
    const landing = pendingLanding.current;
    pendingLanding.current = null;
    if (!landing) return;
    focusNote();
    const editorEl = editor.domElement;
    const body = bodyRef.current;
    if (!editorEl || !body || !landing.ids.length) return;
    const find = (id) => blockOuterOf(editorEl, id) ?? editorEl.querySelector(`[data-id="${CSS.escape(id)}"]:not([data-one-far])`);
    const elements = landing.ids.map(find);
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    elements.at(-1)?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
    if (!landing.blocks.length || elements.some((element) => !element)) return;
    clearPendingShield();
    landingRun.current?.handle.cancel();
    formatRun.current?.handle.cancel();
    formatRun.current = null;
    try {
      landingRun.current = startLanding(body, editorEl, elements, landing, transitionStyle, theme);
    } catch {
      landingRun.current = null;
    }
    watchRun(landingRun.current);
  }, [landingTick]);
  useLayoutEffect(() => {
    const run = pendingFormatRun.current;
    pendingFormatRun.current = null;
    if (!run) return;
    const body = bodyRef.current;
    if (!body || performance.now() - run.startedAt >= FIRST_FRAME_LIMIT_MS) {
      run.premounted?.teardown();
      if (run.undoAnchor) revealFormatChip(run.undoAnchor);
      return;
    }
    landingRun.current?.handle.cancel();
    landingRun.current = null;
    formatRun.current?.handle.cancel();
    formatRun.current = null;
    try {
      formatRun.current = run.snapshot.scope ? startScopedFormatTransition(body, run, theme) : startOnCanvasFormatTransition(body, run, theme);
      if (!formatRun.current) run.premounted?.teardown();
    } catch {
      run.premounted?.teardown();
      formatRun.current = null;
    }
    const activeRun = formatRun.current;
    watchRun(activeRun);
    if (run.undoAnchor) {
      const anchor = run.undoAnchor;
      pendingUndoAnchorRef.current = anchor;
      if (!activeRun) {
        if (pendingUndoAnchorRef.current === anchor) {
          pendingUndoAnchorRef.current = null;
          revealFormatChip(anchor);
        }
      } else {
        void activeRun.handle.finished.then((outcome) => {
          if (pendingUndoAnchorRef.current !== anchor) return;
          pendingUndoAnchorRef.current = null;
          if (outcome === "completed") revealFormatChip(anchor);
        }, () => {
        });
      }
    }
  }, [formatRunTick]);
  useEffect(() => {
    const root = editorRootRef.current ?? bodyRef.current?.closest(".one-editor");
    if (!root) return;
    const doc = root.ownerDocument;
    const apple = isApplePlatform();
    const onPointerDown = (event) => {
      const target = event.target;
      if (target?.closest(".one-toast-stack, .one-undo-chip")) return;
      settleActiveRuns();
    };
    const onKeyDown = (event) => {
      settleActiveRuns();
      const mod = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!mod || !event.shiftKey || event.altKey || event.repeat) return;
      const key = event.key.toLowerCase();
      if (key === "f" || event.code === "KeyF") {
        const view = getEditorView(editor);
        if (!view || !(event.target instanceof Node) || !view.dom.contains(event.target)) return;
        if (!selectionShortcutRef.current()) return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === "Enter" || event.code === "Enter") {
        if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return;
        if (!noteShortcutRef.current()) return;
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const onDocumentKeyDown = (event) => {
      if (event.key !== "Escape") return;
      let cancelledRequest = false;
      if (scopedPending.current) {
        scopedPending.current.abort();
        scopedPending.current = null;
        pending.current = null;
        setScopedBusy(null);
        cancelledRequest = true;
      } else if (pending.current) {
        pending.current.abort();
        pending.current = null;
        dialogContextRef.current = null;
        setPhase((current) => current.kind === "requesting" ? { kind: "idle" } : current);
        cancelledRequest = true;
      }
      if (cancelledRequest) {
        clearAnticipation();
        clearReleasedHandoff();
        announce("Formatting cancelled.");
        event.preventDefault();
      }
      if (!formatRun.current && !landingRun.current && !anticipationRef.current && !pendingReplay.current && !pendingFormatRun.current) return;
      clearAnticipation();
      clearReleasedHandoff();
      settleActiveRuns();
    };
    root.addEventListener("compositionstart", settleActiveRuns, true);
    root.addEventListener("beforeinput", settleActiveRuns, true);
    root.addEventListener("pointerdown", onPointerDown, true);
    root.addEventListener("keydown", onKeyDown, true);
    doc.addEventListener("keydown", onDocumentKeyDown, true);
    return () => {
      root.removeEventListener("compositionstart", settleActiveRuns, true);
      root.removeEventListener("beforeinput", settleActiveRuns, true);
      root.removeEventListener("pointerdown", onPointerDown, true);
      root.removeEventListener("keydown", onKeyDown, true);
      doc.removeEventListener("keydown", onDocumentKeyDown, true);
    };
  }, [editorRootRef]);
  const transcribeClip = async (audio, name = "the audio clip") => {
    if (!voiceOn || !voiceNote) return false;
    clipRequest.current?.abort();
    const request2 = new AbortController();
    clipRequest.current = request2;
    setNoteView("formatted");
    setClipNotice(null);
    voiceNote.open();
    setPendingClip(name);
    announceVoice(`Transcribing ${name}.`);
    let local;
    try {
      local = await import("./local-voice-provider.js");
      if (request2.signal.aborted) return false;
      const result = await local.transcribeAudioBlob(audio, {
        serverUrl: serverUrl ?? DEFAULT_LOCAL_VOICE_SERVER_URL,
        language: voiceNote.languageMode,
        signal: request2.signal
      });
      if (request2.signal.aborted) return false;
      const text = (result.rawText || result.text).trim();
      if (!text) {
        const message = `No speech found in ${name}.`;
        setClipNotice({ tone: "error", message });
        announceVoice(message, "assertive");
        return false;
      }
      voiceNote.loadSampleTranscript(text, {
        mode: "instant",
        label: `Clip \xB7 ${shortVoiceModel(result.model) || "local model"}`,
        meta: {
          durationMs: result.durationMs,
          inferenceMs: result.inferenceMs,
          rtf: result.rtf,
          model: result.model,
          engine: result.model,
          language: result.language,
          detectedLanguages: result.detectedLanguages,
          segments: result.segments
        }
      });
      return true;
    } catch (error) {
      if (request2.signal.aborted) return false;
      const message = local && error instanceof local.LocalVoiceServerError && error.loading ? "The local speech model is still loading. Try again in a few seconds." : local && error instanceof local.LocalVoiceServerError && error.code === "transcription-failed" ? `Could not transcribe ${name}. Try a WAV, MP3, M4A or WebM file.` : "Could not reach the local voice server. Start it with npm run voice:server, then try again.";
      setClipNotice({ tone: "error", message });
      announceVoice(message, "assertive");
      return false;
    } finally {
      if (clipRequest.current === request2) {
        clipRequest.current = null;
        setPendingClip(null);
      }
    }
  };
  const voiceHandle = voiceNote ? {
    open: () => {
      if (!voiceOn) return;
      setNoteView("formatted");
      voiceNote.open();
    },
    startRecording: () => {
      if (!voiceOn) return;
      setNoteView("formatted");
      setClipNotice(null);
      voiceNote.startRecording();
    },
    loadSample: (text, options) => {
      if (!voiceOn) return;
      setNoteView("formatted");
      setClipNotice(null);
      voiceNote.loadSampleTranscript(text, options);
    },
    transcribeClip,
    showView: (view) => setNoteView(view === "raw" && voiceNote.records.length ? "raw" : "formatted")
  } : void 0;
  const activate = (call) => {
    if (!voiceOn) return call(null);
    if (voiceHandle) return call(voiceHandle);
    voiceQueue.add(call);
    preloadVoice();
    setActivated(recordsRef);
  };
  useLayoutEffect(() => {
    if (!voiceHandle) return;
    for (const call of voiceQueue) call(voiceOn ? voiceHandle : null);
    voiceQueue.clear();
  });
  useImperativeHandle(voiceHandleRef, () => ({
    open: () => activate((handle) => handle?.open()),
    startRecording: () => activate((handle) => handle?.startRecording()),
    loadSample: (text, options) => activate((handle) => handle?.loadSample(text, options)),
    transcribeClip: (audio, name) => new Promise((resolve) => {
      activate((handle) => resolve(handle?.transcribeClip(audio, name) ?? false));
    }),
    showView: (view) => setNoteView(view === "raw" && records.length ? "raw" : "formatted")
  }));
  const beginAnticipation = (trigger, event, blockIds) => {
    const isInk = transitionStyle === "ink";
    if (!isSiriWaveStyle(transitionStyle) && !isInk || phase.kind !== "idle" || pending.current || !editable || !editor.isEditable) return;
    if (event.button !== 0) return;
    const body = bodyRef.current;
    const live = body?.querySelector(".one-note-live") ?? void 0;
    const origin = originFromElement(trigger);
    if (!body || !origin) return;
    clearAnticipation();
    clearReleasedHandoff();
    settleActiveRuns();
    const anticipation = isInk ? ink?.startInkAnticipation({
      stageEl: body,
      targetEl: live,
      blockIds: blockIds?.length ? blockIds : void 0,
      origin,
      pointerEvent: event.nativeEvent,
      theme
    }) : siriWave?.startSiriWaveAnticipation({
      stageEl: body,
      targetEl: live,
      blockIds: blockIds?.length ? blockIds : void 0,
      origin,
      pointerEvent: event.nativeEvent,
      theme
    });
    if (!anticipation) return;
    anticipationRef.current = anticipation;
    const win = trigger.ownerDocument.defaultView;
    if (!win) return;
    const onMove = (e) => {
      anticipation.update(e);
    };
    const onCancel = () => {
      clearAnticipation();
    };
    const onUp = (e) => {
      anticipationCleanupRef.current?.();
      anticipationCleanupRef.current = null;
      const active = anticipationRef.current;
      anticipationRef.current = null;
      if (!active) return;
      const target = e.target;
      if (target && trigger.contains(target)) {
        const handoff = active.release();
        clearReleasedHandoff();
        const timer = setTimeout(() => {
          releasedHandoffRef.current = null;
        }, 300);
        releasedHandoffRef.current = { handoff, timer };
      } else {
        active.cancel();
      }
    };
    win.addEventListener("pointermove", onMove);
    win.addEventListener("pointerup", onUp, true);
    win.addEventListener("pointercancel", onCancel, true);
    anticipationCleanupRef.current = () => {
      win.removeEventListener("pointermove", onMove);
      win.removeEventListener("pointerup", onUp, true);
      win.removeEventListener("pointercancel", onCancel, true);
    };
  };
  const onFormatPointerDown = (event) => {
    if (event.button === 0) event.preventDefault();
    const button = formatButton.current;
    if (button) beginAnticipation(button, event);
  };
  const commitFormatWithTransition = (transaction, rawTranscript, style, origin, pressure, handoff) => {
    const view = editor.prosemirrorView;
    const startedAt = performance.now();
    const body = bodyRef.current;
    clearPendingShield();
    landingRun.current?.handle.cancel();
    landingRun.current = null;
    formatRun.current?.handle.cancel();
    formatRun.current = null;
    postFormatDocRef.current = null;
    pendingUndoAnchorRef.current = null;
    setFormatChip(null);
    const windowed2 = isWindowed(view.state);
    const rawContainerTemplate = windowed2 ? null : cloneEditorContainer(body, theme);
    const premounted = body && rawContainerTemplate ? premountWholeFormatShield(body, rawContainerTemplate, style, theme) : void 0;
    try {
      const docBefore = view.state.doc;
      const collab = collabHistoryRef.current;
      if (collab?.isolateBefore) view.dispatch(collab.isolateBefore(transaction));
      else view.dispatch(transaction);
      if (view.state.doc === docBefore) {
        premounted?.teardown();
        return false;
      }
      finalizeCollabHistoryBoundary(view, collab);
      refreshJustify(view);
    } catch (error) {
      premounted?.teardown();
      throw error;
    }
    lastDocument.current = view.state.doc;
    postFormatDocRef.current = view.state.doc;
    if (windowed2 || isWindowed(view.state)) {
      premounted?.teardown();
      lastFormatSnapshotRef.current = null;
      reportCanReplay(false);
      revealFormatChip({ scope: "note", blockIds: [] });
      return true;
    }
    const formattedBlocks = extractFormatTransitionBlocks(view.state.doc);
    const detectedLanguages = detectVoiceLanguages(rawTranscript).detectedLanguages;
    const nextSnapshot = { rawContainerTemplate, rawTranscript, formattedBlocks, detectedLanguages };
    lastFormatSnapshotRef.current = nextSnapshot;
    reportCanReplay(true);
    pendingFormatRun.current = {
      startedAt,
      style,
      origin: origin ?? handoff?.origin ?? originFromElement(formatButton.current),
      pressure: pressure ?? handoff?.pressure,
      handoff,
      snapshot: nextSnapshot,
      premounted,
      undoAnchor: { scope: "note", blockIds: [] }
    };
    setFormatRunTick((tick) => tick + 1);
    return true;
  };
  const commitScopedFormat = (view, scope, result, sources, style, origin, handoff) => {
    const startedAt = performance.now();
    const body = bodyRef.current;
    clearPendingShield();
    landingRun.current?.handle.cancel();
    landingRun.current = null;
    formatRun.current?.handle.cancel();
    formatRun.current = null;
    postFormatDocRef.current = null;
    pendingUndoAnchorRef.current = null;
    setFormatChip(null);
    const raw = body ? captureBlocks(body, result.sourceBlockIds, theme) : [];
    const hideIds = Array.from(/* @__PURE__ */ new Set([...result.sourceBlockIds, ...result.resultBlockIds]));
    const premounted = body && raw.length ? premountScopedFormatShield(body, raw, hideIds, style) : void 0;
    try {
      const docBefore = view.state.doc;
      const collab = collabHistoryRef.current;
      if (collab?.isolateBefore) view.dispatch(collab.isolateBefore(result.transaction));
      else view.dispatch(result.transaction);
      if (view.state.doc === docBefore) {
        premounted?.teardown();
        return false;
      }
      finalizeCollabHistoryBoundary(view, collab);
      refreshJustify(view);
    } catch (error) {
      premounted?.teardown();
      throw error;
    }
    lastDocument.current = view.state.doc;
    postFormatDocRef.current = view.state.doc;
    const resultIds = new Set(result.resultBlockIds);
    const formattedBlocks = extractFormatTransitionBlocks(view.state.doc, resultIds);
    const rawTranscript = sources.map((source) => source.text).join("\n");
    const nextSnapshot = {
      rawContainerTemplate: null,
      rawTranscript,
      formattedBlocks,
      detectedLanguages: detectVoiceLanguages(rawTranscript).detectedLanguages,
      scope: { raw, resultBlockIds: [...result.resultBlockIds] }
    };
    lastFormatSnapshotRef.current = nextSnapshot;
    reportCanReplay(formattedBlocks.length > 0);
    pendingFormatRun.current = {
      startedAt,
      style,
      origin: origin ?? handoff?.origin,
      pressure: handoff?.pressure,
      handoff,
      snapshot: nextSnapshot,
      premounted,
      undoAnchor: { scope, blockIds: [...result.resultBlockIds] }
    };
    setFormatRunTick((tick) => tick + 1);
    return true;
  };
  const request = async (options) => {
    if (!editable || !editor.isEditable || !requestFormat || pending.current || phase.kind !== "idle") return false;
    if (getEditorView(editor)?.composing) {
      announce(FINISH_WORD);
      return false;
    }
    const effectiveStyle = normalizeFormatTransitionStyle(options?.style ?? transitionStyle);
    const handoff = options?.handoff ?? takeHandoff();
    const origin = options?.origin ?? handoff?.origin ?? originFromElement(formatButton.current);
    const pressure = options?.pressure ?? handoff?.pressure;
    setNoteView("formatted");
    settleActiveRuns();
    const original = editor.prosemirrorState.doc;
    const input = noteFormatSources(original);
    if (!input.length) {
      announce("Add text to format.");
      return false;
    }
    const rawTranscript = input.map((source) => source.text).join("\n");
    const controller = new AbortController();
    pending.current = controller;
    setPhase({ kind: "requesting" });
    announceVoice("Formatting note.");
    try {
      const sources = readNoteFormatSources(input);
      const [result] = await Promise.all([requestFormat(sources, controller.signal, { scope: "note" }), loadTransition(effectiveStyle)]);
      await compositionSettled(editor.prosemirrorView, controller.signal);
      if (controller.signal.aborted || pending.current !== controller) return false;
      if (!editor.isEditable) {
        setPhase({ kind: "idle" });
        return false;
      }
      const plan = readNoteFormatPlan(result, sources);
      const candidate = createApprovedNoteFormat(editor.prosemirrorState, original, plan);
      if (!candidate) {
        announce("The note is already formatted.");
        setPhase({ kind: "idle" });
        return false;
      }
      if (formatReviewMode === "dialog") {
        dialogContextRef.current = { rawTranscript, origin, handoff, style: effectiveStyle };
        setPhase({ kind: "review", original, plan, preview: docToBlocks(candidate.transaction.doc) });
        announce("Format ready for review.");
        return true;
      }
      const committed = commitFormatWithTransition(candidate.transaction, rawTranscript, effectiveStyle, origin, pressure, handoff);
      setPhase({ kind: "idle" });
      if (!committed) return false;
      callbacks.current.onFormatOutcomes?.(candidate.outcomes);
      if (candidate.left.length) announce(leftBlocksMessage(candidate.left));
      else setNotice(null);
      return true;
    } catch (error) {
      if (controller.signal.aborted || pending.current !== controller) return false;
      reportSkippedFormat(error);
      announce(editor.prosemirrorState.doc.eq(original) ? "Could not format the note. Try again." : "The note changed. Request a new format.");
      setPhase({ kind: "idle" });
      return false;
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };
  const requestScoped = async (target) => {
    if (!editable || !editor.isEditable || !requestFormat || pending.current || phase.kind !== "idle") return false;
    const view = getEditorView(editor);
    if (!view) return false;
    if (view.composing) {
      announce(FINISH_WORD);
      return false;
    }
    const style = transitionStyle;
    const handoff = takeHandoff();
    const origin = (target.kind === "selection" ? target.origin : void 0) ?? originFromElement(target.trigger) ?? handoff?.origin ?? selectionOrigin(view);
    settleActiveRuns();
    const snapshotDoc = view.state.doc;
    let sources;
    let range = null;
    let context;
    if (target.kind === "block") {
      sources = noteFormatSources(snapshotDoc, { blockIds: target.opportunity.blockIds });
      context = { scope: "block", reason: target.opportunity.reason, ...precedingHeadingContext(snapshotDoc, sources[0]?.id) };
    } else {
      const eligibility = detectExecutableSelectionFormat(view.state);
      if (!eligibility.eligible || !eligibility.opportunity) {
        announce(eligibility.reason === "Selection is already formatted" ? "Selection is already formatted." : "Select text to format.");
        return false;
      }
      const opportunity = eligibility.opportunity;
      range = { from: opportunity.from, to: opportunity.to };
      const selection = noteSelectionFormatSources(snapshotDoc, opportunity.from, opportunity.to);
      sources = selection.sources;
      if (sources.length && sources.every((source) => source.kind !== "paragraph")) {
        announce("Selection is already formatted.");
        return false;
      }
      const partialIds = selection.partialBlocks ? Object.keys(selection.partialBlocks) : void 0;
      context = selection.isPartialBlock ? { scope: "selection", partial: true } : {
        scope: "selection",
        ...partialIds?.length ? { partialBlockIds: partialIds } : {},
        ...precedingHeadingContext(snapshotDoc, sources[0]?.id)
      };
    }
    if (!sources.length) {
      announce(target.kind === "selection" ? "Select text to format." : "This block has no text to format.");
      return false;
    }
    const controller = new AbortController();
    pending.current = controller;
    scopedPending.current = controller;
    setScopedBusy(target.kind === "block" ? { kind: "block", blockId: target.opportunity.blockId } : { kind: "selection" });
    announceVoice(target.kind === "block" ? "Formatting block." : "Formatting selection.");
    try {
      const checked = readNoteFormatSources(sources);
      const [result] = await Promise.all([requestFormat(checked, controller.signal, context), loadTransition(style)]);
      await compositionSettled(view, controller.signal);
      if (controller.signal.aborted || pending.current !== controller || !editor.isEditable) return false;
      const current = getEditorView(editor);
      if (!current) return false;
      const scoped = createApprovedNoteFormat(
        current.state,
        snapshotDoc,
        result,
        target.kind === "block" ? { blockIds: target.opportunity.blockIds } : { range }
      );
      if (!scoped) {
        announce(target.kind === "selection" ? "Selection is already formatted." : "This block is already formatted.");
        return false;
      }
      const committed = commitScopedFormat(current, target.kind, scoped, checked, style, origin, handoff);
      if (!committed) return false;
      callbacks.current.onFormatOutcomes?.(scoped.outcomes);
      if (scoped.left.length) announce(leftBlocksMessage(scoped.left));
      else setNotice(null);
      focusNote();
      return true;
    } catch (error) {
      if (controller.signal.aborted || pending.current !== controller) return false;
      reportSkippedFormat(error);
      const changed = !(getEditorView(editor)?.state.doc.eq(snapshotDoc) ?? false);
      announce(changed ? "The note changed. Try again." : target.kind === "selection" ? "Could not format the selection. Try again." : "Could not format this block. Try again.");
      return false;
    } finally {
      if (pending.current === controller) pending.current = null;
      if (scopedPending.current === controller) scopedPending.current = null;
      setScopedBusy((current) => pending.current ? current : null);
    }
  };
  selectionShortcutRef.current = () => {
    if (!selectionFormatOn || !editor.isEditable || pending.current || phase.kind !== "idle") return false;
    const view = getEditorView(editor);
    if (!view) return false;
    if (view.composing) {
      announce(FINISH_WORD);
      return false;
    }
    if (!view.state.selection.empty) {
      if (!detectExecutableSelectionFormat(view.state).eligible) return false;
      void requestScoped({ kind: "selection", trigger: null, origin: selectionOrigin(view) });
      return true;
    }
    const blockId = caretBlockIdOf(view.state);
    if (!blockId) return false;
    const opportunity = detectFormatOpportunities(view.state.doc).find(
      (entry) => entry.blockId === blockId || entry.blockIds.includes(blockId)
    );
    if (!opportunity) return false;
    const pillEl = bodyRef.current?.querySelector(`.one-block-format-pill[data-block-id="${CSS.escape(opportunity.blockId)}"]`) ?? null;
    void requestScoped({ kind: "block", opportunity, trigger: pillEl });
    return true;
  };
  noteShortcutRef.current = () => {
    if (!selectionFormatOn || !editor.isEditable || pending.current || phase.kind !== "idle" || scopedBusy !== null || showRaw) return false;
    if (getEditorView(editor)?.composing) {
      announce(FINISH_WORD);
      return false;
    }
    void request();
    return true;
  };
  const selectionActionsRef = useRef({
    format: (_trigger) => {
    },
    pointerDown: (_event) => {
    }
  });
  selectionActionsRef.current = {
    format: (trigger) => {
      void requestScoped({ kind: "selection", trigger });
    },
    pointerDown: (event) => {
      const view = getEditorView(editor);
      beginAnticipation(event.currentTarget, event, view ? selectionBlockIds(view.state) : void 0);
    }
  };
  const onPillPointerDown = (opportunity, event) => {
    beginAnticipation(event.currentTarget, event, opportunity.blockIds);
  };
  const onPillActivate = (opportunity, button) => {
    void requestScoped({ kind: "block", opportunity, trigger: button });
  };
  const noteActionsRef = useRef({
    formatNote: (_trigger) => {
    },
    formatBlock: (_opportunity, _trigger) => {
    },
    pointerDownBlock: (_opportunity, _event) => {
    },
    announce: (_message) => {
    }
  });
  noteActionsRef.current = {
    formatNote: () => {
      if (phase.kind === "idle" && scopedBusy === null) void request();
    },
    formatBlock: (opportunity, trigger) => onPillActivate(opportunity, trigger),
    pointerDownBlock: (opportunity, event) => onPillPointerDown(opportunity, event),
    announce: (message) => announceVoice(message)
  };
  const actionsBusy = scopedBusy !== null || phase.kind !== "idle";
  const busyBlockId = scopedBusy?.kind === "block" ? scopedBusy.blockId : null;
  const noteActions = useMemo(() => ({
    editable,
    ai: selectionFormatOn,
    textJustify,
    busy: actionsBusy,
    busyBlockId,
    preloadFormat: () => {
      void loadTransition(transitionStyle);
    },
    formatNote: (trigger) => noteActionsRef.current.formatNote(trigger),
    formatSelection: (trigger) => selectionActionsRef.current.format(trigger),
    formatBlock: (opportunity, trigger) => noteActionsRef.current.formatBlock(opportunity, trigger),
    pointerDownSelection: (event) => selectionActionsRef.current.pointerDown(event),
    pointerDownBlock: (opportunity, event) => noteActionsRef.current.pointerDownBlock(opportunity, event),
    announce: (message) => noteActionsRef.current.announce(message)
  }), [editable, selectionFormatOn, textJustify, actionsBusy, busyBlockId, transitionStyle]);
  const dismiss = () => {
    pending.current?.abort();
    pending.current = null;
    clearAnticipation();
    clearReleasedHandoff();
    dialogContextRef.current = null;
    setPhase({ kind: "idle" });
    const focusButton = () => {
      if (!getEditorView(editor)?.composing) formatButton.current?.focus();
    };
    focusButton();
    requestAnimationFrame(focusButton);
  };
  const apply = () => {
    if (phase.kind !== "review" || !editable || !editor.isEditable) return;
    const view = editor.prosemirrorView;
    const ctx = dialogContextRef.current;
    dialogContextRef.current = null;
    let left = [];
    try {
      const candidate = createApprovedNoteFormat(view.state, phase.original, phase.plan);
      if (candidate) {
        const committed = commitFormatWithTransition(
          candidate.transaction,
          ctx?.rawTranscript ?? noteFormatSources(phase.original).map((s) => s.text).join("\n"),
          ctx?.style ?? transitionStyle,
          ctx?.origin,
          ctx?.handoff?.pressure,
          ctx?.handoff
        );
        if (committed) {
          left = candidate.left;
          callbacks.current.onFormatOutcomes?.(candidate.outcomes);
        }
      }
    } catch (error) {
      reportSkippedFormat(error);
      announce("The note changed. Request a new format.");
      dismiss();
      return;
    }
    setPhase({ kind: "idle" });
    if (left.length) announce(leftBlocksMessage(left));
    else setNotice(null);
    focusNote();
  };
  const undoFormat = () => {
    if (!editable || !editor.isEditable) return false;
    const view = getEditorView(editor);
    if (!view || !isFormatUndoEligible(postFormatDocRef.current, view.state.doc)) return false;
    settleActiveRuns();
    const collab = collabHistoryRef.current;
    const undone = collab?.undo ? collab.undo(view.state, view.dispatch) : undo(view.state, view.dispatch);
    if (!undone) return false;
    postFormatDocRef.current = null;
    closeFormatChip();
    focusNote();
    announceVoice("Format undone.");
    return true;
  };
  const replayLastTransition = (options, startedAt = performance.now()) => {
    const snap = lastFormatSnapshotRef.current;
    const doc = editor.prosemirrorState.doc;
    if (!snap || !canReplay(snap, editor.prosemirrorState)) return false;
    const style = normalizeFormatTransitionStyle(options?.style ?? transitionStyle);
    if (pendingReplay.current?.style === style) return true;
    setNoteView("formatted");
    settleActiveRuns();
    if (!transitionReady(style)) {
      const replay = { style };
      pendingReplay.current = replay;
      void loadTransition(style).then(() => {
        if (pendingReplay.current !== replay) return;
        pendingReplay.current = null;
        if (performance.now() - startedAt < FIRST_FRAME_LIMIT_MS && transitionReady(style) && lastFormatSnapshotRef.current === snap && getEditorView(editor)?.state.doc === doc) {
          replayLastTransition(options, startedAt);
        }
      });
      return true;
    }
    const resultIds = snap.scope ? new Set(snap.scope.resultBlockIds) : void 0;
    const formattedBlocks = extractFormatTransitionBlocks(doc, resultIds);
    const nextSnapshot = {
      ...snap,
      formattedBlocks: formattedBlocks.length ? formattedBlocks : snap.formattedBlocks
    };
    const replayHandoff = options?.handoff ? { ...options.handoff, preCapturedRawCanvas: null } : void 0;
    pendingFormatRun.current = {
      startedAt,
      style,
      origin: options?.origin ?? replayHandoff?.origin ?? originFromElement(formatButton.current),
      pressure: options?.pressure ?? replayHandoff?.pressure,
      handoff: replayHandoff,
      snapshot: nextSnapshot
    };
    setFormatRunTick((tick) => tick + 1);
    return true;
  };
  useImperativeHandle(formatHandleRef, () => ({
    format: request,
    replayLastTransition,
    undoFormat,
    get canReplay() {
      return canReplay(lastFormatSnapshotRef.current, editor.prosemirrorState);
    }
  }));
  const insert = (text) => {
    if (!editable || !editor.isEditable) return;
    const view = editor.prosemirrorView;
    const transaction = createNoteTranscriptTransaction(view.state, text);
    if (!transaction) return;
    dispatchWithCollabIsolation(view, transaction, collabHistoryRef.current);
    editor.focus();
  };
  const voicePanelId = `${uid}-voice`;
  const viewId = `${uid}-view`;
  const hasDraft = Boolean(voiceNote?.rawOriginal.trim());
  const toggleVoice = () => {
    if (!voiceNote) return activate((handle) => handle?.startRecording());
    setClipNotice(null);
    if (!voiceNote?.isOpen) {
      setNoteView("formatted");
      if (hasDraft) voiceNote.open();
      else voiceNote.startRecording();
      return;
    }
    if (voiceNote.phase === "recording" || voiceNote.phase === "connecting") {
      voiceNote.stopRecording();
      return;
    }
    voiceNote.close();
  };
  const hasBlocks = (ids) => ids.some((id) => {
    try {
      return Boolean(editor.getBlock(id));
    } catch {
      return false;
    }
  });
  const copyRecord = async (record) => {
    try {
      await navigator.clipboard.writeText(record.editedRawTranscript ?? record.rawTranscript);
      announceVoice("Raw transcript copied.");
    } catch {
      announceVoice("Could not copy. Select the raw text and copy it.", "assertive");
    }
  };
  const toggleRecord = (record) => {
    if (voiceNote?.toggleRecordMode(record.id) === "unavailable") return;
    setNoteView("formatted");
    focusNote();
  };
  const reopenRecord = (record) => {
    setNoteView("formatted");
    voiceNote?.reopenRecord(record.id);
    voiceNote?.setReviewTab("split");
    requestAnimationFrame(() => document.getElementById(voicePanelId)?.scrollIntoView({ block: "nearest" }));
  };
  const deleteRecord = (record) => {
    voiceNote?.deleteRecord(record.id);
    setToast({ key: Date.now(), kind: "delete", id: record.id, open: true });
  };
  const showRaw = noteView === "raw" && records.length > 0;
  const toolbar = editable && (requestFormat || dictation || voiceOn) || records.length > 0;
  const formatBusy = phase.kind !== "idle" || scopedBusy !== null;
  const pillsHidden = !selectionFormatOn || showRaw || phase.kind !== "idle" || runActive || scopedBusy?.kind === "selection";
  const voiceButtonLabel = voiceNote?.isOpen ? voiceNote.phase === "connecting" ? "Connecting\u2026" : voiceNote.phase === "recording" ? "Stop recording" : hasDraft ? "Hide voice draft" : "Hide voice" : hasDraft ? "Resume voice draft" : "Record voice";
  const voiceButtonShortLabel = voiceNote?.isOpen ? voiceNote.phase === "connecting" ? "Connecting\u2026" : voiceNote.phase === "recording" ? "Stop" : hasDraft ? "Hide draft" : "Hide voice" : hasDraft ? "Resume" : "Record";
  const formatTooltip = `${AI_LABELS.noteTooltip} \xB7 ${formatShortcut(NOTE_SHORTCUTS.formatNote)}`;
  const [chipPlacement, setChipPlacement] = useState({ mode: "toast" });
  const [toastDock, setToastDock] = useState({
    edge: "bottom",
    offsetPx: 16
  });
  useLayoutEffect(() => {
    const hasBottomStack = Boolean(formatChip && chipPlacement.mode === "toast" || toast?.open || notice?.message);
    if (!hasBottomStack || showRaw) return;
    const updateToastDock = () => {
      const win2 = typeof window === "undefined" ? null : window;
      if (!win2) return;
      const vv2 = win2.visualViewport;
      const vvTop = vv2?.offsetTop ?? 0;
      const vvHeight = vv2?.height ?? win2.innerHeight;
      const vvBottom = vvTop + vvHeight;
      const kbHeight = Math.max(0, win2.innerHeight - vvHeight);
      const narrow = win2.innerWidth < PILL_DESKTOP_MIN_WIDTH;
      const topSafe = Math.round(vvTop + 8);
      let overlapsBottom = kbHeight > 100;
      if (!overlapsBottom && narrow) {
        const body = bodyRef.current;
        const live = body?.querySelector(".one-note-live");
        const blockId = formatChip?.blockIds[0];
        const targetBlockEl = blockId ? blockOuterOf(live, blockId) : null;
        const view = getEditorView(editor);
        let activeTop = Infinity;
        let activeBottom = -Infinity;
        if (targetBlockEl) {
          const r = targetBlockEl.getBoundingClientRect();
          activeTop = r.top;
          activeBottom = r.bottom;
        } else if (view) {
          try {
            const c = view.coordsAtPos(view.state.selection.from);
            activeTop = c.top;
            activeBottom = c.bottom;
          } catch {
          }
        }
        const bodyRect = body?.getBoundingClientRect();
        const bottomBandTop = vvBottom - 76;
        const bottomHitsActive = activeBottom >= bottomBandTop && activeTop <= vvBottom;
        const bodyReachesBottom = Boolean(bodyRect && bodyRect.bottom >= bottomBandTop);
        if (bottomHitsActive || bodyReachesBottom) {
          overlapsBottom = true;
        }
      }
      if (overlapsBottom) {
        setToastDock({ edge: "top", offsetPx: topSafe });
      } else {
        setToastDock({ edge: "bottom", offsetPx: Math.max(16, Math.round(win2.innerHeight - vvBottom + 16)) });
      }
    };
    updateToastDock();
    const win = typeof window === "undefined" ? null : window;
    const vv = win?.visualViewport;
    win?.addEventListener("resize", updateToastDock);
    win?.addEventListener("scroll", updateToastDock, true);
    vv?.addEventListener("resize", updateToastDock);
    vv?.addEventListener("scroll", updateToastDock);
    return () => {
      win?.removeEventListener("resize", updateToastDock);
      win?.removeEventListener("scroll", updateToastDock, true);
      vv?.removeEventListener("resize", updateToastDock);
      vv?.removeEventListener("scroll", updateToastDock);
    };
  }, [chipPlacement.mode, editor, editorRootRef, formatChip, notice?.message, showRaw, toast?.open]);
  useLayoutEffect(() => {
    if (!formatChip || showRaw) {
      setChipPlacement({ mode: "toast" });
      return;
    }
    const resolve = () => {
      const win2 = typeof window === "undefined" ? null : window;
      const vw = win2?.innerWidth ?? 0;
      if (formatChip.scope === "note") {
        if (voiceNote?.isOpen || voiceClosing) {
          setChipPlacement({ mode: "toast" });
          return;
        }
        if (vw < PILL_DESKTOP_MIN_WIDTH) {
          if (formatButton.current) {
            setChipPlacement({ mode: "note" });
            return;
          }
          setChipPlacement({ mode: "toast" });
          return;
        }
        const actionsRect = formatButton.current?.closest(".one-actions")?.getBoundingClientRect();
        const toolbarEnd = formatButton.current?.closest(".one-toolbar")?.querySelector(".one-toolbar-end")?.getBoundingClientRect();
        const maxRight = toolbarEnd ? toolbarEnd.left - 8 : vw - PILL_EDGE_MARGIN;
        if (actionsRect && actionsRect.right + 8 + 230 <= maxRight) {
          setChipPlacement({ mode: "note" });
          return;
        }
        setChipPlacement({ mode: "toast" });
        return;
      }
      if (vw < PILL_DESKTOP_MIN_WIDTH) {
        setChipPlacement({ mode: "toast" });
        return;
      }
      const body = bodyRef.current;
      const live = body?.querySelector(".one-note-live");
      const blockId = formatChip.blockIds[0];
      const outer = blockId ? blockOuterOf(live, blockId) : null;
      const content = outer?.querySelector(".bn-block-content");
      if (body && content) {
        const bodyBox = body.getBoundingClientRect();
        const contentBox = content.getBoundingClientRect();
        const inline = content.querySelector(".bn-inline-content");
        const firstLine = (inline ? lineBoxesOf(inline)[0] : void 0) ?? toBox(contentBox);
        const rtl = win2?.getComputedStyle(body).direction === "rtl";
        const bounds = horizontalBounds(body);
        const estimatedWidth = 250;
        const gutterLeft = rtl ? contentBox.left - PILL_GUTTER_GAP - estimatedWidth : contentBox.right + PILL_GUTTER_GAP;
        const fitsGutter = rtl ? gutterLeft >= bounds.left + PILL_EDGE_MARGIN : gutterLeft + estimatedWidth <= bounds.right - PILL_EDGE_MARGIN;
        if (fitsGutter) {
          const center = (firstLine.top + firstLine.bottom) / 2;
          setChipPlacement({
            mode: "block",
            left: Math.round(gutterLeft - bodyBox.left),
            top: Math.max(4, Math.round(center - bodyBox.top - 14))
          });
          return;
        }
      }
      setChipPlacement({ mode: "toast" });
    };
    resolve();
    const win = typeof window === "undefined" ? null : window;
    win?.addEventListener("resize", resolve);
    return () => {
      win?.removeEventListener("resize", resolve);
    };
  }, [formatChip, showRaw, voiceNote?.isOpen, voiceClosing]);
  const renderFormatChip = (mode) => {
    if (runActive || !formatChip || chipPlacement.mode !== mode) return null;
    return /* @__PURE__ */ jsx(
      FormatUndoChip,
      {
        closing: formatChip.closing,
        anchor: mode,
        style: mode === "block" ? { left: chipPlacement.left, top: chipPlacement.top } : void 0,
        onUndo: () => {
          void undoFormat();
        },
        onRequestClose: closeFormatChip,
        onUnmount: () => setFormatChip((current) => current?.key === formatChip.key ? null : current)
      },
      formatChip.key
    );
  };
  return /* @__PURE__ */ jsxs(Fragment2, { children: [
    (activated === recordsRef || records.length > 0) && /* @__PURE__ */ jsx(
      VoiceRuntimeHost,
      {
        options: runtimeOptions,
        publish,
        voice,
        voiceCapture,
        dictation,
        formatVoice
      },
      noteId
    ),
    toolbar && /* @__PURE__ */ jsxs("div", { className: "one-toolbar", children: [
      editable && voiceOn && /* @__PURE__ */ jsxs(
        Button,
        {
          type: "button",
          ref: voiceButton,
          variant: "ghost",
          className: "one-voice-btn",
          onPointerEnter: preloadVoice,
          onFocus: preloadVoice,
          "aria-label": voiceButtonLabel,
          "aria-expanded": voiceNote?.isOpen ?? false,
          "aria-controls": voiceRendered ? voicePanelId : void 0,
          "data-voice-draft": !voiceNote?.isOpen && hasDraft ? "" : void 0,
          "data-voice-recording": voiceNote?.isOpen && voiceNote.phase === "recording" ? "" : void 0,
          "data-voice-connecting": voiceNote?.isOpen && voiceNote.phase === "connecting" ? "" : void 0,
          onClick: toggleVoice,
          children: [
            /* @__PURE__ */ jsx(MicrophoneIcon, { size: 16 }),
            /* @__PURE__ */ jsx("span", { className: "one-toolbar-label one-toolbar-label-full", "aria-hidden": "true", children: voiceButtonLabel }),
            /* @__PURE__ */ jsx("span", { className: "one-toolbar-label one-toolbar-label-short", "aria-hidden": "true", children: voiceButtonShortLabel })
          ]
        }
      ),
      editable && !voiceOn && dictation && /* @__PURE__ */ jsx(VoiceDraft, { capture: dictation, onInsert: insert, announce: (message) => announce(message, "dictation") }),
      editable && requestFormat && /* @__PURE__ */ jsxs("div", { className: "one-actions", "data-format-phase": phase.kind, "data-wave-skip": "", children: [
        /* @__PURE__ */ jsx(FormatButtonTooltip, { label: formatTooltip, style: transitionStyle, button: formatButton, children: /* @__PURE__ */ jsxs(
          Button,
          {
            type: "button",
            ref: formatButton,
            variant: "ghost",
            className: "one-format-btn",
            onPointerDown: onFormatPointerDown,
            onClick: () => {
              if (formatBusy) return;
              const view = getEditorView(editor);
              if (view && !view.hasFocus() && !view.composing) view.focus();
              void request();
            },
            "aria-label": phase.kind === "requesting" ? AI_LABELS.noteBusy : AI_LABELS.note,
            "aria-description": formatTooltip,
            "aria-keyshortcuts": ariaKeyshortcuts(NOTE_SHORTCUTS.formatNote),
            "aria-disabled": formatBusy ? true : void 0,
            "aria-busy": phase.kind === "requesting" ? true : void 0,
            children: [
              phase.kind === "requesting" ? /* @__PURE__ */ jsx(LoaderCircle, { size: 16, className: "one-spin" }) : /* @__PURE__ */ jsx(SparklesIcon, { size: 16, className: "one-ai-sparkle" }),
              /* @__PURE__ */ jsxs("span", { className: "one-swap one-toolbar-label", "aria-label": phase.kind === "requesting" ? AI_LABELS.noteBusy : void 0, children: [
                /* @__PURE__ */ jsx("span", { "data-active": phase.kind !== "requesting" ? "" : void 0, "aria-hidden": phase.kind === "requesting" || void 0, children: AI_LABELS.note }),
                /* @__PURE__ */ jsx("span", { "data-active": phase.kind === "requesting" ? "" : void 0, "aria-hidden": phase.kind !== "requesting" || void 0, children: "Formatting\u2026" })
              ] })
            ]
          }
        ) }),
        phase.kind === "requesting" && /* @__PURE__ */ jsx(Button, { type: "button", variant: "ghost", onClick: () => {
          dismiss();
          announce("Formatting cancelled.");
        }, children: "Cancel" }),
        renderFormatChip("note")
      ] }),
      records.length > 0 && /* @__PURE__ */ jsx("div", { className: "one-toolbar-end", children: /* @__PURE__ */ jsx(NoteViewSwitch, { view: showRaw ? "raw" : "formatted", count: records.length, onChange: setNoteView, controls: viewId }) })
    ] }),
    voiceNote && voiceRendered && /* @__PURE__ */ jsx(
      "div",
      {
        ref: voiceCollapseRef,
        className: "one-voice-collapse",
        "data-state": voiceAnimState,
        inert: !voiceNote?.isOpen || void 0,
        onTransitionEnd: (event) => {
          if (event.target === event.currentTarget && event.propertyName === "grid-template-rows" && !voiceNote?.isOpen) {
            clearTimeout(voiceCollapseTimer.current);
            voiceCollapseTimer.current = void 0;
            setVoiceClosing(false);
          }
        },
        children: /* @__PURE__ */ jsx("div", { className: "one-voice-collapse-inner", children: /* @__PURE__ */ jsx(
          VoiceMode,
          {
            id: voicePanelId,
            controller: voiceNote,
            returnFocusRef: voiceButton,
            samples: voiceSamples,
            pendingClip,
            notice: clipNotice,
            announce: announceVoice,
            formatTransition: transitionStyle,
            textJustify,
            theme
          }
        ) })
      }
    ),
    /* @__PURE__ */ jsxs("div", { ref: bodyRef, id: showRaw ? void 0 : viewId, className: "one-body", hidden: showRaw, children: [
      /* @__PURE__ */ jsx("div", { className: "one-note-live", children: /* @__PURE__ */ jsx(
        NoteEditorSurfaceHost,
        {
          noteId,
          editor,
          editable,
          theme,
          noteActions,
          reportChange,
          onComment: props.onComment,
          toolbarItems: props.toolbarItems
        }
      ) }),
      selectionFormatOn && /* @__PURE__ */ jsx(
        FormatPillLayer,
        {
          editor,
          bodyRef,
          hidden: pillsHidden,
          busyBlockId: scopedBusy?.kind === "block" ? scopedBusy.blockId : null,
          preloadFormat: noteActions.preloadFormat,
          onPillPointerDown,
          onPillActivate
        },
        noteId
      ),
      renderFormatChip("block")
    ] }),
    showRaw && /* @__PURE__ */ jsx(
      VoiceTranscriptView,
      {
        id: viewId,
        records,
        editable: editable && voiceOn,
        hasBlocks,
        onCopy: (record) => {
          void copyRecord(record);
        },
        onToggleMode: toggleRecord,
        onReopen: reopenRecord,
        onDelete: deleteRecord
      }
    ),
    phase.kind === "review" && editable && requestFormat && /* @__PURE__ */ jsx(
      FormatReview,
      {
        blocks: phase.preview,
        theme,
        textJustify,
        isComposing: () => Boolean(getEditorView(editor)?.composing),
        onApply: apply,
        onDismiss: dismiss
      }
    ),
    /* @__PURE__ */ jsxs(
      "div",
      {
        className: "one-toast-stack",
        "data-toast-edge": toastDock.edge,
        style: toastDock.edge === "top" ? { top: `${toastDock.offsetPx}px`, bottom: "auto" } : { bottom: `calc(${toastDock.offsetPx}px + env(safe-area-inset-bottom, 0px))` },
        children: [
          renderFormatChip("toast"),
          toast?.kind === "discard" && /* @__PURE__ */ jsx(
            VoiceUndoToast,
            {
              open: toast.open,
              message: "Voice draft discarded.",
              onAction: () => {
                closeVoiceToast("discard");
                voiceNote?.undoDiscard();
              },
              onDismiss: () => setToast((current) => current?.key === toast.key ? null : current)
            },
            toast.key
          ),
          toast?.kind === "delete" && /* @__PURE__ */ jsx(
            VoiceUndoToast,
            {
              open: toast.open,
              message: "Voice transcript deleted.",
              onAction: () => {
                closeVoiceToast("delete");
                voiceNote?.restoreRecord(toast.id);
              },
              onDismiss: () => setToast((current) => current?.key === toast.key ? null : current)
            },
            toast.key
          ),
          /* @__PURE__ */ jsx("output", { className: "one-status", hidden: runActive && notice?.source === "format", role: "status", "aria-live": "polite", "aria-atomic": "true", children: notice?.message })
        ]
      }
    ),
    /* @__PURE__ */ jsx("output", { className: "one-sr-only", role: "status", "aria-live": "polite", "aria-atomic": "true", children: voiceStatus }),
    /* @__PURE__ */ jsx("div", { className: "one-sr-only", role: "alert", "aria-live": "assertive", "aria-atomic": "true", children: voiceAlert })
  ] });
}
var NoteEditorSurfaceHost = memo(function NoteEditorSurfaceHost2({ noteId, editor, editable, theme, noteActions, reportChange, onComment, toolbarItems }) {
  return /* @__PURE__ */ jsx(NoteActionsContext.Provider, { value: noteActions, children: /* @__PURE__ */ jsx(
    NoteEditorSurface,
    {
      editor,
      editable,
      theme,
      className: "one-note",
      onChange: reportChange,
      formattingToolbar: false,
      linkToolbar: false,
      slashMenu: false,
      sideMenu: false,
      tableHandles: false,
      children: /* @__PURE__ */ jsxs(Fragment, { children: [
        /* @__PURE__ */ jsx(NoteFormattingToolbarController, { onComment, toolbarItems }),
        /* @__PURE__ */ jsx(NoteLinkToolbarController, {}),
        /* @__PURE__ */ jsx(NoteSlashMenuController, {}),
        /* @__PURE__ */ jsx(NoteSideMenuController, {}),
        /* @__PURE__ */ jsx(NoteTableHandlesController, {}),
        /* @__PURE__ */ jsx(NoteBlockMenuHost, {})
      ] }, noteId)
    }
  ) });
});
var WHOLE_TRANSITION_HIDE_CSS = ".one-body[data-format-transition] > .one-note-live{visibility:hidden;opacity:0}.one-body[data-format-transition] > .one-note-live .bn-editor{visibility:visible}.one-body[data-format-transition] .bn-block-outer,.one-body[data-format-transition] .bn-block-content,.one-format-stage .bn-block-outer,.one-format-stage .bn-block-content{transition:none!important}";
function scopedTransitionHideCss(ids) {
  const selector = ids.map((id) => `.one-body[data-format-scope] > .one-note-live [data-node-type="blockOuter"][data-id="${CSS.escape(id)}"]`).join(",");
  const hideRule = selector ? `${selector}{visibility:hidden;opacity:0}:is(${selector}) .bn-inline-content{visibility:visible}` : "";
  return `${hideRule}.one-body[data-format-scope] .bn-block-outer,.one-body[data-format-scope] .bn-block-content,.one-format-stage .bn-block-outer,.one-format-stage .bn-block-content{transition:none!important}`;
}
function placeScopedClone(clone, box, stageTop) {
  clone.style.position = "absolute";
  clone.style.left = `${box.left}px`;
  clone.style.top = `${box.top - stageTop}px`;
  clone.style.width = `${box.width}px`;
  clone.style.margin = "0";
}
function premountWholeFormatShield(body, rawContainerTemplate, style, theme) {
  const stage = document.createElement("div");
  stage.className = "one-format-stage one-bp-stage";
  stage.setAttribute("aria-hidden", "true");
  stage.inert = true;
  const rawWrap = document.createElement("div");
  rawWrap.className = "one-format-raw";
  rawWrap.appendChild(sanitizeEditorClone(rawContainerTemplate, theme));
  const hide = document.createElement("style");
  hide.textContent = WHOLE_TRANSITION_HIDE_CSS;
  stage.append(hide, rawWrap);
  body.appendChild(stage);
  body.setAttribute("data-format-transition", style);
  let tornDown = false;
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    stage.remove();
    body.removeAttribute("data-format-transition");
  };
  return { kind: "whole", stage, rawWrap, hide, teardown };
}
function premountScopedFormatShield(body, raw, hideIds, style) {
  const live = body.querySelector(".one-note-live");
  const container = live?.querySelector(".bn-container");
  const editorEl = live?.querySelector(".bn-editor");
  if (!raw.length || !live || !container || !editorEl) return void 0;
  const pad = 8;
  const top = Math.min(...raw.map((box) => box.top)) - pad;
  const bottom = Math.max(...raw.map((box) => box.top + box.height)) + pad;
  const stage = document.createElement("div");
  stage.className = "one-format-stage one-bp-stage";
  stage.setAttribute("data-scope", "scoped");
  stage.setAttribute("aria-hidden", "true");
  stage.inert = true;
  stage.style.top = `${top}px`;
  stage.style.height = `${Math.max(1, bottom - top)}px`;
  const rawLayer = makeScopeLayer(container, editorEl, "raw");
  for (const block of raw) {
    const clone = block.clone.cloneNode(true);
    placeScopedClone(clone, block, top);
    rawLayer.doc.appendChild(clone);
  }
  const hide = document.createElement("style");
  hide.textContent = scopedTransitionHideCss(hideIds);
  stage.append(hide, rawLayer.wrap);
  body.appendChild(stage);
  body.setAttribute("data-format-scope", style);
  let tornDown = false;
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    stage.remove();
    body.removeAttribute("data-format-scope");
  };
  return { kind: "scoped", stage, rawLayer, hide, teardown };
}
function startOnCanvasFormatTransition(body, run, theme) {
  const { snapshot, style, origin, pressure, handoff, premounted } = run;
  const shield = premounted?.kind === "whole" && premounted.stage.parentNode === body ? premounted : null;
  if (premounted && !shield) premounted.teardown();
  let stage;
  let rawWrap;
  let teardown;
  if (shield) {
    stage = shield.stage;
    rawWrap = shield.rawWrap;
    teardown = shield.teardown;
  } else {
    stage = document.createElement("div");
    stage.className = "one-format-stage one-bp-stage";
    stage.setAttribute("aria-hidden", "true");
    stage.inert = true;
    rawWrap = document.createElement("div");
    rawWrap.className = "one-format-raw";
    if (snapshot.rawContainerTemplate) {
      const rawClone = sanitizeEditorClone(snapshot.rawContainerTemplate, theme);
      rawWrap.appendChild(rawClone);
    } else {
      rawWrap.hidden = true;
    }
    const hide = document.createElement("style");
    hide.textContent = WHOLE_TRANSITION_HIDE_CSS;
    stage.append(hide, rawWrap);
    body.appendChild(stage);
    body.setAttribute("data-format-transition", style);
    let tornDown = false;
    teardown = () => {
      if (tornDown) return;
      tornDown = true;
      stage.remove();
      body.removeAttribute("data-format-transition");
    };
  }
  const formattedWrap = document.createElement("div");
  formattedWrap.className = "one-format-formatted";
  const liveContainer = body.querySelector(".one-note-live .bn-container") ?? body.querySelector(".bn-container");
  if (liveContainer) {
    const formattedClone = sanitizeEditorClone(liveContainer, theme);
    const byId = new Map(snapshot.formattedBlocks.map((block) => [block.id, block]));
    const outerNodes = Array.from(formattedClone.querySelectorAll('[data-node-type="blockOuter"]'));
    outerNodes.forEach((node, index) => {
      const id = node.getAttribute("data-id") ?? snapshot.formattedBlocks[index]?.id ?? `block-${index}`;
      const meta = byId.get(id) ?? snapshot.formattedBlocks[index];
      node.setAttribute("data-voice-block-id", id);
      node.setAttribute("data-voice-block-type", meta?.type ?? "paragraph");
      if (meta?.type === "heading") node.setAttribute("data-level", String(meta.level === 3 ? 3 : 2));
    });
    formattedWrap.appendChild(formattedClone);
  }
  stage.appendChild(formattedWrap);
  const sanitizedHandoff = handoff ? { ...handoff, preCapturedRawCanvas: null } : null;
  let innerHandle;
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
      settleOnPointerDown: false
    });
  } catch (error) {
    teardown();
    throw error;
  }
  return wrapRun(innerHandle, teardown, body, style, run.startedAt);
}
function makeScopeLayer(container, editorEl, kind) {
  const wrap = document.createElement("div");
  wrap.className = `one-scope-wrap one-scope-${kind}`;
  const shell = buildInertEditorShell(document, container, editorEl, {
    root: "one-scope-root",
    doc: "one-scope-doc",
    group: "one-scope-group"
  });
  wrap.appendChild(shell.root);
  return { wrap, doc: shell.group };
}
function startScopedFormatTransition(body, run, theme) {
  const { snapshot, style, origin, pressure, handoff, premounted } = run;
  const shield = premounted?.kind === "scoped" && premounted.stage.parentNode === body ? premounted : null;
  if (premounted && !shield) premounted.teardown();
  const scope = snapshot.scope;
  const live = body.querySelector(".one-note-live");
  const container = live?.querySelector(".bn-container");
  const editorEl = live?.querySelector(".bn-editor");
  if (!scope || !live || !container || !editorEl) {
    shield?.teardown();
    return null;
  }
  const bodyBox = body.getBoundingClientRect();
  const results = scope.resultBlockIds.map((id) => ({ id, el: blockOuterOf(live, id) })).filter((entry) => Boolean(entry.el));
  if (!results.length) {
    shield?.teardown();
    return null;
  }
  const resultBoxes = results.map(({ el }) => {
    const box = el.getBoundingClientRect();
    return { left: box.left - bodyBox.left, top: box.top - bodyBox.top, width: box.width, height: box.height };
  });
  if (scope.anchorTop === void 0) scope.anchorTop = resultBoxes[0].top;
  const shift = resultBoxes[0].top - scope.anchorTop;
  const rawBoxes = scope.raw.map((block) => ({ ...block, top: block.top + shift }));
  const pad = 8;
  const top = Math.min(...rawBoxes.map((box) => box.top), ...resultBoxes.map((box) => box.top)) - pad;
  const bottom = Math.max(...rawBoxes.map((box) => box.top + box.height), ...resultBoxes.map((box) => box.top + box.height)) + pad;
  let stage;
  let rawLayer;
  let teardown;
  if (shield) {
    stage = shield.stage;
    rawLayer = shield.rawLayer;
    teardown = shield.teardown;
    stage.style.top = `${top}px`;
    stage.style.height = `${Math.max(1, bottom - top)}px`;
    rawLayer.doc.replaceChildren();
    for (const block of rawBoxes) {
      const clone = block.clone.cloneNode(true);
      placeScopedClone(clone, block, top);
      rawLayer.doc.appendChild(clone);
    }
    shield.hide.textContent = scopedTransitionHideCss(results.map((entry) => entry.id));
  } else {
    stage = document.createElement("div");
    stage.className = "one-format-stage one-bp-stage";
    stage.setAttribute("data-scope", "scoped");
    stage.setAttribute("aria-hidden", "true");
    stage.inert = true;
    stage.style.top = `${top}px`;
    stage.style.height = `${Math.max(1, bottom - top)}px`;
    rawLayer = makeScopeLayer(container, editorEl, "raw");
    for (const block of rawBoxes) {
      const clone = block.clone.cloneNode(true);
      placeScopedClone(clone, block, top);
      rawLayer.doc.appendChild(clone);
    }
    const hide = document.createElement("style");
    hide.textContent = scopedTransitionHideCss(results.map((entry) => entry.id));
    stage.append(hide, rawLayer.wrap);
    body.appendChild(stage);
    body.setAttribute("data-format-scope", style);
    let tornDown = false;
    teardown = () => {
      if (tornDown) return;
      tornDown = true;
      stage.remove();
      body.removeAttribute("data-format-scope");
    };
  }
  const formattedLayer = makeScopeLayer(container, editorEl, "formatted");
  const metaById = new Map(snapshot.formattedBlocks.map((block) => [block.id, block]));
  results.forEach(({ id, el }, index) => {
    const clone = sanitizeBlockClone(el, theme);
    const meta = metaById.get(id);
    clone.setAttribute("data-voice-block-id", id);
    clone.setAttribute("data-voice-block-type", meta?.type ?? "paragraph");
    placeScopedClone(clone, resultBoxes[index], top);
    formattedLayer.doc.appendChild(clone);
  });
  stage.appendChild(formattedLayer.wrap);
  let innerHandle;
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
      settleOnPointerDown: false
    });
  } catch (error) {
    teardown();
    throw error;
  }
  return wrapRun(innerHandle, teardown, body, style, run.startedAt);
}
function wrapRun(innerHandle, removeStage, body, style, startedAt) {
  const doc = body.ownerDocument;
  const width = body.clientWidth;
  const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
    if (body.clientWidth !== width) handle.settle();
  });
  const onScroll = (event) => {
    const node = event.target;
    if (node && (node.contains(body) || body.contains(node))) handle.settle();
  };
  let removed = false;
  let frame;
  const teardown = () => {
    if (removed) return;
    removed = true;
    if (frame !== void 0) cancelAnimationFrame(frame);
    resize?.disconnect();
    doc.removeEventListener("scroll", onScroll, true);
    removeStage();
    if (isSiriWaveStyle(style)) siriWave?.disposeSiriWaveGlPool();
  };
  const handle = {
    cancel: () => {
      innerHandle.cancel();
      teardown();
    },
    settle: () => {
      innerHandle.settle();
      teardown();
    },
    finished: innerHandle.finished
  };
  void innerHandle.finished.then(teardown, teardown);
  if (performance.now() - startedAt >= FIRST_FRAME_LIMIT_MS) {
    handle.settle();
  } else {
    resize?.observe(body);
    doc.addEventListener("scroll", onScroll, true);
    frame = requestAnimationFrame(() => {
      frame = void 0;
      if (performance.now() - startedAt >= FIRST_FRAME_LIMIT_MS) handle.settle();
    });
  }
  return { handle, teardown };
}
function startLanding(body, editorEl, elements, landing, formatTransition, theme) {
  const startedAt = performance.now();
  const container = editorEl.closest(".bn-container");
  const bodyBox = body.getBoundingClientRect();
  const boxes = elements.map((element) => element.getBoundingClientRect());
  const pad = 12;
  const top = Math.min(...boxes.map((box) => box.top)) - bodyBox.top - pad;
  const bottom = Math.max(...boxes.map((box) => box.bottom)) - bodyBox.top + pad;
  const stage = document.createElement("div");
  stage.className = "one-landing one-bp-stage";
  stage.setAttribute("aria-hidden", "true");
  stage.inert = true;
  stage.style.top = `${top}px`;
  stage.style.height = `${bottom - top}px`;
  const { root, doc, group } = buildInertEditorShell(document, container, editorEl, {
    root: "one-landing-root",
    doc: "one-landing-doc",
    group: "one-landing-group"
  });
  const raw = document.createElement("div");
  raw.hidden = true;
  const blocks = landing.blocks.filter((block) => block.text.trim()).map((block, index) => ({ ...block, id: landing.ids[index] ?? block.id }));
  elements.forEach((element, index) => {
    const box = boxes[index];
    const clone = element.cloneNode(true);
    for (const node of [clone, ...Array.from(clone.querySelectorAll("[contenteditable],[id]"))]) {
      node.removeAttribute("contenteditable");
      node.removeAttribute("id");
    }
    clone.setAttribute("data-voice-block-id", landing.ids[index]);
    clone.setAttribute("data-voice-block-type", blocks[index]?.type ?? "paragraph");
    clone.style.position = "absolute";
    clone.style.left = `${box.left - bodyBox.left}px`;
    clone.style.top = `${box.top - bodyBox.top - top}px`;
    clone.style.width = `${box.width}px`;
    clone.style.margin = "0";
    group.appendChild(clone);
  });
  const hide = document.createElement("style");
  hide.textContent = `${landing.ids.map((id) => `.one-body[data-voice-landing] > .one-note-live [data-node-type="blockOuter"][data-id="${CSS.escape(id)}"]`).join(",")}{visibility:hidden;opacity:0}`;
  stage.append(hide, raw, root);
  body.appendChild(stage);
  body.setAttribute("data-voice-landing", "");
  let tornDown = false;
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    stage.remove();
    body.removeAttribute("data-voice-landing");
  };
  let innerHandle;
  try {
    innerHandle = runLoadedTransition(formatTransition, {
      stageEl: stage,
      rawEl: raw,
      formattedEl: doc,
      rawTranscript: landing.raw,
      formattedBlocks: blocks,
      detectedLanguages: landing.languages,
      theme,
      settleOnPointerDown: false
    });
  } catch (error) {
    teardown();
    throw error;
  }
  return wrapRun(innerHandle, teardown, body, formatTransition, startedAt);
}
var UNDO_CHIP_DURATION_MS = 8e3;
function FormatUndoChip({ closing, anchor, style, onUndo, onRequestClose, onUnmount }) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.visibilityState === "hidden");
  const remaining = useRef(UNDO_CHIP_DURATION_MS);
  const closeRef = useRef(onRequestClose);
  closeRef.current = onRequestClose;
  const unmountRef = useRef(onUnmount);
  unmountRef.current = onUnmount;
  useEffect(() => {
    const onVisibility = () => setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  const paused = closing || hover || focus || hidden;
  useEffect(() => {
    if (paused) return;
    const started = Date.now();
    const timer = setTimeout(() => closeRef.current(), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - started));
    };
  }, [paused]);
  const shortcut = formatShortcut(NOTE_SHORTCUTS.undo);
  const className = anchor === "toast" ? "one-undo-chip one-toast" : "one-undo-chip";
  return /* @__PURE__ */ jsxs(
    "div",
    {
      className,
      "data-anchor": anchor,
      "data-state": closing ? "closed" : "open",
      "data-wave-skip": "",
      role: "group",
      "aria-label": "Format notification",
      "aria-hidden": closing || void 0,
      style,
      onAnimationEnd: (event) => {
        if (closing && event.target === event.currentTarget && event.animationName.includes("out")) unmountRef.current();
      },
      onPointerEnter: () => setHover(true),
      onPointerLeave: () => setHover(false),
      onFocus: () => setFocus(true),
      onBlur: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocus(false);
      },
      children: [
        /* @__PURE__ */ jsx("span", { className: "one-undo-chip-label", children: "Formatted " }),
        /* @__PURE__ */ jsx("span", { className: "one-undo-chip-sep", "aria-hidden": "true", children: "\xB7 " }),
        /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "one-undo-chip-action",
            tabIndex: closing ? -1 : 0,
            onMouseDown: (event) => event.preventDefault(),
            onClick: () => {
              if (!closing) onUndo();
            },
            children: [
              "Undo (",
              shortcut,
              ")"
            ]
          }
        ),
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "one-undo-chip-dismiss",
            "aria-label": "Dismiss",
            tabIndex: closing ? -1 : 0,
            onMouseDown: (event) => event.preventDefault(),
            onClick: () => {
              if (!closing) onRequestClose();
            },
            children: /* @__PURE__ */ jsx(X, { size: 14 })
          }
        )
      ]
    }
  );
}
function FormatReview({ blocks, theme, textJustify = "fast-justify", isComposing, onApply, onDismiss }) {
  const fastJustifyExtension = useMemo(
    () => createExtension({
      key: "one-fast-justify",
      prosemirrorPlugins: [createFastJustifyPlugin({ initialMode: textJustify })]
    }),
    []
    // eslint-disable-line react-hooks/exhaustive-deps
  );
  const noteSchema = useMemo(() => getNoteBlockSchema(), []);
  const editor = useCreateNoteEditor({ schema: noteSchema, initialContent: blocks, extensions: [fastJustifyExtension] });
  const dialog = useRef(null);
  const [closing, setClosing] = useState(null);
  const closingRef = useRef(null);
  const [message, setMessage] = useState("");
  const exitTimer = useRef(void 0);
  useEffect(() => {
    dialog.current?.showModal();
    return () => clearTimeout(exitTimer.current);
  }, []);
  useLayoutEffect(() => {
    const view = getEditorView(editor);
    if (!view?.dom?.isConnected) return;
    const syncMode = () => {
      try {
        const effective = effectiveJustificationForElement(view.dom, textJustify);
        if (FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)?.mode !== effective) setFastJustifyMode(view, effective);
        else if (effective !== "left" && !isFastJustifyCurrent(view)) refreshFastJustify(view);
      } catch {
      }
    };
    syncMode();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncMode);
    resize?.observe(view.dom);
    return () => resize?.disconnect();
  }, [editor, textJustify]);
  const waitsForWord = (action) => {
    const waits = action === "apply" && isComposing();
    setMessage(waits ? FINISH_WORD : "");
    return waits;
  };
  const finishClose = (action) => {
    if (!closingRef.current) return;
    closingRef.current = null;
    clearTimeout(exitTimer.current);
    exitTimer.current = void 0;
    if (waitsForWord(action)) {
      setClosing(null);
      return;
    }
    if (dialog.current?.open) dialog.current.close();
    if (action === "apply") onApply();
    else onDismiss();
  };
  const beginClose = (action) => {
    if (closingRef.current || waitsForWord(action)) return;
    closingRef.current = action;
    setClosing(action);
    const wait = prefersReducedMotion() ? MOTION.out + 20 : MOTION.exit + 30;
    clearTimeout(exitTimer.current);
    exitTimer.current = setTimeout(() => finishClose(action), wait);
  };
  return /* @__PURE__ */ jsxs(
    "dialog",
    {
      ref: dialog,
      className: "one-review",
      "aria-label": "Review format",
      "data-state": closing ? "closed" : "open",
      onAnimationEnd: (event) => {
        if (closingRef.current && event.target === event.currentTarget && event.animationName.includes("out")) {
          finishClose(closingRef.current);
        }
      },
      onClick: (event) => {
        if (event.target === dialog.current) beginClose("dismiss");
      },
      onCancel: (event) => {
        event.preventDefault();
        beginClose("dismiss");
      },
      children: [
        /* @__PURE__ */ jsx("header", { children: /* @__PURE__ */ jsx("h2", { children: "Review format" }) }),
        /* @__PURE__ */ jsx("div", { className: "one-preview", children: /* @__PURE__ */ jsx(
          NoteEditorSurface,
          {
            editor,
            editable: false,
            theme,
            className: "one-note",
            formattingToolbar: false,
            slashMenu: false,
            sideMenu: false
          }
        ) }),
        /* @__PURE__ */ jsxs("footer", { className: "one-actions", children: [
          message && /* @__PURE__ */ jsx("span", { role: "alert", children: message }),
          /* @__PURE__ */ jsx(Button, { type: "button", variant: "ghost", disabled: Boolean(closing), onClick: () => beginClose("dismiss"), autoFocus: true, children: "Cancel" }),
          /* @__PURE__ */ jsx(Button, { type: "button", disabled: Boolean(closing), onClick: () => beginClose("apply"), children: "Apply format" })
        ] })
      ]
    }
  );
}
var SUGGESTION_REST_SIZE = 24;
var SUGGESTION_CARET_IDLE_MS = 600;
var SUGGESTION_POINTER_MOVE_PX = 4;
var PILL_GUTTER_GAP = 12;
var PILL_EDGE_MARGIN = 8;
var PILL_TEXT_CLEARANCE = 10;
var PILL_DESKTOP_MIN_WIDTH = 768;
var PILL_DETECT_DEBOUNCE_MS = 220;
var NO_OPPORTUNITIES = [];
function toBox(rect) {
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}
function boxesIntersect(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
function lineBoxesOf(el) {
  const doc = el.ownerDocument;
  if (typeof doc.createRange !== "function") return [];
  const range = doc.createRange();
  range.selectNodeContents(el);
  const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0.5 && rect.height > 0.5);
  rects.sort((a, b) => a.top - b.top || a.left - b.left);
  const lines = [];
  for (const rect of rects) {
    const center = rect.top + rect.height / 2;
    const line = lines.find((entry) => center > entry.top && center < entry.bottom);
    if (line) {
      line.left = Math.min(line.left, rect.left);
      line.right = Math.max(line.right, rect.right);
      line.top = Math.min(line.top, rect.top);
      line.bottom = Math.max(line.bottom, rect.bottom);
    } else {
      lines.push(toBox(rect));
    }
  }
  return lines;
}
function blockObstacles(outer) {
  const content = outer?.querySelector(".bn-block-content");
  if (!content) return [];
  const inline = content.querySelector(".bn-inline-content");
  if (inline) return lineBoxesOf(inline);
  return [toBox(content.getBoundingClientRect())];
}
function horizontalClip(el) {
  const doc = el.ownerDocument;
  for (let node = el.parentElement; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
    const overflowX = doc.defaultView?.getComputedStyle(node).overflowX;
    if (overflowX && overflowX !== "visible") return node;
  }
  return null;
}
function horizontalBounds(el, clip = horizontalClip(el)) {
  const doc = el.ownerDocument;
  const width = doc.documentElement.clientWidth || doc.defaultView?.innerWidth || 0;
  const rect = clip?.getBoundingClientRect();
  return rect ? { left: Math.max(0, rect.left), right: Math.min(width, rect.right) } : { left: 0, right: width };
}
function estimatePillWidth(label) {
  return Math.ceil(label.length * 7.2) + 39;
}
function isVisibleOverlay(el) {
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  if (style && (style.display === "none" || style.visibility === "hidden")) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}
function hasOpenEditorOverlay(root, portal) {
  const selector = ".bn-suggestion-menu, .bn-menu-dropdown, .bn-formatting-toolbar, .bn-link-toolbar, .bn-form-popover";
  for (const container of [root, portal]) {
    if (!container) continue;
    for (const el of Array.from(container.querySelectorAll(selector))) {
      if (isVisibleOverlay(el)) return true;
    }
  }
  return false;
}
function resolveBlockIdAtPointer(body, target, clientX, clientY) {
  if (target instanceof Element) {
    if (target.closest(".one-block-format-pill")) return "__KEEP__";
    const direct = target.closest('[data-node-type="blockOuter"][data-id]');
    if (direct && body.contains(direct)) return direct.getAttribute("data-id");
  }
  const doc = body.ownerDocument;
  const live = body.querySelector(".one-note-live");
  if (!live) return null;
  const bodyBox = body.getBoundingClientRect();
  if (clientX < bodyBox.left || clientX > bodyBox.right || clientY < bodyBox.top || clientY > bodyBox.bottom) return null;
  if (typeof doc.elementFromPoint === "function") {
    const liveBox = live.getBoundingClientRect();
    const probeX = Math.max(liveBox.left + 8, Math.min(liveBox.right - 8, clientX));
    const hitEl = doc.elementFromPoint(probeX, clientY);
    const hitOuter = hitEl?.closest?.('[data-node-type="blockOuter"][data-id]');
    if (hitOuter && live.contains(hitOuter)) return hitOuter.getAttribute("data-id");
  }
  const group = live.querySelector(".bn-block-group");
  const candidates = group ? Array.from(group.querySelectorAll(":scope > .bn-block-outer")) : [];
  for (const child of candidates) {
    if (child.getAttribute?.("data-node-type") !== "blockOuter") continue;
    const rect = child.getBoundingClientRect();
    if (clientY >= rect.top && clientY <= rect.bottom) {
      return child.getAttribute("data-id");
    }
  }
  return null;
}
function computeSingleSuggestionSlot(body, opportunity, expandedWidth, geometry) {
  if (!opportunity || !body.isConnected) return null;
  const live = body.querySelector(".one-note-live");
  if (!live) return null;
  const bodyBox = body.getBoundingClientRect();
  if (bodyBox.width <= 0 || bodyBox.height <= 0) return null;
  const outer = blockOuterOf(live, opportunity.blockId);
  if (!outer) return null;
  const contentEl = outer.querySelector(".bn-block-content");
  if (!contentEl) return null;
  const content = toBox(contentEl.getBoundingClientRect());
  const inline = contentEl.querySelector(".bn-inline-content");
  const measured = measureFirstLine(outer);
  const first = measured ? { ...content, top: measured.top, bottom: measured.top + measured.height } : inline && lineBoxesOf(inline)[0] || content;
  const win = body.ownerDocument.defaultView;
  const { rtl, clip } = geometry.current ??= {
    rtl: win?.getComputedStyle(body).direction === "rtl",
    clip: horizontalClip(body)
  };
  const bounds = horizontalBounds(body, clip);
  const desktop = (win?.innerWidth ?? 0) >= PILL_DESKTOP_MIN_WIDTH;
  const centerY = (line) => Math.round((line.top + line.bottom) / 2 - bodyBox.top - SUGGESTION_REST_SIZE / 2);
  const gutterCircleX = rtl ? content.left - PILL_GUTTER_GAP - SUGGESTION_REST_SIZE : content.right + PILL_GUTTER_GAP;
  const gutterCircleFits = desktop && (rtl ? gutterCircleX >= bounds.left + PILL_EDGE_MARGIN : gutterCircleX + SUGGESTION_REST_SIZE <= bounds.right - PILL_EDGE_MARGIN);
  if (gutterCircleFits) {
    const expandedFitsOutward = rtl ? content.left - PILL_GUTTER_GAP - expandedWidth >= bounds.left + PILL_EDGE_MARGIN : content.right + PILL_GUTTER_GAP + expandedWidth <= bounds.right - PILL_EDGE_MARGIN;
    const top2 = centerY(first);
    if (rtl) {
      return expandedFitsOutward ? { opportunity, placement: "gutter", right: Math.round(bodyBox.right - (content.left - PILL_GUTTER_GAP)), top: top2, compact: false } : { opportunity, placement: "gutter", left: Math.round(gutterCircleX - bodyBox.left), top: top2, compact: true };
    }
    return expandedFitsOutward ? { opportunity, placement: "gutter", left: Math.round(gutterCircleX - bodyBox.left), top: top2, compact: false } : { opportunity, placement: "gutter", right: Math.round(bodyBox.right - (gutterCircleX + SUGGESTION_REST_SIZE)), top: top2, compact: true };
  }
  const prev = outer.previousElementSibling instanceof HTMLElement ? outer.previousElementSibling : null;
  const neighbors = prev ? [prev, outer] : [outer];
  const neighborObstacles = neighbors.flatMap((el) => blockObstacles(el));
  const columnEnd = rtl ? content.left : content.right;
  const circleLeft = rtl ? columnEnd : columnEnd - SUGGESTION_REST_SIZE;
  const topViewport = Math.round((first.top + first.bottom) / 2 - SUGGESTION_REST_SIZE / 2);
  if (topViewport + SUGGESTION_REST_SIZE / 2 > content.bottom + 4 || topViewport < bodyBox.top) return null;
  if (circleLeft < bounds.left - 0.5 || circleLeft + SUGGESTION_REST_SIZE > bounds.right + 0.5) return null;
  if (circleLeft < bodyBox.left - 0.5 || circleLeft + SUGGESTION_REST_SIZE > bodyBox.right + 0.5) return null;
  const restGuard = {
    left: circleLeft - PILL_TEXT_CLEARANCE,
    right: circleLeft + SUGGESTION_REST_SIZE + PILL_TEXT_CLEARANCE,
    top: topViewport - 1,
    bottom: topViewport + SUGGESTION_REST_SIZE + 1
  };
  if (neighborObstacles.some((box) => boxesIntersect(restGuard, box))) return null;
  const expandedGuard = rtl ? { left: columnEnd - PILL_TEXT_CLEARANCE, right: columnEnd + expandedWidth + PILL_TEXT_CLEARANCE, top: topViewport - 2, bottom: topViewport + SUGGESTION_REST_SIZE + 2 } : { left: columnEnd - expandedWidth - PILL_TEXT_CLEARANCE, right: columnEnd + PILL_TEXT_CLEARANCE, top: topViewport - 2, bottom: topViewport + SUGGESTION_REST_SIZE + 2 };
  const expandedFits = expandedGuard.left >= bounds.left && expandedGuard.right <= bounds.right && !neighborObstacles.some((box) => boxesIntersect(expandedGuard, box));
  const top = Math.round(topViewport - bodyBox.top);
  return rtl ? { opportunity, placement: "inline-end-top", left: Math.round(circleLeft - bodyBox.left), top, compact: !expandedFits } : { opportunity, placement: "inline-end-top", right: Math.round(bodyBox.right - columnEnd), top, compact: !expandedFits };
}
function sameOpportunities(a, b) {
  return a.length === b.length && a.every((entry, index) => entry.blockId === b[index].blockId && entry.reason === b[index].reason);
}
function sameSlot(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.opportunity === b.opportunity && a.placement === b.placement && a.left === b.left && a.right === b.right && a.top === b.top && a.compact === b.compact;
}
function pillAccessibleName(opportunity, excerpt) {
  const detail = opportunity.tooltip ? `${opportunity.tooltip.charAt(0).toLowerCase()}${opportunity.tooltip.slice(1)}` : opportunity.ariaLabel;
  return excerpt ? `${opportunity.label}: ${detail}, \u201C${excerpt}\u201D` : `${opportunity.label}: ${detail}`;
}
function FormatPillLayer({ editor, bodyRef, hidden, busyBlockId, preloadFormat, onPillPointerDown, onPillActivate }) {
  const [opportunities, setOpportunities] = useState(NO_OPPORTUNITIES);
  const [hoveredBlockId, setHoveredBlockId] = useState(null);
  const [caretBlockId, setCaretBlockId] = useState(null);
  const [caretIdleReady, setCaretIdleReady] = useState(false);
  const [typingHidden, setTypingHidden] = useState(false);
  const [composing, setComposing] = useState(false);
  const [selectionEmpty, setSelectionEmpty] = useState(true);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const geometry = useRef(null);
  const busyRef = useRef(busyBlockId);
  busyRef.current = busyBlockId;
  const [dragging, setDragging] = useState(false);
  const [editorFocused, setEditorFocused] = useState(false);
  const [pillFocused, setPillFocused] = useState(false);
  const [renderedSlot, setRenderedSlot] = useState(null);
  const [visible, setVisible] = useState(false);
  const [layoutVersion, setLayoutVersion] = useState(0);
  const opportunitiesRef = useRef(NO_OPPORTUNITIES);
  const detectedDocRef = useRef(null);
  const pillRef = useRef(null);
  const hasMountedPillRef = useRef(false);
  const typingHiddenRef = useRef(false);
  const composingRef = useRef(false);
  const lastPointerPosRef = useRef(null);
  const suppressedPointerPosRef = useRef(null);
  const surfaceState = useEditorSurfaceState(editor);
  const surfaceBlocked = isSurfaceBlockingAiForEditor(surfaceState);
  const applyOpportunities = useCallback((doc, next) => {
    detectedDocRef.current = doc;
    opportunitiesRef.current = next;
    setOpportunities((previous) => sameOpportunities(previous, next) ? previous : next);
  }, []);
  const detect = useCallback(() => {
    const doc = editor.prosemirrorState.doc;
    const next = getCachedFormatOpportunities(doc, () => detectFormatOpportunities(doc));
    applyOpportunities(doc, next);
  }, [editor, applyOpportunities]);
  const detectIncremental = useCallback((transaction) => {
    const prevDoc = detectedDocRef.current;
    if (prevDoc && prevDoc === transaction.before) {
      const next = updateFormatOpportunities(prevDoc, opportunitiesRef.current, transaction);
      applyOpportunities(transaction.doc, next);
      return;
    }
    detect();
  }, [applyOpportunities, detect]);
  useEffect(() => {
    detect();
  }, [detect]);
  useEffect(() => {
    const tiptap = editor._tiptapEditor;
    const body = bodyRef.current;
    const root = body?.closest(".one-editor") ?? null;
    const doc = body?.ownerDocument ?? document;
    const win = doc.defaultView ?? (typeof window === "undefined" ? null : window);
    const dom = getEditorView(editor)?.dom ?? null;
    let frame = 0;
    let pointerFrame = 0;
    let pendingPointer = null;
    let detectTimer;
    let caretTimer;
    let pendingTx = null;
    const relayout = (source) => {
      if (source) geometry.current = null;
      if (frame || typingHiddenRef.current && !renderedSlotRef.current && !busyRef.current) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setLayoutVersion((version) => version + 1);
      });
    };
    const syncOverlays = () => {
      setOverlayOpen(hasOpenEditorOverlay(root, editor.portalElement));
      setDragging(Boolean(body?.hasAttribute("data-dragging")));
    };
    const scheduleCaretIdle = () => {
      clearTimeout(caretTimer);
      caretTimer = setTimeout(() => {
        caretTimer = void 0;
        const view = getEditorView(editor);
        if (!view || composingRef.current || !view.state.selection.empty) return;
        const focused = Boolean(dom?.contains(doc.activeElement) || view.hasFocus());
        if (!focused) return;
        typingHiddenRef.current = false;
        setTypingHidden(false);
        setCaretIdleReady(true);
      }, SUGGESTION_CARET_IDLE_MS);
    };
    const suppressOnTyping = () => {
      if (typingHiddenRef.current) return scheduleCaretIdle();
      typingHiddenRef.current = true;
      setTypingHidden(true);
      setCaretIdleReady(false);
      setHoveredBlockId(null);
      suppressedPointerPosRef.current = lastPointerPosRef.current;
      scheduleCaretIdle();
    };
    const syncSelectionState = () => {
      const view = getEditorView(editor);
      if (!view) return;
      const empty = view.state.selection.empty;
      setSelectionEmpty(empty);
      setCaretBlockId(caretBlockIdOf(view.state));
      if (!empty) {
        clearTimeout(caretTimer);
        setCaretIdleReady(false);
      }
    };
    syncSelectionState();
    syncOverlays();
    const onTransaction = ({ transaction }) => {
      if (!transaction.docChanged && !transaction.selectionSet && transaction.getMeta(FAST_JUSTIFY_PLUGIN_KEY)) return;
      syncSelectionState();
      if (transaction.docChanged) {
        clearTimeout(detectTimer);
        const isComposing = Boolean(getEditorView(editor)?.composing || composingRef.current);
        if (!isComposing) {
          const immediate = hasStructuralBlockChange(transaction) || Boolean(transaction.getMeta("history$"));
          if (immediate) {
            pendingTx = null;
            detectIncremental(transaction);
          } else {
            pendingTx = pendingTx === null && detectedDocRef.current === transaction.before ? transaction : void 0;
            detectTimer = setTimeout(() => {
              const single = pendingTx;
              pendingTx = null;
              if (single && detectedDocRef.current === single.before && editor.prosemirrorState.doc === single.doc) {
                detectIncremental(single);
              } else {
                detect();
              }
            }, PILL_DETECT_DEBOUNCE_MS);
          }
        }
        suppressOnTyping();
      } else if (transaction.selectionSet) {
        if (getEditorView(editor)?.state.selection.empty && dom?.contains(doc.activeElement)) {
          setEditorFocused(true);
          scheduleCaretIdle();
        }
        requestAnimationFrame(syncOverlays);
      }
      relayout();
    };
    const onKeyDown = (event) => {
      if (event.key === "Meta" || event.key === "Control" || event.key === "Shift" || event.key === "Alt" || event.key === "CapsLock" || event.key === "Tab") {
        return;
      }
      suppressOnTyping();
    };
    const onCompositionStart = () => {
      composingRef.current = true;
      setComposing(true);
      suppressOnTyping();
    };
    const onCompositionEnd = () => {
      composingRef.current = false;
      setComposing(false);
      clearTimeout(detectTimer);
      pendingTx = null;
      detectTimer = setTimeout(detect, PILL_DETECT_DEBOUNCE_MS);
      scheduleCaretIdle();
    };
    const onFocusIn = () => {
      setEditorFocused(true);
      syncSelectionState();
      if (getEditorView(editor)?.state.selection.empty) scheduleCaretIdle();
    };
    const onFocusOut = (event) => {
      const next = event.relatedTarget;
      if (next && (dom?.contains(next) || pillRef.current?.contains(next))) return;
      clearTimeout(caretTimer);
      setEditorFocused(false);
      setCaretIdleReady(false);
    };
    const onDocumentPointerMove = (event) => {
      lastPointerPosRef.current = { x: event.clientX, y: event.clientY };
      if (!body) return;
      const inside = event.target instanceof Node && body.contains(event.target);
      if (!inside) {
        setHoveredBlockId((previous) => previous === null ? previous : null);
        return;
      }
      if (typingHiddenRef.current && suppressedPointerPosRef.current) {
        const dist = Math.hypot(event.clientX - suppressedPointerPosRef.current.x, event.clientY - suppressedPointerPosRef.current.y);
        if (dist <= SUGGESTION_POINTER_MOVE_PX) return;
        typingHiddenRef.current = false;
        setTypingHidden(false);
        suppressedPointerPosRef.current = null;
      }
      pendingPointer = { target: event.target, clientX: event.clientX, clientY: event.clientY };
      if (pointerFrame) return;
      pointerFrame = requestAnimationFrame(() => {
        pointerFrame = 0;
        const current = pendingPointer;
        pendingPointer = null;
        if (!current || !body) return;
        const hit = resolveBlockIdAtPointer(body, current.target, current.clientX, current.clientY);
        if (hit === "__KEEP__") return;
        setHoveredBlockId((previous) => previous === hit ? previous : hit);
      });
    };
    const onBodyPointerLeave = (event) => {
      const next = event.relatedTarget;
      if (next && body?.contains(next)) return;
      pendingPointer = null;
      setHoveredBlockId(null);
    };
    const ignoredMutationTarget = (target) => {
      if (!(target instanceof Element)) return false;
      if (dom?.contains(target)) return true;
      return Boolean(
        target.closest("[data-one-side-overlay], .bn-side-menu, .one-voice, .one-voice-collapse, .one-meter, .one-toast-stack, .one-block-format-pill, .one-format-stage, .one-landing")
      );
    };
    const rootObserver = typeof MutationObserver === "function" && root ? new MutationObserver((records) => {
      if (records.some((record) => record.attributeName === "dir")) geometry.current = null;
      if (records.every((record) => ignoredMutationTarget(record.target))) return;
      syncOverlays();
      relayout();
    }) : null;
    if (root && rootObserver) {
      rootObserver.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-dragging", "hidden", "aria-hidden", "dir"]
      });
      if (doc.documentElement !== root) rootObserver.observe(doc.documentElement, { attributeFilter: ["dir"] });
    }
    const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(relayout) : null;
    if (body && resizeObserver) {
      resizeObserver.observe(body);
      const clip = horizontalClip(body);
      if (clip) resizeObserver.observe(clip, { box: "border-box" });
    }
    tiptap.on("transaction", onTransaction);
    dom?.addEventListener("keydown", onKeyDown, true);
    dom?.addEventListener("compositionstart", onCompositionStart);
    dom?.addEventListener("compositionend", onCompositionEnd);
    dom?.addEventListener("focusin", onFocusIn);
    dom?.addEventListener("focusout", onFocusOut);
    doc.addEventListener("pointermove", onDocumentPointerMove, true);
    body?.addEventListener("pointerleave", onBodyPointerLeave);
    win?.addEventListener("resize", relayout);
    const fonts = doc.fonts;
    fonts?.addEventListener?.("loadingdone", relayout);
    return () => {
      tiptap.off("transaction", onTransaction);
      dom?.removeEventListener("keydown", onKeyDown, true);
      dom?.removeEventListener("compositionstart", onCompositionStart);
      dom?.removeEventListener("compositionend", onCompositionEnd);
      dom?.removeEventListener("focusin", onFocusIn);
      dom?.removeEventListener("focusout", onFocusOut);
      doc.removeEventListener("pointermove", onDocumentPointerMove, true);
      body?.removeEventListener("pointerleave", onBodyPointerLeave);
      rootObserver?.disconnect();
      resizeObserver?.disconnect();
      win?.removeEventListener("resize", relayout);
      fonts?.removeEventListener?.("loadingdone", relayout);
      clearTimeout(detectTimer);
      clearTimeout(caretTimer);
      if (frame) cancelAnimationFrame(frame);
      if (pointerFrame) cancelAnimationFrame(pointerFrame);
    };
  }, [editor, detect, detectIncremental, bodyRef]);
  const activeOpportunity = useMemo(() => {
    if (hidden || composing || !selectionEmpty || overlayOpen || surfaceBlocked || dragging) return null;
    if (busyBlockId) return opportunities.find((entry) => entry.blockId === busyBlockId) ?? null;
    if (!typingHidden && hoveredBlockId) {
      const hoveredOpp = opportunities.find((entry) => entry.blockId === hoveredBlockId || entry.blockIds.includes(hoveredBlockId));
      if (hoveredOpp) return hoveredOpp;
    }
    if (caretIdleReady && editorFocused || pillFocused) {
      const id = caretBlockId ?? renderedSlot?.opportunity.blockId ?? null;
      if (id) return opportunities.find((entry) => entry.blockId === id || entry.blockIds.includes(id)) ?? null;
    }
    return null;
  }, [
    hidden,
    busyBlockId,
    composing,
    selectionEmpty,
    overlayOpen,
    surfaceBlocked,
    dragging,
    typingHidden,
    hoveredBlockId,
    caretIdleReady,
    editorFocused,
    pillFocused,
    caretBlockId,
    opportunities,
    renderedSlot?.opportunity.blockId
  ]);
  const renderedSlotRef = useRef(null);
  renderedSlotRef.current = renderedSlot;
  const clearRenderedSlot = useCallback((onlyIf) => {
    setRenderedSlot((current) => {
      if (onlyIf && current !== onlyIf) return current;
      hasMountedPillRef.current = false;
      return null;
    });
  }, []);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!activeOpportunity || !body) {
      setVisible(false);
      const prev = renderedSlotRef.current;
      if (prev && (!body || typeof window !== "undefined" && window.innerWidth < PILL_DESKTOP_MIN_WIDTH || prev.left !== void 0 && body.getBoundingClientRect().width < prev.left + SUGGESTION_REST_SIZE)) {
        clearRenderedSlot(prev);
      }
      return;
    }
    const next = computeSingleSuggestionSlot(body, activeOpportunity, estimatePillWidth(activeOpportunity.label), geometry);
    if (!next) {
      setVisible(false);
      const prev = renderedSlotRef.current;
      if (prev && (prefersReducedMotion() || typeof window !== "undefined" && window.innerWidth < PILL_DESKTOP_MIN_WIDTH || prev.left !== void 0 && body.getBoundingClientRect().width < prev.left + SUGGESTION_REST_SIZE)) {
        clearRenderedSlot(prev);
      }
      return;
    }
    setRenderedSlot((previous) => sameSlot(previous, next) ? previous : next);
    if (hasMountedPillRef.current || prefersReducedMotion()) {
      hasMountedPillRef.current = true;
      setVisible(true);
    }
  }, [activeOpportunity, layoutVersion, bodyRef, clearRenderedSlot]);
  useEffect(() => {
    if (!renderedSlot || hasMountedPillRef.current) return;
    hasMountedPillRef.current = true;
    if (prefersReducedMotion()) {
      setVisible(true);
      return;
    }
    void pillRef.current?.offsetHeight;
    const frame = requestAnimationFrame(() => setVisible(true));
    return () => cancelAnimationFrame(frame);
  }, [renderedSlot]);
  const shortcutHint = formatShortcut(NOTE_SHORTCUTS.formatSelection);
  const slot = renderedSlot;
  const opportunity = slot?.opportunity ?? null;
  const busy = Boolean(opportunity && busyBlockId === opportunity.blockId);
  const shown = Boolean(slot && (visible || busy));
  useEffect(() => {
    if (shown || !slot) return;
    const timer = setTimeout(() => {
      clearRenderedSlot(slot);
    }, prefersReducedMotion() ? 0 : MOTION.out + 30);
    return () => clearTimeout(timer);
  }, [shown, slot, clearRenderedSlot]);
  return /* @__PURE__ */ jsx("div", { className: "one-format-pills", role: "region", "aria-label": "Formatting suggestions", children: slot && opportunity && /* @__PURE__ */ jsxs(
    "button",
    {
      ref: pillRef,
      type: "button",
      className: "one-block-format-pill",
      "data-block-id": opportunity.blockId,
      "data-placement": slot.placement,
      "data-compact": slot.compact ? "" : void 0,
      "data-reason": opportunity.reason,
      "data-state": busy ? "busy" : "idle",
      "data-visible": shown ? "true" : "false",
      style: {
        top: slot.top,
        ...slot.left !== void 0 ? { left: slot.left } : {},
        ...slot.right !== void 0 ? { right: slot.right } : {}
      },
      tabIndex: shown ? 0 : -1,
      "aria-hidden": shown ? void 0 : true,
      title: slot.compact ? `${opportunity.label} (${shortcutHint})` : void 0,
      "aria-label": pillAccessibleName(opportunity, formatOpportunityExcerpt(editor.prosemirrorState.doc, opportunity.blockId, editor.prosemirrorState.selection.from)),
      "aria-description": `${opportunity.tooltip} \xB7 ${shortcutHint}`,
      "aria-keyshortcuts": ariaKeyshortcuts(NOTE_SHORTCUTS.formatSelection),
      "aria-busy": busy || void 0,
      "aria-disabled": busy || void 0,
      onPointerEnter: preloadFormat,
      onFocus: () => {
        preloadFormat();
        setPillFocused(true);
      },
      onBlur: () => setPillFocused(false),
      onKeyDown: (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setPillFocused(false);
          setCaretIdleReady(false);
          setHoveredBlockId(null);
          editor.focus();
        }
      },
      onMouseDown: (event) => event.preventDefault(),
      onTransitionEnd: (event) => {
        if (!shown && event.target === event.currentTarget && event.propertyName === "opacity") {
          clearRenderedSlot(slot);
        }
      },
      onPointerDown: (event) => {
        if (!busy && shown) onPillPointerDown(opportunity, event);
      },
      onClick: (event) => {
        if (!busy && shown) onPillActivate(opportunity, event.currentTarget);
      },
      children: [
        busy ? /* @__PURE__ */ jsx(LoaderCircle, { size: 14, className: "one-spin" }) : /* @__PURE__ */ jsx(SparklesIcon, { size: 14 }),
        /* @__PURE__ */ jsx("span", { children: opportunity.label })
      ]
    }
  ) });
}
export {
  NoteEditor
};
