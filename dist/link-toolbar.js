"use client";

// src/link-toolbar.tsx
import { useBlockNoteEditor, useComponentsContext, useEditorState } from "@blocknote/react";
import {
  cloneElement,
  createElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState
} from "react";
import { createPortal } from "react-dom";
import { CopyIcon, ExternalLink, Link2, Pencil } from "@phil8-li/open-icon-library/react";
import { TextIcon } from "./editor-icons.js";
import { getEditorSurfaceStore, useEditorSurfaceState } from "./editor-surface-state.js";
import { isComposingKey, NOTE_ICON_SIZE, NOTE_ICON_STROKE } from "./editor-ui.js";
import { clampMenuViewportPosition, getEditorSafeBoundaryRect, getViewportRect } from "./floating-position.js";
import { linkSchemaEnabled, requestSelectionLinkPopover } from "./link-controller.js";
import { noteSlashMiddleware, noteToolbarMiddleware } from "./floating-position.js";
import {
  findWordUnderCaret,
  normalizeLinkUrl,
  validateLinkUrl,
  requestSelectionLinkPopover as requestSelectionLinkPopover2,
  NoteLinkToolbarController
} from "./link-controller.js";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
function safeExternalUrl(inputUrl) {
  try {
    const base = typeof window !== "undefined" ? window.location.href : "https://localhost";
    const parsed = new URL(inputUrl, base);
    if (parsed.protocol !== "javascript:" && parsed.protocol !== "vbscript:") return parsed.href;
  } catch {
  }
  return "#";
}
function mergeDescribedBy(existing, added) {
  const parts = [existing, added].filter((v) => Boolean(v && v.trim()));
  if (!parts.length) return void 0;
  return Array.from(new Set(parts.join(" ").split(/\s+/u))).join(" ");
}
function getToolbarButtons(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll("button")).filter((el) => el.offsetParent !== null && !el.disabled && !el.closest(".bn-menu-dropdown"));
}
function handleToolbarRovingKeyDown(container, event) {
  if (!container) return;
  const key = event.key;
  if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
  const buttons = getToolbarButtons(container);
  if (buttons.length < 2) return;
  const idx = event.target instanceof HTMLButtonElement ? buttons.indexOf(event.target) : -1;
  if (idx < 0) return;
  event.preventDefault();
  const rtl = getComputedStyle(container.querySelector(".bn-toolbar") ?? container).direction === "rtl";
  const step = key === "ArrowRight" !== rtl ? 1 : -1;
  const next = key === "Home" ? 0 : key === "End" ? buttons.length - 1 : (idx + step + buttons.length) % buttons.length;
  buttons[next]?.focus();
}
async function copyUrlToClipboard(url) {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      return true;
    }
  } catch {
  }
  try {
    const area = document.createElement("textarea");
    area.value = url;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}
function MenuTooltip({
  mainTooltip,
  secondaryTooltip,
  placement = "top",
  fullWidth = false,
  disabled = false,
  children
}) {
  const editor = useBlockNoteEditor();
  const anchorRef = useRef(null);
  const timerRef = useRef(null);
  const [coords, setCoords] = useState(null);
  const tooltipId = useId();
  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  const closeNow = useCallback(() => {
    clearTimer();
    setCoords(null);
  }, [clearTimer]);
  const openFromAnchor = useCallback(() => {
    const el = anchorRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    if (placement === "right") {
      const preferRight = rect.right + 180 < window.innerWidth;
      setCoords({
        left: preferRight ? rect.right + 8 : Math.max(8, rect.left - 8),
        top: Math.max(8, Math.min(window.innerHeight - 36, rect.top + rect.height / 2)),
        place: preferRight ? "right" : "left"
      });
      return;
    }
    const useBottom = placement === "bottom" || rect.top < 48;
    setCoords({
      left: Math.max(16, Math.min(window.innerWidth - 16, rect.left + rect.width / 2)),
      top: useBottom ? rect.bottom + 6 : rect.top - 6,
      place: useBottom ? "bottom" : "top"
    });
  }, [placement]);
  const scheduleOpen = useCallback(() => {
    if (disabled) return;
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      openFromAnchor();
    }, 500);
  }, [clearTimer, disabled, openFromAnchor]);
  useEffect(() => {
    if (disabled) closeNow();
  }, [closeNow, disabled]);
  const onFocusCapture = useCallback((event) => {
    const target = event.target;
    if (target?.matches?.(":focus-visible")) scheduleOpen();
  }, [scheduleOpen]);
  useEffect(() => () => clearTimer(), [clearTimer]);
  const isDirectDomElement = isValidElement(children) && typeof children.type === "string";
  useLayoutEffect(() => {
    if (isDirectDomElement) return;
    const root = anchorRef.current;
    if (!root) return;
    const interactive = root.querySelector("button, a, input, [role='menuitem'], [role='option']");
    if (!interactive) return;
    if (interactive.getAttribute("data-one-orig-described") === null) {
      interactive.setAttribute("data-one-orig-described", interactive.getAttribute("aria-describedby") ?? "");
    }
    const base = interactive.getAttribute("data-one-orig-described") || void 0;
    const merged = mergeDescribedBy(base, coords ? tooltipId : void 0);
    if (merged) interactive.setAttribute("aria-describedby", merged);
    else interactive.removeAttribute("aria-describedby");
  }, [coords, isDirectDomElement, tooltipId]);
  let portalTarget = null;
  try {
    portalTarget = editor?.portalElement ?? null;
  } catch {
    portalTarget = null;
  }
  if (!portalTarget && typeof document !== "undefined") portalTarget = document.body;
  const tooltipNode = coords && portalTarget ? createPortal(
    /* @__PURE__ */ jsxs(
      "div",
      {
        id: tooltipId,
        role: "tooltip",
        className: "bn-tooltip one-tooltip",
        "data-placement": coords.place,
        style: { left: `${coords.left}px`, top: `${coords.top}px` },
        children: [
          /* @__PURE__ */ jsx("span", { children: mainTooltip }),
          secondaryTooltip && /* @__PURE__ */ jsx("kbd", { className: "one-kbd one-tooltip-shortcut", children: secondaryTooltip })
        ]
      }
    ),
    portalTarget
  ) : null;
  if (isDirectDomElement) {
    const childEl = children;
    const childProps = childEl.props;
    const origRef = childEl.ref;
    const mergedRef = (el) => {
      anchorRef.current = el;
      if (typeof origRef === "function") origRef(el);
      else if (origRef && typeof origRef === "object") origRef.current = el;
    };
    return /* @__PURE__ */ jsxs(Fragment, { children: [
      cloneElement(childEl, {
        ref: mergedRef,
        "aria-describedby": mergeDescribedBy(childProps["aria-describedby"], coords ? tooltipId : void 0),
        onPointerEnter: (e) => {
          childProps.onPointerEnter?.(e);
          scheduleOpen();
        },
        onPointerLeave: (e) => {
          childProps.onPointerLeave?.(e);
          closeNow();
        },
        onPointerDown: (e) => {
          childProps.onPointerDown?.(e);
          closeNow();
        },
        onFocus: (e) => {
          childProps.onFocus?.(e);
          onFocusCapture(e);
        },
        onBlur: (e) => {
          childProps.onBlur?.(e);
          closeNow();
        }
      }),
      tooltipNode
    ] });
  }
  return /* @__PURE__ */ jsxs(
    "span",
    {
      ref: (el) => {
        anchorRef.current = el;
      },
      className: fullWidth ? "one-tooltip-wrap one-tooltip-wrap-block" : "one-tooltip-wrap",
      onPointerEnter: scheduleOpen,
      onPointerLeave: closeNow,
      onPointerDown: closeNow,
      onFocus: onFocusCapture,
      onBlur: closeNow,
      children: [
        children,
        tooltipNode
      ]
    }
  );
}
var UnlinkIcon = ({ size = NOTE_ICON_SIZE, strokeWidth = NOTE_ICON_STROKE }) => createElement(
  "svg",
  {
    xmlns: "http://www.w3.org/2000/svg",
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    fill: "none",
    stroke: "currentColor",
    strokeWidth,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true
  },
  createElement("path", { d: "m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71" }),
  createElement("path", { d: "m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71" }),
  createElement("line", { x1: "8", y1: "2", x2: "8", y2: "5" }),
  createElement("line", { x1: "2", y1: "8", x2: "5", y2: "8" }),
  createElement("line", { x1: "16", y1: "19", x2: "16", y2: "22" }),
  createElement("line", { x1: "19", y1: "16", x2: "22", y2: "16" })
);
function LinkFormFields({
  initialUrl,
  initialText,
  showTextField,
  isExisting,
  error,
  onClearError,
  onSubmit,
  onUnlink,
  onCancel
}) {
  const editor = useBlockNoteEditor();
  const [url, setUrl] = useState(initialUrl);
  const [text, setText] = useState(initialText);
  const urlInputRef = useRef(null);
  const textInputRef = useRef(null);
  useEffect(() => {
    setUrl(initialUrl);
    setText(initialText);
  }, [initialUrl, initialText]);
  useEffect(() => {
    const focusTarget = showTextField && !initialText ? textInputRef.current : urlInputRef.current;
    requestAnimationFrame(() => focusTarget?.focus());
  }, [initialText, showTextField]);
  const handleKeyDown = (event) => {
    if (isComposingKey(event.nativeEvent, editor.prosemirrorView)) {
      event.stopPropagation();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      onSubmit(url, text);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  };
  return /* @__PURE__ */ jsxs("div", { className: "one-link-form", role: "group", "aria-label": isExisting ? "Edit link" : "Add link", children: [
    showTextField && /* @__PURE__ */ jsxs("label", { className: "one-link-field", children: [
      /* @__PURE__ */ jsx("span", { className: "one-link-field-icon", "aria-hidden": "true", children: /* @__PURE__ */ jsx(TextIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
      /* @__PURE__ */ jsx(
        "input",
        {
          ref: textInputRef,
          type: "text",
          name: "title",
          className: "one-link-input",
          "aria-label": "Text",
          placeholder: "Link text",
          value: text,
          onChange: (e) => setText(e.currentTarget.value),
          onKeyDown: handleKeyDown
        }
      )
    ] }),
    /* @__PURE__ */ jsxs("label", { className: "one-link-field", children: [
      /* @__PURE__ */ jsx("span", { className: "one-link-field-icon", "aria-hidden": "true", children: /* @__PURE__ */ jsx(Link2, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
      /* @__PURE__ */ jsx(
        "input",
        {
          ref: urlInputRef,
          type: "text",
          name: "url",
          className: "one-link-input",
          "aria-label": "URL",
          "aria-invalid": Boolean(error) || void 0,
          placeholder: isExisting ? "Edit link" : "Paste or type a link",
          value: url,
          onChange: (e) => {
            onClearError?.();
            setUrl(e.currentTarget.value);
          },
          onKeyDown: handleKeyDown
        }
      )
    ] }),
    onUnlink && /* @__PURE__ */ jsx("button", { type: "button", className: "one-tb-btn", "aria-label": "Remove link", title: "Remove link", onClick: onUnlink, children: /* @__PURE__ */ jsx(UnlinkIcon, {}) }),
    error && /* @__PURE__ */ jsx("div", { className: "one-link-error", role: "alert", children: error })
  ] });
}
function NoteLinkToolbar(props) {
  const editor = useBlockNoteEditor();
  const Components = useComponentsContext();
  const surfaceStore = getEditorSurfaceStore(editor);
  const surfaceState = useEditorSurfaceState(editor);
  const isEditable = useEditorState({ editor, selector: ({ editor: ed }) => ed.isEditable });
  const toolbarElRef = useRef(null);
  const editTriggerRef = useRef(null);
  const ownerTokenRef = useRef(void 0);
  useEffect(() => {
    ownerTokenRef.current = surfaceStore.acquireSurface("linkOpen");
    return () => {
      surfaceStore.releaseSurface("linkOpen", ownerTokenRef.current);
      ownerTokenRef.current = void 0;
    };
  }, [surfaceStore]);
  const lastFocusTick = useRef(surfaceState.toolbarFocusTick);
  useEffect(() => {
    if (surfaceState.toolbarFocusTick === lastFocusTick.current) return;
    lastFocusTick.current = surfaceState.toolbarFocusTick;
    const first = toolbarElRef.current?.querySelector("button.one-tb-btn");
    first?.focus();
  }, [surfaceState.toolbarFocusTick]);
  if (!Components) return null;
  const canModify = isEditable && linkSchemaEnabled(editor);
  const snappedRange = { from: props.range.from, to: props.range.to };
  const snappedDoc = editor.prosemirrorState.doc;
  const snappedText = (() => {
    try {
      return snappedDoc.textBetween(snappedRange.from, snappedRange.to);
    } catch {
      return props.text;
    }
  })();
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: toolbarElRef,
      className: "one-toolbar-roving",
      onKeyDown: (event) => {
        if (isComposingKey(event.nativeEvent, editor.prosemirrorView)) event.stopPropagation();
        else handleToolbarRovingKeyDown(toolbarElRef.current, event);
      },
      children: /* @__PURE__ */ jsxs(Components.LinkToolbar.Root, { className: "bn-toolbar bn-link-toolbar one-link-toolbar", children: [
        canModify && /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: "Edit link", children: /* @__PURE__ */ jsxs(
          "button",
          {
            ref: editTriggerRef,
            type: "button",
            className: "one-tb-btn one-link-edit-btn",
            "aria-label": "Edit link",
            onMouseDown: (event) => event.preventDefault(),
            onClick: () => {
              props.setToolbarOpen?.(false);
              requestSelectionLinkPopover(editor, {
                range: snappedRange,
                url: props.url,
                text: props.text,
                restoreEl: editTriggerRef.current
              });
            },
            children: [
              /* @__PURE__ */ jsx(Pencil, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }),
              /* @__PURE__ */ jsx("span", { children: "Edit link" })
            ]
          }
        ) }),
        /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: "Open in new tab", children: /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "one-tb-btn",
            "aria-label": "Open in new tab",
            onClick: () => {
              window.open(safeExternalUrl(props.url), "_blank", "noopener,noreferrer");
            },
            children: /* @__PURE__ */ jsx(ExternalLink, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" })
          }
        ) }),
        /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: "Copy link", children: /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "one-tb-btn",
            "aria-label": "Copy link",
            onClick: () => {
              void copyUrlToClipboard(props.url);
            },
            children: /* @__PURE__ */ jsx(CopyIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" })
          }
        ) }),
        canModify && /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: "Remove link", children: /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "one-tb-btn",
            "aria-label": "Remove link",
            onClick: () => {
              if (!editor.isEditable || editor.prosemirrorView.composing || !linkSchemaEnabled(editor)) return;
              const state = editor.prosemirrorState;
              if (!state.doc.eq(snappedDoc)) return;
              if (snappedRange.from < 0 || snappedRange.to > state.doc.content.size || snappedRange.from > snappedRange.to) return;
              if (state.doc.textBetween(snappedRange.from, snappedRange.to) !== snappedText) return;
              editor.transact((tr) => {
                const linkMarkType = editor.pmSchema.marks.link;
                if (linkMarkType) tr.removeMark(snappedRange.from, snappedRange.to, linkMarkType).setMeta("preventAutolink", true);
              });
              props.setToolbarOpen?.(false);
              editor.focus();
            },
            children: /* @__PURE__ */ jsx("span", { "aria-hidden": "true", children: /* @__PURE__ */ jsx(UnlinkIcon, {}) })
          }
        ) })
      ] })
    }
  );
}
function ReadOnlyLinkToolbarHost({ editor }) {
  const surfaceStore = getEditorSurfaceStore(editor);
  const [hovered, setHovered] = useState(null);
  const barRef = useRef(null);
  const closeTimerRef = useRef(void 0);
  const ownerTokenRef = useRef(void 0);
  const clearClose = () => {
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = void 0;
  };
  const scheduleClose = useCallback(() => {
    clearClose();
    closeTimerRef.current = setTimeout(() => setHovered(null), 220);
  }, []);
  useEffect(() => {
    const dom = editor.domElement;
    if (!dom) return;
    const openForLink = (anchor) => {
      const href = anchor.getAttribute("href");
      if (!href) return;
      clearClose();
      const rect = anchor.getBoundingClientRect();
      const safe = getEditorSafeBoundaryRect(editor, 8) ?? getViewportRect(8);
      const pos = clampMenuViewportPosition({
        anchorRect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        menuWidth: 88,
        menuHeight: 40,
        safe,
        placement: "bottom-start",
        gap: 6
      });
      setHovered({ url: href, anchorEl: anchor, pos: { left: pos.left, top: pos.top } });
    };
    const onMouseOver = (event) => {
      const a = event.target?.closest?.("a[href]");
      if (a && dom.contains(a)) openForLink(a);
    };
    const onMouseOut = (event) => {
      const from = event.target?.closest?.("a[href]");
      const to = event.relatedTarget;
      if (from && (!to || !from.contains(to) && !barRef.current?.contains(to))) scheduleClose();
    };
    const onFocusIn = (event) => {
      const a = event.target?.closest?.("a[href]");
      if (a && dom.contains(a)) openForLink(a);
    };
    dom.addEventListener("mouseover", onMouseOver);
    dom.addEventListener("mouseout", onMouseOut);
    dom.addEventListener("focusin", onFocusIn);
    return () => {
      clearClose();
      dom.removeEventListener("mouseover", onMouseOver);
      dom.removeEventListener("mouseout", onMouseOut);
      dom.removeEventListener("focusin", onFocusIn);
    };
  }, [editor, scheduleClose]);
  useEffect(() => {
    if (hovered) {
      ownerTokenRef.current = surfaceStore.acquireSurface("linkOpen");
      return () => {
        surfaceStore.releaseSurface("linkOpen", ownerTokenRef.current);
        ownerTokenRef.current = void 0;
      };
    }
    surfaceStore.releaseSurface("linkOpen", ownerTokenRef.current);
    ownerTokenRef.current = void 0;
    return void 0;
  }, [hovered, surfaceStore]);
  const portalTarget = editor.portalElement ?? (typeof document !== "undefined" ? document.body : null);
  if (!hovered || !portalTarget) return null;
  return createPortal(
    /* @__PURE__ */ jsxs(
      "div",
      {
        ref: barRef,
        className: "bn-toolbar bn-link-toolbar one-link-toolbar one-readonly-link-toolbar",
        style: { position: "fixed", left: hovered.pos.left, top: hovered.pos.top },
        onMouseEnter: clearClose,
        onMouseLeave: scheduleClose,
        onKeyDown: (event) => {
          if (isComposingKey(event.nativeEvent, editor.prosemirrorView)) return;
          if (event.key === "Escape") {
            event.preventDefault();
            setHovered(null);
            hovered.anchorEl.focus();
            return;
          }
          handleToolbarRovingKeyDown(barRef.current, event);
        },
        children: [
          /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: "Open in new tab", children: /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "one-tb-btn",
              "aria-label": "Open in new tab",
              onClick: () => window.open(safeExternalUrl(hovered.url), "_blank", "noopener,noreferrer"),
              children: /* @__PURE__ */ jsx(ExternalLink, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" })
            }
          ) }),
          /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: "Copy link", children: /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "one-tb-btn",
              "aria-label": "Copy link",
              onClick: () => {
                void copyUrlToClipboard(hovered.url);
              },
              children: /* @__PURE__ */ jsx(CopyIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" })
            }
          ) })
        ]
      }
    ),
    portalTarget
  );
}
export {
  LinkFormFields,
  MenuTooltip,
  NoteLinkToolbar,
  NoteLinkToolbarController,
  ReadOnlyLinkToolbarHost,
  findWordUnderCaret,
  getToolbarButtons,
  handleToolbarRovingKeyDown,
  normalizeLinkUrl,
  noteSlashMiddleware,
  noteToolbarMiddleware,
  requestSelectionLinkPopover2 as requestSelectionLinkPopover,
  validateLinkUrl
};
