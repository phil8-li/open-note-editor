"use client"

/**
 * Selection bar (formatting toolbar). SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Fixed, always-mounted bar: [Turn into ▾] │ B I U S code │ link │ colour ▾ │ ✦ Format
 * (plus BlockNote's TableCellMerge and File* buttons when those block types are selected).
 * Alignment and Nest/Unnest live in the Block menu and on Tab.
 */
import { editorHasBlockWithType, isTableCellSelection, type Block } from "@blocknote/core"
import {
  FileCaptionButton, FileDeleteButton, FileDownloadButton, FilePreviewButton, FileRenameButton, FileReplaceButton,
  FormattingToolbarController, TableCellMergeButton, useBlockNoteEditor, useComponentsContext, useEditorState,
  type FloatingUIOptions, type FormattingToolbarProps,
} from "@blocknote/react"
import { Check, ChevronDown, Code2, Link2, SparklesIcon, Table2Icon } from "@phil8-li/open-icon-library/react"
import { useCallback, useMemo, useState, type ComponentType, type PointerEvent as ReactPointerEvent } from "react"
import { ColorSwatchGrid } from "./color-menu.tsx"
import {
  BaselineIcon, BLOCK_TYPE_ICONS, BoldIcon, ItalicIcon, StrikethroughIcon, TextIcon, UnderlineIcon,
} from "./editor-icons.tsx"
import {
  AI_LABELS, ariaKeyshortcuts, blockTypeOf, floatingTransition, formatShortcut, NOTE_BLOCK_TYPES, NOTE_ICON_SIZE,
  NOTE_ICON_STROKE, NOTE_SHORTCUTS,
} from "./editor-ui.ts"
import { detectSelectionFormatOpportunity } from "./format-detector.ts"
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

function TurnIntoButton({ selectedBlocks }: { selectedBlocks: readonly Block<any, any, any>[] }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const Components = useComponentsContext()
  const [open, setOpen] = useState(false)
  const firstBlock = selectedBlocks[0]

  const availableEntries = useMemo(() => TURN_INTO_ENTRIES.filter(entry => {
    const propTypes = Object.fromEntries(
      Object.entries(entry.block.props ?? {}).map(([k, v]) => [k, typeof v]),
    ) as Record<string, "string" | "number" | "boolean">
    return editorHasBlockWithType(editor, entry.block.type, propTypes)
  }), [editor])

  if (!Components || !firstBlock) return null

  const currentCatalog = blockTypeOf(firstBlock)
  const canConvert = firstBlock.type !== "table" && availableEntries.length > 0
  const CurrentIcon = (currentCatalog
    ? BLOCK_TYPE_ICONS[currentCatalog.id]
    : firstBlock.type === "table" ? Table2Icon : TextIcon) as IconLike
  const currentTitle = currentCatalog?.title ?? (firstBlock.type === "table" ? "Table" : "Block")

  const convertTo = (entry: (typeof TURN_INTO_ENTRIES)[number]) => {
    editor.focus()
    editor.transact(() => {
      for (const block of selectedBlocks) {
        const nextProps = entry.block.type === "heading"
          ? { level: entry.block.props?.level, isToggleable: false }
          : entry.block.props
        editor.updateBlock(block, {
          type: entry.block.type as any, // eslint-disable-line @typescript-eslint/no-explicit-any
          props: nextProps as any, // eslint-disable-line @typescript-eslint/no-explicit-any
        })
      }
    })
  }

  return (
    <Components.Generic.Menu.Root position="bottom-start" onOpenChange={setOpen}>
      <MenuTooltip mainTooltip="Turn into" secondaryTooltip={currentTitle} disabled={open}>
        <Components.Generic.Menu.Trigger>
          <button
            type="button"
            className="one-tb-btn one-tb-turn-into"
            data-test="turnInto"
            aria-label={`Turn into · ${currentTitle}`}
            disabled={!canConvert}
            data-disabled={!canConvert || undefined}
            aria-disabled={!canConvert || undefined}
            onMouseDown={event => event.preventDefault()}
          >
            <CurrentIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
            <ChevronDown size={11} strokeWidth={NOTE_ICON_STROKE} className="one-tb-chevron" aria-hidden="true" />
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
                  {isCurrent && <Check size={14} strokeWidth={NOTE_ICON_STROKE} className="one-turn-into-check" aria-hidden="true" />}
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
        disabled={disabled}
        data-disabled={disabled || undefined}
        aria-disabled={disabled || undefined}
        onMouseDown={event => event.preventDefault()}
        onClick={() => {
          if (disabled) return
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
        disabled={disabled}
        data-disabled={disabled || undefined}
        aria-disabled={disabled || undefined}
        onMouseDown={event => event.preventDefault()}
        onClick={() => {
          if (!disabled) requestSelectionLinkPopover(editor)
        }}
      >
        <Link2 size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
      </button>
    </MenuTooltip>
  )
}

function SelectionColorButton({ textColor, backgroundColor }: { textColor: string; backgroundColor: string }) {
  const Components = useComponentsContext()
  const [open, setOpen] = useState(false)
  if (!Components) return null

  const hasText = textColor && textColor !== "default"
  const hasBg = backgroundColor && backgroundColor !== "default"

  return (
    <Components.Generic.Popover.Root open={open} onOpenChange={setOpen} position="bottom-start">
      <MenuTooltip mainTooltip="Colors" disabled={open}>
        <Components.Generic.Popover.Trigger>
          <button
            type="button"
            className="one-tb-btn one-tb-color"
            data-test="colors"
            aria-label="Colors"
            aria-expanded={open}
            aria-haspopup="dialog"
            data-selected={open || undefined}
            onMouseDown={event => event.preventDefault()}
            onClick={() => setOpen(current => !current)}
          >
            <span
              className="one-tb-color-glyph"
              data-text-color={hasText ? textColor : undefined}
              data-background-color={hasBg ? backgroundColor : undefined}
            >
              <BaselineIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
            </span>
            <ChevronDown size={11} strokeWidth={NOTE_ICON_STROKE} className="one-tb-chevron" aria-hidden="true" />
          </button>
        </Components.Generic.Popover.Trigger>
      </MenuTooltip>
      <Components.Generic.Popover.Content
        className="bn-menu-dropdown bn-color-picker-dropdown one-color-popover"
        variant="panel-popover"
      >
        <ColorSwatchGrid scope={{ kind: "selection" }} onDone={() => setOpen(false)} />
      </Components.Generic.Popover.Content>
    </Components.Generic.Popover.Root>
  )
}

function SelectionAutoFormatButton({ canFormat }: { canFormat: boolean }) {
  const api = useNoteActions()
  if (!api?.ai || !api.editable) return null

  const disabled = api.busy || !canFormat
  const tooltip = api.busy
    ? AI_LABELS.selectionBusy
    : canFormat
      ? `${AI_LABELS.selectionLong} · ${formatShortcut(NOTE_SHORTCUTS.formatSelection)}`
      : AI_LABELS.selectionUnavailable

  return (
    <>
      <span className="one-toolbar-sep" aria-hidden="true" />
      <MenuTooltip mainTooltip={tooltip}>
        <button
          type="button"
          className="one-tb-btn one-selection-format-btn"
          aria-label={AI_LABELS.selectionLong}
          disabled={disabled}
          data-disabled={disabled || undefined}
          aria-disabled={disabled || undefined}
          data-slot="selection-auto-format"
          aria-keyshortcuts={ariaKeyshortcuts(NOTE_SHORTCUTS.formatSelection)}
          onMouseDown={event => event.preventDefault()}
          onPointerDown={(event: ReactPointerEvent<HTMLButtonElement>) => {
            if (!disabled) api.pointerDownSelection(event)
          }}
          onClick={event => {
            if (!disabled) api.formatSelection(event.currentTarget)
          }}
        >
          <SparklesIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
          <span>{AI_LABELS.selection}</span>
        </button>
      </MenuTooltip>
    </>
  )
}

/** Stable module-level toolbar so BlockNote's FormattingToolbarController never remounts it. */
function SelectionFormattingToolbar(_props: FormattingToolbarProps) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const Components = useComponentsContext()

  const snapshot = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      const selectedBlocks = ed.getSelection()?.blocks || [ed.getTextCursorPosition().block]
      const hasInline = Boolean(selectedBlocks.find(block => block.content !== undefined))
      const styles = ed.getActiveStyles()
      const linkUrl = ed.getSelectedLinkUrl()
      const tableCellSel = isTableCellSelection(ed.prosemirrorState.selection)
      const inLinkSchema = "link" in ed.schema.inlineContentSchema && ed.schema.inlineContentSchema.link === "link"
      const canFormat = Boolean(detectSelectionFormatOpportunity(ed.prosemirrorState))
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
        canFormat,
      }
    },
  })

  if (!Components) return null

  return (
    <Components.FormattingToolbar.Root className="bn-toolbar bn-formatting-toolbar one-selection-bar">
      {snapshot.hasInline && (
        <>
          <TurnIntoButton selectedBlocks={snapshot.selectedBlocks} />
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
          <SelectionColorButton textColor={snapshot.styles.textColor} backgroundColor={snapshot.styles.backgroundColor} />
          <SelectionAutoFormatButton canFormat={snapshot.canFormat} />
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
  )
}

/** Mounted inside `NoteEditorSurface` (which is rendered with `formattingToolbar={false}`). */
export function NoteFormattingToolbarController() {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any

  const floatingUIOptions = useMemo<FloatingUIOptions>(() => ({
    useFloatingOptions: {
      middleware: noteToolbarMiddleware(editor),
    },
    useTransitionStylesProps: floatingTransition("toolbar"),
  }), [editor])

  return <FormattingToolbarController formattingToolbar={SelectionFormattingToolbar} floatingUIOptions={floatingUIOptions} />
}
