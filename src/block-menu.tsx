"use client"

/**
 * Block actions menu (grip click, Mod+/ from the caret, Enter on a selected block) and
 * keyboard-anchored popover host. SEAM owned by pkg:block-menu (one-design/SPEC.md §2, §7).
 * Renders inside BlockNote's `Components.Generic.Menu.Dropdown` so it inherits shared menu styling.
 */
import type { Block } from "@blocknote/core"
import { SideMenuExtension } from "@blocknote/core/extensions"
import {
  GenericPopover,
  TableColumnHeaderItem,
  TableRowHeaderItem,
  useBlockNoteEditor,
  useComponentsContext,
  useDictionary,
  useEditorState,
  useExtension,
  useExtensionState,
  type ComponentProps,
  type FloatingUIOptions,
  type GenericPopoverReference,
} from "@blocknote/react"
import { closeHistory } from "@tiptap/pm/history"
import { ArrowUp, CopyIcon, FileTextIcon, PaletteIcon, SparklesIcon, Trash2 } from "@phil8-li/open-icon-library/react"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react"
import {
  canMoveBlocksDownInDoc,
  canMoveBlocksUpInDoc,
  canNestBlocksInDoc,
  canTurnIntoBlocks,
  canUnnestBlocksInDoc,
  createDuplicateBlocksTransaction,
  findBlockOpportunity,
  findDeletionFallbackBlockId,
  formatDeleteLabel,
  formatTurnIntoTooltip,
  isTurnIntoMatch,
  resolveAlignmentState,
  resolveTargetBlocks,
  TURN_INTO_BLOCK_TYPES,
  turnIntoUpdateFor,
  type BlockLike,
} from "./block-actions.ts"
import { ColorSwatchGrid } from "./color-menu.tsx"
import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowDownIcon,
  BLOCK_TYPE_ICONS,
  IndentIcon,
  OutdentIcon,
} from "./editor-icons.tsx"
import {
  ariaKeyshortcuts,
  floatingTransition,
  formatShortcut,
  NOTE_ICON_SIZE,
  NOTE_ICON_STROKE,
  NOTE_SHORTCUTS,
} from "./editor-ui.ts"
import { detectFormatOpportunities, type FormatOpportunity } from "./format-detector.ts"
import { createNoteKeyboardExtension } from "./keyboard.ts"
import { useNoteActions } from "./note-actions.tsx"

type ExtendedMenuItemProps = Omit<ComponentProps["Generic"]["Menu"]["Item"], "onClick"> & {
  disabled?: boolean
  "aria-disabled"?: boolean
  "aria-pressed"?: boolean
  "aria-keyshortcuts"?: string
  onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => void
  onPointerDown?: (event: ReactPointerEvent<HTMLButtonElement>) => void
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall back to execCommand when Clipboard API permission is restricted.
  }
  try {
    const area = document.createElement("textarea")
    area.value = text
    area.setAttribute("readonly", "")
    area.style.position = "fixed"
    area.style.opacity = "0"
    area.style.pointerEvents = "none"
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand("copy")
    area.remove()
    return ok
  } catch {
    return false
  }
}

function firstLineRectOfBlock(blockOuter: HTMLElement): DOMRect {
  const content = blockOuter.querySelector<HTMLElement>(".bn-block-content") ?? blockOuter
  const contentRect = content.getBoundingClientRect()
  const type = content.getAttribute("data-content-type")
  const doc = blockOuter.ownerDocument

  let firstRect: DOMRect | null = null
  const inline = content.querySelector<HTMLElement>(".bn-inline-content")
  if (inline && typeof doc.createRange === "function") {
    const range = doc.createRange()
    range.selectNodeContents(inline)
    const rects = Array.from(range.getClientRects()).filter(r => r.width > 0.5 || r.height > 0.5)
    if (rects.length) {
      firstRect = rects[0]
    } else {
      const inlineRect = inline.getBoundingClientRect()
      const lh = Number.parseFloat(getComputedStyle(inline).lineHeight)
      firstRect = new DOMRect(
        inlineRect.left,
        inlineRect.top,
        inlineRect.width,
        Number.isFinite(lh) && lh > 0 ? lh : Math.min(inlineRect.height || 26, 36),
      )
    }
  } else if (type === "codeBlock") {
    const pre = content.querySelector<HTMLElement>("pre") ?? content
    const preRect = pre.getBoundingClientRect()
    const style = getComputedStyle(pre)
    const padTop = Number.parseFloat(style.paddingTop) || 0
    const lh = Number.parseFloat(style.lineHeight) || 22
    firstRect = new DOMRect(contentRect.left, preRect.top + padTop, contentRect.width, lh)
  } else if (type === "table") {
    const row = content.querySelector<HTMLElement>("tr")
    if (row) firstRect = row.getBoundingClientRect()
  }

  const lineTop = firstRect ? firstRect.top : contentRect.top
  const lineHeight = firstRect ? Math.max(firstRect.height, 16) : Math.min(contentRect.height || 26, 36)
  return new DOMRect(contentRect.left, lineTop, Math.max(contentRect.width, 1), lineHeight)
}

export type BlockActionsMenuProps = {
  children?: ReactNode
  block?: Block<any, any, any>
  onClose?: () => void
}

export function BlockActionsMenu(props: BlockActionsMenuProps) {
  const Components = useComponentsContext()!
  const dict = useDictionary()
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const actions = useNoteActions()
  const sideMenu = useExtension(SideMenuExtension, { editor })
  const sideMenuState = useExtensionState(SideMenuExtension, {
    editor,
    selector: state => (state ? { show: state.show, block: state.block } : undefined),
  })

  const liveAnchor = props.block ?? sideMenuState?.block
  const anchorRef = useRef<Block<any, any, any> | undefined>(liveAnchor)
  if (liveAnchor) anchorRef.current = liveAnchor
  const anchorBlock = liveAnchor ?? anchorRef.current

  const selectionBlocks = useEditorState({
    editor,
    selector: ({ editor: ed }) => ed.getSelection()?.blocks,
  })

  const rootMarkerRef = useRef<HTMLDivElement>(null)
  const gridButtonRefs = useRef<(HTMLButtonElement | null)[]>([])
  const [rovingIndex, setRovingIndex] = useState(0)
  const [tooltipIndex, setTooltipIndex] = useState<number | null>(null)
  const tooltipTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const focusBlockIdRef = useRef<string | null>(anchorBlock?.id ?? null)
  if (anchorBlock?.id) focusBlockIdRef.current = anchorBlock.id
  const deletedRef = useRef(false)
  const deleteFallbackIdRef = useRef<string | null>(null)
  const focusReturnedRef = useRef(false)
  const outsideTargetInsideEditorRef = useRef(false)
  const wasSideMenuOpenRef = useRef(Boolean(!props.onClose && sideMenuState?.show))

  const MenuItem = Components.Generic.Menu.Item as ComponentType<ExtendedMenuItemProps>

  const targets = useMemo(
    () => (anchorBlock ? resolveTargetBlocks(anchorBlock as unknown as BlockLike, selectionBlocks as unknown as BlockLike[] | undefined) : []),
    [anchorBlock, selectionBlocks],
  )
  const targetIds = useMemo(() => targets.map(b => b.id), [targets])

  // Keep roving focus starting at the active block type when opening.
  useLayoutEffect(() => {
    if (!targets.length) return
    const activeIdx = TURN_INTO_BLOCK_TYPES.findIndex(entry => targets.every(target => isTurnIntoMatch(entry, target)))
    setRovingIndex(activeIdx >= 0 ? activeIdx : 0)
    // Only reset on initial mount of this menu instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => () => {
    clearTimeout(tooltipTimerRef.current)
  }, [])

  const restoreEditorFocus = useCallback(
    (forceTarget = false) => {
      if (focusReturnedRef.current) return
      if (!editor.domElement?.isConnected) return

      const doc = editor.domElement.ownerDocument
      if (!forceTarget && outsideTargetInsideEditorRef.current && doc.activeElement === editor.domElement) {
        focusReturnedRef.current = true
        return
      }
      if (!forceTarget) {
        const active = doc.activeElement as HTMLElement | null
        const inMenu = Boolean(active?.closest(".bn-menu-dropdown, .bn-side-menu"))
        const onPageBody = !active || active === doc.body || active === doc.documentElement
        if (!inMenu && !onPageBody && active !== editor.domElement) {
          focusReturnedRef.current = true
          return
        }
      }

      focusReturnedRef.current = true
      if (deletedRef.current) {
        const fallbackId = deleteFallbackIdRef.current
        if (fallbackId && editor.getBlock(fallbackId)) {
          editor.setTextCursorPosition(fallbackId, "end")
        }
        editor.focus()
        return
      }
      const targetId = focusBlockIdRef.current
      if (targetId && editor.getBlock(targetId)) {
        editor.setTextCursorPosition(targetId, "end")
      }
      editor.focus()
    },
    [editor],
  )

  const closeMenu = useCallback(
    (forceTargetFocus = true) => {
      clearTimeout(tooltipTimerRef.current)
      setTooltipIndex(null)
      restoreEditorFocus(forceTargetFocus)
      if (props.onClose) {
        props.onClose()
        return
      }
      // Close Mantine's Menu (including any open Color/Align submenu) via its click-outside listener.
      const doc = rootMarkerRef.current?.ownerDocument ?? document
      doc.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))
      try {
        sideMenu?.unfreezeMenu()
      } catch {
        // Ignore if sideMenu extension is absent.
      }
    },
    [props, restoreEditorFocus, sideMenu],
  )

  // Track outside mousedowns when opened from grip so clicking outside onto page background
  // returns focus to the block (never <body>), while clicking another block in .ProseMirror keeps it.
  useEffect(() => {
    if (props.onClose) return
    const doc = editor.domElement?.ownerDocument ?? document
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      const dropdown = rootMarkerRef.current?.closest("[data-menu-dropdown]")
      if (dropdown && target && dropdown.contains(target)) return
      outsideTargetInsideEditorRef.current = Boolean(target && editor.domElement?.contains(target))
    }
    doc.addEventListener("mousedown", onMouseDown, true)
    return () => {
      doc.removeEventListener("mousedown", onMouseDown, true)
    }
  }, [editor, props.onClose])

  // Detect grip-menu close immediately when SideMenuExtension unfreezes (show flips true -> false)
  // as well as on unmount, ensuring focus never lands on <body>.
  useEffect(() => {
    if (props.onClose) return
    if (sideMenuState?.show) {
      wasSideMenuOpenRef.current = true
      return
    }
    if (wasSideMenuOpenRef.current) {
      wasSideMenuOpenRef.current = false
      restoreEditorFocus(false)
      requestAnimationFrame(() => restoreEditorFocus(false))
    }
  }, [props.onClose, restoreEditorFocus, sideMenuState?.show])

  useEffect(() => () => {
    if (props.onClose) return
    restoreEditorFocus(false)
  }, [props.onClose, restoreEditorFocus])

  if (props.children) {
    return (
      <Components.Generic.Menu.Dropdown className="bn-menu-dropdown bn-drag-handle-menu one-block-menu">
        {props.children}
      </Components.Generic.Menu.Dropdown>
    )
  }

  if (!anchorBlock) return null

  const doc = editor.prosemirrorState.doc
  const showTurnInto = canTurnIntoBlocks(targets)
  const showColor = targets.some(b => "textColor" in (b.props ?? {}) || "backgroundColor" in (b.props ?? {}))
  const alignmentState = resolveAlignmentState(targets, actions?.textJustify ?? "fast-justify")
  const opportunity = actions?.ai
    ? findBlockOpportunity(detectFormatOpportunities(doc), targetIds)
    : null

  const canNest = canNestBlocksInDoc(doc, targetIds)
  const canUnnest = canUnnestBlocksInDoc(doc, targetIds)
  const canMoveUp = canMoveBlocksUpInDoc(doc, targetIds)
  const canMoveDown = canMoveBlocksDownInDoc(doc, targetIds)
  const isTable = targets.length === 1 && anchorBlock.type === "table"
  const reuseSideMenuTableItems = Boolean(
    isTable && editor.settings?.tables?.headers && sideMenuState?.block?.id === anchorBlock.id,
  )

  const scheduleTooltip = (index: number) => {
    clearTimeout(tooltipTimerRef.current)
    tooltipTimerRef.current = setTimeout(() => setTooltipIndex(index), 500)
  }
  const hideTooltip = () => {
    clearTimeout(tooltipTimerRef.current)
    setTooltipIndex(null)
  }

  const focusGridCell = (index: number) => {
    const clamped = ((index % TURN_INTO_BLOCK_TYPES.length) + TURN_INTO_BLOCK_TYPES.length) % TURN_INTO_BLOCK_TYPES.length
    setRovingIndex(clamped)
    gridButtonRefs.current[clamped]?.focus()
  }

  const getRootDropdown = () => rootMarkerRef.current?.closest<HTMLElement>("[data-menu-dropdown]") ?? null

  const getRootEnabledMenuItems = (): HTMLButtonElement[] => {
    const dropdown = getRootDropdown()
    if (!dropdown) return []
    return Array.from(dropdown.querySelectorAll<HTMLButtonElement>("[data-menu-item]:not([data-disabled]):not(:disabled)"))
      .filter(el => el.closest("[data-menu-dropdown]") === dropdown)
  }

  // Unified arrow-key navigation across both the 5x2 Turn-into grid and the vertical Menu.Item rows.
  const onDropdownKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const dropdown = getRootDropdown()
    if (!dropdown || !showTurnInto) return
    const target = event.target as HTMLElement | null
    if (!target || target.closest("[data-menu-dropdown]") !== dropdown) return
    if (!target.hasAttribute("data-menu-item")) return

    const items = getRootEnabledMenuItems()
    if (!items.length) return
    if (event.key === "ArrowUp" && target === items[0]) {
      event.preventDefault()
      event.stopPropagation()
      const row1Idx = Math.min(TURN_INTO_BLOCK_TYPES.length - 1, 5 + (rovingIndex % 5))
      focusGridCell(row1Idx)
    } else if (event.key === "ArrowDown" && target === items[items.length - 1]) {
      event.preventDefault()
      event.stopPropagation()
      focusGridCell(rovingIndex % 5)
    }
  }

  const onGridKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const cols = 5
    const total = TURN_INTO_BLOCK_TYPES.length
    switch (event.key) {
      case "ArrowRight":
        event.preventDefault()
        event.stopPropagation()
        focusGridCell(rovingIndex + 1)
        break
      case "ArrowLeft":
        event.preventDefault()
        event.stopPropagation()
        focusGridCell(rovingIndex - 1)
        break
      case "ArrowDown": {
        event.preventDefault()
        event.stopPropagation()
        if (rovingIndex + cols < total) {
          focusGridCell(rovingIndex + cols)
        } else {
          hideTooltip()
          getRootEnabledMenuItems()[0]?.focus()
        }
        break
      }
      case "ArrowUp": {
        event.preventDefault()
        event.stopPropagation()
        if (rovingIndex - cols >= 0) {
          focusGridCell(rovingIndex - cols)
        } else {
          hideTooltip()
          const items = getRootEnabledMenuItems()
          items[items.length - 1]?.focus()
        }
        break
      }
      case "Home":
        event.preventDefault()
        event.stopPropagation()
        focusGridCell(0)
        break
      case "End":
        event.preventDefault()
        event.stopPropagation()
        focusGridCell(total - 1)
        break
    }
  }

  const applyTurnInto = (entry: (typeof TURN_INTO_BLOCK_TYPES)[number]) => {
    const update = turnIntoUpdateFor(entry)
    editor.transact(() => {
      for (const target of targets) {
        const current = editor.getBlock(target.id)
        if (current) editor.updateBlock(current, update as any)
      }
    })
    closeMenu(true)
  }

  const applyAlignment = (alignment: "left" | "center" | "right") => {
    editor.transact(() => {
      for (const target of targets) {
        const current = editor.getBlock(target.id)
        if (current && "textAlignment" in (current.props ?? {})) {
          editor.updateBlock(current, { props: { textAlignment: alignment } })
        }
      }
    })
    closeMenu(true)
  }

  const handleAiSuggestion = (opp: FormatOpportunity, trigger: HTMLElement | null) => {
    if (!actions || actions.busy) return
    actions.formatBlock(opp, trigger)
    closeMenu(true)
  }

  const handleIndent = () => {
    if (!canNest) return
    if (targets.length === 1) {
      editor.setTextCursorPosition(anchorBlock.id, "end")
    }
    editor.nestBlock()
    closeMenu(true)
  }

  const handleOutdent = () => {
    if (!canUnnest) return
    if (targets.length === 1) {
      editor.setTextCursorPosition(anchorBlock.id, "end")
    }
    editor.unnestBlock()
    closeMenu(true)
  }

  const handleDuplicate = () => {
    const result = createDuplicateBlocksTransaction(editor.prosemirrorState, targetIds)
    if (result) {
      editor.prosemirrorView.dispatch(result.transaction)
      editor.prosemirrorView.dispatch(closeHistory(editor.prosemirrorState.tr))
    }
    closeMenu(true)
  }

  const handleMove = (direction: "up" | "down") => {
    if (direction === "up" && !canMoveUp) return
    if (direction === "down" && !canMoveDown) return
    if (targets.length > 1) {
      if (direction === "up") editor.moveBlocksUp()
      else editor.moveBlocksDown()
    } else {
      if (direction === "up") editor.moveBlocksUp(anchorBlock.id)
      else editor.moveBlocksDown(anchorBlock.id)
    }
    closeMenu(true)
  }

  const handleCopyMarkdown = async () => {
    const blocksToExport = targets
      .map(t => editor.getBlock(t.id))
      .filter((b): b is Block<any, any, any> => Boolean(b))
    const markdown = editor.blocksToMarkdownLossy(blocksToExport.length ? blocksToExport : [anchorBlock])
    closeMenu(true)
    const ok = await copyTextToClipboard(markdown)
    actions?.announce(ok
      ? targets.length > 1 ? `Copied ${targets.length} blocks as Markdown.` : "Copied as Markdown."
      : "Could not copy as Markdown.")
  }

  const handleDelete = () => {
    deletedRef.current = true
    const fallback = findDeletionFallbackBlockId(editor.prosemirrorState.doc, targetIds)
    deleteFallbackIdRef.current = fallback
    const toRemove = targets
      .map(t => editor.getBlock(t.id))
      .filter((b): b is Block<any, any, any> => Boolean(b))
    if (fallback && toRemove.length) {
      editor.removeBlocks(toRemove)
    } else {
      editor.replaceBlocks(editor.document, [{ type: "paragraph" }])
      deleteFallbackIdRef.current = editor.document[0]?.id ?? null
    }
    closeMenu(true)
  }

  return (
    <Components.Generic.Menu.Dropdown className="bn-menu-dropdown bn-drag-handle-menu one-block-menu">
      <div
        ref={rootMarkerRef}
        className="one-block-menu-root"
        onKeyDownCapture={onDropdownKeyDownCapture}
      >
        {showTurnInto && (
          <>
            <Components.Generic.Menu.Label className="one-block-menu-label">Turn into</Components.Generic.Menu.Label>
            <div className="one-block-turn-grid" role="group" aria-label="Turn into" onKeyDown={onGridKeyDown}>
              {TURN_INTO_BLOCK_TYPES.map((entry, index) => {
                const Icon = BLOCK_TYPE_ICONS[entry.id]
                const pressed = targets.every(target => isTurnIntoMatch(entry, target))
                const tip = formatTurnIntoTooltip(entry)
                const col = index % 5
                const tipId = tooltipIndex === index ? `one-turn-tip-${entry.id}` : undefined
                return (
                  <button
                    key={entry.id}
                    ref={el => {
                      gridButtonRefs.current[index] = el
                    }}
                    type="button"
                    className="one-block-turn-cell"
                    data-block-type={entry.id}
                    aria-label={entry.title}
                    aria-pressed={pressed}
                    aria-keyshortcuts={entry.shortcut ? ariaKeyshortcuts(entry.shortcut) : undefined}
                    aria-describedby={tipId}
                    tabIndex={index === rovingIndex ? 0 : -1}
                    onMouseDown={e => e.preventDefault()}
                    onMouseEnter={() => scheduleTooltip(index)}
                    onMouseLeave={hideTooltip}
                    onFocus={() => {
                      setRovingIndex(index)
                      scheduleTooltip(index)
                    }}
                    onBlur={hideTooltip}
                    onClick={() => applyTurnInto(entry)}
                  >
                    <Icon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />
                    {tooltipIndex === index && (
                      <span
                        id={tipId}
                        role="tooltip"
                        className="bn-tooltip one-block-grid-tip"
                        data-align={col === 0 ? "start" : col === 4 ? "end" : "center"}
                      >
                        <span>{tip.title}</span>
                        {tip.hint && <kbd className="one-block-menu-kbd">{tip.hint}</kbd>}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
            <Components.Generic.Menu.Divider />
          </>
        )}

        {showColor && (
          <Components.Generic.Menu.Root position="right-start" sub={true}>
            <Components.Generic.Menu.Trigger sub={true}>
              <MenuItem
                className="bn-menu-item"
                subTrigger={true}
                icon={<PaletteIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
              >
                Color
              </MenuItem>
            </Components.Generic.Menu.Trigger>
            <Components.Generic.Menu.Dropdown
              sub={true}
              className="bn-menu-dropdown bn-color-picker-dropdown one-block-submenu"
            >
              <ColorSwatchGrid scope={{ kind: "block", blockIds: targetIds }} onDone={() => closeMenu(true)} />
            </Components.Generic.Menu.Dropdown>
          </Components.Generic.Menu.Root>
        )}

        {alignmentState && (
          <Components.Generic.Menu.Root position="right-start" sub={true}>
            <Components.Generic.Menu.Trigger sub={true}>
              <MenuItem
                className="bn-menu-item"
                subTrigger={true}
                icon={<AlignLeftIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
              >
                Align
              </MenuItem>
            </Components.Generic.Menu.Trigger>
            <Components.Generic.Menu.Dropdown sub={true} className="bn-menu-dropdown one-block-submenu">
              <MenuItem
                className="bn-menu-item"
                icon={<AlignJustifyIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
                checked={alignmentState.justify}
                aria-pressed={alignmentState.justify}
                onClick={() => applyAlignment("left")}
              >
                Justify (note default)
              </MenuItem>
              <MenuItem
                className="bn-menu-item"
                icon={<AlignLeftIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
                checked={alignmentState.left}
                aria-pressed={alignmentState.left}
                onClick={() => applyAlignment("left")}
              >
                Left
              </MenuItem>
              <MenuItem
                className="bn-menu-item"
                icon={<AlignCenterIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
                checked={alignmentState.center}
                aria-pressed={alignmentState.center}
                onClick={() => applyAlignment("center")}
              >
                Center
              </MenuItem>
              <MenuItem
                className="bn-menu-item"
                icon={<AlignRightIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
                checked={alignmentState.right}
                aria-pressed={alignmentState.right}
                onClick={() => applyAlignment("right")}
              >
                Right
              </MenuItem>
            </Components.Generic.Menu.Dropdown>
          </Components.Generic.Menu.Root>
        )}

        {opportunity && actions?.ai && (
          <MenuItem
            className="bn-menu-item one-block-menu-ai"
            icon={<SparklesIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} className="one-block-menu-ai-icon" />}
            disabled={actions.busy}
            aria-disabled={actions.busy || undefined}
            onPointerDown={event => {
              if (!actions.busy) actions.pointerDownBlock(opportunity, event)
            }}
            onClick={event => handleAiSuggestion(opportunity, event.currentTarget)}
          >
            {opportunity.label}
          </MenuItem>
        )}

        <MenuItem
          className="bn-menu-item"
          icon={<IndentIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
          disabled={!canNest}
          aria-disabled={!canNest || undefined}
          aria-keyshortcuts={ariaKeyshortcuts("Tab")}
          onClick={handleIndent}
        >
          <span className="one-block-menu-row">
            <span>Indent</span>
            <kbd className="one-block-menu-kbd">{formatShortcut("Tab")}</kbd>
          </span>
        </MenuItem>

        <MenuItem
          className="bn-menu-item"
          icon={<OutdentIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
          disabled={!canUnnest}
          aria-disabled={!canUnnest || undefined}
          aria-keyshortcuts={ariaKeyshortcuts("Shift-Tab")}
          onClick={handleOutdent}
        >
          <span className="one-block-menu-row">
            <span>Outdent</span>
            <kbd className="one-block-menu-kbd">{formatShortcut("Shift-Tab")}</kbd>
          </span>
        </MenuItem>

        <MenuItem
          className="bn-menu-item"
          icon={<CopyIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
          aria-keyshortcuts={ariaKeyshortcuts(NOTE_SHORTCUTS.duplicate)}
          onClick={handleDuplicate}
        >
          <span className="one-block-menu-row">
            <span>Duplicate</span>
            <kbd className="one-block-menu-kbd">{formatShortcut(NOTE_SHORTCUTS.duplicate)}</kbd>
          </span>
        </MenuItem>

        <MenuItem
          className="bn-menu-item"
          icon={<ArrowUp size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
          disabled={!canMoveUp}
          aria-disabled={!canMoveUp || undefined}
          aria-keyshortcuts={ariaKeyshortcuts(NOTE_SHORTCUTS.moveUp)}
          onClick={() => handleMove("up")}
        >
          <span className="one-block-menu-row">
            <span>Move up</span>
            <kbd className="one-block-menu-kbd">{formatShortcut(NOTE_SHORTCUTS.moveUp)}</kbd>
          </span>
        </MenuItem>

        <MenuItem
          className="bn-menu-item"
          icon={<ArrowDownIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
          disabled={!canMoveDown}
          aria-disabled={!canMoveDown || undefined}
          aria-keyshortcuts={ariaKeyshortcuts(NOTE_SHORTCUTS.moveDown)}
          onClick={() => handleMove("down")}
        >
          <span className="one-block-menu-row">
            <span>Move down</span>
            <kbd className="one-block-menu-kbd">{formatShortcut(NOTE_SHORTCUTS.moveDown)}</kbd>
          </span>
        </MenuItem>

        <MenuItem
          className="bn-menu-item"
          icon={<FileTextIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
          onClick={() => {
            void handleCopyMarkdown()
          }}
        >
          Copy as Markdown
        </MenuItem>

        {isTable && (
          reuseSideMenuTableItems ? (
            <>
              <TableRowHeaderItem>{dict.drag_handle.header_row_menuitem}</TableRowHeaderItem>
              <TableColumnHeaderItem>{dict.drag_handle.header_column_menuitem}</TableColumnHeaderItem>
            </>
          ) : (() => {
            const tableContent =
              anchorBlock.content && !Array.isArray(anchorBlock.content) && anchorBlock.content.type === "tableContent"
                ? anchorBlock.content
                : undefined
            if (!tableContent) return null
            const isHeaderRow = Boolean(tableContent.headerRows)
            const isHeaderCol = Boolean(tableContent.headerCols)
            return (
              <>
                <MenuItem
                  className="bn-menu-item"
                  checked={isHeaderRow}
                  onClick={() => {
                    editor.updateBlock(anchorBlock, {
                      content: { ...tableContent, headerRows: isHeaderRow ? undefined : 1 },
                    })
                    closeMenu(true)
                  }}
                >
                  {dict.drag_handle.header_row_menuitem}
                </MenuItem>
                <MenuItem
                  className="bn-menu-item"
                  checked={isHeaderCol}
                  onClick={() => {
                    editor.updateBlock(anchorBlock, {
                      content: { ...tableContent, headerCols: isHeaderCol ? undefined : 1 },
                    })
                    closeMenu(true)
                  }}
                >
                  {dict.drag_handle.header_column_menuitem}
                </MenuItem>
              </>
            )
          })()
        )}

        <Components.Generic.Menu.Divider />

        <MenuItem
          className="bn-menu-item one-block-menu-delete"
          icon={<Trash2 size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
          aria-keyshortcuts={ariaKeyshortcuts("Delete")}
          onClick={handleDelete}
        >
          <span className="one-block-menu-row">
            <span>{formatDeleteLabel(targets.length)}</span>
            <kbd className="one-block-menu-kbd">{formatShortcut("Delete")}</kbd>
          </span>
        </MenuItem>
      </div>
    </Components.Generic.Menu.Dropdown>
  )
}

function KeyboardMenuContent({
  block,
  onClose,
}: {
  block: Block<any, any, any>
  onClose: () => void
}) {
  const Components = useComponentsContext()!
  const anchorRef = useRef<HTMLSpanElement>(null)
  const openedOnceRef = useRef(false)

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!openedOnceRef.current) {
        anchorRef.current?.click()
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [])

  return (
    <div className="one-block-menu-host">
      <Components.Generic.Menu.Root
        onOpenChange={open => {
          if (open) {
            openedOnceRef.current = true
          } else if (openedOnceRef.current) {
            onClose()
          }
        }}
      >
        <Components.Generic.Menu.Trigger>
          <span ref={anchorRef} className="one-block-menu-anchor" aria-hidden="true" />
        </Components.Generic.Menu.Trigger>
        <BlockActionsMenu block={block} onClose={onClose} />
      </Components.Generic.Menu.Root>
    </div>
  )
}

/**
 * Always-mounted host for keyboard-opened block actions (Mod+/ from the caret, Enter on a selected
 * block), rendered inside `NoteEditorSurface`.
 */
export function NoteBlockMenuHost() {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const keyboard = useExtension(createNoteKeyboardExtension, { editor })
  const keyboardState = useExtensionState(createNoteKeyboardExtension, {
    editor,
    selector: state => state,
  })
  const menuBlockId = editor.isEditable ? (keyboardState?.menuBlockId ?? null) : null
  const block = useMemo(
    () => (menuBlockId ? editor.getBlock(menuBlockId) : undefined),
    [editor, menuBlockId],
  )
  const closingRef = useRef(false)
  if (menuBlockId) closingRef.current = false

  const closeHost = useCallback(() => {
    if (closingRef.current) return
    closingRef.current = true
    const id = menuBlockId
    keyboard?.closeBlockMenu()
    if (!editor.domElement?.isConnected) return
    if (id && editor.getBlock(id)) {
      editor.setTextCursorPosition(id, "end")
    }
    editor.focus()
  }, [editor, keyboard, menuBlockId])

  useEffect(() => {
    if (menuBlockId && !block) {
      keyboard?.closeBlockMenu()
    }
  }, [block, keyboard, menuBlockId])

  const reference = useMemo<GenericPopoverReference | undefined>(() => {
    if (!menuBlockId || !block) return undefined
    const blockOuter = editor.domElement?.querySelector<HTMLElement>(
      `[data-node-type="blockOuter"][data-id="${CSS.escape(menuBlockId)}"]`,
    )
    if (!blockOuter) return undefined
    return {
      element: blockOuter,
      getBoundingClientRect: () => firstLineRectOfBlock(blockOuter),
    }
  }, [block, editor.domElement, menuBlockId])

  const floatingUIOptions = useMemo<FloatingUIOptions>(() => {
    const rtl = Boolean(editor.domElement && getComputedStyle(editor.domElement).direction === "rtl")
    const positionMiddleware = {
      name: "oneBlockMenuPos",
      fn(state: {
        rects: {
          reference: { x: number; y: number; width: number; height: number }
          floating: { width: number; height: number }
        }
        elements: { reference: { getBoundingClientRect?: () => DOMRect } }
      }) {
        const refRect = state.rects.reference
        const floatRect = state.rects.floating
        const refViewport = state.elements.reference.getBoundingClientRect?.()
        const dx = refViewport ? refViewport.left - refRect.x : 0
        const dy = refViewport ? refViewport.top - refRect.y : 0

        const doc = editor.domElement?.ownerDocument
        const win = doc?.defaultView
        const vw = doc?.documentElement.clientWidth || win?.innerWidth || 1280
        const vh = doc?.documentElement.clientHeight || win?.innerHeight || 900
        const toolbarRect = editor.domElement
          ?.closest(".one-editor")
          ?.querySelector<HTMLElement>(".one-toolbar")
          ?.getBoundingClientRect()
        const pad = 8
        const gap = 8
        const minX = pad - dx
        const maxX = Math.max(minX, vw - pad - floatRect.width - dx)

        let x = rtl ? refRect.x + refRect.width + gap : refRect.x - floatRect.width - gap
        if (!rtl && x < minX) {
          const rightSide = refRect.x + refRect.width + gap
          x = rightSide <= maxX ? rightSide : Math.min(Math.max(refRect.x, minX), maxX)
        } else if (rtl && x > maxX) {
          const leftSide = refRect.x - floatRect.width - gap
          x = leftSide >= minX ? leftSide : Math.min(Math.max(refRect.x, minX), maxX)
        }

        const minY = Math.max(pad, toolbarRect ? toolbarRect.bottom + pad : pad) - dy
        const maxY = Math.max(minY, vh - floatRect.height - pad - dy)
        const y = Math.min(Math.max(refRect.y, minY), maxY)
        return { x, y }
      },
    }

    return {
      useFloatingOptions: {
        open: Boolean(menuBlockId && block && reference),
        onOpenChange: open => {
          if (!open) closeHost()
        },
        placement: rtl ? "right-start" : "left-start",
        // Plain middleware object avoids importing @floating-ui/* (not a direct dependency).
        middleware: [positionMiddleware as any],
      },
      useTransitionStylesProps: floatingTransition("menu"),
      useDismissProps: {
        enabled: true,
        escapeKey: true,
        outsidePress: true,
      },
      focusManagerProps: {
        disabled: true,
      },
      elementProps: {
        style: {
          zIndex: 45,
        },
      },
    }
  }, [block, closeHost, editor.domElement, menuBlockId, reference])

  return (
    <GenericPopover reference={reference} {...floatingUIOptions}>
      {menuBlockId && block && <KeyboardMenuContent key={menuBlockId} block={block} onClose={closeHost} />}
    </GenericPopover>
  )
}
