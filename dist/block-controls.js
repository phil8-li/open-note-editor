"use client";

// src/block-controls.tsx
import { EMPTY_CELL_HEIGHT, EMPTY_CELL_WIDTH } from "@blocknote/core";
import {
  SideMenuExtension,
  SuggestionMenu,
  TableHandlesExtension
} from "@blocknote/core/extensions";
import {
  TableCellMenu,
  TableHandleMenu,
  TableHandlesController,
  useBlockNoteEditor,
  useComponentsContext,
  useDictionary,
  useExtension,
  useExtensionState
} from "@blocknote/react";
import { ChevronDown, Plus } from "@phil8-li/open-icon-library/react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { createPortal } from "react-dom";
import { resolveTargetBlocks } from "./block-actions.js";
import { GripVerticalIcon } from "./editor-icons.js";
import { getEditorSurfaceStore, resolveActiveCursorBlockId, useEditorSurfaceState } from "./editor-surface-state.js";
import { MOTION, NOTE_ICON_COMPACT, NOTE_ICON_MICRO, NOTE_ICON_SIZE, NOTE_ICON_STROKE } from "./editor-ui.js";
import { createFirstLineMiddleware, measureFirstLine, readSideMenuOffsets } from "./first-line.js";
import { getEditorSafeBoundaryRect, getViewportRect, useFloatingTransition } from "./floating-position.js";
import { preloadBlockMenu, preloadSlashMenu } from "./menu-controllers.js";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
var NOTE_DROP_CURSOR = { width: 2, color: false };
var TOOLTIP_DELAY_MS = 500;
var POINTER_REVEAL_DISTANCE_PX = 4;
var BLOCK_MENU_PLACEMENT = "bottom-start";
var COARSE_TOUCH_SIZE = 44;
var BARE_MODIFIER_KEYS = /* @__PURE__ */ new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);
function columnLetters(index) {
  let n = Math.max(0, Math.floor(index)) + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}
function collectDraggedBlockIds(editor, fallbackId) {
  const ids = /* @__PURE__ */ new Set();
  try {
    const selection = editor.prosemirrorState.selection;
    if (Array.isArray(selection.nodes)) {
      for (const node of selection.nodes) {
        if (typeof node.attrs?.id === "string" && node.attrs.id) ids.add(node.attrs.id);
      }
    }
    if (typeof selection.node?.attrs?.id === "string" && selection.node.attrs.id) {
      ids.add(selection.node.attrs.id);
    }
  } catch {
  }
  if (!ids.size && fallbackId) ids.add(fallbackId);
  return [...ids];
}
var dragStyleSheets = /* @__PURE__ */ new WeakMap();
function updateDragStyleSheet(doc, blockIds) {
  if (!doc || typeof CSSStyleSheet === "undefined" || !("adoptedStyleSheets" in doc)) return;
  let sheet = dragStyleSheets.get(doc);
  const selectors = blockIds.filter(Boolean).map((id) => `.one-editor .one-body[data-dragging] .bn-block-outer[data-id="${CSS.escape(id)}"]`);
  if (selectors.length === 0) {
    if (sheet) {
      sheet.replaceSync("");
      doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((s) => s !== sheet);
      dragStyleSheets.delete(doc);
    }
    return;
  }
  if (!sheet) {
    sheet = new CSSStyleSheet();
    dragStyleSheets.set(doc, sheet);
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
  }
  sheet.replaceSync(`${selectors.join(",\n")} {
  opacity: var(--one-disabled-opacity);
}`);
}
function setBodyDraggingState(body, dragging, blockIds = []) {
  if (!body) return;
  const doc = body.ownerDocument;
  for (const prev of Array.from(body.querySelectorAll("[data-one-drag-source]"))) {
    prev.removeAttribute("data-one-drag-source");
  }
  if (!dragging) {
    body.removeAttribute("data-dragging");
    updateDragStyleSheet(doc, []);
    return;
  }
  const uniqueIds = [...new Set(blockIds.filter(Boolean))];
  body.setAttribute("data-dragging", "");
  updateDragStyleSheet(doc, uniqueIds);
  for (const id of uniqueIds) {
    const outer = body.querySelector(`[data-node-type="blockOuter"][data-id="${CSS.escape(id)}"]`);
    outer?.setAttribute("data-one-drag-source", "");
  }
}
function useDelayedTooltip(options) {
  const { label, disabled = false, portalRoot } = options;
  const tooltipId = useId();
  const buttonRef = useRef(null);
  const tooltipRef = useRef(null);
  const timerRef = useRef(void 0);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState({
    top: 0,
    left: 0,
    place: "top"
  });
  const clear = useCallback(() => {
    clearTimeout(timerRef.current);
    timerRef.current = void 0;
    setOpen(false);
  }, []);
  const schedule = useCallback(() => {
    if (disabled) return;
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      const el = buttonRef.current;
      if (!el || !el.isConnected) return;
      const rect = el.getBoundingClientRect();
      const place = rect.top < 44 ? "bottom" : "top";
      setCoords({
        top: place === "top" ? rect.top - 6 : rect.bottom + 6,
        left: rect.left + rect.width / 2,
        place
      });
      setOpen(true);
    }, TOOLTIP_DELAY_MS);
  }, [disabled]);
  useEffect(() => {
    if (disabled) clear();
  }, [disabled, clear]);
  useEffect(() => () => clearTimeout(timerRef.current), []);
  useLayoutEffect(() => {
    if (!open) return;
    const tip = tooltipRef.current;
    const anchor = buttonRef.current;
    if (!tip || !anchor) return;
    const anchorRect = anchor.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    const winW = tip.ownerDocument.documentElement.clientWidth || window.innerWidth;
    const half = tipRect.width / 2;
    const clampedCenter = Math.max(8 + half, Math.min(winW - 8 - half, anchorRect.left + anchorRect.width / 2));
    tip.style.left = `${clampedCenter}px`;
  }, [open, coords.top, coords.left]);
  const triggerProps = {
    onMouseEnter: () => {
      schedule();
    },
    onMouseLeave: () => {
      clear();
    },
    onFocus: (event) => {
      if (event.currentTarget.matches(":focus-visible")) schedule();
    },
    onBlur: () => {
      clear();
    },
    onPointerDown: () => {
      clear();
    }
  };
  const target = portalRoot ?? (typeof document !== "undefined" ? document.body : null);
  const tooltipNode = open && target ? createPortal(
    /* @__PURE__ */ jsx(
      "div",
      {
        ref: tooltipRef,
        id: tooltipId,
        role: "tooltip",
        className: "bn-tooltip one-side-tooltip",
        "data-place": coords.place,
        style: { top: coords.top, left: coords.left },
        children: label
      }
    ),
    target
  ) : null;
  return {
    buttonRef,
    tooltipId: open ? tooltipId : void 0,
    triggerProps,
    clearTooltip: clear,
    tooltipNode
  };
}
function NoteAddButton({ block }) {
  const editor = useBlockNoteEditor();
  const suggestionMenu = useExtension(SuggestionMenu);
  const tooltip = useDelayedTooltip({
    label: "Add below \xB7 Alt-click to add above",
    portalRoot: editor.portalElement
  });
  const activate = useCallback((insertAbove) => {
    tooltip.clearTooltip();
    const insertedBlock = editor.insertBlocks(
      [{ type: "paragraph" }],
      block,
      insertAbove ? "before" : "after"
    )[0];
    editor.focus();
    if (insertedBlock) editor.setTextCursorPosition(insertedBlock, "start");
    suggestionMenu.openSuggestionMenu("/");
  }, [block, editor, suggestionMenu, tooltip]);
  const handleClick = (event) => {
    activate(event.altKey);
  };
  const handleKeyDown = (event) => {
    if (event.key === " " || event.code === "Space") {
      event.preventDefault();
    }
  };
  const handleKeyUp = (event) => {
    if (event.key === " " || event.code === "Space") {
      event.preventDefault();
      activate(event.altKey);
    }
  };
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx(
      "button",
      {
        ref: tooltip.buttonRef,
        type: "button",
        tabIndex: -1,
        className: "bn-button one-side-btn one-side-add",
        "aria-label": "Add block below",
        "aria-describedby": tooltip.tooltipId,
        "data-test": "dragHandleAdd",
        onPointerEnter: preloadSlashMenu,
        onFocusCapture: preloadSlashMenu,
        onClick: handleClick,
        onKeyDown: handleKeyDown,
        onKeyUp: handleKeyUp,
        onMouseEnter: tooltip.triggerProps.onMouseEnter,
        onMouseLeave: tooltip.triggerProps.onMouseLeave,
        onFocus: tooltip.triggerProps.onFocus,
        onBlur: tooltip.triggerProps.onBlur,
        onPointerDown: tooltip.triggerProps.onPointerDown,
        children: /* @__PURE__ */ jsx(Plus, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, style: { pointerEvents: "none" } })
      }
    ),
    tooltip.tooltipNode
  ] });
}
function NoteGripButton({ block }) {
  const editor = useBlockNoteEditor();
  const sideMenu = useExtension(SideMenuExtension);
  const surfaceStore = getEditorSurfaceStore(editor);
  const surfaceState = useEditorSurfaceState(editor);
  const [dragging, setDragging] = useState(false);
  const menuOpen = surfaceState.blockMenu.open && surfaceState.blockMenu.source === "grip" && surfaceState.blockMenu.blockId === block.id;
  useEffect(() => {
    if (!menuOpen) return;
    sideMenu.freezeMenu();
    return () => {
      sideMenu.unfreezeMenu();
    };
  }, [menuOpen, sideMenu]);
  const pointerDownPosRef = useRef(null);
  const dragStartedRef = useRef(false);
  const lastDragEndAtRef = useRef(0);
  const tooltip = useDelayedTooltip({
    label: "Drag to move \xB7 Click for actions",
    disabled: menuOpen || dragging,
    portalRoot: editor.portalElement
  });
  const handleClick = (event) => {
    tooltip.clearTooltip();
    if (!editor.isEditable) return;
    if (dragStartedRef.current || dragging || Date.now() - lastDragEndAtRef.current < 150) {
      dragStartedRef.current = false;
      return;
    }
    const downPos = pointerDownPosRef.current;
    pointerDownPosRef.current = null;
    if (downPos && event.detail > 0 && Math.hypot(event.clientX - downPos.x, event.clientY - downPos.y) > POINTER_REVEAL_DISTANCE_PX) {
      return;
    }
    if (menuOpen) {
      surfaceStore.closeBlockMenu();
      return;
    }
    const sel = editor.getSelection();
    const targets = resolveTargetBlocks(block, sel?.blocks);
    const activeBlockId = resolveActiveCursorBlockId(editor.prosemirrorState.doc, editor.prosemirrorState.selection.$from);
    const selectionIntersectsTarget = targets.some((item) => item.id === activeBlockId) || Boolean(sel?.blocks?.some((item) => item.id === block.id));
    let bookmark = null;
    if (selectionIntersectsTarget) {
      try {
        bookmark = editor.prosemirrorState.selection.getBookmark();
      } catch {
        bookmark = null;
      }
    }
    surfaceStore.openBlockMenu({
      blockId: block.id,
      targetIds: targets.map((item) => item.id),
      source: "grip",
      anchorEl: tooltip.buttonRef.current,
      bookmark
    });
  };
  const handleDragStart = (event) => {
    dragStartedRef.current = true;
    tooltip.clearTooltip();
    surfaceStore.closeBlockMenu();
    setDragging(true);
    sideMenu.blockDragStart(event, block);
    const body = event.currentTarget.closest(".one-body");
    setBodyDraggingState(body, true, collectDraggedBlockIds(editor, block.id));
  };
  const handleDragEnd = (event) => {
    lastDragEndAtRef.current = Date.now();
    setDragging(false);
    setBodyDraggingState(event.currentTarget.closest(".one-body"), false);
    sideMenu.blockDragEnd();
    setTimeout(() => {
      dragStartedRef.current = false;
    }, 0);
    const dom = editor.domElement;
    if (dom) {
      const evt = new Event("dragleave", { bubbles: false });
      evt.synthetic = true;
      dom.dispatchEvent(evt);
    }
  };
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx(
      "button",
      {
        ref: tooltip.buttonRef,
        type: "button",
        tabIndex: -1,
        draggable: editor.isEditable,
        className: "bn-button one-side-btn one-side-grip",
        "aria-label": "Block actions",
        "aria-expanded": menuOpen,
        "aria-haspopup": "menu",
        "data-menu-open": menuOpen ? "true" : void 0,
        "data-menu-placement": BLOCK_MENU_PLACEMENT,
        "aria-describedby": tooltip.tooltipId,
        "data-test": "dragHandle",
        onPointerEnter: preloadBlockMenu,
        onFocusCapture: preloadBlockMenu,
        onMouseDown: (event) => {
          pointerDownPosRef.current = { x: event.clientX, y: event.clientY };
          dragStartedRef.current = false;
          tooltip.triggerProps.onPointerDown();
        },
        onClick: handleClick,
        onDragStart: handleDragStart,
        onDragEnd: handleDragEnd,
        onMouseEnter: tooltip.triggerProps.onMouseEnter,
        onMouseLeave: tooltip.triggerProps.onMouseLeave,
        onFocus: tooltip.triggerProps.onFocus,
        onBlur: tooltip.triggerProps.onBlur,
        children: /* @__PURE__ */ jsx(GripVerticalIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, style: { pointerEvents: "none" } })
      }
    ),
    tooltip.tooltipNode
  ] });
}
function NoteSideMenu({ block }) {
  const Components = useComponentsContext();
  const editor = useBlockNoteEditor();
  const surfaceState = useEditorSurfaceState(editor);
  const hideAdd = surfaceState.blockMenu.open;
  return /* @__PURE__ */ jsxs(Components.SideMenu.Root, { className: "bn-side-menu", children: [
    !hideAdd && /* @__PURE__ */ jsx(NoteAddButton, { block }),
    /* @__PURE__ */ jsx(NoteGripButton, { block })
  ] });
}
function useIsCoarsePointer() {
  const [coarse, setCoarse] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(pointer: coarse)").matches : false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(pointer: coarse)");
    setCoarse(mq.matches);
    const onChange = () => setCoarse(mq.matches);
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    return void 0;
  }, []);
  return coarse;
}
function CoarseBlockActionTrigger() {
  const editor = useBlockNoteEditor();
  const surfaceStore = getEditorSurfaceStore(editor);
  const surfaceState = useEditorSurfaceState(editor);
  const btnRef = useRef(null);
  const [coords, setCoords] = useState(null);
  const blocked = surfaceState.activeOwner.kind !== null && !(surfaceState.activeOwner.kind === "blockMenu" && surfaceState.blockMenu.source === "coarse");
  const measure = useCallback(() => {
    if (!editor.isEditable || !editor.domElement?.isConnected || blocked) {
      setCoords(null);
      return;
    }
    const doc = editor.domElement.ownerDocument;
    const activeEl = doc.activeElement;
    const hasCoarseMenuOpen = surfaceState.blockMenu.open && surfaceState.blockMenu.source === "coarse";
    const focusInVoice = Boolean(activeEl?.closest?.(".one-voice"));
    const editorHasFocus = typeof editor.isFocused === "function" ? editor.isFocused() : Boolean(editor.isFocused);
    const ownsFocus = Boolean(
      !focusInVoice && (hasCoarseMenuOpen || activeEl && (editor.domElement.contains(activeEl) || btnRef.current?.contains(activeEl)) || (!activeEl || activeEl === doc.body) && editorHasFocus)
    );
    if (!ownsFocus) {
      setCoords(null);
      return;
    }
    let activeBlock;
    try {
      activeBlock = editor.getTextCursorPosition().block;
    } catch {
      activeBlock = void 0;
    }
    if (!activeBlock?.id) {
      setCoords(null);
      return;
    }
    const blockEl = editor.domElement.querySelector(
      `[data-node-type="blockOuter"][data-id="${CSS.escape(activeBlock.id)}"]`
    );
    if (!blockEl) {
      setCoords(null);
      return;
    }
    const safe = getEditorSafeBoundaryRect(editor, 4) ?? getViewportRect(4);
    const vp = getViewportRect(4);
    const bRect = blockEl.getBoundingClientRect();
    const firstLine = measureFirstLine(blockEl);
    const lineTop = firstLine ? firstLine.top : bRect.top;
    const lineBottom = firstLine ? firstLine.top + firstLine.height : bRect.top + 26;
    const lineCenterY = lineTop + (lineBottom - lineTop) / 2;
    if (lineBottom < safe.top || lineTop > safe.bottom || lineCenterY < safe.top - 4 || lineCenterY > safe.bottom + 4) {
      setCoords(null);
      return;
    }
    const rawTop = Math.round(lineCenterY - COARSE_TOUCH_SIZE / 2);
    const top = Math.max(safe.top, Math.min(rawTop, Math.max(safe.top, safe.bottom - COARSE_TOUCH_SIZE)));
    let left;
    if (bRect.left - vp.left >= COARSE_TOUCH_SIZE + 8) {
      left = bRect.left - COARSE_TOUCH_SIZE - 4;
    } else if (vp.right - bRect.right >= COARSE_TOUCH_SIZE + 8) {
      left = bRect.right + 4;
    } else {
      left = Math.max(vp.left, vp.right - COARSE_TOUCH_SIZE - 4);
    }
    left = Math.max(vp.left, Math.min(left, vp.right - COARSE_TOUCH_SIZE));
    setCoords({ left, top, blockId: activeBlock.id });
  }, [blocked, editor, surfaceState.blockMenu.open, surfaceState.blockMenu.source]);
  useLayoutEffect(() => {
    measure();
  }, [measure, surfaceState.blockMenu.open]);
  useEffect(() => {
    const doc = editor.domElement?.ownerDocument ?? document;
    const win = doc.defaultView ?? window;
    let rafId = 0;
    const onUpdate = () => measure();
    const onDeferredUpdate = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(onUpdate);
    };
    const stopSel = editor.onSelectionChange(onUpdate);
    const stopChg = editor.onChange(onUpdate);
    doc.addEventListener("focusin", onUpdate);
    doc.addEventListener("focusout", onDeferredUpdate);
    win.addEventListener("resize", onUpdate);
    win.addEventListener("scroll", onUpdate, true);
    return () => {
      cancelAnimationFrame(rafId);
      stopSel();
      stopChg();
      doc.removeEventListener("focusin", onUpdate);
      doc.removeEventListener("focusout", onDeferredUpdate);
      win.removeEventListener("resize", onUpdate);
      win.removeEventListener("scroll", onUpdate, true);
    };
  }, [editor, measure]);
  const portalTarget = editor.portalElement ?? (typeof document !== "undefined" ? document.body : null);
  if (!coords || !portalTarget) return null;
  const menuOpen = surfaceState.blockMenu.open && surfaceState.blockMenu.blockId === coords.blockId;
  return createPortal(
    /* @__PURE__ */ jsx(
      "button",
      {
        ref: btnRef,
        type: "button",
        className: "bn-button one-coarse-block-btn",
        onPointerDown: preloadBlockMenu,
        onFocus: preloadBlockMenu,
        "aria-label": "Block actions",
        "aria-expanded": menuOpen,
        "aria-haspopup": "menu",
        "data-menu-open": menuOpen ? "true" : void 0,
        style: { left: coords.left, top: coords.top },
        onMouseDown: (event) => event.preventDefault(),
        onClick: () => {
          if (menuOpen) {
            surfaceStore.closeBlockMenu();
            return;
          }
          const block = (() => {
            try {
              return editor.getBlock(coords.blockId);
            } catch {
              return void 0;
            }
          })();
          if (!block) return;
          const sel = editor.getSelection();
          const targets = resolveTargetBlocks(block, sel?.blocks);
          let bookmark = null;
          try {
            bookmark = editor.prosemirrorState.selection.getBookmark();
          } catch {
            bookmark = null;
          }
          surfaceStore.openBlockMenu({
            blockId: coords.blockId,
            targetIds: targets.map((t) => t.id),
            source: "coarse",
            anchorEl: btnRef.current,
            bookmark
          });
        },
        children: /* @__PURE__ */ jsx(GripVerticalIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, style: { pointerEvents: "none" } })
      }
    ),
    portalTarget
  );
}
function NoteSideMenuController() {
  const editor = useBlockNoteEditor();
  const sideMenu = useExtension(SideMenuExtension);
  const surfaceState = useEditorSurfaceState(editor);
  const sideState = useExtensionState(SideMenuExtension, {
    selector: (state) => state ? { show: state.show, block: state.block } : void 0
  });
  const coarsePointer = useIsCoarsePointer();
  const [suppressed, setSuppressed] = useState(false);
  const suppressedRef = useRef(false);
  const lastPointerRef = useRef(null);
  const suppressedOriginRef = useRef(null);
  useEffect(() => {
    const dom = editor.domElement;
    const doc = dom?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    const body = dom?.closest(".one-body") ?? null;
    if (!dom || !doc) return;
    const suppress = () => {
      if (sideMenu.menuFrozen) return;
      sideMenu.hideMenuIfNotFrozen();
      suppressedOriginRef.current = lastPointerRef.current;
      if (!suppressedRef.current) {
        suppressedRef.current = true;
        setSuppressed(true);
        body?.setAttribute("data-one-side-suppressed", "");
      }
    };
    const onKeyDown = (event) => {
      if (BARE_MODIFIER_KEYS.has(event.key)) return;
      const target = event.target;
      if (!target || !dom.contains(target)) return;
      suppress();
    };
    const onPointerMove = (event) => {
      if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
      const next = { x: event.clientX, y: event.clientY };
      lastPointerRef.current = next;
      if (!suppressedRef.current) return;
      const origin = suppressedOriginRef.current;
      const movedEnough = !origin || Math.hypot(next.x - origin.x, next.y - origin.y) > POINTER_REVEAL_DISTANCE_PX;
      if (!movedEnough) return;
      suppressedRef.current = false;
      suppressedOriginRef.current = null;
      body?.removeAttribute("data-one-side-suppressed");
      setSuppressed(false);
    };
    const onBodyDragStart = (event) => {
      const target = event.target;
      if (target?.closest?.(".one-side-grip")) return;
      const blockOuter = target?.closest?.('[data-node-type="blockOuter"][data-id]');
      const fallbackId = blockOuter?.getAttribute("data-id") ?? "";
      setBodyDraggingState(body, true, collectDraggedBlockIds(editor, fallbackId));
    };
    const clearDragging = () => {
      setBodyDraggingState(body, false);
    };
    const moveEvent = doc.defaultView?.PointerEvent ? "pointermove" : "mousemove";
    const stopChange = editor.onBeforeChange(({ tr }) => {
      if (tr.docChanged && sideMenu.store.state?.show) suppress();
    });
    dom.addEventListener("beforeinput", suppress, true);
    dom.addEventListener("keydown", onKeyDown, true);
    doc.addEventListener(moveEvent, onPointerMove, { capture: true, passive: true });
    body?.addEventListener("dragstart", onBodyDragStart, true);
    doc.addEventListener("dragend", clearDragging, true);
    doc.addEventListener("drop", clearDragging, true);
    return () => {
      stopChange();
      dom.removeEventListener("beforeinput", suppress, true);
      dom.removeEventListener("keydown", onKeyDown, true);
      doc.removeEventListener(moveEvent, onPointerMove, true);
      body?.removeEventListener("dragstart", onBodyDragStart, true);
      doc.removeEventListener("dragend", clearDragging, true);
      doc.removeEventListener("drop", clearDragging, true);
      body?.removeAttribute("data-one-side-suppressed");
      clearDragging();
    };
  }, [editor, sideMenu]);
  const keepGripAnchored = surfaceState.blockMenu.open && surfaceState.blockMenu.source === "grip";
  const otherOverlayOpen = surfaceState.activeOwner.kind !== null && !(keepGripAnchored && surfaceState.activeOwner.kind === "blockMenu");
  const open = !coarsePointer && Boolean(sideState?.show || keepGripAnchored) && editor.isEditable && (!suppressed || keepGripAnchored) && !otherOverlayOpen;
  const menuRef = useRef(null);
  const offsets = useRef(null);
  const middleware = useMemo(() => createFirstLineMiddleware(), []);
  const [retained, setRetained] = useState(false);
  const portal = editor.portalElement;
  const blockId = sideState?.block?.id;
  const align = useCallback(() => {
    const menu = menuRef.current;
    const dom = editor.domElement;
    const id = sideMenu.store.state?.block?.id;
    if (!menu || !dom || !id) return;
    const block = dom.querySelector(`.bn-block[data-id="${CSS.escape(id)}"]`);
    if (!block) {
      menu.style.visibility = "hidden";
      return;
    }
    const style = offsets.current ??= readSideMenuOffsets(dom);
    const rect = block.getBoundingClientRect();
    const size = menu.getBoundingClientRect();
    const { x, y } = middleware.fn({
      x: style.rtl ? rect.right : rect.left - size.width,
      y: rect.top,
      placement: style.rtl ? "right-start" : "left-start",
      fixedRect: rect,
      offsets: style,
      elements: { reference: block, floating: menu },
      rects: { reference: rect, floating: size }
    });
    const dpr = dom.ownerDocument.defaultView?.devicePixelRatio || 1;
    menu.style.transform = `translate(${Math.round(x * dpr) / dpr}px, ${Math.round(y * dpr) / dpr}px)`;
    menu.style.visibility = "visible";
  }, [editor, middleware, sideMenu]);
  useLayoutEffect(() => {
    if (open) align();
  }, [align, blockId, keepGripAnchored, open, portal]);
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!open || !menu) return;
    const doc = menu.ownerDocument;
    const win = doc.defaultView;
    const refresh = () => {
      offsets.current = null;
      align();
    };
    const scroll = () => {
      if (sideMenu.menuFrozen) align();
      else sideMenu.hideMenuIfNotFrozen();
    };
    setRetained(true);
    menu.style.opacity = "1";
    win?.addEventListener("scroll", scroll, { capture: true, passive: true });
    win?.addEventListener("resize", refresh, { passive: true });
    doc.fonts?.addEventListener("loadingdone", refresh);
    return () => {
      offsets.current = null;
      menu.style.opacity = "0";
      win?.removeEventListener("scroll", scroll, true);
      win?.removeEventListener("resize", refresh);
      doc.fonts?.removeEventListener("loadingdone", refresh);
    };
  }, [align, open, portal, sideMenu]);
  useEffect(() => {
    if (open || !retained) return;
    const timer = setTimeout(() => setRetained(false), suppressed ? 0 : MOTION.out);
    return () => clearTimeout(timer);
  }, [open, retained, suppressed]);
  if (coarsePointer) return /* @__PURE__ */ jsx(CoarseBlockActionTrigger, {});
  if (!portal || !sideState?.block || !open && (!retained || suppressed)) return null;
  return createPortal(
    /* @__PURE__ */ jsx("div", { ref: menuRef, "data-one-side-overlay": "", style: {
      display: "flex",
      position: "fixed",
      left: 0,
      top: 0,
      zIndex: "calc(var(--bn-ui-base-z-index, 0) + 20)",
      opacity: 0,
      pointerEvents: open ? void 0 : "none",
      transition: `opacity ${open ? MOTION.in : MOTION.out}ms`
    }, children: /* @__PURE__ */ jsx(NoteSideMenu, { block: sideState.block }) }),
    portal
  );
}
function NoteTableHandleMenu(props) {
  const editor = useBlockNoteEditor();
  const Components = useComponentsContext();
  const dict = useDictionary();
  const tableHandles = useExtension(TableHandlesExtension);
  const index = useExtensionState(TableHandlesExtension, {
    selector: (state) => props.orientation === "column" ? state?.colIndex : state?.rowIndex
  });
  if (!editor.isEditable || tableHandles === void 0 || index === void 0) return null;
  const beforeSide = props.orientation === "row" ? "above" : "left";
  const afterSide = props.orientation === "row" ? "below" : "right";
  const beforeLabel = dict.table_handle[`add_${beforeSide}_menuitem`];
  const afterLabel = dict.table_handle[`add_${afterSide}_menuitem`];
  const deleteLabel = props.orientation === "row" ? dict.table_handle.delete_row_menuitem : dict.table_handle.delete_column_menuitem;
  const add = (side) => {
    if (!editor.isEditable) return;
    if (props.orientation === "row" && (side === "above" || side === "below")) {
      tableHandles.addRowOrColumn(index, { orientation: "row", side });
    } else if (props.orientation === "column" && (side === "left" || side === "right")) {
      tableHandles.addRowOrColumn(index, { orientation: "column", side });
    }
  };
  return /* @__PURE__ */ jsxs(Components.Generic.Menu.Dropdown, { className: "one-menu-surface bn-menu-dropdown bn-table-handle-menu", children: [
    /* @__PURE__ */ jsx(Components.Generic.Menu.Item, { className: "bn-menu-item", onClick: () => add(beforeSide), children: beforeLabel }),
    /* @__PURE__ */ jsx(Components.Generic.Menu.Item, { className: "bn-menu-item", onClick: () => add(afterSide), children: afterLabel }),
    /* @__PURE__ */ jsx(Components.Generic.Menu.Divider, {}),
    /* @__PURE__ */ jsx(
      Components.Generic.Menu.Item,
      {
        className: "bn-menu-item one-menu-item-danger",
        onClick: () => {
          if (!editor.isEditable) return;
          tableHandles.removeRowOrColumn(index, props.orientation);
        },
        children: deleteLabel
      }
    )
  ] });
}
function getColspanSafe(cell) {
  if (!cell || typeof cell !== "object") return 1;
  const props = cell.props;
  return typeof props?.colspan === "number" ? props.colspan : 1;
}
function getRowspanSafe(cell) {
  if (!cell || typeof cell !== "object") return 1;
  const props = cell.props;
  return typeof props?.rowspan === "number" ? props.rowspan : 1;
}
function NoteTableHandle(props) {
  const Components = useComponentsContext();
  const editor = useBlockNoteEditor();
  const tableHandles = useExtension(TableHandlesExtension);
  const surfaceStore = getEditorSurfaceStore(editor);
  const surfaceState = useEditorSurfaceState(editor);
  const state = useExtensionState(TableHandlesExtension);
  const motionStyle = useTableHandleMotionStyle();
  const [isDragging, setIsDragging] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const ownerTokenRef = useRef(void 0);
  useEffect(() => {
    const liveOwner = surfaceStore.getState().activeOwner;
    if (menuOpen && liveOwner.kind !== "tableMenuOpen") {
      setMenuOpen(false);
      ownerTokenRef.current = void 0;
    }
  }, [menuOpen, surfaceState.activeOwner.kind, surfaceStore]);
  const isDraggable = useMemo(() => {
    if (!tableHandles || !state?.block || state.block.type !== "table") return false;
    if (props.orientation === "column") {
      if (state.colIndex === void 0) return false;
      return tableHandles.getCellsAtColumnHandle(state.block, state.colIndex).every(({ cell }) => getColspanSafe(cell) === 1);
    }
    if (state.rowIndex === void 0) return false;
    return tableHandles.getCellsAtRowHandle(state.block, state.rowIndex).every(({ cell }) => getRowspanSafe(cell) === 1);
  }, [props.orientation, state, tableHandles]);
  if (!editor.isEditable || !state) return null;
  if (surfaceState.activeOwner.kind !== null && surfaceState.activeOwner.kind !== "tableMenuOpen") return null;
  const label = props.orientation === "row" ? `Row ${(state.rowIndex ?? 0) + 1} options` : `Column ${columnLetters(state.colIndex ?? 0)} options`;
  const MenuComponent = props.tableHandleMenu || TableHandleMenu;
  return /* @__PURE__ */ jsxs(
    Components.Generic.Menu.Root,
    {
      onOpenChange: (open) => {
        setMenuOpen(open);
        if (open) {
          ownerTokenRef.current = surfaceStore.acquireSurface("tableMenuOpen");
          tableHandles.freezeHandles();
          props.hideOtherElements(true);
        } else {
          surfaceStore.releaseSurface("tableMenuOpen", ownerTokenRef.current);
          ownerTokenRef.current = void 0;
          tableHandles.unfreezeHandles();
          props.hideOtherElements(false);
          editor.focus();
        }
      },
      position: props.orientation === "row" ? "right-start" : "bottom-start",
      children: [
        /* @__PURE__ */ jsx(Components.Generic.Menu.Trigger, { children: /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            tabIndex: -1,
            "aria-label": label,
            "aria-expanded": menuOpen,
            "data-orientation": props.orientation,
            "data-test": "tableHandle",
            className: [
              "bn-table-handle",
              "one-table-handle",
              isDragging ? "bn-table-handle-dragging" : "",
              !isDraggable ? "bn-table-handle-not-draggable" : ""
            ].filter(Boolean).join(" "),
            style: motionStyle,
            draggable: isDraggable,
            onDragStart: (event) => {
              setIsDragging(true);
              props.hideOtherElements(true);
              if (props.orientation === "column") tableHandles.colDragStart(event);
              else tableHandles.rowDragStart(event);
            },
            onDragEnd: () => {
              tableHandles.dragEnd();
              props.hideOtherElements(false);
              setIsDragging(false);
            },
            children: /* @__PURE__ */ jsx(GripVerticalIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, style: { pointerEvents: "none" } })
          }
        ) }),
        props.tableHandleMenu ? /* @__PURE__ */ jsx(MenuComponent, { orientation: props.orientation }) : /* @__PURE__ */ jsx(NoteTableHandleMenu, { orientation: props.orientation })
      ]
    }
  );
}
function marginRound(num, margin = 0.3) {
  const lower = Math.floor(num) + margin;
  const upper = Math.ceil(num) - margin;
  if (num >= lower && num <= upper) return Math.round(num);
  return num < lower ? Math.floor(num) : Math.ceil(num);
}
function NoteTableExtendButton(props) {
  const { orientation, hideOtherElements } = props;
  const editor = useBlockNoteEditor();
  const surfaceStore = getEditorSurfaceStore(editor);
  const surfaceState = useEditorSurfaceState(editor);
  const tableHandles = useExtension(TableHandlesExtension);
  const motionStyle = useTableHandleMotionStyle();
  const block = useExtensionState(TableHandlesExtension, {
    selector: (state) => state?.block
  });
  const blockRef = useRef(block);
  blockRef.current = block;
  const movedMouse = useRef(false);
  const ownerTokenRef = useRef(0);
  const [editingState, setEditingState] = useState();
  const isColumns = orientation === "addOrRemoveColumns";
  const cancelDrag = useCallback(() => {
    hideOtherElements(false);
    tableHandles.unfreezeHandles();
    if (ownerTokenRef.current) {
      surfaceStore.releaseSurface("tableMenuOpen", ownerTokenRef.current);
      ownerTokenRef.current = 0;
    }
    setEditingState(void 0);
  }, [hideOtherElements, surfaceStore, tableHandles]);
  const onMouseDown = useCallback((event) => {
    if (!editor.isEditable) return;
    const currentBlock = blockRef.current;
    if (!currentBlock) return;
    ownerTokenRef.current = surfaceStore.acquireSurface("tableMenuOpen");
    tableHandles.freezeHandles();
    hideOtherElements(true);
    setEditingState({
      blockId: currentBlock.id,
      originalContent: currentBlock.content,
      originalCroppedContent: {
        rows: tableHandles.cropEmptyRowsOrColumns(currentBlock, isColumns ? "columns" : "rows")
      },
      startPos: isColumns ? event.clientX : event.clientY
    });
    movedMouse.current = false;
    event.preventDefault();
  }, [editor, hideOtherElements, isColumns, surfaceStore, tableHandles]);
  const onClick = useCallback(() => {
    if (!editor.isEditable || movedMouse.current) return;
    const currentId = blockRef.current?.id;
    if (!currentId) return;
    const liveBlock = (() => {
      try {
        return editor.getBlock(currentId);
      } catch {
        return void 0;
      }
    })();
    if (!liveBlock || liveBlock.type !== "table" || !liveBlock.content || Array.isArray(liveBlock.content)) return;
    editor.updateBlock(liveBlock, {
      type: "table",
      content: {
        ...liveBlock.content,
        rows: tableHandles.addRowsOrColumns(liveBlock, isColumns ? "columns" : "rows", 1)
      }
    });
  }, [editor, isColumns, tableHandles]);
  useEffect(() => {
    if (!editingState) return;
    const stillOwned = !ownerTokenRef.current || surfaceState.activeOwner.kind === "tableMenuOpen" && surfaceState.activeOwner.token === ownerTokenRef.current;
    if (!editor.isEditable || !stillOwned) {
      cancelDrag();
    }
  }, [cancelDrag, editingState, editor.isEditable, surfaceState.activeOwner]);
  useEffect(() => {
    if (!editingState) return;
    const onMove = (event) => {
      if (!editor.isEditable) {
        cancelDrag();
        return;
      }
      const curOwner = surfaceStore.getState().activeOwner;
      if (ownerTokenRef.current && (curOwner.kind !== "tableMenuOpen" || curOwner.token !== ownerTokenRef.current)) {
        cancelDrag();
        return;
      }
      const liveBlock = (() => {
        try {
          return editor.getBlock(editingState.blockId);
        } catch {
          return void 0;
        }
      })();
      if (!liveBlock || liveBlock.type !== "table" || !liveBlock.content || Array.isArray(liveBlock.content)) {
        cancelDrag();
        return;
      }
      movedMouse.current = true;
      const diff = (isColumns ? event.clientX : event.clientY) - editingState.startPos;
      const numCropped = isColumns ? editingState.originalCroppedContent.rows[0]?.cells.length ?? 0 : editingState.originalCroppedContent.rows.length;
      const numOrig = isColumns ? editingState.originalContent.rows[0]?.cells.length ?? 0 : editingState.originalContent.rows.length;
      const current = isColumns ? liveBlock.content.rows[0].cells.length : liveBlock.content.rows.length;
      const next = numOrig + marginRound(diff / (isColumns ? EMPTY_CELL_WIDTH : EMPTY_CELL_HEIGHT), 0.3);
      if (next >= numCropped && next > 0 && next !== current) {
        editor.updateBlock(liveBlock, {
          type: "table",
          content: {
            ...liveBlock.content,
            rows: tableHandles.addRowsOrColumns(
              { type: "table", content: editingState.originalCroppedContent },
              isColumns ? "columns" : "rows",
              next - numCropped
            )
          }
        });
        if (liveBlock.content) editor.setTextCursorPosition(liveBlock);
      }
    };
    const onUp = () => cancelDrag();
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      hideOtherElements(false);
      tableHandles.unfreezeHandles();
      if (ownerTokenRef.current) {
        surfaceStore.releaseSurface("tableMenuOpen", ownerTokenRef.current);
        ownerTokenRef.current = 0;
      }
    };
  }, [cancelDrag, editingState, editor, hideOtherElements, isColumns, surfaceStore, tableHandles]);
  if (!editor.isEditable) return null;
  return /* @__PURE__ */ jsx(
    "button",
    {
      type: "button",
      tabIndex: -1,
      "aria-label": isColumns ? "Add or remove columns" : "Add or remove rows",
      "data-test": "extendButton",
      className: [
        "bn-extend-button",
        isColumns ? "bn-extend-button-add-remove-columns" : "bn-extend-button-add-remove-rows",
        editingState !== void 0 ? "bn-extend-button-editing" : ""
      ].filter(Boolean).join(" "),
      style: motionStyle,
      onClick,
      onMouseDown,
      children: /* @__PURE__ */ jsx(Plus, { size: NOTE_ICON_COMPACT, strokeWidth: NOTE_ICON_STROKE, style: { pointerEvents: "none" } })
    }
  );
}
function NoteTableCellButton(props) {
  const Components = useComponentsContext();
  const editor = useBlockNoteEditor();
  const tableHandles = useExtension(TableHandlesExtension);
  const surfaceStore = getEditorSurfaceStore(editor);
  const surfaceState = useEditorSurfaceState(editor);
  const motionStyle = useTableHandleMotionStyle();
  const [menuOpen, setMenuOpen] = useState(false);
  const ownerTokenRef = useRef(void 0);
  useEffect(() => {
    const liveOwner = surfaceStore.getState().activeOwner;
    if (menuOpen && liveOwner.kind !== "tableMenuOpen") {
      setMenuOpen(false);
      ownerTokenRef.current = void 0;
    }
  }, [menuOpen, surfaceState.activeOwner.kind, surfaceStore]);
  if (!editor.isEditable || surfaceState.activeOwner.kind !== null && surfaceState.activeOwner.kind !== "tableMenuOpen" || !editor.settings.tables.splitCells && !editor.settings.tables.cellBackgroundColor && !editor.settings.tables.cellTextColor) {
    return null;
  }
  const MenuComponent = props.tableCellMenu || TableCellMenu;
  return /* @__PURE__ */ jsxs(
    Components.Generic.Menu.Root,
    {
      onOpenChange: (open) => {
        setMenuOpen(open);
        if (open) {
          ownerTokenRef.current = surfaceStore.acquireSurface("tableMenuOpen");
          tableHandles.freezeHandles();
          props.hideOtherElements(true);
        } else {
          surfaceStore.releaseSurface("tableMenuOpen", ownerTokenRef.current);
          ownerTokenRef.current = void 0;
          tableHandles.unfreezeHandles();
          props.hideOtherElements(false);
          editor.focus();
        }
      },
      position: "right-start",
      children: [
        /* @__PURE__ */ jsx(Components.Generic.Menu.Trigger, { children: /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            tabIndex: -1,
            "aria-label": "Cell options",
            "aria-expanded": menuOpen,
            "data-test": "tableCellHandle",
            className: "bn-table-cell-handle one-table-cell-handle",
            style: motionStyle,
            children: /* @__PURE__ */ jsx(ChevronDown, { size: NOTE_ICON_MICRO, strokeWidth: NOTE_ICON_STROKE, style: { pointerEvents: "none" } })
          }
        ) }),
        /* @__PURE__ */ jsx(MenuComponent, {})
      ]
    }
  );
}
function useTableHandleMotionStyle() {
  const affordance = useFloatingTransition("affordance");
  const duration = affordance.duration;
  const enterMs = typeof duration === "number" ? duration : duration?.open ?? 0;
  const exitMs = typeof duration === "number" ? duration : duration?.close ?? 80;
  return useMemo(
    () => ({
      "--one-table-enter-dur": `${enterMs}ms`,
      "--one-table-exit-dur": `${exitMs}ms`
    }),
    [enterMs, exitMs]
  );
}
function NoteTableHandlesController() {
  return /* @__PURE__ */ jsx(
    TableHandlesController,
    {
      tableHandle: NoteTableHandle,
      extendButton: NoteTableExtendButton,
      tableCellHandle: NoteTableCellButton
    }
  );
}
export {
  NOTE_DROP_CURSOR,
  NoteSideMenuController,
  NoteTableHandlesController
};
