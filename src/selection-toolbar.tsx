"use client"

/**
 * Selection bar (formatting toolbar). SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Foundation: today's toolbar (BlockNote default items + Auto-format), moved out of
 * note-editor.tsx and reading AI actions from `useNoteActions()`.
 */
import {
  FormattingToolbar, FormattingToolbarController, getFormattingToolbarItems, useBlockNoteEditor, useComponentsContext,
  useEditorSelectionChange, type FormattingToolbarProps,
} from "@blocknote/react"
import { SparklesIcon } from "@phil8-li/open-icon-library/react"
import { useCallback, useState, type ComponentType, type PointerEvent as ReactPointerEvent } from "react"
import { ariaKeyshortcuts, formatShortcut, NOTE_SHORTCUTS } from "./editor-ui.ts"
import { detectSelectionFormatOpportunity } from "./format-detector.ts"
import { useNoteActions } from "./note-actions.tsx"

/** Stable module-level toolbar so BlockNote's FormattingToolbarController never remounts it. */
function SelectionFormattingToolbar(props: FormattingToolbarProps) {
  return <FormattingToolbar {...props}>
    {getFormattingToolbarItems(props.blockTypeSelectItems)}
    <SelectionAutoFormatButton />
  </FormattingToolbar>
}

function SelectionAutoFormatButton() {
  const api = useNoteActions()
  const editor = useBlockNoteEditor()
  const Components = useComponentsContext()
  const read = useCallback(() => Boolean(detectSelectionFormatOpportunity(editor.prosemirrorState)), [editor])
  const [canFormat, setCanFormat] = useState(read)
  const onSelectionChange = useCallback(() => setCanFormat(read()), [read])
  useEditorSelectionChange(onSelectionChange, editor)
  if (!api?.ai || !api.editable || !Components || !canFormat) return null
  // BlockNote's toolbar button forwards extra props (data-slot, pointer handlers) to its root button.
  const ToolbarButton = Components.FormattingToolbar.Button as unknown as ComponentType<Record<string, unknown>>
  return <>
    <span className="one-toolbar-sep" aria-hidden="true" />
    <ToolbarButton
      className="one-selection-format-btn"
      label="Auto-format selected text"
      mainTooltip="Auto-format selection"
      secondaryTooltip={formatShortcut(NOTE_SHORTCUTS.formatSelection)}
      isDisabled={api.busy}
      data-slot="selection-auto-format"
      aria-keyshortcuts={ariaKeyshortcuts("Mod-Shift-F")}
      onPointerDown={(event: ReactPointerEvent<HTMLElement>) => api.pointerDownSelection(event)}
      onClick={(event: { currentTarget: EventTarget | null }) => {
        api.formatSelection(event.currentTarget instanceof HTMLElement ? event.currentTarget : null)
      }}
    >
      <SparklesIcon size={16} />
      <span>Auto-format</span>
    </ToolbarButton>
  </>
}

/** Mounted inside `NoteEditorSurface` (which is rendered with `formattingToolbar={false}`). */
export function NoteFormattingToolbarController() {
  return <FormattingToolbarController formattingToolbar={SelectionFormattingToolbar} />
}
