"use client"

/**
 * Insert (slash) menu. SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Adapts BlockNote's keyed slash items to `NOTE_BLOCK_TYPES` catalog order, merges rare items on
 * non-empty queries, appends "✦ Format note with AI" when AI is active, and renders 32px single-line
 * rows with active-row description, empty state and footer hint.
 */
import { getDefaultSlashMenuItems, SuggestionMenu as SuggestionMenuExtension, type DefaultSuggestionItem } from "@blocknote/core/extensions"
import {
  SuggestionMenuController, useBlockNoteEditor, useExtension, useExtensionState, type SuggestionMenuProps,
} from "@blocknote/react"
import { Smile, SparklesIcon } from "@phil8-li/open-icon-library/react"
import { createElement, useCallback, useEffect, useMemo, useRef, type ComponentType } from "react"
import { BLOCK_TYPE_ICONS, Heading1Icon, Heading2Icon, Heading3Icon, TextIcon } from "./editor-icons.tsx"
import {
  AI_LABELS, floatingTransition, formatShortcut, isApplePlatform, matchesBlockType, NOTE_BLOCK_TYPES, NOTE_ICON_SIZE,
  NOTE_ICON_STROKE, NOTE_SHORTCUTS, type NoteBlockTypeGroup, type NoteBlockTypeId,
} from "./editor-ui.ts"
import { MenuTooltip, noteSlashMiddleware } from "./link-toolbar.tsx"
import { useNoteActions } from "./note-actions.tsx"

// ---------------------------------------------------------------------------------------------
// Typed key adapter (BlockNote item.key <-> catalog) & rare-item icons
// ---------------------------------------------------------------------------------------------

export const CATALOG_TO_BN_KEY: Record<NoteBlockTypeId, DefaultSuggestionItem["key"]> = {
  paragraph: "paragraph",
  heading1: "heading",
  heading2: "heading_2",
  heading3: "heading_3",
  bulletListItem: "bullet_list",
  numberedListItem: "numbered_list",
  checkListItem: "check_list",
  quote: "quote",
  codeBlock: "code_block",
  toggleListItem: "toggle_list",
  divider: "divider",
  table: "table",
  image: "image",
  video: "video",
  audio: "audio",
  file: "file",
}

const GROUP_LABELS: Record<NoteBlockTypeGroup, string> = {
  text: "Blocks",
  structure: "Structure",
  media: "Media",
}

const EXTRA_SHORTCUTS: Record<string, string> = {
  heading_4: "Mod-Alt-4",
  heading_5: "Mod-Alt-5",
  heading_6: "Mod-Alt-6",
}

type IconLike = ComponentType<{ size?: number | string; strokeWidth?: number; className?: string }>

function rareHeadingIcon(name: string, tail: readonly [string, ...string[]]): IconLike {
  return function RareHeading({ size = NOTE_ICON_SIZE, strokeWidth = NOTE_ICON_STROKE, ...props }) {
    return createElement("svg", {
      xmlns: "http://www.w3.org/2000/svg",
      viewBox: "0 0 24 24",
      width: size,
      height: size,
      fill: "none",
      stroke: "currentColor",
      strokeWidth,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "data-icon": name,
      "aria-hidden": true,
      ...props,
    },
      createElement("path", { d: "M4 12h8" }),
      createElement("path", { d: "M4 18V6" }),
      createElement("path", { d: "M12 18V6" }),
      ...tail.map((d, i) => createElement("path", { key: i, d })),
    )
  }
}

const Heading4Icon = rareHeadingIcon("heading-4", ["M17 10v4h4", "M21 10v8"])
const Heading5Icon = rareHeadingIcon("heading-5", ["M17 13v-3h4", "M17 17.7c.4.2.8.3 1.3.3 1.5 0 2.7-1.1 2.7-2.5S19.8 13 18.3 13H17"])
const Heading6Icon = rareHeadingIcon("heading-6", ["M17 15a2 2 0 1 0 4 0 2 2 0 1 0-4 0", "M20 10c-2 2-3 3.5-3 5"])

const EXTRA_KEY_ICONS: Record<string, IconLike> = {
  heading_4: Heading4Icon,
  heading_5: Heading5Icon,
  heading_6: Heading6Icon,
  toggle_heading: Heading1Icon,
  toggle_heading_2: Heading2Icon,
  toggle_heading_3: Heading3Icon,
  emoji: Smile,
}

export type SlashMenuItem = {
  key: string
  title: string
  subtext: string
  group: string
  hint?: string
  iconKind: "catalog" | "extra" | "ai"
  catalogId?: NoteBlockTypeId
  aliases: readonly string[]
  onItemClick: () => void
}

function matchesTerms(terms: readonly string[], query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return terms.some(term => {
    const lower = term.toLowerCase()
    return lower.startsWith(q) || lower.split(/\s+/).some(word => word.startsWith(q))
  })
}

/**
 * Pure item builder keyed on BlockNote `DefaultSuggestionItem["key"]`.
 * - Featured `NOTE_BLOCK_TYPES` come first in catalog order (using `aliases` + `markdown` triggers).
 * - Non-empty queries merge remaining schema items (H4–6, toggle headings, emoji, …) in "More".
 * - When `hasAi` is true, appends `"Format note with AI"` last (or when matching a query).
 */
export function buildSlashMenuItems({
  defaultItems,
  query,
  hasAi,
  onFormatNote,
  isApple = isApplePlatform(),
}: {
  defaultItems: readonly DefaultSuggestionItem[]
  query: string
  hasAi: boolean
  onFormatNote?: () => void
  isApple?: boolean
}): SlashMenuItem[] {
  const byKey = new Map(defaultItems.map(item => [item.key, item]))
  const usedKeys = new Set<string>()
  const trimmed = query.trim()
  const items: SlashMenuItem[] = []

  for (const entry of NOTE_BLOCK_TYPES) {
    const bnKey = CATALOG_TO_BN_KEY[entry.id]
    const bnItem = byKey.get(bnKey)
    if (!bnItem) continue
    usedKeys.add(bnKey)
    const searchOk = !trimmed
      || matchesBlockType(entry, trimmed)
      || (entry.markdown ? entry.markdown.toLowerCase() === trimmed.toLowerCase() : false)
      || (bnItem.aliases ? matchesTerms(bnItem.aliases, trimmed) : false)
    if (!searchOk) continue
    const hint = entry.markdown ?? (entry.shortcut ? formatShortcut(entry.shortcut, isApple) : undefined)
    items.push({
      key: bnKey,
      title: entry.title,
      subtext: bnItem.subtext ?? "",
      group: GROUP_LABELS[entry.group],
      hint,
      iconKind: "catalog",
      catalogId: entry.id,
      aliases: [...entry.aliases, ...(bnItem.aliases ?? [])],
      onItemClick: bnItem.onItemClick,
    })
  }

  if (trimmed) {
    for (const bnItem of defaultItems) {
      if (usedKeys.has(bnItem.key)) continue
      const terms = [bnItem.title, ...(bnItem.aliases ?? [])]
      if (!matchesTerms(terms, trimmed)) continue
      const chord = EXTRA_SHORTCUTS[bnItem.key]
      items.push({
        key: bnItem.key,
        title: bnItem.title,
        subtext: bnItem.subtext ?? "",
        group: "More",
        hint: chord ? formatShortcut(chord, isApple) : undefined,
        iconKind: "extra",
        aliases: bnItem.aliases ?? [],
        onItemClick: bnItem.onItemClick,
      })
    }
  }

  if (hasAi) {
    const aiAliases = ["ai", "format", "auto-format", "autoformat", "format note"]
    if (!trimmed || matchesTerms([AI_LABELS.insert, ...aiAliases], trimmed)) {
      items.push({
        key: "one_format_ai",
        title: AI_LABELS.insert,
        subtext: "Structure raw notes into headings, paragraphs and lists",
        group: "AI",
        hint: formatShortcut(NOTE_SHORTCUTS.formatNote, isApple),
        iconKind: "ai",
        aliases: aiAliases,
        onItemClick: () => { onFormatNote?.() },
      })
    }
  }

  return items
}

function renderSlashIcon(item: SlashMenuItem) {
  if (item.iconKind === "ai") {
    return <SparklesIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} className="one-slash-ai-icon" aria-hidden="true" />
  }
  if (item.iconKind === "catalog" && item.catalogId) {
    const Icon = BLOCK_TYPE_ICONS[item.catalogId] as IconLike
    return <Icon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
  }
  const ExtraIcon = EXTRA_KEY_ICONS[item.key] ?? TextIcon
  return <ExtraIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
}

// ---------------------------------------------------------------------------------------------
// Custom SuggestionMenu UI
// ---------------------------------------------------------------------------------------------

const suggestionItemId = (index: number) => `bn-suggestion-menu-item-${index}`

function NoteSlashMenu(props: SuggestionMenuProps<SlashMenuItem>) {
  const { items, loadingState, selectedIndex, onItemClick } = props
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const suggestionMenu = useExtension(SuggestionMenuExtension)
  const menuState = useExtensionState(SuggestionMenuExtension)
  const actions = useNoteActions()
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])

  const query = menuState?.query ?? ""

  useEffect(() => {
    if (selectedIndex === undefined) return
    const el = itemRefs.current[selectedIndex]
    el?.scrollIntoView({ block: "nearest" })
  }, [selectedIndex, items.length])

  const groupedRows = useMemo(() => {
    const nodes: React.ReactNode[] = []
    let currentGroup: string | undefined
    items.forEach((item, index) => {
      if (item.group !== currentGroup) {
        currentGroup = item.group
        nodes.push(
          <div key={`g:${currentGroup}`} className="bn-suggestion-menu-label one-slash-group" role="presentation">
            {currentGroup}
          </div>,
        )
      }
      const isSelected = index === selectedIndex
      nodes.push(
        <MenuTooltip
          key={item.key}
          mainTooltip={item.subtext || item.title}
          secondaryTooltip={item.hint}
          placement="right"
          fullWidth={true}
        >
          <button
            ref={el => { itemRefs.current[index] = el }}
            id={suggestionItemId(index)}
            type="button"
            role="option"
            className="bn-suggestion-menu-item one-slash-item"
            aria-selected={isSelected || undefined}
            aria-description={item.subtext || undefined}
            data-ai={item.iconKind === "ai" ? "" : undefined}
            onMouseDown={event => event.preventDefault()}
            onClick={() => onItemClick?.(item)}
          >
            <span className="one-slash-icon">{renderSlashIcon(item)}</span>
            <span className="one-slash-label">{item.title}</span>
            {isSelected && item.subtext && (
              <span className="one-slash-desc">{item.subtext}</span>
            )}
            {item.hint && <kbd className="one-kbd one-slash-hint">{item.hint}</kbd>}
          </button>
        </MenuTooltip>,
      )
    })
    return nodes
  }, [items, onItemClick, selectedIndex])

  const showEmpty = items.length === 0 && (loadingState === "loaded" || loadingState === "loading")

  return (
    <div id="bn-suggestion-menu" className="bn-suggestion-menu one-slash-menu" role="listbox" aria-label="Insert block">
      <div className="one-slash-list">
        {groupedRows}
        {showEmpty && (
          <div className="one-slash-empty">
            <div className="one-slash-empty-title">No block named “{query}”</div>
            <button
              type="button"
              className="bn-suggestion-menu-item one-slash-item"
              aria-label="Keep as text (Esc)"
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                suggestionMenu.closeMenu()
                editor.focus()
              }}
            >
              <span className="one-slash-icon">
                <TextIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} aria-hidden="true" />
              </span>
              <span className="one-slash-label">Keep as text</span>
              <kbd className="one-kbd one-slash-hint">Esc</kbd>
            </button>
            {actions?.ai && actions.editable && (
              <button
                type="button"
                className="bn-suggestion-menu-item one-slash-item"
                data-ai=""
                disabled={actions.busy}
                onMouseDown={event => event.preventDefault()}
                onClick={() => {
                  suggestionMenu.closeMenu()
                  suggestionMenu.clearQuery()
                  if (!actions.busy) actions.formatNote()
                }}
              >
                <span className="one-slash-icon">
                  <SparklesIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} className="one-slash-ai-icon" aria-hidden="true" />
                </span>
                <span className="one-slash-label">{AI_LABELS.insert}</span>
                <kbd className="one-kbd one-slash-hint">{formatShortcut(NOTE_SHORTCUTS.formatNote)}</kbd>
              </button>
            )}
          </div>
        )}
      </div>
      <div className="one-slash-footer" aria-hidden="true">↑↓ to move · ↵ to insert · Esc to close</div>
    </div>
  )
}

/** Mounted inside `NoteEditorSurface` (which is rendered with `slashMenu={false}`). */
export function NoteSlashMenuController() {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const actions = useNoteActions()
  const actionsRef = useRef(actions)
  actionsRef.current = actions

  const getItems = useCallback(async (query: string) => {
    const defaultItems = getDefaultSlashMenuItems(editor)
    const current = actionsRef.current
    return buildSlashMenuItems({
      defaultItems,
      query,
      hasAi: Boolean(current?.ai && current.editable),
      onFormatNote: () => {
        if (!actionsRef.current?.busy) actionsRef.current?.formatNote()
      },
    })
  }, [editor])

  const floatingUIOptions = useMemo(() => ({
    useFloatingOptions: {
      placement: "bottom-start" as const,
      middleware: noteSlashMiddleware(editor),
    },
    useTransitionStylesProps: floatingTransition("menu"),
  }), [editor])

  return (
    <SuggestionMenuController
      triggerCharacter="/"
      getItems={getItems}
      onItemClick={item => item.onItemClick()}
      suggestionMenuComponent={NoteSlashMenu}
      shouldOpen={state => !state.selection.$from.parent.type.isInGroup("tableContent")}
      floatingUIOptions={floatingUIOptions}
    />
  )
}
