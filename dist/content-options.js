// src/content-options.ts
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { useLayoutEffect } from "react";
import { FAST_JUSTIFY_PLUGIN_KEY, setFastJustifyMode } from "./fast-justify.js";
function effectiveJustification(requestedMode, contentWidthPx, fontSizePx) {
  if (requestedMode !== "fast-justify") return requestedMode;
  if (contentWidthPx > 0 && fontSizePx > 0 && contentWidthPx < 34 * fontSizePx) {
    return "left";
  }
  return requestedMode;
}
function effectiveJustificationForElement(root, requestedMode, measuredWidth) {
  if (!root || requestedMode !== "fast-justify") return requestedMode;
  const win = root.ownerDocument?.defaultView;
  if (!win || typeof win.getComputedStyle !== "function") return requestedMode;
  const style = win.getComputedStyle(root);
  const width = (measuredWidth ?? root.getBoundingClientRect().width) - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0) - (parseFloat(style.borderLeftWidth) || 0) - (parseFloat(style.borderRightWidth) || 0);
  const fontSize = parseFloat(style.fontSize || "16") || 16;
  return effectiveJustification(requestedMode, width, fontSize);
}
function documentStart({ doc }) {
  const first = doc.firstChild?.firstChild;
  if (!first) return DecorationSet.empty;
  return DecorationSet.create(doc, [
    Decoration.node(1, 1 + first.nodeSize, { "data-one-document-start": "" })
  ]);
}
function noteContentOptions({ label, editable }) {
  return {
    animations: false,
    // Don't install BlockNote's previous-block layout decorations.
    _tiptapOptions: { editorProps: { decorations: documentStart } },
    domAttributes: { editor: { "aria-label": label + " body", role: editable ? "textbox" : "document" } },
    placeholders: {
      emptyDocument: "Title, or just start writing",
      default: "Write, or press / for blocks",
      heading: "Heading",
      bulletListItem: "List",
      numberedListItem: "List",
      toggleListItem: "List",
      checkListItem: "To-do",
      quote: "Quote"
    }
  };
}
var checkItem = '[data-content-type="checkListItem"]';
function setAttribute(element, name, value) {
  if (element.getAttribute(name) === value) return;
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}
function observeSemantics(root, editable) {
  const popup = root.getAttribute("aria-haspopup");
  const autocomplete = root.getAttribute("aria-autocomplete");
  const syncRoot = () => {
    setAttribute(root, "role", editable ? "textbox" : "document");
    setAttribute(root, "aria-readonly", editable ? null : "true");
    if (!editable) {
      setAttribute(root, "aria-haspopup", null);
      setAttribute(root, "aria-autocomplete", null);
    }
  };
  const syncCheck = (item) => {
    const input = item.querySelector('input[type="checkbox"]');
    if (!input) return;
    const text = item.querySelector(".bn-inline-content")?.textContent?.trim();
    setAttribute(input, "aria-label", text || "To-do");
    setAttribute(input, "aria-disabled", editable ? null : "true");
    if (input.disabled !== !editable) input.disabled = !editable;
  };
  const observer = new MutationObserver((records) => {
    const items = /* @__PURE__ */ new Set();
    for (const record of records) {
      if (record.target === root) syncRoot();
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      const item = target?.closest(checkItem);
      if (item) items.add(item);
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(checkItem)) items.add(node);
        node.querySelectorAll(checkItem).forEach((child) => items.add(child));
      }
    }
    items.forEach(syncCheck);
  });
  syncRoot();
  root.querySelectorAll(checkItem).forEach(syncCheck);
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ["role", "aria-readonly", "aria-haspopup", "aria-autocomplete", "disabled"]
  });
  return () => {
    observer.disconnect();
    if (!editable) {
      setAttribute(root, "role", "textbox");
      setAttribute(root, "aria-readonly", null);
      setAttribute(root, "aria-haspopup", popup);
      setAttribute(root, "aria-autocomplete", autocomplete);
    }
  };
}
function useContentSemantics(editor, { editable, textJustify }) {
  useLayoutEffect(() => {
    let release;
    const detach = () => {
      release?.();
      release = void 0;
    };
    const attach = () => {
      detach();
      const root = editor.domElement;
      if (!root) return;
      const stopSemantics = observeSemantics(root, editable);
      let frame = 0;
      const applyWidth = () => {
        frame = 0;
        if (!root.isConnected || editor.domElement !== root) return;
        const view = editor.prosemirrorView;
        if (!view || view.isDestroyed || view.composing || view.dom !== root) return;
        const rect = root.getBoundingClientRect();
        if (rect.width <= 0) return;
        const mode = effectiveJustificationForElement(root, textJustify, rect.width);
        const state = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state);
        if (state && state.mode !== mode) setFastJustifyMode(view, mode);
      };
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(applyWidth);
      };
      const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
      resize?.observe(root);
      root.addEventListener("compositionend", schedule);
      schedule();
      release = () => {
        stopSemantics();
        resize?.disconnect();
        root.removeEventListener("compositionend", schedule);
        cancelAnimationFrame(frame);
      };
    };
    const offMount = editor.onMount(attach);
    const offUnmount = editor.onUnmount(detach);
    attach();
    return () => {
      offMount();
      offUnmount();
      detach();
    };
  }, [editor, editable, textJustify]);
}
export {
  effectiveJustification,
  effectiveJustificationForElement,
  noteContentOptions,
  useContentSemantics
};
