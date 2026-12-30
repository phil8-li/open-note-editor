"use client";

// src/block-menu.tsx
import { executeTurnIntoBlocks } from "./turn-into.js";
import { SuggestionMenu } from "@blocknote/core/extensions";
import { useBlockNoteEditor, useDictionary, useEditorState, useExtension } from "@blocknote/react";
import { closeHistory } from "@tiptap/pm/history";
import {
  ArrowUp,
  ChevronRight,
  CopyIcon,
  FileTextIcon,
  LoaderCircle,
  PaletteIcon,
  Plus,
  SparklesIcon,
  Table2Icon,
  Trash2
} from "@phil8-li/open-icon-library/react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { createPortal } from "react-dom";
import {
  anyBlockHasAlignment,
  canTurnIntoBlocks,
  columnLetters,
  computeBlockMenuCapabilities,
  createBlockAlignmentTransaction,
  createDeleteBlocksTransaction,
  createDuplicateBlocksTransaction,
  dispatchEditableTransaction,
  executeTableMenuAction,
  findBlockInDoc,
  findBlockOpportunity,
  formatDeleteLabel,
  formatTurnIntoTooltip,
  getTableMenuContext,
  isTurnIntoMatch,
  resolveAlignmentState,
  resolveTargetBlocks,
  TURN_INTO_BLOCK_TYPES,
  turnIntoUpdateFor
} from "./block-actions.js";
import { ColorSwatchGrid } from "./lazy-menu.js";
import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowDownIcon,
  BLOCK_TYPE_ICONS,
  IndentIcon,
  OutdentIcon
} from "./editor-icons.js";
import {
  getCachedFormatOpportunities,
  getEditorSurfaceStore,
  resolveSafeSelectionBookmark,
  useEditorSurfaceState
} from "./editor-surface-state.js";
import {
  ariaKeyshortcuts,
  formatShortcut,
  getAiCommandState,
  isApplePlatform,
  MOTION,
  NOTE_ICON_SIZE,
  NOTE_ICON_STROKE,
  NOTE_SHORTCUTS
} from "./editor-ui.js";
import { measureFirstLine, ownBlockContent } from "./first-line.js";
import { clampMenuViewportPosition, getEditorSafeBoundaryRect, getViewportRect, usePrefersReducedMotion } from "./floating-position.js";
import { createNoteKeyboardExtension, noteKeyboardPluginKey } from "./keyboard.js";
import { useNoteActions } from "./note-actions.js";
import { NoteBlockMenuHost } from "./menu-controllers.js";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
var ALIGN_CHECK = "\u2713";
var BLOCK_MENU_WIDTH = 240;
var GRID_COLS = 5;
var GRID_HOVER_TIP_DELAY_MS = 320;
async function copyTextToClipboard(text) {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    document.body.removeChild(area);
    return copied;
  } catch {
    return false;
  }
}
function BlockActionsMenu({ blockMenu, closing = false, onDismiss }) {
  const editor = useBlockNoteEditor();
  const dict = useDictionary();
  const noteActions = useNoteActions();
  const surfaceStore = getEditorSurfaceStore(editor);
  const suggestionMenu = useExtension(SuggestionMenu);
  const apple = isApplePlatform();
  const menuRef = useRef(null);
  const scrollRef = useRef(null);
  const submenuRef = useRef(null);
  const hoverTipTimerRef = useRef(void 0);
  const triggerRefs = useRef({
    color: null,
    align: null,
    table: null
  });
  const [hoveredTipId, setHoveredTipId] = useState(null);
  const [focusedTipId, setFocusedTipId] = useState(null);
  const [openSubmenu, setOpenSubmenu] = useState(null);
  const [submenuOpenedByKeyboard, setSubmenuOpenedByKeyboard] = useState(false);
  const [hasScrollMore, setHasScrollMore] = useState(false);
  const [menuPos, setMenuPos] = useState({
    left: 16,
    top: 48,
    maxHeight: 360
  });
  const [submenuPos, setSubmenuPos] = useState({
    left: 260,
    top: 48,
    maxHeight: 320
  });
  const blockId = blockMenu.blockId;
  const anchorBlock = useMemo(() => {
    if (!blockId) return void 0;
    try {
      return editor.getBlock(blockId);
    } catch {
      return void 0;
    }
  }, [editor, blockId]);
  const targetBlocks = useMemo(() => {
    if (!anchorBlock) return [];
    const fromIds = blockMenu.targetIds.map((id) => {
      try {
        return editor.getBlock(id);
      } catch {
        return void 0;
      }
    }).filter((b) => Boolean(b));
    if (fromIds.length && fromIds.some((b) => b.id === anchorBlock.id)) return fromIds;
    const sel = editor.getSelection();
    return resolveTargetBlocks(anchorBlock, sel?.blocks);
  }, [anchorBlock, blockMenu.targetIds, editor]);
  const targetIds = useMemo(() => targetBlocks.map((b) => b.id), [targetBlocks]);
  const pmState = editor.prosemirrorState;
  const capabilities = useMemo(
    () => computeBlockMenuCapabilities(pmState.doc, targetIds),
    [pmState.doc, targetIds]
  );
  const canTurnInto = capabilities.canTurnInto && canTurnIntoBlocks(targetBlocks);
  const hasColorProp = useMemo(
    () => targetBlocks.some((b) => Boolean(b.props && ("textColor" in b.props || "backgroundColor" in b.props))),
    [targetBlocks]
  );
  const hasAlignProp = useMemo(() => anyBlockHasAlignment(targetBlocks), [targetBlocks]);
  const noteTextJustify = noteActions?.textJustify ?? "left";
  const alignmentState = useMemo(
    () => hasAlignProp ? resolveAlignmentState(targetBlocks, noteTextJustify, pmState.doc) : null,
    [hasAlignProp, noteTextJustify, pmState.doc, targetBlocks]
  );
  const aiEligible = Boolean(
    noteActions?.ai && noteActions?.editable && capabilities.exists
  );
  const opportunities = useMemo(
    () => aiEligible ? getCachedFormatOpportunities(pmState.doc) : [],
    [aiEligible, pmState.doc]
  );
  const opportunity = useMemo(
    () => opportunities.length ? findBlockOpportunity(opportunities, targetIds) : null,
    [opportunities, targetIds]
  );
  const aiState = getAiCommandState({ actions: noteActions, eligible: Boolean(opportunity) });
  const isTable = targetBlocks.length === 1 && targetBlocks[0]?.type === "table";
  const tableContext = useMemo(
    () => isTable && anchorBlock ? getTableMenuContext(pmState, anchorBlock.id) : null,
    [anchorBlock, isTable, pmState]
  );
  const syncScrollCue = useCallback(() => {
    const scrollEl = scrollRef.current;
    if (!scrollEl) {
      setHasScrollMore(false);
      return;
    }
    setHasScrollMore(scrollEl.scrollTop + scrollEl.clientHeight < scrollEl.scrollHeight - 2);
  }, []);
  const updatePositions = useCallback(() => {
    const safe = getEditorSafeBoundaryRect(editor, 8) ?? getViewportRect(8);
    const menuEl = menuRef.current;
    const scrollEl = scrollRef.current;
    const measuredW = menuEl?.offsetWidth || (blockMenu.source === "coarse" ? 248 : BLOCK_MENU_WIDTH);
    const frameExtra = menuEl && scrollEl ? Math.max(0, menuEl.offsetHeight - scrollEl.clientHeight) : 10;
    const innerH = scrollEl ? scrollEl.scrollHeight + frameExtra : 340;
    const naturalH = Math.min(416, innerH || 340);
    let anchorRect = null;
    let placement = blockMenu.source === "keyboard" ? "right-start" : "bottom-start";
    if (blockMenu.anchorEl?.isConnected) {
      const r = blockMenu.anchorEl.getBoundingClientRect();
      anchorRect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    } else if (blockId && editor.domElement) {
      const blockEl = editor.domElement.querySelector(
        `[data-node-type="blockOuter"][data-id="${CSS.escape(blockId)}"]`
      );
      if (blockEl) {
        const contentEl = ownBlockContent(blockEl) ?? blockEl;
        const cRect = contentEl.getBoundingClientRect();
        const firstLine = measureFirstLine(blockEl);
        const lineTop = firstLine?.top ?? cRect.top;
        const lineBottom = firstLine ? firstLine.top + firstLine.height : Math.min(cRect.bottom, lineTop + 26);
        anchorRect = { left: cRect.left, top: lineTop, right: cRect.right, bottom: lineBottom };
        if (safe.right - (cRect.right + 8) < measuredW && cRect.left - safe.left < measuredW) {
          placement = "bottom-start";
        }
      }
    }
    if (!anchorRect) {
      anchorRect = { left: safe.left + 8, top: safe.top + 8, right: safe.left + 32, bottom: safe.top + 32 };
      placement = "bottom-start";
    }
    const pos = clampMenuViewportPosition({
      anchorRect,
      menuWidth: measuredW,
      menuHeight: naturalH,
      safe,
      placement,
      gap: 6
    });
    setMenuPos({ left: pos.left, top: pos.top, maxHeight: pos.maxHeight });
    if (openSubmenu && !closing) {
      const triggerEl = triggerRefs.current[openSubmenu];
      const subEl = submenuRef.current;
      if (triggerEl?.isConnected) {
        const tr = triggerEl.getBoundingClientRect();
        const mr = menuEl?.getBoundingClientRect();
        if (mr && (tr.bottom < mr.top - 2 || tr.top > mr.bottom + 2)) {
          setOpenSubmenu(null);
          return;
        }
        const subW = subEl?.offsetWidth || (openSubmenu === "color" ? 248 : 220);
        const subH = subEl?.offsetHeight || 240;
        let subLeft = tr.right + 6;
        if (subLeft + subW > safe.right) {
          subLeft = Math.max(safe.left, tr.left - subW - 6);
        }
        subLeft = Math.max(safe.left, Math.min(subLeft, Math.max(safe.left, safe.right - subW)));
        const subTop = Math.max(safe.top, Math.min(tr.top - 4, Math.max(safe.top, safe.bottom - subH)));
        setSubmenuPos({
          left: subLeft,
          top: subTop,
          maxHeight: Math.max(120, Math.floor(safe.bottom - safe.top))
        });
      }
    }
    syncScrollCue();
  }, [blockId, blockMenu.anchorEl, blockMenu.source, closing, editor, openSubmenu, syncScrollCue]);
  const onGridLayout = useCallback(() => {
    if (submenuRef.current) updatePositions();
  }, [updatePositions]);
  useLayoutEffect(() => {
    updatePositions();
  }, [updatePositions, canTurnInto, opportunity, isTable, openSubmenu]);
  useEffect(() => {
    const win = editor.domElement?.ownerDocument?.defaultView ?? window;
    const onResizeOrScroll = () => updatePositions();
    win.addEventListener("resize", onResizeOrScroll);
    win.addEventListener("scroll", onResizeOrScroll, true);
    return () => {
      win.removeEventListener("resize", onResizeOrScroll);
      win.removeEventListener("scroll", onResizeOrScroll, true);
    };
  }, [editor, updatePositions]);
  useEffect(() => {
    if (closing) return;
    const frame = requestAnimationFrame(() => {
      if (blockMenu.source === "keyboard") {
        const firstFocusable = menuRef.current?.querySelector(
          ".one-block-turn-cell, .one-block-menu-item"
        );
        firstFocusable?.focus({ preventScroll: true });
      } else {
        menuRef.current?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [closing, blockId, blockMenu.source]);
  useEffect(() => {
    if (closing) setOpenSubmenu(null);
  }, [closing]);
  useEffect(() => {
    clearTimeout(hoverTipTimerRef.current);
    hoverTipTimerRef.current = void 0;
    setOpenSubmenu(null);
    setHoveredTipId(null);
    setFocusedTipId(null);
    return () => {
      clearTimeout(hoverTipTimerRef.current);
      hoverTipTimerRef.current = void 0;
    };
  }, [blockId]);
  useEffect(() => {
    if (closing) return;
    const doc = editor.domElement?.ownerDocument ?? document;
    const onPointerDown = (event) => {
      const target = event.target;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (submenuRef.current?.contains(target)) return;
      if (blockMenu.anchorEl?.contains(target)) return;
      const clickedInsideEditor = Boolean(editor.domElement?.contains(target));
      const clickedInteractive = target instanceof Element && Boolean(
        target.closest(
          "button, a[href], input, select, textarea, summary, [tabindex], [role='button'], [role='menuitem'], [role='tab'], [role='switch'], .one-toolbar, .one-voice"
        )
      );
      onDismiss({
        focusMode: clickedInsideEditor ? "keep-selection" : clickedInteractive ? "none" : "restore-if-lost"
      });
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    return () => doc.removeEventListener("pointerdown", onPointerDown, true);
  }, [blockMenu.anchorEl, closing, editor.domElement, onDismiss]);
  const closeFromEscape = useCallback(() => {
    onDismiss({
      focusMode: blockMenu.selectedBlockIdBeforeOpen ? "restore-block-selected" : blockMenu.bookmark ? "restore-bookmark" : "restore-target-block"
    });
  }, [blockMenu.bookmark, blockMenu.selectedBlockIdBeforeOpen, onDismiss]);
  const openSubmenuPanel = useCallback((kind, byKeyboard) => {
    setSubmenuOpenedByKeyboard(byKeyboard);
    setOpenSubmenu(kind);
  }, []);
  const closeSubmenuToTrigger = useCallback((kind) => {
    setOpenSubmenu(null);
    setSubmenuOpenedByKeyboard(false);
    requestAnimationFrame(() => {
      triggerRefs.current[kind]?.focus({ preventScroll: true });
    });
  }, []);
  useEffect(() => {
    if (!openSubmenu || !submenuOpenedByKeyboard || openSubmenu === "color") return;
    const frame = requestAnimationFrame(() => {
      const first = submenuRef.current?.querySelector("button");
      first?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [openSubmenu, submenuOpenedByKeyboard]);
  if (!anchorBlock) return null;
  const activeTipId = hoveredTipId ?? focusedTipId;
  const activeTipEntry = activeTipId ? TURN_INTO_BLOCK_TYPES.find((entry) => entry.id === activeTipId) : void 0;
  const activeTip = activeTipEntry ? formatTurnIntoTooltip(activeTipEntry, apple) : null;
  const focusGridCell = (index) => {
    const cells = Array.from(menuRef.current?.querySelectorAll(".one-block-turn-cell") ?? []);
    const target = cells[index];
    if (target) {
      target.focus();
      target.scrollIntoView({ block: "nearest" });
    }
  };
  const focusActionItem = (index) => {
    const items = Array.from(menuRef.current?.querySelectorAll(".one-block-menu-item") ?? []);
    const target = items[index];
    if (target) {
      target.focus();
      target.scrollIntoView({ block: "nearest" });
    }
  };
  const onMenuKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (openSubmenu) {
        closeSubmenuToTrigger(openSubmenu);
      } else {
        closeFromEscape();
      }
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      return;
    }
    const activeEl = event.target;
    const gridCells = Array.from(menuRef.current?.querySelectorAll(".one-block-turn-cell") ?? []);
    const actionItems = Array.from(menuRef.current?.querySelectorAll(".one-block-menu-item") ?? []);
    const gridIdx = activeEl instanceof HTMLButtonElement ? gridCells.indexOf(activeEl) : -1;
    const actionIdx = activeEl instanceof HTMLButtonElement ? actionItems.indexOf(activeEl) : -1;
    if (gridIdx >= 0) {
      if (event.key === "ArrowRight") {
        event.preventDefault();
        focusGridCell((gridIdx + 1) % gridCells.length);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        focusGridCell((gridIdx - 1 + gridCells.length) % gridCells.length);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        if (gridIdx + GRID_COLS < gridCells.length) focusGridCell(gridIdx + GRID_COLS);
        else focusActionItem(0);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        if (gridIdx - GRID_COLS >= 0) focusGridCell(gridIdx - GRID_COLS);
        else if (actionItems.length) focusActionItem(actionItems.length - 1);
      } else if (event.key === "Home") {
        event.preventDefault();
        focusGridCell(0);
      } else if (event.key === "End") {
        event.preventDefault();
        focusActionItem(Math.max(0, actionItems.length - 1));
      }
      return;
    }
    if (actionIdx >= 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (actionIdx + 1 < actionItems.length) focusActionItem(actionIdx + 1);
        else if (gridCells.length) focusGridCell(0);
        else focusActionItem(0);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        if (actionIdx > 0) focusActionItem(actionIdx - 1);
        else if (gridCells.length) focusGridCell(Math.min(gridCells.length - 1, GRID_COLS));
        else focusActionItem(actionItems.length - 1);
      } else if (event.key === "Home") {
        event.preventDefault();
        if (gridCells.length) focusGridCell(0);
        else focusActionItem(0);
      } else if (event.key === "End") {
        event.preventDefault();
        focusActionItem(actionItems.length - 1);
      } else if (event.key === "ArrowRight" || event.key === "Enter" || event.key === " ") {
        const sub = activeEl?.getAttribute("data-submenu");
        if (sub) {
          event.preventDefault();
          openSubmenuPanel(sub, true);
        }
      }
    }
    if (gridIdx < 0 && actionIdx < 0) {
      if (event.key === "ArrowDown" || event.key === "Home") {
        event.preventDefault();
        if (gridCells.length) focusGridCell(0);
        else if (actionItems.length) focusActionItem(0);
      } else if (event.key === "ArrowUp" || event.key === "End") {
        event.preventDefault();
        if (actionItems.length) focusActionItem(actionItems.length - 1);
        else if (gridCells.length) focusGridCell(gridCells.length - 1);
      }
      return;
    }
  };
  const onSubmenuKeyDown = (kind, event) => {
    if (event.key === "Escape" || event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      closeSubmenuToTrigger(kind);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      return;
    }
    if (kind === "color") return;
    const items = Array.from(submenuRef.current?.querySelectorAll("button") ?? []);
    const idx = event.target instanceof HTMLButtonElement ? items.indexOf(event.target) : -1;
    if (idx < 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(idx + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  };
  const isActionCurrent = () => !closing && editor.isEditable && surfaceStore.getState().blockMenu.ownerToken === blockMenu.ownerToken;
  const scheduleHoverTip = (id) => {
    clearTimeout(hoverTipTimerRef.current);
    hoverTipTimerRef.current = setTimeout(() => {
      setHoveredTipId(id);
    }, GRID_HOVER_TIP_DELAY_MS);
  };
  const clearHoverTip = () => {
    clearTimeout(hoverTipTimerRef.current);
    hoverTipTimerRef.current = void 0;
    setHoveredTipId(null);
  };
  const handleTurnInto = (entry) => {
    if (!isActionCurrent() || !canTurnInto) return;
    executeTurnIntoBlocks(editor, targetIds, turnIntoUpdateFor(entry));
    onDismiss({ focusMode: "restore-target-block" });
  };
  const handleInsertBelow = () => {
    if (!isActionCurrent()) return;
    onDismiss({ focusMode: "none" });
    const inserted = editor.insertBlocks([{ type: "paragraph" }], anchorBlock, "after")[0];
    if (inserted) {
      editor.focus();
      editor.setTextCursorPosition(inserted, "start");
      try {
        suggestionMenu?.openSuggestionMenu("/");
      } catch {
      }
    }
  };
  const applyAlignment = (choice) => {
    if (!isActionCurrent()) return;
    const tr = createBlockAlignmentTransaction(editor.prosemirrorState, targetIds, choice, noteTextJustify);
    dispatchEditableTransaction(editor, tr);
    onDismiss({ focusMode: blockMenu.bookmark ? "restore-bookmark" : "restore-target-block" });
  };
  const handleNest = (direction) => {
    if (!isActionCurrent()) return;
    if (direction === "in" ? !capabilities.canNest : !capabilities.canUnnest) return;
    if (targetBlocks.length === 1 && editor.getTextCursorPosition().block.id !== anchorBlock.id) {
      editor.setTextCursorPosition(anchorBlock, "end");
    }
    if (direction === "in") editor.nestBlock();
    else editor.unnestBlock();
    onDismiss({ focusMode: "restore-target-block" });
  };
  const handleDuplicate = () => {
    if (!isActionCurrent()) return;
    const result = createDuplicateBlocksTransaction(editor.prosemirrorState, targetIds);
    if (result && dispatchEditableTransaction(editor, result.transaction)) {
      editor.prosemirrorView.dispatch(closeHistory(editor.prosemirrorState.tr));
    }
    onDismiss({ focusMode: "keep-selection" });
  };
  const handleMove = (direction) => {
    if (!isActionCurrent()) return;
    if (direction === "up" ? !capabilities.canMoveUp : !capabilities.canMoveDown) return;
    if (targetBlocks.length === 1 && editor.getTextCursorPosition().block.id !== anchorBlock.id) {
      editor.setTextCursorPosition(anchorBlock, "end");
    }
    if (direction === "up") editor.moveBlocksUp();
    else editor.moveBlocksDown();
    onDismiss({ focusMode: "restore-target-block" });
  };
  const handleCopyMarkdown = async () => {
    if (closing || surfaceStore.getState().blockMenu.ownerToken !== blockMenu.ownerToken) return;
    const currentBlocks = targetIds.map((id) => {
      try {
        return editor.getBlock(id);
      } catch {
        return void 0;
      }
    }).filter((b) => Boolean(b));
    const markdown = currentBlocks.length ? editor.blocksToMarkdownLossy(currentBlocks) : "";
    await copyTextToClipboard(markdown);
    onDismiss({ focusMode: blockMenu.bookmark ? "restore-bookmark" : "restore-target-block" });
  };
  const handleDelete = () => {
    if (!isActionCurrent()) return;
    const result = createDeleteBlocksTransaction(editor.prosemirrorState, targetIds);
    dispatchEditableTransaction(editor, result?.transaction);
    onDismiss({ focusMode: "keep-selection" });
  };
  const handleTableAction = (action) => {
    if (!isActionCurrent() || !tableContext) return;
    executeTableMenuAction(editor, action, {
      tableBlockId: tableContext.tableBlockId,
      expectedCellPos: tableContext.activeCellPos
    });
    onDismiss({ focusMode: "keep-selection" });
  };
  const blockHasLeftOverride = Boolean(findBlockInDoc(pmState.doc, targetIds[0] ?? "")?.node.firstChild?.attrs?.textAlignOverride);
  const toggleLiveTableHeader = (field) => {
    if (!isActionCurrent() || !anchorBlock) return;
    const liveBlock = (() => {
      try {
        return editor.getBlock(anchorBlock.id);
      } catch {
        return void 0;
      }
    })();
    if (!liveBlock || liveBlock.type !== "table") return;
    const liveContent = liveBlock.content && !Array.isArray(liveBlock.content) && liveBlock.content.type === "tableContent" ? liveBlock.content : void 0;
    if (!liveContent) return;
    const currentlySet = Boolean(liveContent[field]);
    editor.updateBlock(liveBlock, {
      content: { ...liveContent, [field]: currentlySet ? void 0 : 1 }
    });
    onDismiss({ focusMode: "restore-target-block" });
  };
  const renderTableMenuSection = () => {
    if (!isTable) return null;
    const tableContent = anchorBlock.content && !Array.isArray(anchorBlock.content) && anchorBlock.content.type === "tableContent" ? anchorBlock.content : void 0;
    if (!tableContent) return null;
    const isHeaderRow = Boolean(tableContent.headerRows);
    const isHeaderCol = Boolean(tableContent.headerCols);
    return /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx("div", { className: "one-menu-divider", role: "separator" }),
      tableContext && /* @__PURE__ */ jsxs(
        "button",
        {
          ref: (el) => {
            triggerRefs.current.table = el;
          },
          type: "button",
          role: "menuitem",
          "aria-haspopup": "true",
          "aria-expanded": !closing && openSubmenu === "table",
          "data-submenu": "table",
          className: "bn-menu-item one-block-menu-item",
          "data-menu-active": !closing && openSubmenu === "table" ? "" : void 0,
          onMouseDown: (event) => event.preventDefault(),
          onMouseEnter: () => {
            clearHoverTip();
            setOpenSubmenu("table");
          },
          onClick: (event) => openSubmenuPanel("table", event.detail === 0),
          children: [
            /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(Table2Icon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
            /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
              /* @__PURE__ */ jsx("span", { children: "Table rows & columns" }),
              /* @__PURE__ */ jsx(ChevronRight, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, className: "one-block-menu-chevron" })
            ] })
          ]
        }
      ),
      /* @__PURE__ */ jsxs(
        "button",
        {
          type: "button",
          role: "menuitemcheckbox",
          "aria-checked": isHeaderRow,
          className: "bn-menu-item one-block-menu-item",
          onMouseDown: (event) => event.preventDefault(),
          onMouseEnter: () => {
            clearHoverTip();
            setOpenSubmenu(null);
          },
          onClick: () => toggleLiveTableHeader("headerRows"),
          children: [
            /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: isHeaderRow ? ALIGN_CHECK : "" }),
            /* @__PURE__ */ jsx("span", { className: "one-block-menu-row", children: /* @__PURE__ */ jsx("span", { children: dict.drag_handle.header_row_menuitem }) })
          ]
        }
      ),
      /* @__PURE__ */ jsxs(
        "button",
        {
          type: "button",
          role: "menuitemcheckbox",
          "aria-checked": isHeaderCol,
          className: "bn-menu-item one-block-menu-item",
          onMouseDown: (event) => event.preventDefault(),
          onMouseEnter: () => {
            clearHoverTip();
            setOpenSubmenu(null);
          },
          onClick: () => toggleLiveTableHeader("headerCols"),
          children: [
            /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: isHeaderCol ? ALIGN_CHECK : "" }),
            /* @__PURE__ */ jsx("span", { className: "one-block-menu-row", children: /* @__PURE__ */ jsx("span", { children: dict.drag_handle.header_column_menuitem }) })
          ]
        }
      )
    ] });
  };
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx(
      "div",
      {
        ref: menuRef,
        role: "menu",
        tabIndex: -1,
        "aria-label": "Block actions",
        "data-state": closing ? "closed" : "open",
        "data-scroll-more": hasScrollMore ? "true" : void 0,
        className: "one-menu-surface bn-menu-dropdown bn-drag-handle-menu one-block-menu",
        style: {
          position: "fixed",
          left: menuPos.left,
          top: menuPos.top,
          ["--one-block-menu-avail"]: `${menuPos.maxHeight}px`
        },
        inert: closing ? true : void 0,
        onKeyDown: onMenuKeyDown,
        children: /* @__PURE__ */ jsxs("div", { ref: scrollRef, className: "one-block-menu-scroll", onScroll: syncScrollCue, children: [
          canTurnInto && /* @__PURE__ */ jsxs(Fragment, { children: [
            /* @__PURE__ */ jsxs("div", { className: "one-block-menu-label-row", children: [
              /* @__PURE__ */ jsx("span", { className: "one-block-menu-label", children: "Turn into" }),
              activeTip && /* @__PURE__ */ jsxs("span", { id: "one-block-grid-tooltip", role: "status", className: "one-block-grid-inline-hint", children: [
                /* @__PURE__ */ jsx("span", { children: activeTip.title }),
                activeTip.hint && /* @__PURE__ */ jsx("kbd", { className: "one-block-menu-kbd", children: activeTip.hint })
              ] })
            ] }),
            /* @__PURE__ */ jsx(
              "div",
              {
                className: "one-block-turn-grid",
                role: "group",
                "aria-label": "Turn into",
                onMouseLeave: clearHoverTip,
                children: TURN_INTO_BLOCK_TYPES.map((entry) => {
                  const Icon = BLOCK_TYPE_ICONS[entry.id];
                  const pressed = targetBlocks.length === 1 && isTurnIntoMatch(entry, targetBlocks[0]);
                  const tip = formatTurnIntoTooltip(entry, apple);
                  const isTipVisible = activeTip?.title === entry.title;
                  return /* @__PURE__ */ jsx(
                    "button",
                    {
                      type: "button",
                      role: "menuitemradio",
                      className: "one-block-turn-cell",
                      "aria-label": tip.label,
                      "aria-checked": pressed,
                      "aria-pressed": pressed,
                      "aria-describedby": isTipVisible ? "one-block-grid-tooltip" : void 0,
                      onMouseDown: (event) => event.preventDefault(),
                      onMouseEnter: () => {
                        setOpenSubmenu(null);
                        scheduleHoverTip(entry.id);
                      },
                      onFocus: (event) => {
                        if (event.currentTarget.matches?.(":focus-visible")) {
                          setFocusedTipId(entry.id);
                        }
                      },
                      onBlur: () => setFocusedTipId((current) => current === entry.id ? null : current),
                      onClick: () => handleTurnInto(entry),
                      children: /* @__PURE__ */ jsx(Icon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE })
                    },
                    entry.id
                  );
                })
              }
            ),
            /* @__PURE__ */ jsx("div", { className: "one-menu-divider", role: "separator" })
          ] }),
          hasColorProp && /* @__PURE__ */ jsxs(
            "button",
            {
              ref: (el) => {
                triggerRefs.current.color = el;
              },
              type: "button",
              role: "menuitem",
              "aria-haspopup": "true",
              "aria-expanded": !closing && openSubmenu === "color",
              "data-submenu": "color",
              onPointerEnter: ColorSwatchGrid.preload,
              onFocus: ColorSwatchGrid.preload,
              className: "bn-menu-item one-block-menu-item",
              "data-menu-active": !closing && openSubmenu === "color" ? "" : void 0,
              onMouseDown: (event) => event.preventDefault(),
              onMouseEnter: () => {
                clearHoverTip();
                setOpenSubmenu("color");
              },
              onClick: (event) => openSubmenuPanel("color", event.detail === 0),
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(PaletteIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
                  /* @__PURE__ */ jsx("span", { children: "Color" }),
                  /* @__PURE__ */ jsx(ChevronRight, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, className: "one-block-menu-chevron" })
                ] })
              ]
            }
          ),
          alignmentState && /* @__PURE__ */ jsxs(
            "button",
            {
              ref: (el) => {
                triggerRefs.current.align = el;
              },
              type: "button",
              role: "menuitem",
              "aria-haspopup": "true",
              "aria-expanded": !closing && openSubmenu === "align",
              "data-submenu": "align",
              className: "bn-menu-item one-block-menu-item",
              "data-menu-active": !closing && openSubmenu === "align" ? "" : void 0,
              onMouseDown: (event) => event.preventDefault(),
              onMouseEnter: () => {
                clearHoverTip();
                setOpenSubmenu("align");
              },
              onClick: (event) => openSubmenuPanel("align", event.detail === 0),
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(AlignLeftIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
                  /* @__PURE__ */ jsx("span", { children: "Align" }),
                  /* @__PURE__ */ jsx(ChevronRight, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, className: "one-block-menu-chevron" })
                ] })
              ]
            }
          ),
          aiState.visible && opportunity && noteActions?.formatBlock && /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitem",
              className: "bn-menu-item one-block-menu-item one-block-menu-ai",
              onPointerEnter: noteActions.preloadFormat,
              onFocus: noteActions.preloadFormat,
              "aria-disabled": !aiState.enabled,
              "aria-busy": aiState.busy || void 0,
              onPointerDown: (event) => {
                event.preventDefault();
                if (aiState.enabled) noteActions.pointerDownBlock(opportunity, event);
              },
              onMouseDown: (event) => event.preventDefault(),
              onMouseEnter: () => {
                clearHoverTip();
                setOpenSubmenu(null);
              },
              onClick: (event) => {
                if (!isActionCurrent() || !aiState.enabled) return;
                const triggerEl = event.currentTarget;
                onDismiss({ focusMode: "restore-target-block" });
                void noteActions.formatBlock(opportunity, triggerEl);
              },
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon one-block-menu-ai-icon", children: aiState.busy ? /* @__PURE__ */ jsx(LoaderCircle, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, className: "one-spin" }) : /* @__PURE__ */ jsx(SparklesIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-row", children: /* @__PURE__ */ jsx("span", { children: aiState.busy ? "Formatting\u2026" : opportunity.label }) })
              ]
            }
          ),
          renderTableMenuSection(),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitem",
              className: "bn-menu-item one-block-menu-item",
              onMouseDown: (event) => event.preventDefault(),
              onMouseEnter: () => {
                clearHoverTip();
                setOpenSubmenu(null);
              },
              onClick: handleInsertBelow,
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(Plus, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-row", children: /* @__PURE__ */ jsx("span", { children: "Insert block below" }) })
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitem",
              className: "bn-menu-item one-block-menu-item",
              "aria-disabled": !capabilities.canNest,
              "aria-keyshortcuts": ariaKeyshortcuts("Tab", apple),
              onMouseDown: (event) => event.preventDefault(),
              onMouseEnter: () => setOpenSubmenu(null),
              onClick: () => handleNest("in"),
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(IndentIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
                  /* @__PURE__ */ jsx("span", { children: "Indent" }),
                  /* @__PURE__ */ jsx("kbd", { className: "one-block-menu-kbd", children: formatShortcut("Tab", apple) })
                ] })
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitem",
              className: "bn-menu-item one-block-menu-item",
              "aria-disabled": !capabilities.canUnnest,
              "aria-keyshortcuts": ariaKeyshortcuts("Shift-Tab", apple),
              onMouseDown: (event) => event.preventDefault(),
              onMouseEnter: () => setOpenSubmenu(null),
              onClick: () => handleNest("out"),
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(OutdentIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
                  /* @__PURE__ */ jsx("span", { children: "Outdent" }),
                  /* @__PURE__ */ jsx("kbd", { className: "one-block-menu-kbd", children: formatShortcut("Shift-Tab", apple) })
                ] })
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitem",
              className: "bn-menu-item one-block-menu-item",
              "aria-keyshortcuts": ariaKeyshortcuts(NOTE_SHORTCUTS.duplicate, apple),
              onMouseDown: (event) => event.preventDefault(),
              onMouseEnter: () => setOpenSubmenu(null),
              onClick: handleDuplicate,
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(CopyIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
                  /* @__PURE__ */ jsx("span", { children: "Duplicate" }),
                  /* @__PURE__ */ jsx("kbd", { className: "one-block-menu-kbd", children: formatShortcut(NOTE_SHORTCUTS.duplicate, apple) })
                ] })
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitem",
              className: "bn-menu-item one-block-menu-item",
              "aria-disabled": !capabilities.canMoveUp,
              "aria-keyshortcuts": ariaKeyshortcuts(NOTE_SHORTCUTS.moveUp, apple),
              onMouseDown: (event) => event.preventDefault(),
              onMouseEnter: () => setOpenSubmenu(null),
              onClick: () => handleMove("up"),
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(ArrowUp, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
                  /* @__PURE__ */ jsx("span", { children: "Move up" }),
                  /* @__PURE__ */ jsx("kbd", { className: "one-block-menu-kbd", children: formatShortcut(NOTE_SHORTCUTS.moveUp, apple) })
                ] })
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitem",
              className: "bn-menu-item one-block-menu-item",
              "aria-disabled": !capabilities.canMoveDown,
              "aria-keyshortcuts": ariaKeyshortcuts(NOTE_SHORTCUTS.moveDown, apple),
              onMouseDown: (event) => event.preventDefault(),
              onMouseEnter: () => setOpenSubmenu(null),
              onClick: () => handleMove("down"),
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(ArrowDownIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
                  /* @__PURE__ */ jsx("span", { children: "Move down" }),
                  /* @__PURE__ */ jsx("kbd", { className: "one-block-menu-kbd", children: formatShortcut(NOTE_SHORTCUTS.moveDown, apple) })
                ] })
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitem",
              className: "bn-menu-item one-block-menu-item",
              onMouseDown: (event) => event.preventDefault(),
              onMouseEnter: () => setOpenSubmenu(null),
              onClick: () => {
                void handleCopyMarkdown();
              },
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(FileTextIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-row", children: /* @__PURE__ */ jsx("span", { children: "Copy as Markdown" }) })
              ]
            }
          ),
          /* @__PURE__ */ jsx("div", { className: "one-menu-divider", role: "separator" }),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitem",
              className: "bn-menu-item one-block-menu-item one-block-menu-delete",
              "aria-keyshortcuts": ariaKeyshortcuts("Delete", apple),
              onMouseDown: (event) => event.preventDefault(),
              onMouseEnter: () => setOpenSubmenu(null),
              onClick: handleDelete,
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(Trash2, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
                  /* @__PURE__ */ jsx("span", { children: formatDeleteLabel(targetIds.length) }),
                  /* @__PURE__ */ jsx("kbd", { className: "one-block-menu-kbd", children: formatShortcut("Delete", apple) })
                ] })
              ]
            }
          )
        ] })
      }
    ),
    !closing && openSubmenu === "color" && hasColorProp && /* @__PURE__ */ jsx(
      "div",
      {
        ref: submenuRef,
        role: "dialog",
        "aria-label": "Color",
        "data-state": "open",
        className: "one-menu-surface bn-menu-dropdown one-block-submenu one-color-popover",
        style: {
          position: "fixed",
          left: submenuPos.left,
          top: submenuPos.top,
          maxBlockSize: submenuPos.maxHeight
        },
        onKeyDown: (event) => onSubmenuKeyDown("color", event),
        children: /* @__PURE__ */ jsx(
          ColorSwatchGrid,
          {
            scope: { kind: "block", blockIds: targetIds },
            onLayout: onGridLayout,
            autoFocus: submenuOpenedByKeyboard,
            onDone: (opts) => {
              if (opts?.restoreTrigger) closeSubmenuToTrigger("color");
              else onDismiss({ focusMode: "restore-target-block" });
            }
          }
        )
      }
    ),
    !closing && openSubmenu === "align" && alignmentState && /* @__PURE__ */ jsxs(
      "div",
      {
        ref: submenuRef,
        role: "menu",
        "aria-label": "Align",
        "data-state": "open",
        className: "one-menu-surface bn-menu-dropdown one-block-submenu",
        style: {
          position: "fixed",
          left: submenuPos.left,
          top: submenuPos.top,
          maxBlockSize: submenuPos.maxHeight
        },
        onKeyDown: (event) => onSubmenuKeyDown("align", event),
        children: [
          noteTextJustify !== "left" && /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitemradio",
              "aria-checked": alignmentState.justify && !blockHasLeftOverride,
              className: "bn-menu-item one-block-menu-item",
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => applyAlignment("justify"),
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(AlignJustifyIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
                  /* @__PURE__ */ jsx("span", { children: "Justify (note default)" }),
                  alignmentState.justify && !blockHasLeftOverride && /* @__PURE__ */ jsx("kbd", { className: "one-block-menu-kbd", children: ALIGN_CHECK })
                ] })
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitemradio",
              "aria-checked": alignmentState.left,
              className: "bn-menu-item one-block-menu-item",
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => applyAlignment("left"),
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(AlignLeftIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
                  /* @__PURE__ */ jsx("span", { children: "Left" }),
                  alignmentState.left && /* @__PURE__ */ jsx("kbd", { className: "one-block-menu-kbd", children: ALIGN_CHECK })
                ] })
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitemradio",
              "aria-checked": alignmentState.center,
              className: "bn-menu-item one-block-menu-item",
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => applyAlignment("center"),
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(AlignCenterIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
                  /* @__PURE__ */ jsx("span", { children: "Center" }),
                  alignmentState.center && /* @__PURE__ */ jsx("kbd", { className: "one-block-menu-kbd", children: ALIGN_CHECK })
                ] })
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              role: "menuitemradio",
              "aria-checked": alignmentState.right,
              className: "bn-menu-item one-block-menu-item",
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => applyAlignment("right"),
              children: [
                /* @__PURE__ */ jsx("span", { className: "one-block-menu-icon", children: /* @__PURE__ */ jsx(AlignRightIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE }) }),
                /* @__PURE__ */ jsxs("span", { className: "one-block-menu-row", children: [
                  /* @__PURE__ */ jsx("span", { children: "Right" }),
                  alignmentState.right && /* @__PURE__ */ jsx("kbd", { className: "one-block-menu-kbd", children: ALIGN_CHECK })
                ] })
              ]
            }
          )
        ]
      }
    ),
    !closing && openSubmenu === "table" && tableContext && /* @__PURE__ */ jsxs(
      "div",
      {
        ref: submenuRef,
        role: "menu",
        "aria-label": `Table rows and columns (${tableContext.targetLabel})`,
        "data-state": "open",
        className: "one-menu-surface bn-menu-dropdown one-block-submenu",
        style: {
          position: "fixed",
          left: submenuPos.left,
          top: submenuPos.top,
          maxBlockSize: submenuPos.maxHeight
        },
        onKeyDown: (event) => onSubmenuKeyDown("table", event),
        children: [
          /* @__PURE__ */ jsxs("div", { className: "one-block-menu-subcaption", children: [
            tableContext.targetLabel,
            !tableContext.hasActiveCell && " \xB7 Select cell to edit/delete"
          ] }),
          [
            [
              "add-row-above",
              tableContext.hasActiveCell ? dict.table_handle.add_above_menuitem : "Add row at top",
              tableContext.canAddRowAbove
            ],
            [
              "add-row-below",
              tableContext.hasActiveCell ? dict.table_handle.add_below_menuitem : "Add row at bottom",
              tableContext.canAddRowBelow
            ],
            [
              "add-col-left",
              tableContext.hasActiveCell ? dict.table_handle.add_left_menuitem : "Add column at start",
              tableContext.canAddColLeft
            ],
            [
              "add-col-right",
              tableContext.hasActiveCell ? dict.table_handle.add_right_menuitem : "Add column at end",
              tableContext.canAddColRight
            ],
            ["split-cell", "Split cell", tableContext.canSplitCell],
            ["merge-cells", "Merge cells", tableContext.canMergeCells],
            [
              "delete-row",
              tableContext.hasActiveCell && tableContext.rowIndex !== null ? (tableContext.selectedRowCount ?? 1) > 1 ? `Delete ${tableContext.selectedRowCount} rows` : `Delete row ${tableContext.rowIndex + 1}` : dict.table_handle.delete_row_menuitem,
              tableContext.canDeleteRow
            ],
            [
              "delete-col",
              tableContext.hasActiveCell && tableContext.colIndex !== null ? (tableContext.selectedColCount ?? 1) > 1 ? `Delete ${tableContext.selectedColCount} columns` : `Delete column ${columnLetters(tableContext.colIndex)}` : dict.table_handle.delete_column_menuitem,
              tableContext.canDeleteCol
            ]
          ].map(([action, text, enabled]) => /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              role: "menuitem",
              "aria-disabled": !enabled,
              title: !enabled && !tableContext.hasActiveCell ? "Select a cell in this table" : void 0,
              className: `bn-menu-item one-block-menu-item${action.startsWith("delete-") ? " one-block-menu-delete" : ""}`,
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => {
                if (enabled) handleTableAction(action);
              },
              children: /* @__PURE__ */ jsx("span", { className: "one-block-menu-row", children: /* @__PURE__ */ jsx("span", { children: text }) })
            },
            action
          ))
        ]
      }
    )
  ] });
}
function BlockMenuPopover() {
  const editor = useBlockNoteEditor();
  const surfaceStore = getEditorSurfaceStore(editor);
  const surfaceState = useEditorSurfaceState(editor);
  const isEditable = useEditorState({ editor, selector: ({ editor: ed }) => ed.isEditable });
  const reducedMotion = usePrefersReducedMotion();
  const keyboardExt = useMemo(() => {
    try {
      return editor.getExtension(createNoteKeyboardExtension);
    } catch {
      return void 0;
    }
  }, [editor]);
  const [renderedState, setRenderedState] = useState(null);
  const renderedStateRef = useRef(null);
  const [closing, setClosing] = useState(false);
  const closeTimerRef = useRef(void 0);
  useLayoutEffect(() => {
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = void 0;
    if (!isEditable) {
      surfaceStore.closeBlockMenu();
      keyboardExt?.closeBlockMenu();
      renderedStateRef.current = null;
      setClosing(false);
      setRenderedState(null);
      return;
    }
    if (surfaceState.blockMenu.open) {
      renderedStateRef.current = surfaceState.blockMenu;
      setRenderedState(surfaceState.blockMenu);
      setClosing(false);
      return;
    }
    if (!renderedStateRef.current) {
      setClosing(false);
      return;
    }
    if (reducedMotion || surfaceState.activeOwner.kind !== null) {
      renderedStateRef.current = null;
      setClosing(false);
      setRenderedState(null);
      return;
    }
    setClosing(true);
    closeTimerRef.current = setTimeout(() => {
      renderedStateRef.current = null;
      setClosing(false);
      setRenderedState(null);
    }, MOTION.exit + 24);
  }, [isEditable, keyboardExt, reducedMotion, surfaceState.activeOwner.kind, surfaceState.blockMenu, surfaceStore]);
  useEffect(() => () => clearTimeout(closeTimerRef.current), []);
  const onDismiss = useCallback((options) => {
    const active = renderedState ?? surfaceState.blockMenu;
    const focusMode = options?.focusMode ?? "restore-bookmark";
    surfaceStore.closeBlockMenu();
    keyboardExt?.closeBlockMenu();
    if (focusMode === "restore-block-selected" && active.selectedBlockIdBeforeOpen) {
      try {
        const view = editor.prosemirrorView;
        const found = findBlockInDoc(view.state.doc, active.selectedBlockIdBeforeOpen);
        if (found) {
          editor.focus();
          view.dispatch(
            view.state.tr.setMeta(noteKeyboardPluginKey, { selectedBlockId: active.selectedBlockIdBeforeOpen })
          );
          return;
        }
      } catch {
      }
    }
    if (focusMode === "restore-target-block") {
      try {
        const view = editor.prosemirrorView;
        const targetBlockId = active.blockId;
        if (targetBlockId && findBlockInDoc(view.state.doc, targetBlockId)) {
          editor.focus();
          editor.setTextCursorPosition(targetBlockId, "end");
          return;
        }
      } catch {
      }
    }
    if (focusMode === "restore-bookmark") {
      try {
        const view = editor.prosemirrorView;
        const resolved = resolveSafeSelectionBookmark(view.state.doc, active.bookmark);
        if (resolved) {
          editor.focus();
          view.dispatch(view.state.tr.setSelection(resolved));
          return;
        }
        if (active.blockId && findBlockInDoc(view.state.doc, active.blockId)) {
          editor.focus();
          editor.setTextCursorPosition(active.blockId, "end");
          return;
        }
      } catch {
      }
      editor.focus();
    } else if (focusMode === "keep-selection") {
      try {
        editor.focus();
      } catch {
      }
    } else if (focusMode === "restore-if-lost") {
      requestAnimationFrame(() => {
        try {
          const doc = editor.domElement?.ownerDocument ?? document;
          const activeEl = doc.activeElement;
          if (!activeEl || activeEl === doc.body || activeEl === doc.documentElement) {
            editor.focus();
          }
        } catch {
        }
      });
    }
  }, [editor, keyboardExt, renderedState, surfaceState.blockMenu, surfaceStore]);
  const portalTarget = editor.portalElement ?? (typeof document !== "undefined" ? document.body : null);
  return renderedState && portalTarget && createPortal(
    /* @__PURE__ */ jsx(BlockActionsMenu, { blockMenu: renderedState, closing, onDismiss }),
    portalTarget
  );
}
export {
  BlockActionsMenu,
  BlockMenuPopover,
  NoteBlockMenuHost
};
