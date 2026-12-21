"use client"

/**
 * Selection bar (formatting toolbar). SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Fixed, always-mounted bar: [Turn into ▾] │ B I U S code │ link │ colour ▾ │ ✦ Format
 * (plus BlockNote's TableCellMerge and File* buttons when those block types are selected).
 * Alignment and Nest/Unnest live in the Block menu and on Tab.
 */
import { editorHasBlockWithType, isTableCellSelection, type Block } from "@blocknote/core"
import { FormattingToolbarExtension } from "@blocknote/core/extensions"
import {
  FileCaptionButton, FileDeleteButton, FileDownloadButton, FilePreviewButton, FileRenameButton, FileReplaceButton,
  FormattingToolbarController, TableCellMergeButton, useBlockNoteEditor, useComponentsContext, useEditorState, useExtension,
  type FloatingUIOptions, type FormattingToolbarProps,
} from "@blocknote/react"
import { Check, ChevronDown, Code2, Link2, LoaderCircle, SparklesIcon, Table2Icon } from "@phil8-li/open-icon-library/react"
import {
  useCallback, useEffect, useMemo, useRef, useState,
  type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent,
} from "react"
import { canTurnIntoBlocks, executeTurnIntoBlocks, turnIntoUpdateFor } from "./block-actions.ts"
import { ColorSwatchGrid } from "./lazy-menu.tsx"
import {
  BaselineIcon, BLOCK_TYPE_ICONS, BoldIcon, ItalicIcon, StrikethroughIcon, TextIcon, UnderlineIcon,
} from "./editor-icons.tsx"
import { getEditorSurfaceStore, useEditorSurfaceState } from "./editor-surface-state.ts"
import {
  AI_LABELS, ariaKeyshortcuts, blockTypeOf, formatShortcut, getAiCommandState, NOTE_BLOCK_TYPES,
  NOTE_ICON_COMPACT, NOTE_ICON_MICRO, NOTE_ICON_SIZE, NOTE_ICON_STROKE, NOTE_SHORTCUTS,
} from "./editor-ui.ts"
import { useFloatingTransition } from "./floating-position.ts"
import { detectExecutableSelectionFormat, type ExecutableSelectionFormat } from "./format-detector.ts"
import { MenuTooltip, noteToolbarMiddleware, requestSelectionLinkPopover } from "./link-toolbar.tsx"
import { useNoteActions } from "./note-actions.tsx"

type TextStyleName = "bold" | "italic" | "underline" | "strike" | "code"
type IconLike = ComponentType<{ size?: number | string; strokeWidth?: number; className?: string }>

const TEXT_STYLES: readonly { style: TextStyleName; label: string; shortcut: string; Icon: IconLike }[] = [
  { style: "bold", label: "Bold", shortcut: "Mod-b", Icon: BoldIcon },
  { style: "italic", label: "Italic", shortcut: "Mod-i", Icon: ItalicIcon },
  { style: "underline", label: "Underline", shortcut: "Mod-u", Icon: UnderlineIcon },
  { style: "strike", label: "Strike", shortcut: "Mod-Shift-s", Icon: StrikethroughIcon },
  { style: "code", label: "Code", shortcut: "Mod-e", Icon: Code2 },
]

const TURN_INTO_ENTRIES = NOTE_BLOCK_TYPES.filter(entry => entry.turnInto)

function TurnIntoButton({
  selectedBlocks,
  onSubOpenChange,
}: {
  selectedBlocks: readonly Block<any, any, any>[] // eslint-disable-line @typescript-eslint/no-explicit-any
  onSubOpenChange?: (open: boolean) => void
}) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const Components = useComponentsContext()
  const [open, setOpen] = useState(false)
  const [menuKey, setMenuKey] = useState(0)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const firstBlock = selectedBlocks[0]

  const availableEntries = useMemo(() => TURN_INTO_ENTRIES.filter(entry => {
    const propTypes = Object.fromEntries(
      Object.entries(entry.block.props ?? {}).map(([k, v]) => [k, typeof v]),
    ) as Record<string, "string" | "number" | "boolean">
    return editorHasBlockWithType(editor, entry.block.type, propTypes)
  }), [editor])

  const handleOpenChange = useCallback((next: boolean) => {
    setOpen(next)
    onSubOpenChange?.(next)
  }, [onSubOpenChange])

  // Stop Escape propagation while Turn into menu is open so first Escape closes ONLY the dropdown.
  useEffect(() => {
    if (!open) return
    const doc = editor.domElement?.ownerDocument ?? document
    const onCaptureEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      handleOpenChange(false)
      setMenuKey(k => k + 1)
      requestAnimationFrame(() => triggerRef.current?.focus())
    }
    doc.addEventListener("keydown", onCaptureEscape, true)
    return () => doc.removeEventListener("keydown", onCaptureEscape, true)
  }, [editor.domElement, handleOpenChange, open])

  if (!Components || !firstBlock) return null

  const currentCatalog = blockTypeOf(firstBlock)
  const canConvert = canTurnIntoBlocks(selectedBlocks) && availableEntries.length > 0
  const CurrentIcon = (currentCatalog
    ? BLOCK_TYPE_ICONS[currentCatalog.id]
    : firstBlock.type === "table" ? Table2Icon : TextIcon) as IconLike
  const currentTitle = currentCatalog?.title ?? (firstBlock.type === "table" ? "Table" : "Block")

  const convertTo = (entry: (typeof TURN_INTO_ENTRIES)[number]) => {
    if (!canConvert) return
    editor.focus()
    executeTurnIntoBlocks(editor, selectedBlocks.map(b => b.id), turnIntoUpdateFor(entry))
    handleOpenChange(false)
  }

  return (
    <Components.Generic.Menu.Root key={menuKey} position="bottom-start" onOpenChange={handleOpenChange}>
      <MenuTooltip
        mainTooltip={canConvert ? "Turn into" : "Turn into unavailable for selected blocks"}
        secondaryTooltip={canConvert ? currentTitle : undefined}
        disabled={open}
      >
        <Components.Generic.Menu.Trigger>
          <button
            ref={triggerRef}
            type="button"
            className="one-tb-btn one-tb-turn-into"
            data-test="turnInto"
            aria-label={`Turn into · ${currentTitle}`}
            data-disabled={!canConvert || undefined}
            aria-disabled={!canConvert || undefined}
            onMouseDown={event => event.preventDefault()}
            onClick={event => {
              if (!canConvert) {
                event.preventDefault()
                event.stopPropagation()
              }
            }}
          >
            <CurrentIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
            <ChevronDown size={NOTE_ICON_MICRO} strokeWidth={NOTE_ICON_STROKE} className="one-tb-chevron" aria-hidden="true" />
          </button>
        </Components.Generic.Menu.Trigger>
      </MenuTooltip>
      {canConvert && (
        <Components.Generic.Menu.Dropdown className="bn-menu-dropdown one-turn-into-menu">
          <Components.Generic.Menu.Label>Turn into</Components.Generic.Menu.Label>
          {availableEntries.map(entry => {
            const Icon = BLOCK_TYPE_ICONS[entry.id] as IconLike
            const isCurrent = currentCatalog?.id === entry.id && !firstBlock.props?.isToggleable
            const hint = entry.shortcut ? formatShortcut(entry.shortcut) : entry.markdown
            return (
              <Components.Generic.Menu.Item
                key={entry.id}
                className="bn-menu-item one-turn-into-item"
                icon={<Icon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />}
                checked={false}
                onClick={() => convertTo(entry)}
              >
                <span className="one-turn-into-row">
                  <span className="one-turn-into-label">{entry.title}</span>
                  {isCurrent && <Check size={NOTE_ICON_COMPACT} strokeWidth={NOTE_ICON_STROKE} className="one-turn-into-check" aria-hidden="true" />}
                  {hint && <kbd className="one-kbd">{hint}</kbd>}
                </span>
              </Components.Generic.Menu.Item>
            )
          })}
        </Components.Generic.Menu.Dropdown>
      )}
    </Components.Generic.Menu.Root>
  )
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
        className="one-tb-btn"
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
          editor.focus()
          editor.toggleStyles({ [style]: true } as any) // eslint-disable-line @typescript-eslint/no-explicit-any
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
  onSubOpenChange?: (open: boolean) => void
}) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const Components = useComponentsContext()
  const [open, setOpen] = useState(false)
  const [menuKey, setMenuKey] = useState(0)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  const handleOpenChange = useCallback((next: boolean) => {
    setOpen(next)
    onSubOpenChange?.(next)
  }, [onSubOpenChange])

  // Keep first Escape scoped to the Color popover and restore focus to the Colors trigger button.
  useEffect(() => {
    if (!open) return
    const doc = editor.domElement?.ownerDocument ?? document
    const onCaptureEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      handleOpenChange(false)
      setMenuKey(k => k + 1)
      requestAnimationFrame(() => triggerRef.current?.focus())
    }
    doc.addEventListener("keydown", onCaptureEscape, true)
    return () => doc.removeEventListener("keydown", onCaptureEscape, true)
  }, [editor.domElement, handleOpenChange, open])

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
        className="bn-menu-dropdown bn-color-picker-dropdown one-color-popover"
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

/** Stable module-level toolbar so BlockNote's FormattingToolbarController never remounts it. */
function SelectionFormattingToolbar(_props: FormattingToolbarProps) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const Components = useComponentsContext()
  const surfaceState = useEditorSurfaceState(editor)
  const barRef = useRef<HTMLDivElement | null>(null)
  const subOpenRef = useRef(false)
  const lastFocusTick = useRef(surfaceState.toolbarFocusTick)

  const getToolbarButtons = (root: HTMLElement | null): HTMLButtonElement[] => {
    if (!root) return []
    return Array.from(root.querySelectorAll<HTMLButtonElement>("button"))
      .filter(btn => btn.offsetParent !== null && !btn.disabled)
  }

  useEffect(() => {
    if (surfaceState.toolbarFocusTick === lastFocusTick.current) return
    lastFocusTick.current = surfaceState.toolbarFocusTick
    const firstBtn = getToolbarButtons(barRef.current)[0]
    firstBtn?.focus()
  }, [surfaceState.toolbarFocusTick])

  const snapshot = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      const selectedBlocks = ed.getSelection()?.blocks || [ed.getTextCursorPosition().block]
      const hasInline = Boolean(selectedBlocks.find(block => block.content !== undefined))
      const styles = ed.getActiveStyles()
      const linkUrl = ed.getSelectedLinkUrl()
      const tableCellSel = isTableCellSelection(ed.prosemirrorState.selection)
      const inLinkSchema = "link" in ed.schema.inlineContentSchema && ed.schema.inlineContentSchema.link === "link"
      const formatEligibility = detectExecutableSelectionFormat(ed.prosemirrorState)
      return {
        selectedBlocks,
        hasInline,
        styles: {
          bold: "bold" in styles,
          italic: "italic" in styles,
          underline: "underline" in styles,
          strike: "strike" in styles,
          code: "code" in styles,
          textColor: (styles.textColor as string | undefined) || "default",
          backgroundColor: (styles.backgroundColor as string | undefined) || "default",
        },
        linkActive: Boolean(linkUrl),
        linkDisabled: !ed.isEditable || !inLinkSchema || tableCellSel,
        formatEligibility,
      }
    },
  })

  if (!Components) return null

  const onBarKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (subOpenRef.current) return
    const key = event.key
    if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return
    const buttons = getToolbarButtons(barRef.current)
    if (!buttons.length) return
    const idx = event.target instanceof HTMLButtonElement ? buttons.indexOf(event.target) : -1
    if (idx < 0) return
    event.preventDefault()
    if (key === "ArrowRight") buttons[(idx + 1) % buttons.length]?.focus()
    else if (key === "ArrowLeft") buttons[(idx - 1 + buttons.length) % buttons.length]?.focus()
    else if (key === "Home") buttons[0]?.focus()
    else buttons[buttons.length - 1]?.focus()
  }

  return (
    <div
      ref={barRef}
      className="one-selection-bar-wrap"
      aria-keyshortcuts="F10 Alt+F10"
      onKeyDown={onBarKeyDown}
    >
      <Components.FormattingToolbar.Root className="bn-toolbar bn-formatting-toolbar one-selection-bar">
        {snapshot.hasInline && (
          <>
            <TurnIntoButton
              selectedBlocks={snapshot.selectedBlocks}
              onSubOpenChange={o => { subOpenRef.current = o }}
            />
            <span className="one-toolbar-sep" aria-hidden="true" />
            {TEXT_STYLES.map(({ style, label, shortcut, Icon }) => (
              <BasicFormatButton
                key={style}
                style={style}
                label={label}
                shortcut={shortcut}
                Icon={Icon}
                active={snapshot.styles[style]}
              />
            ))}
            <span className="one-toolbar-sep" aria-hidden="true" />
            <SelectionLinkButton active={snapshot.linkActive} disabled={snapshot.linkDisabled} />
            <span className="one-toolbar-sep" aria-hidden="true" />
            <SelectionColorButton
              textColor={snapshot.styles.textColor}
              backgroundColor={snapshot.styles.backgroundColor}
              onSubOpenChange={o => { subOpenRef.current = o }}
            />
            <SelectionAutoFormatButton eligibility={snapshot.formatEligibility} />
          </>
        )}
        <TableCellMergeButton />
        <FileCaptionButton />
        <FileReplaceButton />
        <FileRenameButton />
        <FileDeleteButton />
        <FileDownloadButton />
        <FilePreviewButton />
        <span className="one-selection-bar-hint" aria-hidden="true">
          <kbd className="one-kbd">F10</kbd>
        </span>
      </Components.FormattingToolbar.Root>
    </div>
  )
}

/** Mounted inside `NoteEditorSurface` (which is rendered with `formattingToolbar={false}`). */
export function NoteFormattingToolbarController() {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const surfaceStore = getEditorSurfaceStore(editor)
  const surfaceState = useEditorSurfaceState(editor)
  const toolbarTransition = useFloatingTransition("toolbar")
  const ownerTokenRef = useRef<number | undefined>(undefined)

  const formattingExt = useMemo(() => {
    try { return editor.getExtension(FormattingToolbarExtension) } catch { return undefined }
  }, [editor])

  useEffect(() => {
    if (!formattingExt?.store) return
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
  }, [formattingExt, surfaceStore])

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

  const floatingUIOptions = useMemo<FloatingUIOptions>(() => ({
    useFloatingOptions: {
      middleware: noteToolbarMiddleware(editor),
    },
    useTransitionStylesProps: toolbarTransition,
  }), [editor, toolbarTransition])

  return <FormattingToolbarController formattingToolbar={SelectionFormattingToolbar} floatingUIOptions={floatingUIOptions} />
}
