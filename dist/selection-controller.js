"use client";

// src/selection-controller.tsx
import { FormattingToolbarExtension } from "@blocknote/core/extensions";
import { useBlockNoteEditor, useEditorDOMElement, useExtensionState } from "@blocknote/react";
import { useEffect, useState } from "react";
import { getEditorSurfaceStore } from "./editor-surface-state.js";
import { isComposingKey } from "./editor-ui.js";
import { lazyComponent } from "./lazy-component.js";
import { canComment, COMPACT_TOOLBAR_QUERY, isCommentShortcut } from "./selection-commands.js";
import { jsx } from "react/jsx-runtime";
var SelectionBar = /* @__PURE__ */ lazyComponent(() => import("./selection-toolbar.js").then((m) => m.NoteFormattingToolbarController));
function NoteFormattingToolbarController({ onComment, toolbarItems }) {
  const editor = useBlockNoteEditor();
  const dom = useEditorDOMElement();
  const show = useExtensionState(FormattingToolbarExtension);
  const [activated, setActivated] = useState(false);
  useEffect(() => {
    if (show) setActivated(true);
    if (!dom || show || activated) return;
    dom.addEventListener("pointerdown", SelectionBar.preload, { once: true, passive: true });
    return () => dom.removeEventListener("pointerdown", SelectionBar.preload);
  }, [activated, dom, show]);
  useEffect(() => {
    if (!dom) return;
    const keyDown = (event) => {
      if (isComposingKey(event, editor.prosemirrorView) || event.defaultPrevented) return;
      if (event.key === "F10" && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        const store = getEditorSurfaceStore(editor);
        if (!store.getState().selectionOpen) return;
        event.preventDefault();
        event.stopPropagation();
        store.requestToolbarFocus();
      } else if (onComment && isCommentShortcut(event) && !matchMedia(COMPACT_TOOLBAR_QUERY).matches && canComment(editor.prosemirrorState)) {
        event.preventDefault();
        event.stopPropagation();
        onComment();
      }
    };
    dom.addEventListener("keydown", keyDown, true);
    return () => dom.removeEventListener("keydown", keyDown, true);
  }, [dom, editor, onComment]);
  return activated || show ? /* @__PURE__ */ jsx(SelectionBar, { onComment, toolbarItems }) : null;
}
export {
  NoteFormattingToolbarController
};
