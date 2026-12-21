"use client";

// src/selection-toolbar.tsx
import { editorHasBlockWithType, isTableCellSelection } from "@blocknote/core";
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
  useEditorState
} from "@blocknote/react";
import { Check, ChevronDown, Code2, Link2, LoaderCircle, SparklesIcon, Table2Icon } from "@phil8-li/open-icon-library/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { canTurnIntoBlocks, executeTurnIntoBlocks, turnIntoUpdateFor } from "./block-actions.js";
import { ColorSwatchGrid } from "./lazy-menu.js";
import {
  BaselineIcon,
  BLOCK_TYPE_ICONS,
  BoldIcon,
  ItalicIcon,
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
  NOTE_BLOCK_TYPES,
  NOTE_ICON_COMPACT,
  NOTE_ICON_MICRO,
  NOTE_ICON_SIZE,
  NOTE_ICON_STROKE,
  NOTE_SHORTCUTS
} from "./editor-ui.js";
import { useFloatingTransition } from "./floating-position.js";
import { detectExecutableSelectionFormat } from "./format-detector.js";
import { MenuTooltip, noteToolbarMiddleware, requestSelectionLinkPopover } from "./link-toolbar.js";
import { useNoteActions } from "./note-actions.js";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
var TEXT_STYLES = [
  { style: "bold", label: "Bold", shortcut: "Mod-b", Icon: BoldIcon },
  { style: "italic", label: "Italic", shortcut: "Mod-i", Icon: ItalicIcon },
  { style: "underline", label: "Underline", shortcut: "Mod-u", Icon: UnderlineIcon },
  { style: "strike", label: "Strike", shortcut: "Mod-Shift-s", Icon: StrikethroughIcon },
  { style: "code", label: "Code", shortcut: "Mod-e", Icon: Code2 }
];
var TURN_INTO_ENTRIES = NOTE_BLOCK_TYPES.filter((entry) => entry.turnInto);
function TurnIntoButton({
  selectedBlocks,
  onSubOpenChange
}) {
  const editor = useBlockNoteEditor();
  const Components = useComponentsContext();
  const [open, setOpen] = useState(false);
  const [menuKey, setMenuKey] = useState(0);
  const triggerRef = useRef(null);
  const firstBlock = selectedBlocks[0];
  const availableEntries = useMemo(() => TURN_INTO_ENTRIES.filter((entry) => {
    const propTypes = Object.fromEntries(
      Object.entries(entry.block.props ?? {}).map(([k, v]) => [k, typeof v])
    );
    return editorHasBlockWithType(editor, entry.block.type, propTypes);
  }), [editor]);
  const handleOpenChange = useCallback((next) => {
    setOpen(next);
    onSubOpenChange?.(next);
  }, [onSubOpenChange]);
  useEffect(() => {
    if (!open) return;
    const doc = editor.domElement?.ownerDocument ?? document;
    const onCaptureEscape = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      handleOpenChange(false);
      setMenuKey((k) => k + 1);
      requestAnimationFrame(() => triggerRef.current?.focus());
    };
    doc.addEventListener("keydown", onCaptureEscape, true);
    return () => doc.removeEventListener("keydown", onCaptureEscape, true);
  }, [editor.domElement, handleOpenChange, open]);
  if (!Components || !firstBlock) return null;
  const currentCatalog = blockTypeOf(firstBlock);
  const canConvert = canTurnIntoBlocks(selectedBlocks) && availableEntries.length > 0;
  const CurrentIcon = currentCatalog ? BLOCK_TYPE_ICONS[currentCatalog.id] : firstBlock.type === "table" ? Table2Icon : TextIcon;
  const currentTitle = currentCatalog?.title ?? (firstBlock.type === "table" ? "Table" : "Block");
  const convertTo = (entry) => {
    if (!canConvert) return;
    editor.focus();
    executeTurnIntoBlocks(editor, selectedBlocks.map((b) => b.id), turnIntoUpdateFor(entry));
    handleOpenChange(false);
  };
  return /* @__PURE__ */ jsxs(Components.Generic.Menu.Root, { position: "bottom-start", onOpenChange: handleOpenChange, children: [
    /* @__PURE__ */ jsx(
      MenuTooltip,
      {
        mainTooltip: canConvert ? "Turn into" : "Turn into unavailable for selected blocks",
        secondaryTooltip: canConvert ? currentTitle : void 0,
        disabled: open,
        children: /* @__PURE__ */ jsx(Components.Generic.Menu.Trigger, { children: /* @__PURE__ */ jsxs(
          "button",
          {
            ref: triggerRef,
            type: "button",
            className: "one-tb-btn one-tb-turn-into",
            "data-test": "turnInto",
            "aria-label": `Turn into \xB7 ${currentTitle}`,
            "data-disabled": !canConvert || void 0,
            "aria-disabled": !canConvert || void 0,
            onMouseDown: (event) => event.preventDefault(),
            onClick: (event) => {
              if (!canConvert) {
                event.preventDefault();
                event.stopPropagation();
              }
            },
            children: [
              /* @__PURE__ */ jsx(CurrentIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }),
              /* @__PURE__ */ jsx(ChevronDown, { size: NOTE_ICON_MICRO, strokeWidth: NOTE_ICON_STROKE, className: "one-tb-chevron", "aria-hidden": "true" })
            ]
          }
        ) })
      }
    ),
    canConvert && /* @__PURE__ */ jsxs(Components.Generic.Menu.Dropdown, { className: "bn-menu-dropdown one-turn-into-menu", children: [
      /* @__PURE__ */ jsx(Components.Generic.Menu.Label, { children: "Turn into" }),
      availableEntries.map((entry) => {
        const Icon = BLOCK_TYPE_ICONS[entry.id];
        const isCurrent = currentCatalog?.id === entry.id && !firstBlock.props?.isToggleable;
        const hint = entry.shortcut ? formatShortcut(entry.shortcut) : entry.markdown;
        return /* @__PURE__ */ jsx(
          Components.Generic.Menu.Item,
          {
            className: "bn-menu-item one-turn-into-item",
            icon: /* @__PURE__ */ jsx(Icon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }),
            checked: false,
            onClick: () => convertTo(entry),
            children: /* @__PURE__ */ jsxs("span", { className: "one-turn-into-row", children: [
              /* @__PURE__ */ jsx("span", { className: "one-turn-into-label", children: entry.title }),
              isCurrent && /* @__PURE__ */ jsx(Check, { size: NOTE_ICON_COMPACT, strokeWidth: NOTE_ICON_STROKE, className: "one-turn-into-check", "aria-hidden": "true" }),
              hint && /* @__PURE__ */ jsx("kbd", { className: "one-kbd", children: hint })
            ] })
          },
          entry.id
        );
      })
    ] })
  ] }, menuKey);
}
function BasicFormatButton({ style, label, shortcut, Icon, active }) {
  const editor = useBlockNoteEditor();
  const inSchema = style in editor.schema.styleSchema && editor.schema.styleSchema[style].propSchema === "boolean";
  const disabled = !inSchema || !editor.isEditable;
  return /* @__PURE__ */ jsx(MenuTooltip, { mainTooltip: label, secondaryTooltip: formatShortcut(shortcut), children: /* @__PURE__ */ jsx(
    "button",
    {
      type: "button",
      className: "one-tb-btn",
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
        editor.focus();
        editor.toggleStyles({ [style]: true });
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
  const editor = useBlockNoteEditor();
  const Components = useComponentsContext();
  const [open, setOpen] = useState(false);
  const [menuKey, setMenuKey] = useState(0);
  const triggerRef = useRef(null);
  const handleOpenChange = useCallback((next) => {
    setOpen(next);
    onSubOpenChange?.(next);
  }, [onSubOpenChange]);
  useEffect(() => {
    if (!open) return;
    const doc = editor.domElement?.ownerDocument ?? document;
    const onCaptureEscape = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      handleOpenChange(false);
      setMenuKey((k) => k + 1);
      requestAnimationFrame(() => triggerRef.current?.focus());
    };
    doc.addEventListener("keydown", onCaptureEscape, true);
    return () => doc.removeEventListener("keydown", onCaptureEscape, true);
  }, [editor.domElement, handleOpenChange, open]);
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
        className: "bn-menu-dropdown bn-color-picker-dropdown one-color-popover",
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
function SelectionFormattingToolbar(_props) {
  const editor = useBlockNoteEditor();
  const Components = useComponentsContext();
  const surfaceState = useEditorSurfaceState(editor);
  const barRef = useRef(null);
  const subOpenRef = useRef(false);
  const lastFocusTick = useRef(surfaceState.toolbarFocusTick);
  const getToolbarButtons = (root) => {
    if (!root) return [];
    return Array.from(root.querySelectorAll("button")).filter((btn) => btn.offsetParent !== null && !btn.disabled);
  };
  useEffect(() => {
    if (surfaceState.toolbarFocusTick === lastFocusTick.current) return;
    lastFocusTick.current = surfaceState.toolbarFocusTick;
    const firstBtn = getToolbarButtons(barRef.current)[0];
    firstBtn?.focus();
  }, [surfaceState.toolbarFocusTick]);
  const snapshot = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      const selectedBlocks = ed.getSelection()?.blocks || [ed.getTextCursorPosition().block];
      const hasInline = Boolean(selectedBlocks.find((block) => block.content !== void 0));
      const styles = ed.getActiveStyles();
      const linkUrl = ed.getSelectedLinkUrl();
      const tableCellSel = isTableCellSelection(ed.prosemirrorState.selection);
      const inLinkSchema = "link" in ed.schema.inlineContentSchema && ed.schema.inlineContentSchema.link === "link";
      const formatEligibility = detectExecutableSelectionFormat(ed.prosemirrorState);
      return {
        selectedBlocks,
        hasInline,
        styles: {
          bold: "bold" in styles,
          italic: "italic" in styles,
          underline: "underline" in styles,
          strike: "strike" in styles,
          code: "code" in styles,
          textColor: styles.textColor || "default",
          backgroundColor: styles.backgroundColor || "default"
        },
        linkActive: Boolean(linkUrl),
        linkDisabled: !ed.isEditable || !inLinkSchema || tableCellSel,
        formatEligibility
      };
    }
  });
  if (!Components) return null;
  const onBarKeyDown = (event) => {
    if (subOpenRef.current) return;
    const key = event.key;
    if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
    const buttons = getToolbarButtons(barRef.current);
    if (!buttons.length) return;
    const idx = event.target instanceof HTMLButtonElement ? buttons.indexOf(event.target) : -1;
    if (idx < 0) return;
    event.preventDefault();
    if (key === "ArrowRight") buttons[(idx + 1) % buttons.length]?.focus();
    else if (key === "ArrowLeft") buttons[(idx - 1 + buttons.length) % buttons.length]?.focus();
    else if (key === "Home") buttons[0]?.focus();
    else buttons[buttons.length - 1]?.focus();
  };
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: barRef,
      className: "one-selection-bar-wrap",
      "aria-keyshortcuts": "F10 Alt+F10",
      onKeyDown: onBarKeyDown,
      children: /* @__PURE__ */ jsxs(Components.FormattingToolbar.Root, { className: "bn-toolbar bn-formatting-toolbar one-selection-bar", children: [
        snapshot.hasInline && /* @__PURE__ */ jsxs(Fragment, { children: [
          /* @__PURE__ */ jsx(
            TurnIntoButton,
            {
              selectedBlocks: snapshot.selectedBlocks,
              onSubOpenChange: (o) => {
                subOpenRef.current = o;
              }
            }
          ),
          /* @__PURE__ */ jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }),
          TEXT_STYLES.map(({ style, label, shortcut, Icon }) => /* @__PURE__ */ jsx(
            BasicFormatButton,
            {
              style,
              label,
              shortcut,
              Icon,
              active: snapshot.styles[style]
            },
            style
          )),
          /* @__PURE__ */ jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }),
          /* @__PURE__ */ jsx(SelectionLinkButton, { active: snapshot.linkActive, disabled: snapshot.linkDisabled }),
          /* @__PURE__ */ jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }),
          /* @__PURE__ */ jsx(
            SelectionColorButton,
            {
              textColor: snapshot.styles.textColor,
              backgroundColor: snapshot.styles.backgroundColor,
              onSubOpenChange: (o) => {
                subOpenRef.current = o;
              }
            }
          ),
          /* @__PURE__ */ jsx(SelectionAutoFormatButton, { eligibility: snapshot.formatEligibility })
        ] }),
        /* @__PURE__ */ jsx(TableCellMergeButton, {}),
        /* @__PURE__ */ jsx(FileCaptionButton, {}),
        /* @__PURE__ */ jsx(FileReplaceButton, {}),
        /* @__PURE__ */ jsx(FileRenameButton, {}),
        /* @__PURE__ */ jsx(FileDeleteButton, {}),
        /* @__PURE__ */ jsx(FileDownloadButton, {}),
        /* @__PURE__ */ jsx(FilePreviewButton, {}),
        /* @__PURE__ */ jsx("span", { className: "one-selection-bar-hint", "aria-hidden": "true", children: /* @__PURE__ */ jsx("kbd", { className: "one-kbd", children: "F10" }) })
      ] })
    }
  );
}
function NoteFormattingToolbarController() {
  const editor = useBlockNoteEditor();
  const surfaceStore = getEditorSurfaceStore(editor);
  const surfaceState = useEditorSurfaceState(editor);
  const toolbarTransition = useFloatingTransition("toolbar");
  const ownerTokenRef = useRef(void 0);
  const formattingExt = useMemo(() => {
    try {
      return editor.getExtension(FormattingToolbarExtension);
    } catch {
      return void 0;
    }
  }, [editor]);
  useEffect(() => {
    if (!formattingExt?.store) return;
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
  }, [formattingExt, surfaceStore]);
  useEffect(() => {
    const liveOwner = surfaceStore.getState().activeOwner;
    if (formattingExt?.store?.state && liveOwner.kind !== null && liveOwner.kind !== "selectionOpen") {
      formattingExt.store.setState(false);
    }
  }, [formattingExt, surfaceState.activeOwner.kind, surfaceStore]);
  const floatingUIOptions = useMemo(() => ({
    useFloatingOptions: {
      middleware: noteToolbarMiddleware(editor)
    },
    useTransitionStylesProps: toolbarTransition
  }), [editor, toolbarTransition]);
  return /* @__PURE__ */ jsx(FormattingToolbarController, { formattingToolbar: SelectionFormattingToolbar, floatingUIOptions });
}
export {
  NoteFormattingToolbarController
};
