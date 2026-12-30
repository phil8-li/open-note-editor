"use client";

// src/selection-toolbar.tsx
import { editorHasBlockWithType } from "@blocknote/core";
import { FormattingToolbarExtension } from "@blocknote/core/extensions";
import {
  FileCaptionButton,
  FileDeleteButton,
  FileDownloadButton,
  FilePreviewButton,
  FileRenameButton,
  FileReplaceButton,
  FormattingToolbarController,
  TableCellMergeButton,
  useBlockNoteEditor,
  useComponentsContext,
  useEditorDOMElement,
  useEditorState
} from "@blocknote/react";
import { ChevronDown, Code2, Link2, LoaderCircle, MessageCircle, SparklesIcon } from "@phil8-li/open-icon-library/react";
import { canComment, clearSelectionFormatting, COMPACT_TOOLBAR_QUERY, isCommentShortcut, selectedTextBlocks, selectionColorKinds } from "./selection-commands.js";
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  canTurnIntoBlocks,
  createBlockAlignmentTransaction,
  dispatchEditableTransaction,
  isTurnIntoMatch,
  resolveAlignmentState,
  TURN_INTO_BLOCK_TYPES,
  turnIntoUpdateFor
} from "./block-actions.js";
import { executeTurnIntoBlocks } from "./turn-into.js";
import { ColorSwatchGrid } from "./lazy-menu.js";
import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  BaselineIcon,
  BLOCK_TYPE_ICONS,
  BoldIcon,
  ClearIcon,
  ItalicIcon,
  ListIcon,
  StrikethroughIcon,
  TextIcon,
  UnderlineIcon
} from "./editor-icons.js";
import { getEditorSurfaceStore, useEditorSurfaceState } from "./editor-surface-state.js";
import {
  AI_LABELS,
  ariaKeyshortcuts,
  blockTypeOf,
  formatShortcut,
  getAiCommandState,
  isComposingKey,
  NOTE_ICON_COMPACT,
  NOTE_ICON_MICRO,
  NOTE_ICON_SIZE,
  NOTE_ICON_STROKE,
  NOTE_SHORTCUTS
} from "./editor-ui.js";
import { getSelectionBoundary, useFloatingTransition } from "./floating-position.js";
import { detectExecutableSelectionFormat } from "./format-detector.js";
import { canLinkSelection, selectedLinkUrl } from "./link-controller.js";
import { getToolbarButtons, handleToolbarRovingKeyDown, MenuTooltip, noteToolbarMiddleware, NoteLinkToolbarController, requestSelectionLinkPopover } from "./link-toolbar.js";
import { useNoteActions } from "./note-actions.js";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
var TEXT_STYLES = [
  { style: "bold", label: "Bold", shortcut: "Mod-b", Icon: BoldIcon },
  { style: "italic", label: "Italic", shortcut: "Mod-i", Icon: ItalicIcon },
  { style: "underline", label: "Underline", shortcut: "Mod-u", Icon: UnderlineIcon },
  { style: "strike", label: "Strikethrough", shortcut: "Mod-Shift-s", Icon: StrikethroughIcon },
  { style: "code", label: "Code", shortcut: "Mod-e", Icon: Code2 }
];
var ToolbarContext = createContext({});
var LIST_ENTRIES = TURN_INTO_BLOCK_TYPES.filter((entry) => entry.id.endsWith("ListItem"));
var ALIGNMENTS = [
  { choice: "left", label: "Left", Icon: AlignLeftIcon },
  { choice: "center", label: "Center", Icon: AlignCenterIcon },
  { choice: "right", label: "Right", Icon: AlignRightIcon },
  { choice: "justify", label: "Justify (note default)", Icon: AlignJustifyIcon }
];
function useToolbarLayout(boundary, reposition) {
  const dom = useEditorDOMElement();
  const compact = useMemo(() => matchMedia(COMPACT_TOOLBAR_QUERY), []);
  const measure = useCallback(() => Math.floor(getSelectionBoundary(dom, 8, boundary).width), [dom, boundary]);
  const [width, setWidth] = useState(measure);
  const [touch, setTouch] = useState(compact.matches);
  useLayoutEffect(() => {
    const update = () => {
      setWidth(measure());
      setTouch(compact.matches);
    };
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        update();
        reposition?.();
      });
    });
    for (let el = boundary ?? dom ?? null; el; el = el.parentElement) observer.observe(el, { box: "border-box" });
    compact.addEventListener("change", update);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    update();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      compact.removeEventListener("change", update);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, [boundary, compact, dom, measure, reposition]);
  const layout = touch ? "touch" : width < 560 ? "small" : width < 720 ? "narrow" : "wide";
  return { layout, width };
}
function useToolbarPopup(onSubOpenChange) {
  const editor = useBlockNoteEditor();
  const [open, setOpen] = useState(false);
  const [menuKey, setMenuKey] = useState(0);
  const triggerRef = useRef(null);
  const handleOpenChange = useCallback((next) => {
    setOpen(next);
    onSubOpenChange(next);
  }, [onSubOpenChange]);
  useLayoutEffect(() => {
    const doc = triggerRef.current?.ownerDocument;
    if (!open || !doc) return;
    const onEscape = (event) => {
      if (event.key !== "Escape") return;
      if (isComposingKey(event, editor.prosemirrorView)) {
        event.stopImmediatePropagation();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      handleOpenChange(false);
      setMenuKey((k) => k + 1);
    };
    doc.addEventListener("keydown", onEscape, true);
    return () => {
      doc.removeEventListener("keydown", onEscape, true);
      onSubOpenChange(false);
    };
  }, [editor, handleOpenChange, onSubOpenChange, open]);
  useLayoutEffect(() => {
    if (menuKey) triggerRef.current?.focus({ preventScroll: true });
  }, [menuKey]);
  return { open, menuKey, triggerRef, handleOpenChange };
}
function ToolbarMenu({ name, label, tooltip, pressed, disabled, trigger, children, onSubOpenChange }) {
  const Menu = useComponentsContext().Generic.Menu;
  const { open, menuKey, triggerRef, handleOpenChange } = useToolbarPopup(onSubOpenChange);
  const button = /* @__PURE__ */ jsxs(
    "button",
    {
      ref: triggerRef,
      type: "button",
      "data-test": name,
      className: `one-tb-btn one-tb-${name === "turnInto" ? "turn-into" : name}`,
      "aria-label": label,
      "aria-pressed": pressed,
      "aria-disabled": disabled || void 0,
      "data-disabled": disabled || void 0,
      "data-selected": pressed || open || void 0,
      onMouseDown: (event) => event.preventDefault(),
      children: [
        trigger,
        name !== "more" && /* @__PURE__ */ jsx(ChevronDown, { size: NOTE_ICON_MICRO, strokeWidth: NOTE_ICON_STROKE, className: "one-tb-chevron", "aria-hidden": "true" })
      ]
    }
  );
  if (disabled) return /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: tooltip ?? label, children: button });
  return /* @__PURE__ */ jsxs(Menu.Root, { position: "bottom-start", onOpenChange: handleOpenChange, children: [
    /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: tooltip ?? label, disabled: open, children: /* @__PURE__ */ jsx(Menu.Trigger, { children: button }) }),
    /* @__PURE__ */ jsx(Menu.Dropdown, { className: "one-menu-surface bn-menu-dropdown one-turn-into-menu", children })
  ] }, menuKey);
}
function TurnIntoButton({ selectedBlocks, layout, list = false, onSubOpenChange }) {
  const editor = useBlockNoteEditor();
  const Menu = useComponentsContext().Generic.Menu;
  const availableEntries = useMemo(() => (list ? LIST_ENTRIES : TURN_INTO_BLOCK_TYPES).filter((entry) => {
    const props = Object.fromEntries(Object.entries(entry.block.props ?? {}).map(([k, v]) => [k, typeof v]));
    return editorHasBlockWithType(editor, entry.block.type, props);
  }), [editor, list]);
  const first = selectedBlocks[0];
  if (!first || list && !availableEntries.length) return null;
  const current = blockTypeOf(first);
  const isList = !!current && LIST_ENTRIES.includes(current);
  const Icon = list && !isList ? ListIcon : current ? BLOCK_TYPE_ICONS[current.id] : TextIcon;
  const title = current?.title ?? (first.type === "heading" ? `Heading ${first.props?.level}` : "Block");
  const disabled = !editor.isEditable || !canTurnIntoBlocks(selectedBlocks) || !availableEntries.length;
  const label = list ? "List" : "Turn into";
  return /* @__PURE__ */ jsxs(
    ToolbarMenu,
    {
      name: list ? "list" : "turnInto",
      label: list ? label : `${label} \xB7 ${title}`,
      tooltip: disabled ? `${label} unavailable for selected blocks` : label,
      pressed: list ? isList : void 0,
      disabled,
      onSubOpenChange,
      trigger: list || layout === "touch" || layout === "small" ? /* @__PURE__ */ jsx(Icon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }) : title,
      children: [
        /* @__PURE__ */ jsx(Menu.Label, { children: label }),
        availableEntries.map((entry) => {
          const EntryIcon = BLOCK_TYPE_ICONS[entry.id];
          const hint = entry.shortcut ? formatShortcut(entry.shortcut) : entry.markdown;
          return /* @__PURE__ */ jsx(
            Menu.Item,
            {
              className: "bn-menu-item one-turn-into-item",
              icon: /* @__PURE__ */ jsx(EntryIcon, {}),
              checked: isTurnIntoMatch(entry, first),
              onClick: () => {
                if (editor.prosemirrorView.composing) return;
                editor.focus();
                executeTurnIntoBlocks(editor, selectedBlocks.map((b) => b.id), turnIntoUpdateFor(entry));
              },
              children: /* @__PURE__ */ jsxs("span", { className: "one-turn-into-row", children: [
                /* @__PURE__ */ jsx("span", { className: "one-turn-into-label", children: entry.title }),
                hint && /* @__PURE__ */ jsx("kbd", { className: "one-kbd", children: hint })
              ] })
            },
            entry.id
          );
        })
      ]
    }
  );
}
function toggleStyle(editor, style) {
  if (!editor.isEditable || editor.prosemirrorView.composing) return;
  editor.focus();
  editor.toggleStyles({ [style]: true });
}
function BasicFormatButton({ style, label, shortcut, Icon, active }) {
  const editor = useBlockNoteEditor();
  const inSchema = style in editor.schema.styleSchema && editor.schema.styleSchema[style].propSchema === "boolean";
  const disabled = !inSchema || !editor.isEditable;
  return /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: label, secondaryTooltip: formatShortcut(shortcut), children: /* @__PURE__ */ jsx(
    "button",
    {
      type: "button",
      className: style === "underline" ? "one-tb-btn one-tb-underline" : "one-tb-btn",
      "data-test": style,
      "aria-label": label,
      "aria-pressed": active,
      "data-selected": active || void 0,
      "aria-keyshortcuts": ariaKeyshortcuts(shortcut),
      "data-disabled": disabled || void 0,
      "aria-disabled": disabled || void 0,
      onMouseDown: (event) => event.preventDefault(),
      onClick: (event) => {
        if (disabled) {
          event.preventDefault();
          return;
        }
        toggleStyle(editor, style);
      },
      children: /* @__PURE__ */ jsx(Icon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" })
    }
  ) });
}
function SelectionLinkButton({ active, disabled }) {
  const editor = useBlockNoteEditor();
  return /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: "Create link", secondaryTooltip: formatShortcut(NOTE_SHORTCUTS.link), children: /* @__PURE__ */ jsx(
    "button",
    {
      type: "button",
      className: "one-tb-btn",
      "data-test": "createLink",
      "aria-label": "Create link",
      "aria-pressed": active,
      "data-selected": active || void 0,
      "aria-keyshortcuts": ariaKeyshortcuts(NOTE_SHORTCUTS.link),
      "data-disabled": disabled || void 0,
      "aria-disabled": disabled || void 0,
      onMouseDown: (event) => event.preventDefault(),
      onClick: (event) => {
        if (disabled) {
          event.preventDefault();
          return;
        }
        requestSelectionLinkPopover(editor);
      },
      children: /* @__PURE__ */ jsx(Link2, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" })
    }
  ) });
}
function SelectionColorButton({
  textColor,
  backgroundColor,
  onSubOpenChange
}) {
  const Components = useComponentsContext();
  const { open, triggerRef, handleOpenChange } = useToolbarPopup(onSubOpenChange);
  if (!Components) return null;
  const hasText = textColor && textColor !== "default";
  const hasBg = backgroundColor && backgroundColor !== "default";
  return /* @__PURE__ */ jsxs(Components.Generic.Popover.Root, { open, onOpenChange: handleOpenChange, position: "bottom-start", children: [
    /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: "Colors", disabled: open, children: /* @__PURE__ */ jsx(Components.Generic.Popover.Trigger, { children: /* @__PURE__ */ jsxs(
      "button",
      {
        ref: triggerRef,
        type: "button",
        className: "one-tb-btn one-tb-color",
        "data-test": "colors",
        onPointerEnter: ColorSwatchGrid.preload,
        onFocus: ColorSwatchGrid.preload,
        "aria-label": "Colors",
        "aria-expanded": open,
        "aria-haspopup": "dialog",
        "data-selected": open || void 0,
        onMouseDown: (event) => event.preventDefault(),
        onClick: () => handleOpenChange(!open),
        children: [
          /* @__PURE__ */ jsx(
            "span",
            {
              className: "one-tb-color-glyph",
              "data-text-color": hasText ? textColor : void 0,
              "data-background-color": hasBg ? backgroundColor : void 0,
              children: /* @__PURE__ */ jsx(BaselineIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" })
            }
          ),
          /* @__PURE__ */ jsx(ChevronDown, { size: NOTE_ICON_MICRO, strokeWidth: NOTE_ICON_STROKE, className: "one-tb-chevron", "aria-hidden": "true" })
        ]
      }
    ) }) }),
    /* @__PURE__ */ jsx(
      Components.Generic.Popover.Content,
      {
        className: "one-menu-surface bn-menu-dropdown bn-color-picker-dropdown one-color-popover",
        variant: "panel-popover",
        children: /* @__PURE__ */ jsx(
          ColorSwatchGrid,
          {
            scope: { kind: "selection" },
            autoFocus: open,
            onDone: (opts) => {
              handleOpenChange(false);
              if (opts?.restoreTrigger) {
                requestAnimationFrame(() => triggerRef.current?.focus());
              }
            }
          }
        )
      }
    )
  ] });
}
function SelectionAutoFormatButton({ eligibility }) {
  const api = useNoteActions();
  const ai = getAiCommandState({ actions: api, eligible: eligibility.eligible });
  if (!ai.visible || !api) return null;
  const disabled = !ai.enabled;
  const tooltip = ai.busy ? AI_LABELS.selectionBusy : eligibility.eligible ? `${AI_LABELS.selectionLong} \xB7 ${formatShortcut(NOTE_SHORTCUTS.formatSelection)}` : eligibility.reason || AI_LABELS.selectionUnavailable;
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }),
    /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: tooltip, children: /* @__PURE__ */ jsx(
      "button",
      {
        type: "button",
        className: "one-tb-btn one-selection-format-btn",
        "aria-label": AI_LABELS.selectionLong,
        "data-disabled": disabled || void 0,
        "aria-disabled": disabled || void 0,
        "aria-busy": ai.busy || void 0,
        "data-slot": "selection-auto-format",
        onPointerEnter: api.preloadFormat,
        onFocus: api.preloadFormat,
        "aria-keyshortcuts": ariaKeyshortcuts(NOTE_SHORTCUTS.formatSelection),
        onMouseDown: (event) => event.preventDefault(),
        onPointerDown: (event) => {
          if (ai.enabled) api.pointerDownSelection(event);
        },
        onClick: (event) => {
          if (ai.enabled) api.formatSelection(event.currentTarget);
        },
        children: ai.busy ? /* @__PURE__ */ jsxs(Fragment, { children: [
          /* @__PURE__ */ jsx(LoaderCircle, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, className: "one-spin", "aria-hidden": "true" }),
          /* @__PURE__ */ jsx("span", { children: AI_LABELS.selection })
        ] }) : /* @__PURE__ */ jsxs(Fragment, { children: [
          /* @__PURE__ */ jsx(SparklesIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }),
          /* @__PURE__ */ jsx("span", { children: AI_LABELS.selection })
        ] })
      }
    ) })
  ] });
}
function hostMenuItems(root) {
  if (!root) return;
  const sync = () => {
    for (const button of root.querySelectorAll("button")) {
      button.setAttribute("role", "menuitem");
      button.tabIndex = -1;
    }
  };
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}
function SelectionFormattingToolbar(_props) {
  const editor = useBlockNoteEditor();
  const Components = useComponentsContext();
  const surfaceState = useEditorSurfaceState(editor);
  const { onComment, toolbarItems, boundary, reposition } = useContext(ToolbarContext);
  const actions = useNoteActions();
  const justify = actions?.textJustify ?? "left";
  const { layout, width } = useToolbarLayout(boundary, reposition);
  const barRef = useRef(null);
  const subOpenRef = useRef(false);
  const onSubOpenChange = useCallback((open) => {
    subOpenRef.current = open;
  }, []);
  const lastFocusTick = useRef(surfaceState.toolbarFocusTick);
  useLayoutEffect(() => {
    if (surfaceState.toolbarFocusTick === lastFocusTick.current) return;
    lastFocusTick.current = surfaceState.toolbarFocusTick;
    const firstBtn = getToolbarButtons(barRef.current)[0];
    firstBtn?.focus({ preventScroll: true });
  }, [surfaceState.toolbarFocusTick]);
  const snapshot = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      const textBlocks = selectedTextBlocks(ed.prosemirrorState);
      const otherBlocks = textBlocks.length ? null : ed.getSelection()?.blocks ?? [ed.getTextCursorPosition().block];
      const styles = ed.getActiveStyles();
      const formatEligibility = detectExecutableSelectionFormat(ed.prosemirrorState);
      return {
        selectedBlocks: otherBlocks ?? textBlocks,
        hasInline: !otherBlocks || otherBlocks.some((block) => block.content !== void 0),
        hasColors: selectionColorKinds(ed).length > 0,
        commentable: !!onComment && canComment(ed.prosemirrorState),
        styles: {
          bold: "bold" in styles,
          italic: "italic" in styles,
          underline: "underline" in styles,
          strike: "strike" in styles,
          code: "code" in styles,
          textColor: styles.textColor || "default",
          backgroundColor: styles.backgroundColor || "default"
        },
        linkActive: Boolean(selectedLinkUrl(ed.prosemirrorState)),
        linkDisabled: !canLinkSelection(ed),
        formatEligibility
      };
    }
  });
  if (!Components) return null;
  const Menu = Components.Generic.Menu;
  const comment = () => {
    if (!editor.prosemirrorView.composing && canComment(editor.prosemirrorState)) onComment?.();
  };
  const onBarKeyDown = (event) => {
    if (subOpenRef.current) return;
    if (layout !== "touch" && onComment && snapshot.commentable && isCommentShortcut(event.nativeEvent)) {
      event.preventDefault();
      comment();
      return;
    }
    handleToolbarRovingKeyDown(barRef.current, event);
  };
  const onBarKeyDownCapture = (event) => {
    if (isComposingKey(event.nativeEvent, editor.prosemirrorView)) {
      event.stopPropagation();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const target = event.target;
    if (!(target instanceof HTMLButtonElement)) return;
    const menu = target.closest(".one-turn-into-menu");
    if (!menu?.querySelector(".one-tb-host")) return;
    const buttons = Array.from(menu.querySelectorAll("button:not(:disabled)")).filter((b) => b.offsetParent && b.getAttribute("aria-disabled") !== "true");
    const index = buttons.indexOf(target);
    if (index < 0) return;
    event.preventDefault();
    event.stopPropagation();
    buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  };
  const alignment = layout === "touch" ? null : resolveAlignmentState(snapshot.selectedBlocks, justify);
  const AlignIcon = ALIGNMENTS.find(({ choice }) => alignment?.[choice])?.Icon ?? AlignLeftIcon;
  const alignItems = alignment && /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx(Menu.Label, { children: "Align" }),
    ALIGNMENTS.filter(({ choice }) => choice !== "justify" || justify !== "left").map(({ choice, label, Icon }) => /* @__PURE__ */ jsx(
      Menu.Item,
      {
        className: "bn-menu-item",
        "aria-disabled": !editor.isEditable || void 0,
        checked: alignment[choice],
        icon: /* @__PURE__ */ jsx(Icon, {}),
        onClick: () => {
          if (!editor.isEditable || editor.prosemirrorView.composing) return;
          const tr = createBlockAlignmentTransaction(editor.prosemirrorState, snapshot.selectedBlocks.map((b) => b.id), choice, justify);
          dispatchEditableTransaction(editor, tr);
          editor.focus();
        },
        children: label
      },
      choice
    ))
  ] });
  const host = toolbarItems && /* @__PURE__ */ jsx("div", { ref: layout === "wide" ? void 0 : hostMenuItems, className: "one-tb-host", onMouseDown: (event) => {
    if (event.target.closest("button")) event.preventDefault();
  }, children: toolbarItems });
  const link = /* @__PURE__ */ jsx(SelectionLinkButton, { active: snapshot.linkActive, disabled: snapshot.linkDisabled });
  const blockProps = { selectedBlocks: snapshot.selectedBlocks, layout, onSubOpenChange };
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: barRef,
      className: "one-selection-bar-wrap",
      "data-layout": layout,
      style: { maxWidth: width },
      "aria-keyshortcuts": "F10 Alt+F10",
      onFocusCapture: ({ target }) => {
        if (target instanceof HTMLButtonElement && !target.closest('[role="menu"]')) target.dataset.autofocus ??= "one-toolbar";
      },
      onBlurCapture: ({ target }) => {
        if (target.dataset.autofocus === "one-toolbar") delete target.dataset.autofocus;
      },
      onKeyDownCapture: onBarKeyDownCapture,
      onKeyDown: onBarKeyDown,
      children: /* @__PURE__ */ jsxs(Components.FormattingToolbar.Root, { className: "bn-toolbar bn-formatting-toolbar one-selection-bar", children: [
        snapshot.hasInline && /* @__PURE__ */ jsxs(Fragment, { children: [
          /* @__PURE__ */ jsx(TurnIntoButton, { ...blockProps }),
          /* @__PURE__ */ jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }),
          (layout === "touch" ? TEXT_STYLES : TEXT_STYLES.slice(0, 3)).map((item) => /* @__PURE__ */ jsx(BasicFormatButton, { ...item, active: snapshot.styles[item.style] }, item.style)),
          layout === "touch" ? /* @__PURE__ */ jsxs(Fragment, { children: [
            /* @__PURE__ */ jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }),
            link,
            /* @__PURE__ */ jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" })
          ] }) : /* @__PURE__ */ jsxs(
            ToolbarMenu,
            {
              name: "more",
              label: "More",
              trigger: /* @__PURE__ */ jsx(ChevronDown, { size: NOTE_ICON_COMPACT, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }),
              onSubOpenChange,
              children: [
                TEXT_STYLES.slice(3).map(({ style, label, Icon, shortcut }) => editor.schema.styleSchema[style]?.propSchema === "boolean" && /* @__PURE__ */ jsx(
                  Menu.Item,
                  {
                    className: "bn-menu-item",
                    "aria-disabled": !editor.isEditable || void 0,
                    icon: /* @__PURE__ */ jsx(Icon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }),
                    checked: snapshot.styles[style],
                    onClick: () => toggleStyle(editor, style),
                    children: /* @__PURE__ */ jsxs("span", { className: "one-turn-into-row", children: [
                      /* @__PURE__ */ jsx("span", { className: "one-turn-into-label", children: label }),
                      /* @__PURE__ */ jsx("kbd", { className: "one-kbd", children: formatShortcut(shortcut) })
                    ] })
                  },
                  style
                )),
                /* @__PURE__ */ jsx(Menu.Item, { className: "bn-menu-item", "aria-disabled": !editor.isEditable || void 0, icon: /* @__PURE__ */ jsx(ClearIcon, {}), onClick: () => {
                  if (!editor.isEditable || editor.prosemirrorView.composing) return;
                  dispatchEditableTransaction(editor, clearSelectionFormatting(editor.prosemirrorState));
                  editor.focus();
                }, children: "Clear formatting" }),
                layout !== "wide" && /* @__PURE__ */ jsxs(Fragment, { children: [
                  alignItems,
                  host
                ] })
              ]
            }
          ),
          snapshot.hasColors && /* @__PURE__ */ jsx(
            SelectionColorButton,
            {
              textColor: snapshot.styles.textColor,
              backgroundColor: snapshot.styles.backgroundColor,
              onSubOpenChange
            }
          ),
          layout !== "touch" && /* @__PURE__ */ jsxs(Fragment, { children: [
            /* @__PURE__ */ jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }),
            /* @__PURE__ */ jsx(TurnIntoButton, { ...blockProps, list: true }),
            layout === "wide" && alignment && /* @__PURE__ */ jsx(
              ToolbarMenu,
              {
                name: "align",
                label: "Align",
                trigger: /* @__PURE__ */ jsx(AlignIcon, {}),
                onSubOpenChange,
                disabled: !editor.isEditable,
                children: alignItems
              }
            ),
            /* @__PURE__ */ jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }),
            link
          ] }),
          /* @__PURE__ */ jsx(SelectionAutoFormatButton, { eligibility: snapshot.formatEligibility }),
          layout !== "touch" && /* @__PURE__ */ jsxs(Fragment, { children: [
            layout === "wide" && host,
            onComment && snapshot.commentable && /* @__PURE__ */ jsxs(Fragment, { children: [
              /* @__PURE__ */ jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }),
              /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: "Comment", secondaryTooltip: formatShortcut(NOTE_SHORTCUTS.comment), children: /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "one-tb-btn",
                  "data-test": "comment",
                  "aria-label": "Comment",
                  "aria-keyshortcuts": ariaKeyshortcuts(NOTE_SHORTCUTS.comment),
                  onMouseDown: (event) => event.preventDefault(),
                  onClick: comment,
                  children: /* @__PURE__ */ jsx(MessageCircle, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" })
                }
              ) })
            ] })
          ] })
        ] }),
        /* @__PURE__ */ jsx(TableCellMergeButton, {}),
        /* @__PURE__ */ jsx(FileCaptionButton, {}),
        /* @__PURE__ */ jsx(FileReplaceButton, {}),
        /* @__PURE__ */ jsx(FileRenameButton, {}),
        /* @__PURE__ */ jsx(FileDeleteButton, {}),
        /* @__PURE__ */ jsx(FileDownloadButton, {}),
        /* @__PURE__ */ jsx(FilePreviewButton, {})
      ] })
    }
  );
}
function NoteFormattingToolbarController(props) {
  const editor = useBlockNoteEditor();
  const actions = useNoteActions();
  const surfaceStore = getEditorSurfaceStore(editor);
  const surfaceState = useEditorSurfaceState(editor);
  const toolbarTransition = useFloatingTransition("toolbar");
  const ownerTokenRef = useRef(void 0);
  const dom = useEditorDOMElement();
  const barId = useId();
  const [focused, setFocused] = useState(() => editor.isFocused());
  useEffect(() => {
    if (!dom) return;
    const doc = dom.ownerDocument;
    const sync = () => setFocused(dom.contains(doc.activeElement) || !!doc.getElementById(barId)?.contains(doc.activeElement));
    const blur = (event) => {
      if (!event.relatedTarget) sync();
    };
    sync();
    doc.addEventListener("focusin", sync);
    doc.addEventListener("focusout", blur);
    return () => {
      doc.removeEventListener("focusin", sync);
      doc.removeEventListener("focusout", blur);
    };
  }, [barId, dom]);
  const formattingExt = useMemo(() => {
    try {
      return editor.getExtension(FormattingToolbarExtension);
    } catch {
      return void 0;
    }
  }, [editor]);
  useEffect(() => {
    if (!focused || !formattingExt?.store) return;
    const sync = () => {
      const open = Boolean(formattingExt.store.state);
      if (open) {
        ownerTokenRef.current = surfaceStore.acquireSurface("selectionOpen");
      } else {
        surfaceStore.releaseSurface("selectionOpen", ownerTokenRef.current);
        ownerTokenRef.current = void 0;
      }
    };
    sync();
    const stop = formattingExt.store.subscribe(sync);
    return () => {
      stop();
      surfaceStore.releaseSurface("selectionOpen", ownerTokenRef.current);
      ownerTokenRef.current = void 0;
    };
  }, [focused, formattingExt, surfaceStore]);
  useEffect(() => {
    const liveOwner = surfaceStore.getState().activeOwner;
    if (formattingExt?.store?.state && liveOwner.kind !== null && liveOwner.kind !== "selectionOpen") {
      formattingExt.store.setState(false);
    }
  }, [formattingExt, surfaceState.activeOwner.kind, surfaceStore]);
  const updatePosition = useRef(null);
  const reposition = useCallback(() => updatePosition.current?.(), []);
  const floatingUIOptions = useMemo(() => ({
    useFloatingOptions: {
      middleware: noteToolbarMiddleware(editor, 8, 8, { selection: true, boundary: props.boundary }),
      whileElementsMounted: props.boundary ? (_reference, _floating, update) => {
        updatePosition.current = update;
        return () => {
          updatePosition.current = null;
        };
      } : void 0
    },
    useDismissProps: { outsidePress: false },
    elementProps: { id: barId },
    useTransitionStylesProps: toolbarTransition
  }), [barId, editor, props.boundary, toolbarTransition]);
  return /* @__PURE__ */ jsxs(ToolbarContext.Provider, { value: props.boundary ? { ...props, reposition } : props, children: [
    !actions && /* @__PURE__ */ jsx(NoteLinkToolbarController, { selectionOnly: true }),
    focused && /* @__PURE__ */ jsx(FormattingToolbarController, { formattingToolbar: SelectionFormattingToolbar, floatingUIOptions })
  ] });
}
export {
  NoteFormattingToolbarController
};
