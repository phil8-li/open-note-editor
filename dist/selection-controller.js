"use client";

// src/selection-controller.tsx
import { FormattingToolbarExtension, ShowSelectionExtension } from "@blocknote/core/extensions";
import { useBlockNoteEditor, useEditorDOMElement, useExtensionState } from "@blocknote/react";
import { useCallback, useEffect, useState } from "react";
import { getEditorSurfaceStore } from "./editor-surface-state.js";
import { lazyComponent } from "./lazy-component.js";
import { canComment, COMPACT_TOOLBAR_QUERY, isCommentShortcut } from "./selection-commands.js";
import { jsx } from "react/jsx-runtime";
var SelectionBar = /* @__PURE__ */ lazyComponent(() => import("./selection-toolbar.js").then((m) => m.NoteFormattingToolbarController));
function NoteFormattingToolbarController({ onComment, toolbarItems }) {
  const editor = useBlockNoteEditor();
  const dom = useEditorDOMElement();
  const show = useExtensionState(FormattingToolbarExtension);
  const [activated, setActivated] = useState(false);
  const [commenting, setCommenting] = useState(false);
  const comment = useCallback(() => {
    setCommenting(true);
    onComment?.();
  }, [onComment]);
  useEffect(() => {
    if (!dom || !commenting) return;
    const doc = dom.ownerDocument;
    const selection = editor.getExtension(ShowSelectionExtension);
    const toolbar = editor.getExtension(FormattingToolbarExtension).store;
    let stopHiding;
    const hide = () => {
      if (toolbar.state) toolbar.setState(false);
    };
    const sync = () => {
      const active = doc.activeElement;
      if (dom.contains(active) || active?.closest(".one-selection-bar-wrap")) {
        if (stopHiding) setCommenting(false);
      } else if (!stopHiding) {
        hide();
        stopHiding = toolbar.subscribe(hide);
        dom.classList.add("one-comment-selection");
        selection?.showSelection(true, "oneComment");
      }
    };
    sync();
    doc.addEventListener("focusin", sync);
    const cancelPending = editor.onSelectionChange(() => {
      if (!stopHiding) setCommenting(false);
    });
    return () => {
      cancelPending();
      doc.removeEventListener("focusin", sync);
      if (stopHiding) {
        stopHiding();
        dom.classList.remove("one-comment-selection");
        selection?.showSelection(false, "oneComment");
      }
    };
  }, [commenting, dom, editor]);
  useEffect(() => {
    if (show) setActivated(true);
    if (!dom || show || activated) return;
    dom.addEventListener("pointerdown", SelectionBar.preload, { once: true, passive: true });
    return () => dom.removeEventListener("pointerdown", SelectionBar.preload);
  }, [activated, dom, show]);
  useEffect(() => {
    if (!dom) return;
    const keyDown = (event) => {
      if (event.isComposing || editor.prosemirrorView.composing || event.defaultPrevented) return;
      if (event.key === "F10" && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        const store = getEditorSurfaceStore(editor);
        if (!store.getState().selectionOpen) return;
        event.preventDefault();
        event.stopPropagation();
        store.requestToolbarFocus();
      } else if (onComment && isCommentShortcut(event) && !matchMedia(COMPACT_TOOLBAR_QUERY).matches && canComment(editor.prosemirrorState)) {
        event.preventDefault();
        event.stopPropagation();
        comment();
      }
    };
    dom.addEventListener("keydown", keyDown, true);
    return () => dom.removeEventListener("keydown", keyDown, true);
  }, [comment, dom, editor, onComment]);
  return activated || show ? /* @__PURE__ */ jsx(SelectionBar, { onComment: onComment && comment, toolbarItems }) : null;
}
export {
  NoteFormattingToolbarController
};
