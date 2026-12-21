"use client";

// src/menu-controllers.tsx
import { FormattingToolbarExtension, SuggestionMenu } from "@blocknote/core/extensions";
import { useBlockNoteEditor, useEditorDOMElement, useExtension, useExtensionState } from "@blocknote/react";
import { useEffect, useState } from "react";
import { useEditorSurfaceState } from "./editor-surface-state.js";
import { createNoteKeyboardExtension } from "./keyboard.js";
import { lazyComponent } from "./lazy-component.js";
import { NoteLinkToolbarController } from "./link-controller.js";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
var BlockHost = /* @__PURE__ */ lazyComponent(() => import("./block-menu.js").then((m) => m.BlockMenuPopover));
var SelectionBar = /* @__PURE__ */ lazyComponent(() => import("./selection-toolbar.js").then((m) => m.NoteFormattingToolbarController));
var SlashMenu = /* @__PURE__ */ lazyComponent(() => import("./insert-menu.js").then((m) => m.NoteSlashMenuController));
var preloadBlockMenu = BlockHost.preload;
var preloadSlashMenu = SlashMenu.preload;
function useActivated(open) {
  const [activated, setActivated] = useState(open);
  useEffect(() => {
    if (open) setActivated(true);
  }, [open]);
  return activated || open;
}
function NoteBlockMenuHost() {
  const editor = useBlockNoteEditor();
  const { blockMenu } = useEditorSurfaceState(editor);
  const selectedBlockId = useExtensionState(createNoteKeyboardExtension, {
    selector: (state) => state?.selectedBlockId ?? null
  });
  const activated = useActivated(blockMenu.open);
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx("div", { className: "one-sr-only", "aria-live": "polite", children: selectedBlockId ? "Block selected. Press Enter for actions, Backspace or Delete to remove, or Escape again to exit the editor." : "" }),
    activated && /* @__PURE__ */ jsx(BlockHost, {})
  ] });
}
function NoteFormattingToolbarController() {
  const dom = useEditorDOMElement();
  const show = useExtensionState(FormattingToolbarExtension);
  const activated = useActivated(Boolean(show));
  useEffect(() => {
    if (!dom || activated) return;
    dom.addEventListener("pointerdown", SelectionBar.preload, { once: true, passive: true });
    return () => dom.removeEventListener("pointerdown", SelectionBar.preload);
  }, [activated, dom]);
  return activated ? /* @__PURE__ */ jsx(SelectionBar, {}) : null;
}
function NoteSlashMenuController() {
  const dom = useEditorDOMElement();
  const suggestionMenu = useExtension(SuggestionMenu);
  const show = useExtensionState(SuggestionMenu, {
    selector: (state) => state?.triggerCharacter === "/" && state.show
  });
  const activated = useActivated(Boolean(show));
  useEffect(() => {
    suggestionMenu.addSuggestionMenu({
      triggerCharacter: "/",
      shouldOpen: (state) => !state.selection.$from.parent.type.isInGroup("tableContent")
    });
    return () => suggestionMenu.removeSuggestionMenu("/");
  }, [suggestionMenu]);
  useEffect(() => {
    if (!dom || activated) return;
    const onKeyDown = (event) => {
      if (event.key !== "/") return;
      if (event.metaKey || event.ctrlKey) preloadBlockMenu();
      else preloadSlashMenu();
    };
    dom.addEventListener("keydown", onKeyDown, true);
    return () => dom.removeEventListener("keydown", onKeyDown, true);
  }, [activated, dom]);
  return activated ? /* @__PURE__ */ jsx(SlashMenu, {}) : null;
}
export {
  NoteBlockMenuHost,
  NoteFormattingToolbarController,
  NoteLinkToolbarController,
  NoteSlashMenuController,
  preloadBlockMenu,
  preloadSlashMenu
};
