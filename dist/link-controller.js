"use client";

// src/link-controller.tsx
import { isTableCellSelection } from "@blocknote/core";
import {
  DEFAULT_LINK_PROTOCOL,
  FormattingToolbarExtension,
  ShowSelectionExtension,
  VALID_LINK_PROTOCOLS
} from "@blocknote/core/extensions";
import {
  LinkToolbarController,
  PositionPopover,
  useBlockNoteEditor,
  useEditorDOMElement,
  useEditorState,
  useExtension
} from "@blocknote/react";
import { TextSelection } from "@tiptap/pm/state";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getEditorSurfaceStore, useEditorSurfaceState } from "./editor-surface-state.js";
import { isApplePlatform, isComposingKey } from "./editor-ui.js";
import { noteToolbarMiddleware, useFloatingTransition } from "./floating-position.js";
import { lazyComponent } from "./lazy-component.js";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
var LinkFormFields = /* @__PURE__ */ lazyComponent(() => import("./link-toolbar.js").then((m) => m.LinkFormFields));
var NoteLinkToolbar = /* @__PURE__ */ lazyComponent(() => import("./link-toolbar.js").then((m) => m.NoteLinkToolbar));
var ReadOnlyLinkToolbarHost = /* @__PURE__ */ lazyComponent(() => import("./link-toolbar.js").then((m) => m.ReadOnlyLinkToolbarHost));
var WORD_CHAR_RE = /[\p{L}\p{N}_-]/u;
function findWordUnderCaret(text, offset) {
  const clamped = Math.max(0, Math.min(offset, text.length));
  const atCursor = clamped < text.length && WORD_CHAR_RE.test(text[clamped]);
  const beforeCursor = clamped > 0 && WORD_CHAR_RE.test(text[clamped - 1]);
  if (!atCursor && !beforeCursor) return { start: clamped, end: clamped, word: "" };
  let start = clamped;
  let end = clamped;
  while (start > 0 && WORD_CHAR_RE.test(text[start - 1])) start--;
  while (end < text.length && WORD_CHAR_RE.test(text[end])) end++;
  return { start, end, word: text.slice(start, end) };
}
function normalizeLinkUrl(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^(?:javascript|vbscript|data):/i.test(trimmed)) return "";
  if (trimmed.startsWith("/") || trimmed.startsWith("#") || trimmed.startsWith("./") || trimmed.startsWith("../")) {
    return trimmed;
  }
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (VALID_LINK_PROTOCOLS.includes(scheme)) return trimmed;
    return "";
  }
  return `${DEFAULT_LINK_PROTOCOL}://${trimmed}`;
}
function validateLinkUrl(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty" };
  if (/^(?:javascript|vbscript|data):/i.test(trimmed)) {
    return { kind: "invalid", reason: "Unsupported link protocol. Use https://, http://, mailto:, /path, or #anchor." };
  }
  if (/\s/.test(trimmed)) {
    return { kind: "invalid", reason: "Links cannot contain spaces." };
  }
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed);
  if (schemeMatch && !VALID_LINK_PROTOCOLS.includes(schemeMatch[1].toLowerCase())) {
    return { kind: "invalid", reason: "Unsupported link protocol." };
  }
  const normalized = normalizeLinkUrl(trimmed);
  if (!normalized) {
    return { kind: "invalid", reason: "Enter a valid link address." };
  }
  return { kind: "valid", url: normalized };
}
function getWordRangeInProseMirror(state) {
  const { $from } = state.selection;
  const parent = $from.parent;
  if (!parent.isTextblock) return { from: $from.pos, to: $from.pos, text: "" };
  const blockStart = $from.start();
  const caretOffset = $from.parentOffset;
  let runStart = 0;
  let runText = "";
  let found = null;
  parent.forEach((child, offset) => {
    if (found) return;
    if (child.isText) {
      if (!runText) runStart = offset;
      runText += child.text ?? "";
      return;
    }
    if (caretOffset >= runStart && caretOffset <= offset && runText) {
      found = { startPos: blockStart + runStart, text: runText };
    }
    runText = "";
    runStart = offset + child.nodeSize;
  });
  if (!found && runText && caretOffset >= runStart && caretOffset <= parent.content.size) {
    found = { startPos: blockStart + runStart, text: runText };
  }
  if (!found) return { from: $from.pos, to: $from.pos, text: "" };
  const localOffset = caretOffset - (found.startPos - blockStart);
  const word = findWordUnderCaret(found.text, localOffset);
  if (!word.word) return { from: $from.pos, to: $from.pos, text: "" };
  return { from: found.startPos + word.start, to: found.startPos + word.end, text: word.word };
}
var OPEN_LINK_EVENT = "one:open-link-editor";
function requestSelectionLinkPopover(editor, detail) {
  editor.domElement?.dispatchEvent(new CustomEvent(OPEN_LINK_EVENT, { bubbles: false, detail }));
}
function linkSchemaEnabled(editor) {
  return "link" in editor.schema.inlineContentSchema && editor.schema.inlineContentSchema.link === "link";
}
function canLinkSelection(editor) {
  return editor.isEditable && linkSchemaEnabled(editor) && !isTableCellSelection(editor.prosemirrorState.selection);
}
function selectedLinkUrl({ doc, selection }) {
  if (selection.empty || isTableCellSelection(selection)) return "";
  let url;
  doc.nodesBetween(selection.from, selection.to, (node) => {
    if (url === "") return false;
    if (!node.isText) return;
    const href = node.marks.find((mark) => mark.type.name === "link")?.attrs.href;
    url = href && (url === void 0 || url === href) ? href : "";
  });
  return url ?? "";
}
function canApplyLink(doc, from, to) {
  const link = doc.type.schema.marks.link;
  if (!link) return false;
  let allowed = true;
  doc.nodesBetween(from, to, (node, _pos, parent) => {
    if (!allowed) return false;
    if (node.isText && (!parent?.type.allowsMarkType(link) || node.marks.some((mark) => mark.type !== link && mark.type.excludes(link)))) allowed = false;
  });
  return allowed;
}
function captureLinkDraft(editor) {
  if (!canLinkSelection(editor)) return null;
  const state = editor.prosemirrorState;
  const { selection } = state;
  if (selection.$from.sameParent(selection.$to) && selection.$from.parent.type.spec.code) return null;
  const blocks = editor.getSelection()?.blocks || [editor.getTextCursorPosition().block];
  if (!blocks.some((b) => b.content !== void 0)) return null;
  if (selection.empty) {
    const existing = editor.getLinkMarkAtPos(selection.from);
    if (existing) {
      return {
        snapshotDoc: state.doc,
        range: { from: existing.from, to: existing.to },
        restoreSelection: selection.getBookmark(),
        capturedText: existing.text,
        text: existing.text,
        url: existing.href,
        twoFields: true,
        isExisting: true
      };
    }
    const word = getWordRangeInProseMirror(state);
    return {
      snapshotDoc: state.doc,
      range: { from: word.from, to: word.to },
      restoreSelection: selection.getBookmark(),
      capturedText: word.text,
      text: word.text,
      url: "",
      twoFields: true,
      isExisting: false
    };
  }
  const existingUrl = selectedLinkUrl(state);
  const selectedText = editor.getSelectedText();
  return {
    snapshotDoc: state.doc,
    range: { from: selection.from, to: selection.to },
    restoreSelection: selection.getBookmark(),
    capturedText: selectedText,
    text: selectedText,
    url: existingUrl,
    twoFields: false,
    isExisting: state.doc.rangeHasMark(selection.from, selection.to, state.schema.marks.link)
  };
}
function NoteLinkToolbarController({ selectionOnly = false } = {}) {
  const editor = useBlockNoteEditor();
  const editorDOMElement = useEditorDOMElement();
  const formattingToolbar = useExtension(FormattingToolbarExtension);
  const { showSelection } = useExtension(ShowSelectionExtension);
  const surfaceStore = getEditorSurfaceStore(editor);
  const surfaceState = useEditorSurfaceState(editor);
  const isEditable = useEditorState({ editor, selector: ({ editor: ed }) => ed.isEditable });
  const toolbarTransition = useFloatingTransition("toolbar");
  const [draft, setDraft] = useState(null);
  const [draftError, setDraftError] = useState(null);
  const ownerTokenRef = useRef(void 0);
  const openDraft = useCallback((explicitDetail) => {
    if (editor.prosemirrorView.composing) return;
    setDraftError(null);
    if (explicitDetail) {
      if (!editor.isEditable || !linkSchemaEnabled(editor)) return;
      const state = editor.prosemirrorState;
      const { from, to } = explicitDetail.range;
      if (from < 0 || to > state.doc.content.size || from > to) return;
      const next2 = {
        url: explicitDetail.url,
        text: explicitDetail.text,
        twoFields: true,
        isExisting: true,
        range: { from, to },
        snapshotDoc: state.doc,
        capturedText: state.doc.textBetween(from, to),
        restoreSelection: state.selection.getBookmark()
      };
      formattingToolbar?.store.setState(false);
      ownerTokenRef.current = surfaceStore.acquireSurface("linkDraftOpen");
      setDraft(next2);
      return;
    }
    const next = captureLinkDraft(editor);
    if (!next) return;
    formattingToolbar?.store.setState(false);
    ownerTokenRef.current = surfaceStore.acquireSurface("linkDraftOpen");
    setDraft(next);
  }, [editor, formattingToolbar, surfaceStore]);
  useEffect(() => {
    if (draft) {
      showSelection(true, "oneLinkPopover");
      if (ownerTokenRef.current === void 0) {
        ownerTokenRef.current = surfaceStore.acquireSurface("linkDraftOpen");
      }
      return () => {
        showSelection(false, "oneLinkPopover");
        surfaceStore.releaseSurface("linkDraftOpen", ownerTokenRef.current);
        ownerTokenRef.current = void 0;
      };
    }
    surfaceStore.releaseSurface("linkDraftOpen", ownerTokenRef.current);
    ownerTokenRef.current = void 0;
    return void 0;
  }, [draft, showSelection, surfaceStore]);
  useEffect(() => {
    const liveOwner = surfaceStore.getState().activeOwner;
    if (draft && liveOwner.kind !== null && liveOwner.kind !== "linkDraftOpen") {
      setDraft(null);
    }
  }, [draft, surfaceState.activeOwner.kind, surfaceStore]);
  useEffect(() => {
    if (!isEditable) setDraft(null);
  }, [isEditable]);
  useEffect(() => {
    if (!draft) return;
    const stopChange = editor.onChange(() => {
      const currentState = editor.prosemirrorState;
      if (!editor.isEditable || !currentState.doc.eq(draft.snapshotDoc)) {
        setDraft(null);
      }
    });
    return stopChange;
  }, [draft, editor]);
  useEffect(() => {
    if (!editorDOMElement) return;
    const apple = isApplePlatform();
    const onKeyDown = (event) => {
      if (event.altKey || event.shiftKey || event.repeat || isComposingKey(event, editor.prosemirrorView)) return;
      if (selectionOnly && !formattingToolbar.store.state) return;
      const mod = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey || event.metaKey;
      if (!mod || event.key.toLowerCase() !== "k") return;
      if (!canLinkSelection(editor)) return;
      event.preventDefault();
      event.stopPropagation();
      openDraft();
    };
    const onOpenEvent = (event) => {
      const custom = event;
      openDraft(custom.detail);
    };
    const onPointerOver = (event) => {
      if (event.target?.closest?.("a[href]")) NoteLinkToolbar.preload();
    };
    if (!selectionOnly) editorDOMElement.addEventListener("pointerover", onPointerOver);
    editorDOMElement.addEventListener("keydown", onKeyDown, true);
    editorDOMElement.addEventListener(OPEN_LINK_EVENT, onOpenEvent);
    return () => {
      editorDOMElement.removeEventListener("pointerover", onPointerOver);
      editorDOMElement.removeEventListener("keydown", onKeyDown, true);
      editorDOMElement.removeEventListener(OPEN_LINK_EVENT, onOpenEvent);
    };
  }, [editor, editorDOMElement, formattingToolbar, openDraft, selectionOnly]);
  const restoreCaret = useCallback((target) => {
    setDraft(null);
    setDraftError(null);
    try {
      const state = editor.prosemirrorState;
      if (editor.prosemirrorView.composing || !state.doc.eq(target.snapshotDoc)) return;
      editor.transact((tr) => tr.setSelection(target.restoreSelection.resolve(tr.doc)));
      requestAnimationFrame(() => editor.focus());
    } catch {
    }
  }, [editor]);
  const applyDraft = useCallback((target, rawUrl, rawText, unlink = false) => {
    if (editor.prosemirrorView.composing) return;
    const validation = !target.twoFields && !unlink && rawUrl.trim() === target.url ? { kind: "unchanged" } : validateLinkUrl(rawUrl);
    if (validation.kind === "invalid") {
      setDraftError(validation.reason);
      return;
    }
    if (validation.kind === "valid" && !target.twoFields && !canApplyLink(target.snapshotDoc, target.range.from, target.range.to)) {
      setDraftError("Some selected text cannot contain links. Select a smaller range.");
      return;
    }
    setDraftError(null);
    setDraft(null);
    if (!editor.isEditable || !linkSchemaEnabled(editor)) return;
    const state = editor.prosemirrorState;
    if (!state.doc.eq(target.snapshotDoc)) return;
    const max = state.doc.content.size;
    if (target.range.from < 0 || target.range.to > max || target.range.from > target.range.to) return;
    if (target.twoFields && state.doc.resolve(target.range.from).parent.type.spec.code) return;
    const liveSliceText = state.doc.textBetween(target.range.from, target.range.to);
    if (liveSliceText !== target.capturedText) return;
    if (validation.kind !== "valid") {
      if (validation.kind === "empty" && target.isExisting) {
        editor.transact((tr) => {
          const linkMarkType = editor.pmSchema.marks.link;
          if (linkMarkType) tr.removeMark(target.range.from, target.range.to, linkMarkType).setMeta("preventAutolink", true);
        });
      }
      requestAnimationFrame(() => editor.focus());
      return;
    }
    const normalized = validation.url;
    const linkMark = editor.pmSchema.mark("link", { href: normalized });
    const displayText = rawText.trim() ? rawText : normalized;
    editor.transact((tr) => {
      if (target.twoFields) {
        const existingText = tr.doc.textBetween(target.range.from, target.range.to);
        if (displayText !== existingText) {
          tr.insertText(displayText, target.range.from, target.range.to);
        }
        const linkEnd = target.range.from + displayText.length;
        tr.addMark(target.range.from, linkEnd, linkMark);
        tr.setSelection(TextSelection.create(tr.doc, linkEnd));
      } else {
        tr.addMark(target.range.from, target.range.to, linkMark);
        tr.setSelection(target.restoreSelection.resolve(tr.doc));
      }
    });
    requestAnimationFrame(() => editor.focus());
  }, [editor]);
  const linkToolbarFloating = useMemo(() => ({
    useFloatingOptions: {
      ...draft ? { open: false } : {},
      placement: "bottom-start",
      middleware: noteToolbarMiddleware(editor)
    },
    useTransitionStylesProps: toolbarTransition
  }), [draft, editor, toolbarTransition]);
  const draftFloating = useMemo(() => ({
    useFloatingOptions: {
      open: Boolean(draft),
      onOpenChange: (open, _event, reason) => {
        if (open) return;
        if (reason === "escape-key" && draft) restoreCaret(draft);
        else {
          setDraft(null);
          setDraftError(null);
        }
      },
      placement: "bottom-start",
      middleware: noteToolbarMiddleware(editor, 8, 8, { selection: true })
    },
    useTransitionStylesProps: toolbarTransition,
    focusManagerProps: { disabled: true },
    elementProps: { className: "one-z-tooltip-layer" }
  }), [draft, editor, restoreCaret, toolbarTransition]);
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    !selectionOnly && (isEditable ? /* @__PURE__ */ jsx(LinkToolbarController, { linkToolbar: NoteLinkToolbar, floatingUIOptions: linkToolbarFloating }) : /* @__PURE__ */ jsx(ReadOnlyLinkToolbarHost, { editor })),
    /* @__PURE__ */ jsx(PositionPopover, { position: draft?.range, ...draftFloating, children: draft && isEditable && /* @__PURE__ */ jsx("div", { className: "bn-form-popover one-link-popover", children: /* @__PURE__ */ jsx(
      LinkFormFields,
      {
        initialUrl: draft.url,
        initialText: draft.text,
        showTextField: draft.twoFields,
        isExisting: draft.isExisting,
        error: draftError,
        onClearError: () => setDraftError(null),
        onSubmit: (u, t) => applyDraft(draft, u, t),
        onUnlink: draft.isExisting && !draft.url ? () => applyDraft(draft, "", draft.text, true) : void 0,
        onCancel: () => restoreCaret(draft)
      }
    ) }) })
  ] });
}
export {
  NoteLinkToolbarController,
  canApplyLink,
  canLinkSelection,
  findWordUnderCaret,
  linkSchemaEnabled,
  normalizeLinkUrl,
  requestSelectionLinkPopover,
  selectedLinkUrl,
  validateLinkUrl
};
