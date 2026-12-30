"use client"

import { editorHasBlockWithType, type BlockNoteEditor } from "@blocknote/core"
import { FormattingToolbarExtension } from "@blocknote/core/extensions"
import {
  FileCaptionButton, FileDeleteButton, FileDownloadButton, FilePreviewButton, FileRenameButton, FileReplaceButton,
  FormattingToolbarController, TableCellMergeButton, useBlockNoteEditor, useComponentsContext, useEditorDOMElement, useEditorState,
  type FloatingUIOptions, type FormattingToolbarProps,
} from "@blocknote/react"
import { ChevronDown, Code2, Link2, LoaderCircle, MessageCircle, SparklesIcon } from "@phil8-li/open-icon-library/react"
import type { SelectionToolbarProps } from "./selection-controller.tsx"
import { canComment, clearSelectionFormatting, COMPACT_TOOLBAR_QUERY, isCommentShortcut, selectedTextBlocks, selectionColorKinds } from "./selection-commands.ts"
import {
  createContext, useContext, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ReactNode, type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent,
} from "react"
import {
  canTurnIntoBlocks, createBlockAlignmentTransaction, dispatchEditableTransaction, isTurnIntoMatch,
  resolveAlignmentState, TURN_INTO_BLOCK_TYPES, turnIntoUpdateFor, type BlockLike,
} from "./block-actions.ts"
import { executeTurnIntoBlocks } from "./turn-into.ts"
import { ColorSwatchGrid } from "./lazy-menu.tsx"
import {
  AlignCenterIcon, AlignJustifyIcon, AlignLeftIcon, AlignRightIcon, BaselineIcon, BLOCK_TYPE_ICONS, BoldIcon,
  ClearIcon, ItalicIcon, ListIcon, StrikethroughIcon, TextIcon, UnderlineIcon,
} from "./editor-icons.tsx"
import { getEditorSurfaceStore, useEditorSurfaceState } from "./editor-surface-state.ts"
import {
  AI_LABELS, ariaKeyshortcuts, blockTypeOf, formatShortcut, getAiCommandState, isComposingKey,
  NOTE_ICON_COMPACT, NOTE_ICON_MICRO, NOTE_ICON_SIZE, NOTE_ICON_STROKE, NOTE_SHORTCUTS,
} from "./editor-ui.ts"
import { getSelectionBoundary, useFloatingTransition } from "./floating-position.ts"
import { detectExecutableSelectionFormat, type ExecutableSelectionFormat } from "./format-detector.ts"
import { canLinkSelection, selectedLinkUrl } from "./link-controller.tsx"
import { getToolbarButtons, handleToolbarRovingKeyDown, MenuTooltip, noteToolbarMiddleware, NoteLinkToolbarController, requestSelectionLinkPopover } from "./link-toolbar.tsx"
import { useNoteActions } from "./note-actions.tsx"

type TextStyleName = "bold" | "italic" | "underline" | "strike" | "code"
type IconLike = ComponentType<{ size?: number | string; strokeWidth?: number; className?: string }>

const TEXT_STYLES: readonly { style: TextStyleName; label: string; shortcut: string; Icon: IconLike }[] = [
  { style: "bold", label: "Bold", shortcut: "Mod-b", Icon: BoldIcon },
  { style: "italic", label: "Italic", shortcut: "Mod-i", Icon: ItalicIcon },
  { style: "underline", label: "Underline", shortcut: "Mod-u", Icon: UnderlineIcon },
  { style: "strike", label: "Strikethrough", shortcut: "Mod-Shift-s", Icon: StrikethroughIcon },
  { style: "code", label: "Code", shortcut: "Mod-e", Icon: Code2 },
]

const ToolbarContext = createContext<SelectionToolbarProps & { reposition?: () => void }>({})
const LIST_ENTRIES = TURN_INTO_BLOCK_TYPES.filter(entry => entry.id.endsWith("ListItem"))
const ALIGNMENTS = [
  { choice: "left", label: "Left", Icon: AlignLeftIcon },
  { choice: "center", label: "Center", Icon: AlignCenterIcon },
  { choice: "right", label: "Right", Icon: AlignRightIcon },
  { choice: "justify", label: "Justify (note default)", Icon: AlignJustifyIcon },
] as const

function useToolbarLayout(boundary?: HTMLElement | null, reposition?: () => void) {
  const dom = useEditorDOMElement()
  const compact = useMemo(() => matchMedia(COMPACT_TOOLBAR_QUERY), [])
  const measure = useCallback(() => Math.floor(getSelectionBoundary(dom, 8, boundary).width), [dom, boundary])
  const [width, setWidth] = useState(measure)
  const [touch, setTouch] = useState(compact.matches)
  useLayoutEffect(() => {
    // Never measure the bar itself. Moving actions into More changes its width.
    const update = () => {
      setWidth(measure())
      setTouch(compact.matches)
    }
    // Lay out on the next frame. Moving the bar can toggle a pane's scrollbar,
    // which would resize an observed ancestor while sizes are still delivered.
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0
        update()
        // A pane can shrink around a fixed-width column without resizing the bar.
        reposition?.()
      })
    })
    for (let el: HTMLElement | null = boundary ?? dom ?? null; el; el = el.parentElement) observer.observe(el, { box: "border-box" })
    compact.addEventListener("change", update)
    window.addEventListener("resize", update)
    window.addEventListener("scroll", update, true)
    window.visualViewport?.addEventListener("resize", update)
    window.visualViewport?.addEventListener("scroll", update)
    update()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      compact.removeEventListener("change", update)
      window.removeEventListener("resize", update)
      window.removeEventListener("scroll", update, true)
      window.visualViewport?.removeEventListener("resize", update)
      window.visualViewport?.removeEventListener("scroll", update)
    }
  }, [boundary, compact, dom, measure, reposition])
  const layout = touch ? "touch" : width < 560 ? "small" : width < 720 ? "narrow" : "wide"
  return { layout, width } as const
}

type MenuProps = {
  name: string
  label: string
  tooltip?: string
  pressed?: boolean
  disabled?: boolean
  trigger: ReactNode
  children: ReactNode
  onSubOpenChange: (open: boolean) => void
}

function useToolbarPopup(onSubOpenChange: MenuProps["onSubOpenChange"]) {
  const editor = useBlockNoteEditor()
  const [open, setOpen] = useState(false)
  const [menuKey, setMenuKey] = useState(0)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const handleOpenChange = useCallback((next: boolean) => {
    setOpen(next)
    onSubOpenChange(next)
  }, [onSubOpenChange])

  // Escape dismisses only the innermost menu, then returns to its trigger.
  useLayoutEffect(() => {
    const doc = triggerRef.current?.ownerDocument
    if (!open || !doc) return
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      // Keep both Mantine and Floating UI from dismissing on the IME's Escape.
      if (isComposingKey(event, editor.prosemirrorView)) {
        event.stopImmediatePropagation()
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      handleOpenChange(false)
      setMenuKey(k => k + 1)
    }
    doc.addEventListener("keydown", onEscape, true)
    return () => {
      doc.removeEventListener("keydown", onEscape, true)
      onSubOpenChange(false)
    }
  }, [editor, handleOpenChange, onSubOpenChange, open])

  useLayoutEffect(() => {
    if (menuKey) triggerRef.current?.focus({ preventScroll: true })
  }, [menuKey])

  return { open, menuKey, triggerRef, handleOpenChange }
}

function ToolbarMenu({ name, label, tooltip, pressed, disabled, trigger, children, onSubOpenChange }: MenuProps) {
  const Menu = useComponentsContext()!.Generic.Menu
  const { open, menuKey, triggerRef, handleOpenChange } = useToolbarPopup(onSubOpenChange)
  const button = (
    <button ref={triggerRef} type="button" data-test={name}
      className={`one-tb-btn one-tb-${name === "turnInto" ? "turn-into" : name}`}
      aria-label={label} aria-pressed={pressed} aria-disabled={disabled || undefined} data-disabled={disabled || undefined}
      data-selected={pressed || open || undefined}
      onMouseDown={event => event.preventDefault()}>
      {trigger}
      {name !== "more" && <ChevronDown size={NOTE_ICON_MICRO} strokeWidth={NOTE_ICON_STROKE} className="one-tb-chevron" aria-hidden="true" />}
    </button>
  )
  if (disabled) return <MenuTooltip mainTooltip={tooltip ?? label}>{button}</MenuTooltip>
  return (
    <Menu.Root key={menuKey} position="bottom-start" onOpenChange={handleOpenChange}>
      <MenuTooltip mainTooltip={tooltip ?? label} disabled={open}>
        <Menu.Trigger>{button}</Menu.Trigger>
      </MenuTooltip>
      <Menu.Dropdown className="one-menu-surface bn-menu-dropdown one-turn-into-menu">{children}</Menu.Dropdown>
    </Menu.Root>
  )
}

function TurnIntoButton({ selectedBlocks, layout, list = false, onSubOpenChange }: {
  selectedBlocks: readonly BlockLike[]
  layout: ReturnType<typeof useToolbarLayout>["layout"]
  list?: boolean
  onSubOpenChange: MenuProps["onSubOpenChange"]
}) {
  const editor = useBlockNoteEditor<any, any, any>()
  const Menu = useComponentsContext()!.Generic.Menu
  const availableEntries = useMemo(() => (list ? LIST_ENTRIES : TURN_INTO_BLOCK_TYPES).filter(entry => {
    const props = Object.fromEntries(Object.entries(entry.block.props ?? {}).map(([k, v]) => [k, typeof v]))
    return editorHasBlockWithType(editor, entry.block.type, props as Record<string, "string" | "number" | "boolean">)
  }), [editor, list])
  const first = selectedBlocks[0]
  if (!first || (list && !availableEntries.length)) return null
  const current = blockTypeOf(first)
  const isList = !!current && LIST_ENTRIES.includes(current)
  const Icon = list && !isList ? ListIcon : current ? BLOCK_TYPE_ICONS[current.id] : TextIcon
  const title = current?.title ?? (first.type === "heading" ? `Heading ${first.props?.level}` : "Block")
  const disabled = !editor.isEditable || !canTurnIntoBlocks(selectedBlocks) || !availableEntries.length
  const label = list ? "List" : "Turn into"
  return (
    <ToolbarMenu name={list ? "list" : "turnInto"} label={list ? label : `${label} · ${title}`}
      tooltip={disabled ? `${label} unavailable for selected blocks` : label}
      pressed={list ? isList : undefined} disabled={disabled} onSubOpenChange={onSubOpenChange}
      trigger={list || layout === "touch" || layout === "small" ? <Icon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" /> : title}>
      <Menu.Label>{label}</Menu.Label>
      {availableEntries.map(entry => {
        const EntryIcon = BLOCK_TYPE_ICONS[entry.id]
        const hint = entry.shortcut ? formatShortcut(entry.shortcut) : entry.markdown
        return (
          <Menu.Item key={entry.id} className="bn-menu-item one-turn-into-item" icon={<EntryIcon />}
            checked={isTurnIntoMatch(entry, first)}
            onClick={() => {
              if (editor.prosemirrorView.composing) return
              editor.focus()
              executeTurnIntoBlocks(editor, selectedBlocks.map(b => b.id), turnIntoUpdateFor(entry))
            }}>
            <span className="one-turn-into-row">
              <span className="one-turn-into-label">{entry.title}</span>
              {hint && <kbd className="one-kbd">{hint}</kbd>}
            </span>
          </Menu.Item>
        )
      })}
    </ToolbarMenu>
  )
}

function toggleStyle(editor: BlockNoteEditor<any, any, any>, style: TextStyleName) {
  if (!editor.isEditable || editor.prosemirrorView.composing) return
  editor.focus()
  editor.toggleStyles({ [style]: true })
}

function BasicFormatButton({ style, label, shortcut, Icon, active }: {
  style: TextStyleName
  label: string
  shortcut: string
  Icon: IconLike
  active: boolean
}) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const inSchema = style in editor.schema.styleSchema && editor.schema.styleSchema[style].propSchema === "boolean"
  const disabled = !inSchema || !editor.isEditable

  return (
    <MenuTooltip mainTooltip={label} secondaryTooltip={formatShortcut(shortcut)}>
      <button
        type="button"
        className={style === "underline" ? "one-tb-btn one-tb-underline" : "one-tb-btn"}
        data-test={style}
        aria-label={label}
        aria-pressed={active}
        data-selected={active || undefined}
        aria-keyshortcuts={ariaKeyshortcuts(shortcut)}
        data-disabled={disabled || undefined}
        aria-disabled={disabled || undefined}
        onMouseDown={event => event.preventDefault()}
        onClick={event => {
          if (disabled) {
            event.preventDefault()
            return
          }
          toggleStyle(editor, style)
        }}
      >
        <Icon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
      </button>
    </MenuTooltip>
  )
}

function SelectionLinkButton({ active, disabled }: { active: boolean; disabled: boolean }) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  return (
    <MenuTooltip mainTooltip="Create link" secondaryTooltip={formatShortcut(NOTE_SHORTCUTS.link)}>
      <button
        type="button"
        className="one-tb-btn"
        data-test="createLink"
        aria-label="Create link"
        aria-pressed={active}
        data-selected={active || undefined}
        aria-keyshortcuts={ariaKeyshortcuts(NOTE_SHORTCUTS.link)}
        data-disabled={disabled || undefined}
        aria-disabled={disabled || undefined}
        onMouseDown={event => event.preventDefault()}
        onClick={event => {
          if (disabled) {
            event.preventDefault()
            return
          }
          requestSelectionLinkPopover(editor)
        }}
      >
        <Link2 size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
      </button>
    </MenuTooltip>
  )
}

function SelectionColorButton({
  textColor,
  backgroundColor,
  onSubOpenChange,
}: {
  textColor: string
  backgroundColor: string
  onSubOpenChange: MenuProps["onSubOpenChange"]
}) {
  const Components = useComponentsContext()
  const { open, triggerRef, handleOpenChange } = useToolbarPopup(onSubOpenChange)
  if (!Components) return null

  const hasText = textColor && textColor !== "default"
  const hasBg = backgroundColor && backgroundColor !== "default"

  return (
    <Components.Generic.Popover.Root open={open} onOpenChange={handleOpenChange} position="bottom-start">
      <MenuTooltip mainTooltip="Colors" disabled={open}>
        <Components.Generic.Popover.Trigger>
          <button
            ref={triggerRef}
            type="button"
            className="one-tb-btn one-tb-color"
            data-test="colors"
            onPointerEnter={ColorSwatchGrid.preload}
            onFocus={ColorSwatchGrid.preload}
            aria-label="Colors"
            aria-expanded={open}
            aria-haspopup="dialog"
            data-selected={open || undefined}
            onMouseDown={event => event.preventDefault()}
            onClick={() => handleOpenChange(!open)}
          >
            <span
              className="one-tb-color-glyph"
              data-text-color={hasText ? textColor : undefined}
              data-background-color={hasBg ? backgroundColor : undefined}
            >
              <BaselineIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
            </span>
            <ChevronDown size={NOTE_ICON_MICRO} strokeWidth={NOTE_ICON_STROKE} className="one-tb-chevron" aria-hidden="true" />
          </button>
        </Components.Generic.Popover.Trigger>
      </MenuTooltip>
      <Components.Generic.Popover.Content
        className="one-menu-surface bn-menu-dropdown bn-color-picker-dropdown one-color-popover"
        variant="panel-popover"
      >
        <ColorSwatchGrid
          scope={{ kind: "selection" }}
          autoFocus={open}
          onDone={opts => {
            handleOpenChange(false)
            if (opts?.restoreTrigger) {
              requestAnimationFrame(() => triggerRef.current?.focus())
            }
          }}
        />
      </Components.Generic.Popover.Content>
    </Components.Generic.Popover.Root>
  )
}

function SelectionAutoFormatButton({ eligibility }: { eligibility: ExecutableSelectionFormat }) {
  const api = useNoteActions()
  const ai = getAiCommandState({ actions: api, eligible: eligibility.eligible })
  if (!ai.visible || !api) return null

  const disabled = !ai.enabled
  const tooltip = ai.busy
    ? AI_LABELS.selectionBusy
    : eligibility.eligible
      ? `${AI_LABELS.selectionLong} · ${formatShortcut(NOTE_SHORTCUTS.formatSelection)}`
      : eligibility.reason || AI_LABELS.selectionUnavailable

  return (
    <>
      <span className="one-toolbar-sep" aria-hidden="true" />
      <MenuTooltip mainTooltip={tooltip}>
        <button
          type="button"
          className="one-tb-btn one-selection-format-btn"
          aria-label={AI_LABELS.selectionLong}
          data-disabled={disabled || undefined}
          aria-disabled={disabled || undefined}
          aria-busy={ai.busy || undefined}
          data-slot="selection-auto-format"
          onPointerEnter={api.preloadFormat}
          onFocus={api.preloadFormat}
          aria-keyshortcuts={ariaKeyshortcuts(NOTE_SHORTCUTS.formatSelection)}
          onMouseDown={event => event.preventDefault()}
          onPointerDown={(event: ReactPointerEvent<HTMLButtonElement>) => {
            if (ai.enabled) api.pointerDownSelection(event)
          }}
          onClick={event => {
            if (ai.enabled) api.formatSelection(event.currentTarget)
          }}
        >
          {ai.busy
            ? <><LoaderCircle size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} className="one-spin" aria-hidden="true" /><span>{AI_LABELS.selection}</span></>
            : <><SparklesIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" /><span>{AI_LABELS.selection}</span></>}
        </button>
      </MenuTooltip>
    </>
  )
}

// A host may render a fragment or a component that adds buttons after mount.
function hostMenuItems(root: HTMLDivElement | null) {
  if (!root) return
  const sync = () => {
    for (const button of root.querySelectorAll("button")) {
      button.setAttribute("role", "menuitem")
      button.tabIndex = -1
    }
  }
  sync()
  const observer = new MutationObserver(sync)
  observer.observe(root, { childList: true, subtree: true })
  return () => observer.disconnect()
}

/** Stable module-level toolbar so BlockNote's FormattingToolbarController never remounts it. */
function SelectionFormattingToolbar(_props: FormattingToolbarProps) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const Components = useComponentsContext()
  const surfaceState = useEditorSurfaceState(editor)
  const { onComment, toolbarItems, boundary, reposition } = useContext(ToolbarContext)
  const actions = useNoteActions()
  const justify = actions?.textJustify ?? "left"
  const { layout, width } = useToolbarLayout(boundary, reposition)
  const barRef = useRef<HTMLDivElement | null>(null)
  const subOpenRef = useRef(false)
  const onSubOpenChange = useCallback((open: boolean) => { subOpenRef.current = open }, [])
  const lastFocusTick = useRef(surfaceState.toolbarFocusTick)

  useLayoutEffect(() => {
    if (surfaceState.toolbarFocusTick === lastFocusTick.current) return
    lastFocusTick.current = surfaceState.toolbarFocusTick
    const firstBtn = getToolbarButtons(barRef.current)[0]
    firstBtn?.focus({ preventScroll: true })
  }, [surfaceState.toolbarFocusTick])

  const snapshot = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      const textBlocks = selectedTextBlocks(ed.prosemirrorState)
      const otherBlocks = textBlocks.length ? null : ed.getSelection()?.blocks ?? [ed.getTextCursorPosition().block]
      const styles = ed.getActiveStyles()
      const formatEligibility = detectExecutableSelectionFormat(ed.prosemirrorState)
      return {
        selectedBlocks: otherBlocks ?? textBlocks,
        hasInline: !otherBlocks || otherBlocks.some(block => block.content !== undefined),
        hasColors: selectionColorKinds(ed).length > 0,
        commentable: !!onComment && canComment(ed.prosemirrorState),
        styles: {
          bold: "bold" in styles,
          italic: "italic" in styles,
          underline: "underline" in styles,
          strike: "strike" in styles,
          code: "code" in styles,
          textColor: (styles.textColor as string | undefined) || "default",
          backgroundColor: (styles.backgroundColor as string | undefined) || "default",
        },
        linkActive: Boolean(selectedLinkUrl(ed.prosemirrorState)),
        linkDisabled: !canLinkSelection(ed),
        formatEligibility,
      }
    },
  })

  if (!Components) return null

  const Menu = Components.Generic.Menu
  const comment = () => {
    if (!editor.prosemirrorView.composing && canComment(editor.prosemirrorState)) onComment?.()
  }
  const onBarKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (subOpenRef.current) return
    if (layout !== "touch" && onComment && snapshot.commentable && isCommentShortcut(event.nativeEvent)) {
      event.preventDefault()
      comment()
      return
    }
    handleToolbarRovingKeyDown(barRef.current, event)
  }

  const onBarKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isComposingKey(event.nativeEvent, editor.prosemirrorView)) {
      event.stopPropagation()
      return
    }
    // Mantine's vertical navigation only includes its own Menu.Item elements.
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    const target = event.target
    if (!(target instanceof HTMLButtonElement)) return
    const menu = target.closest(".one-turn-into-menu")
    if (!menu?.querySelector(".one-tb-host")) return
    const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"))
      .filter(b => b.offsetParent && b.getAttribute("aria-disabled") !== "true")
    const index = buttons.indexOf(target)
    if (index < 0) return
    event.preventDefault()
    event.stopPropagation()
    buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus()
  }

  const alignment = layout === "touch" ? null : resolveAlignmentState(snapshot.selectedBlocks, justify)
  const AlignIcon = ALIGNMENTS.find(({ choice }) => alignment?.[choice])?.Icon ?? AlignLeftIcon
  const alignItems = alignment && <>
    <Menu.Label>Align</Menu.Label>
    {ALIGNMENTS.filter(({ choice }) => choice !== "justify" || justify !== "left").map(({ choice, label, Icon }) => (
      <Menu.Item key={choice} className="bn-menu-item" aria-disabled={!editor.isEditable || undefined} checked={alignment[choice]} icon={<Icon />}
        onClick={() => {
          if (!editor.isEditable || editor.prosemirrorView.composing) return
          const tr = createBlockAlignmentTransaction(editor.prosemirrorState, snapshot.selectedBlocks.map(b => b.id), choice, justify)
          dispatchEditableTransaction(editor, tr)
          editor.focus()
        }}>{label}</Menu.Item>
    ))}
  </>
  const host = toolbarItems && <div ref={layout === "wide" ? undefined : hostMenuItems} className="one-tb-host" onMouseDown={event => {
    if ((event.target as Element).closest("button")) event.preventDefault()
  }}>{toolbarItems}</div>
  const link = <SelectionLinkButton active={snapshot.linkActive} disabled={snapshot.linkDisabled} />
  const blockProps = { selectedBlocks: snapshot.selectedBlocks, layout, onSubOpenChange }

  return (
    <div
      ref={barRef}
      className="one-selection-bar-wrap"
      data-layout={layout}
      style={{ maxWidth: width }}
      aria-keyshortcuts="F10 Alt+F10"
      // Mantine's bar focuses this mark, or its first button, once focus enters. Keep focus where it went.
      onFocusCapture={({ target }) => {
        if (target instanceof HTMLButtonElement && !target.closest('[role="menu"]')) target.dataset.autofocus ??= "one-toolbar"
      }}
      onBlurCapture={({ target }) => {
        if (target.dataset.autofocus === "one-toolbar") delete target.dataset.autofocus
      }}
      onKeyDownCapture={onBarKeyDownCapture}
      onKeyDown={onBarKeyDown}
    >
      <Components.FormattingToolbar.Root className="bn-toolbar bn-formatting-toolbar one-selection-bar">
        {snapshot.hasInline && (
          <>
            <TurnIntoButton {...blockProps} />
            <span className="one-toolbar-sep" aria-hidden="true" />
            {(layout === "touch" ? TEXT_STYLES : TEXT_STYLES.slice(0, 3)).map(item => (
              <BasicFormatButton key={item.style} {...item} active={snapshot.styles[item.style]} />
            ))}
            {layout === "touch" ? <>
              <span className="one-toolbar-sep" aria-hidden="true" />
              {link}
              <span className="one-toolbar-sep" aria-hidden="true" />
            </> : (
              <ToolbarMenu name="more" label="More" trigger={<ChevronDown size={NOTE_ICON_COMPACT} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />}
                onSubOpenChange={onSubOpenChange}>
                {TEXT_STYLES.slice(3).map(({ style, label, Icon, shortcut }) => (
                  editor.schema.styleSchema[style]?.propSchema === "boolean" && (
                    <Menu.Item key={style} className="bn-menu-item" aria-disabled={!editor.isEditable || undefined} icon={<Icon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />}
                      checked={snapshot.styles[style]} onClick={() => toggleStyle(editor, style)}>
                      <span className="one-turn-into-row">
                        <span className="one-turn-into-label">{label}</span>
                        <kbd className="one-kbd">{formatShortcut(shortcut)}</kbd>
                      </span>
                    </Menu.Item>
                  )
                ))}
                <Menu.Item className="bn-menu-item" aria-disabled={!editor.isEditable || undefined} icon={<ClearIcon />} onClick={() => {
                  if (!editor.isEditable || editor.prosemirrorView.composing) return
                  dispatchEditableTransaction(editor, clearSelectionFormatting(editor.prosemirrorState))
                  editor.focus()
                }}>Clear formatting</Menu.Item>
                {layout !== "wide" && <>{alignItems}{host}</>}
              </ToolbarMenu>
            )}
            {snapshot.hasColors && <SelectionColorButton textColor={snapshot.styles.textColor} backgroundColor={snapshot.styles.backgroundColor}
              onSubOpenChange={onSubOpenChange} />}
            {layout !== "touch" && <>
              <span className="one-toolbar-sep" aria-hidden="true" />
              <TurnIntoButton {...blockProps} list />
              {layout === "wide" && alignment && <ToolbarMenu name="align" label="Align" trigger={<AlignIcon />}
                onSubOpenChange={onSubOpenChange} disabled={!editor.isEditable}>{alignItems}</ToolbarMenu>}
              <span className="one-toolbar-sep" aria-hidden="true" />
              {link}
            </>}
            <SelectionAutoFormatButton eligibility={snapshot.formatEligibility} />
            {layout !== "touch" && <>
              {layout === "wide" && host}
              {onComment && snapshot.commentable && <>
                <span className="one-toolbar-sep" aria-hidden="true" />
                <MenuTooltip mainTooltip="Comment" secondaryTooltip={formatShortcut(NOTE_SHORTCUTS.comment)}>
                  <button type="button" className="one-tb-btn" data-test="comment" aria-label="Comment"
                    aria-keyshortcuts={ariaKeyshortcuts(NOTE_SHORTCUTS.comment)}
                    onMouseDown={event => event.preventDefault()} onClick={comment}>
                    <MessageCircle size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
                  </button>
                </MenuTooltip>
              </>}
            </>}
          </>
        )}
        <TableCellMergeButton />
        <FileCaptionButton />
        <FileReplaceButton />
        <FileRenameButton />
        <FileDeleteButton />
        <FileDownloadButton />
        <FilePreviewButton />
      </Components.FormattingToolbar.Root>
    </div>
  )
}

/** Mounted inside `NoteEditorSurface` (which is rendered with `formattingToolbar={false}`). */
export function NoteFormattingToolbarController(props: SelectionToolbarProps) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const actions = useNoteActions()
  const surfaceStore = getEditorSurfaceStore(editor)
  const surfaceState = useEditorSurfaceState(editor)
  const toolbarTransition = useFloatingTransition("toolbar")
  const ownerTokenRef = useRef<number | undefined>(undefined)

  const dom = useEditorDOMElement()
  const barId = useId()
  const [focused, setFocused] = useState(() => editor.isFocused())

  // Keep BlockNote's selection eligibility intact while focus is in another field.
  useEffect(() => {
    if (!dom) return
    const doc = dom.ownerDocument
    const sync = () => setFocused(dom.contains(doc.activeElement) || !!doc.getElementById(barId)?.contains(doc.activeElement))
    const blur = (event: FocusEvent) => { if (!event.relatedTarget) sync() }
    sync()
    doc.addEventListener("focusin", sync)
    doc.addEventListener("focusout", blur)
    return () => {
      doc.removeEventListener("focusin", sync)
      doc.removeEventListener("focusout", blur)
    }
  }, [barId, dom])

  const formattingExt = useMemo(() => {
    try { return editor.getExtension(FormattingToolbarExtension) } catch { return undefined }
  }, [editor])

  useEffect(() => {
    if (!focused || !formattingExt?.store) return
    const sync = () => {
      const open = Boolean(formattingExt.store.state)
      if (open) {
        ownerTokenRef.current = surfaceStore.acquireSurface("selectionOpen")
      } else {
        surfaceStore.releaseSurface("selectionOpen", ownerTokenRef.current)
        ownerTokenRef.current = undefined
      }
    }
    sync()
    const stop = formattingExt.store.subscribe(sync)
    return () => {
      stop()
      surfaceStore.releaseSurface("selectionOpen", ownerTokenRef.current)
      ownerTokenRef.current = undefined
    }
  }, [focused, formattingExt, surfaceStore])

  useEffect(() => {
    const liveOwner = surfaceStore.getState().activeOwner
    if (
      formattingExt?.store?.state
      && liveOwner.kind !== null
      && liveOwner.kind !== "selectionOpen"
    ) {
      formattingExt.store.setState(false)
    }
  }, [formattingExt, surfaceState.activeOwner.kind, surfaceStore])

  const updatePosition = useRef<(() => void) | null>(null)
  const reposition = useCallback(() => updatePosition.current?.(), [])
  const floatingUIOptions = useMemo<FloatingUIOptions>(() => ({
    useFloatingOptions: {
      middleware: noteToolbarMiddleware(editor, 8, 8, { selection: true, boundary: props.boundary }),
      whileElementsMounted: props.boundary ? (_reference, _floating, update) => {
        updatePosition.current = update
        return () => { updatePosition.current = null }
      } : undefined,
    },
    useDismissProps: { outsidePress: false },
    elementProps: { id: barId },
    useTransitionStylesProps: toolbarTransition,
  }), [barId, editor, props.boundary, toolbarTransition])

  return <ToolbarContext.Provider value={props.boundary ? { ...props, reposition } : props}>
    {!actions && <NoteLinkToolbarController selectionOnly />}
    {focused && <FormattingToolbarController formattingToolbar={SelectionFormattingToolbar} floatingUIOptions={floatingUIOptions} />}
  </ToolbarContext.Provider>
}
