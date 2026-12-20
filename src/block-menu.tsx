"use client"

/**
 * Unified Block Actions Menu & Portaled Popover Host (one-design/SPEC.md §2, §7).
 * Handles grip click, coarse-pointer tap, keyboard `Mod+/`, and step-1 Escape -> `Enter`
 * through one portaled controlled surface with scroll containment, portaled submenus,
 * SelectionBookmark focus restoration, and single-pass document capability checks.
 */
import type { Block } from "@blocknote/core"
import { SuggestionMenu } from "@blocknote/core/extensions"
import { useBlockNoteEditor, useDictionary, useEditorState, useExtension, useExtensionState } from "@blocknote/react"
import { closeHistory } from "@tiptap/pm/history"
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
  Trash2,
} from "@phil8-li/open-icon-library/react"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react"
import { createPortal } from "react-dom"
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
  executeTurnIntoBlocks,
  findBlockInDoc,
  findBlockOpportunity,
  formatDeleteLabel,
  formatTurnIntoTooltip,
  getTableMenuContext,
  isTurnIntoMatch,
  resolveAlignmentState,
  resolveTargetBlocks,
  TURN_INTO_BLOCK_TYPES,
  turnIntoUpdateFor,
  type BlockAlignmentChoice,
  type BlockLike,
  type TableMenuAction,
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
  getCachedFormatOpportunities,
  getEditorSurfaceStore,
  resolveSafeSelectionBookmark,
  useEditorSurfaceState,
  type BlockMenuSurfaceState,
} from "./editor-surface-state.ts"
import {
  ariaKeyshortcuts,
  formatShortcut,
  getAiCommandState,
  isApplePlatform,
  MOTION,
  NOTE_ICON_SIZE,
  NOTE_ICON_STROKE,
  NOTE_SHORTCUTS,
} from "./editor-ui.ts"
import { measureFirstLine, ownBlockContent } from "./first-line.ts"
import { clampMenuViewportPosition, getEditorSafeBoundaryRect, getViewportRect, usePrefersReducedMotion } from "./floating-position.ts"
import type { FormatOpportunity } from "./format-detector.ts"
import { createNoteKeyboardExtension, noteKeyboardPluginKey } from "./keyboard.ts"
import { useNoteActions } from "./note-actions.tsx"

type SubmenuKind = "color" | "align" | "table"

const ALIGN_CHECK = "\u2713"
const BLOCK_MENU_WIDTH = 240
const GRID_COLS = 5
const GRID_HOVER_TIP_DELAY_MS = 320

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
    area.style.position = "fixed"
    area.style.opacity = "0"
    document.body.appendChild(area)
    area.select()
    const copied = document.execCommand("copy")
    document.body.removeChild(area)
    return copied
  } catch {
    return false
  }
}

type BlockMenuFocusMode =
  | "restore-bookmark"
  | "restore-target-block"
  | "restore-block-selected"
  | "keep-selection"
  | "restore-if-lost"
  | "none"

export type BlockActionsMenuProps = {
  blockMenu: BlockMenuSurfaceState
  closing?: boolean
  onDismiss: (options?: { focusMode?: BlockMenuFocusMode }) => void
}

/**
 * Portaled Block Actions Menu shared by grip clicks, keyboard `Mod+/`, step-1 Escape -> `Enter`,
 * and coarse-pointer action button. Mounts only while the menu is open or fading out.
 */
export function BlockActionsMenu({ blockMenu, closing = false, onDismiss }: BlockActionsMenuProps) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const dict = useDictionary()
  const noteActions = useNoteActions()
  const surfaceStore = getEditorSurfaceStore(editor)
  const suggestionMenu = useExtension(SuggestionMenu)
  const apple = isApplePlatform()

  const menuRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const submenuRef = useRef<HTMLDivElement | null>(null)
  const hoverTipTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const triggerRefs = useRef<Record<SubmenuKind, HTMLButtonElement | null>>({
    color: null,
    align: null,
    table: null,
  })

  const [hoveredTipId, setHoveredTipId] = useState<string | null>(null)
  const [focusedTipId, setFocusedTipId] = useState<string | null>(null)
  const [openSubmenu, setOpenSubmenu] = useState<SubmenuKind | null>(null)
  const [submenuOpenedByKeyboard, setSubmenuOpenedByKeyboard] = useState(false)
  const [hasScrollMore, setHasScrollMore] = useState(false)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; maxHeight: number }>({
    left: 16,
    top: 48,
    maxHeight: 360,
  })
  const [submenuPos, setSubmenuPos] = useState<{ left: number; top: number; maxHeight: number }>({
    left: 260,
    top: 48,
    maxHeight: 320,
  })

  const blockId = blockMenu.blockId
  const anchorBlock = useMemo(() => {
    if (!blockId) return undefined
    try {
      return editor.getBlock(blockId) as Block<any, any, any> | undefined // eslint-disable-line @typescript-eslint/no-explicit-any
    } catch {
      return undefined
    }
  }, [editor, blockId])

  const targetBlocks = useMemo(() => {
    if (!anchorBlock) return []
    const fromIds = blockMenu.targetIds
      .map(id => {
        try { return editor.getBlock(id) as Block<any, any, any> | undefined } catch { return undefined } // eslint-disable-line @typescript-eslint/no-explicit-any
      })
      .filter((b): b is Block<any, any, any> => Boolean(b)) // eslint-disable-line @typescript-eslint/no-explicit-any
    if (fromIds.length && fromIds.some(b => b.id === anchorBlock.id)) return fromIds
    const sel = editor.getSelection()
    return resolveTargetBlocks(anchorBlock, sel?.blocks as Block<any, any, any>[] | undefined)
  }, [anchorBlock, blockMenu.targetIds, editor])

  const targetIds = useMemo(() => targetBlocks.map(b => b.id), [targetBlocks])
  const pmState = editor.prosemirrorState
  const capabilities = useMemo(
    () => computeBlockMenuCapabilities(pmState.doc, targetIds),
    [pmState.doc, targetIds],
  )
  const canTurnInto = capabilities.canTurnInto && canTurnIntoBlocks(targetBlocks)

  const hasColorProp = useMemo(
    () => targetBlocks.some(b => Boolean(b.props && ("textColor" in b.props || "backgroundColor" in b.props))),
    [targetBlocks],
  )
  const hasAlignProp = useMemo(() => anyBlockHasAlignment(targetBlocks), [targetBlocks])
  const noteTextJustify = noteActions?.textJustify ?? "left"
  const alignmentState = useMemo(
    () => (hasAlignProp ? resolveAlignmentState(targetBlocks, noteTextJustify, pmState.doc) : null),
    [hasAlignProp, noteTextJustify, pmState.doc, targetBlocks],
  )

  const aiEligible = Boolean(
    noteActions?.ai
    && noteActions?.editable
    && capabilities.exists,
  )
  const opportunities = useMemo(
    () => (aiEligible ? getCachedFormatOpportunities(pmState.doc) : []),
    [aiEligible, pmState.doc],
  )
  const opportunity = useMemo<FormatOpportunity | null>(
    () => (opportunities.length ? findBlockOpportunity(opportunities, targetIds) : null),
    [opportunities, targetIds],
  )
  const aiState = getAiCommandState({ actions: noteActions, eligible: Boolean(opportunity) })

  const isTable = targetBlocks.length === 1 && targetBlocks[0]?.type === "table"
  const tableContext = useMemo(
    () => (isTable && anchorBlock ? getTableMenuContext(pmState, anchorBlock.id) : null),
    [anchorBlock, isTable, pmState],
  )

  const syncScrollCue = useCallback(() => {
    const scrollEl = scrollRef.current
    if (!scrollEl) {
      setHasScrollMore(false)
      return
    }
    setHasScrollMore(scrollEl.scrollTop + scrollEl.clientHeight < scrollEl.scrollHeight - 2)
  }, [])

  const updatePositions = useCallback(() => {
    const safe = getEditorSafeBoundaryRect(editor, 8) ?? getViewportRect(8)
    const menuEl = menuRef.current
    const scrollEl = scrollRef.current
    const measuredW = menuEl?.offsetWidth || (blockMenu.source === "coarse" ? 248 : BLOCK_MENU_WIDTH)
    const frameExtra = menuEl && scrollEl ? Math.max(0, menuEl.offsetHeight - scrollEl.clientHeight) : 10
    const innerH = scrollEl ? scrollEl.scrollHeight + frameExtra : 340
    const naturalH = Math.min(416, innerH || 340)

    let anchorRect: { left: number; top: number; right: number; bottom: number } | null = null
    let placement: "bottom-start" | "right-start" = blockMenu.source === "keyboard" ? "right-start" : "bottom-start"

    if (blockMenu.anchorEl?.isConnected) {
      const r = blockMenu.anchorEl.getBoundingClientRect()
      anchorRect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    } else if (blockId && editor.domElement) {
      const blockEl = editor.domElement.querySelector<HTMLElement>(
        `[data-node-type="blockOuter"][data-id="${CSS.escape(blockId)}"]`,
      )
      if (blockEl) {
        const contentEl = ownBlockContent(blockEl) ?? blockEl
        const cRect = contentEl.getBoundingClientRect()
        const firstLine = measureFirstLine(blockEl)
        const lineTop = firstLine?.top ?? cRect.top
        const lineBottom = firstLine ? firstLine.top + firstLine.height : Math.min(cRect.bottom, lineTop + 26)
        anchorRect = { left: cRect.left, top: lineTop, right: cRect.right, bottom: lineBottom }
        // Fall back to bottom-start when a narrow viewport has no room right of the block.
        if (safe.right - (cRect.right + 8) < measuredW && cRect.left - safe.left < measuredW) {
          placement = "bottom-start"
        }
      }
    }

    if (!anchorRect) {
      anchorRect = { left: safe.left + 8, top: safe.top + 8, right: safe.left + 32, bottom: safe.top + 32 }
      placement = "bottom-start"
    }

    const pos = clampMenuViewportPosition({
      anchorRect,
      menuWidth: measuredW,
      menuHeight: naturalH,
      safe,
      placement,
      gap: 6,
    })
    setMenuPos({ left: pos.left, top: pos.top, maxHeight: pos.maxHeight })

    if (openSubmenu && !closing) {
      const triggerEl = triggerRefs.current[openSubmenu]
      const subEl = submenuRef.current
      if (triggerEl?.isConnected) {
        const tr = triggerEl.getBoundingClientRect()
        const mr = menuEl?.getBoundingClientRect()
        if (mr && (tr.bottom < mr.top - 2 || tr.top > mr.bottom + 2)) {
          setOpenSubmenu(null)
          return
        }
        const subW = subEl?.offsetWidth || (openSubmenu === "color" ? 248 : 220)
        const subH = subEl?.offsetHeight || 240
        let subLeft = tr.right + 6
        if (subLeft + subW > safe.right) {
          subLeft = Math.max(safe.left, tr.left - subW - 6)
        }
        subLeft = Math.max(safe.left, Math.min(subLeft, Math.max(safe.left, safe.right - subW)))
        const subTop = Math.max(safe.top, Math.min(tr.top - 4, Math.max(safe.top, safe.bottom - subH)))
        setSubmenuPos({
          left: subLeft,
          top: subTop,
          maxHeight: Math.max(120, Math.floor(safe.bottom - safe.top)),
        })
      }
    }
    syncScrollCue()
  }, [blockId, blockMenu.anchorEl, blockMenu.source, closing, editor, openSubmenu, syncScrollCue])

  useLayoutEffect(() => {
    updatePositions()
  }, [updatePositions, canTurnInto, opportunity, isTable, openSubmenu])

  useEffect(() => {
    const win = editor.domElement?.ownerDocument?.defaultView ?? window
    const onResizeOrScroll = () => updatePositions()
    win.addEventListener("resize", onResizeOrScroll)
    win.addEventListener("scroll", onResizeOrScroll, true)
    return () => {
      win.removeEventListener("resize", onResizeOrScroll)
      win.removeEventListener("scroll", onResizeOrScroll, true)
    }
  }, [editor, updatePositions])

  // Keyboard open focuses the first interactive control; pointer/coarse opens focus the menu
  // surface itself so keyboard shortcuts still work without showing a bogus first-cell focus ring
  // or Turn-into tooltip at rest.
  useEffect(() => {
    if (closing) return
    const frame = requestAnimationFrame(() => {
      if (blockMenu.source === "keyboard") {
        const firstFocusable = menuRef.current?.querySelector<HTMLButtonElement>(
          ".one-block-turn-cell, .one-block-menu-item",
        )
        firstFocusable?.focus({ preventScroll: true })
      } else {
        menuRef.current?.focus({ preventScroll: true })
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [closing, blockId, blockMenu.source])

  // Close transient submenus immediately when closing starts or target block changes.
  useEffect(() => {
    if (closing) setOpenSubmenu(null)
  }, [closing])

  useEffect(() => {
    clearTimeout(hoverTipTimerRef.current)
    hoverTipTimerRef.current = undefined
    setOpenSubmenu(null)
    setHoveredTipId(null)
    setFocusedTipId(null)
    return () => {
      clearTimeout(hoverTipTimerRef.current)
      hoverTipTimerRef.current = undefined
    }
  }, [blockId])

  // Outside click closes without stealing intentional focus on another control, while ensuring focus
  // never drops to <body>.
  useEffect(() => {
    if (closing) return
    const doc = editor.domElement?.ownerDocument ?? document
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (menuRef.current?.contains(target)) return
      if (submenuRef.current?.contains(target)) return
      if (blockMenu.anchorEl?.contains(target)) return
      const clickedInsideEditor = Boolean(editor.domElement?.contains(target))
      const clickedInteractive = target instanceof Element && Boolean(
        target.closest(
          "button, a[href], input, select, textarea, summary, [tabindex], [role='button'], [role='menuitem'], [role='tab'], [role='switch'], .one-toolbar, .one-voice",
        ),
      )
      onDismiss({
        focusMode: clickedInsideEditor
          ? "keep-selection"
          : clickedInteractive
            ? "none"
            : "restore-if-lost",
      })
    }
    doc.addEventListener("pointerdown", onPointerDown, true)
    return () => doc.removeEventListener("pointerdown", onPointerDown, true)
  }, [blockMenu.anchorEl, closing, editor.domElement, onDismiss])

  const closeFromEscape = useCallback(() => {
    onDismiss({
      focusMode: blockMenu.selectedBlockIdBeforeOpen
        ? "restore-block-selected"
        : blockMenu.bookmark
          ? "restore-bookmark"
          : "restore-target-block",
    })
  }, [blockMenu.bookmark, blockMenu.selectedBlockIdBeforeOpen, onDismiss])

  const openSubmenuPanel = useCallback((kind: SubmenuKind, byKeyboard: boolean) => {
    setSubmenuOpenedByKeyboard(byKeyboard)
    setOpenSubmenu(kind)
  }, [])

  const closeSubmenuToTrigger = useCallback((kind: SubmenuKind) => {
    setOpenSubmenu(null)
    setSubmenuOpenedByKeyboard(false)
    requestAnimationFrame(() => {
      triggerRefs.current[kind]?.focus({ preventScroll: true })
    })
  }, [])

  // Focus first item of non-Color submenus when opened via keyboard.
  useEffect(() => {
    if (!openSubmenu || !submenuOpenedByKeyboard || openSubmenu === "color") return
    const frame = requestAnimationFrame(() => {
      const first = submenuRef.current?.querySelector<HTMLButtonElement>("button")
      first?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [openSubmenu, submenuOpenedByKeyboard])

  if (!anchorBlock) return null

  const activeTipId = hoveredTipId ?? focusedTipId
  const activeTipEntry = activeTipId ? TURN_INTO_BLOCK_TYPES.find(entry => entry.id === activeTipId) : undefined
  const activeTip = activeTipEntry ? formatTurnIntoTooltip(activeTipEntry, apple) : null

  const focusGridCell = (index: number) => {
    const cells = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(".one-block-turn-cell") ?? [])
    const target = cells[index]
    if (target) {
      target.focus()
      target.scrollIntoView({ block: "nearest" })
    }
  }

  const focusActionItem = (index: number) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(".one-block-menu-item") ?? [])
    const target = items[index]
    if (target) {
      target.focus()
      target.scrollIntoView({ block: "nearest" })
    }
  }

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      if (openSubmenu) {
        closeSubmenuToTrigger(openSubmenu)
      } else {
        closeFromEscape()
      }
      return
    }
    if (event.key === "Tab") {
      // Trap Tab gently within menu (or close if user prefers Escape).
      event.preventDefault()
      return
    }

    const activeEl = event.target as HTMLElement | null
    const gridCells = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(".one-block-turn-cell") ?? [])
    const actionItems = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(".one-block-menu-item") ?? [])
    const gridIdx = activeEl instanceof HTMLButtonElement ? gridCells.indexOf(activeEl) : -1
    const actionIdx = activeEl instanceof HTMLButtonElement ? actionItems.indexOf(activeEl) : -1

    if (gridIdx >= 0) {
      if (event.key === "ArrowRight") {
        event.preventDefault()
        focusGridCell((gridIdx + 1) % gridCells.length)
      } else if (event.key === "ArrowLeft") {
        event.preventDefault()
        focusGridCell((gridIdx - 1 + gridCells.length) % gridCells.length)
      } else if (event.key === "ArrowDown") {
        event.preventDefault()
        if (gridIdx + GRID_COLS < gridCells.length) focusGridCell(gridIdx + GRID_COLS)
        else focusActionItem(0)
      } else if (event.key === "ArrowUp") {
        event.preventDefault()
        if (gridIdx - GRID_COLS >= 0) focusGridCell(gridIdx - GRID_COLS)
        else if (actionItems.length) focusActionItem(actionItems.length - 1)
      } else if (event.key === "Home") {
        event.preventDefault()
        focusGridCell(0)
      } else if (event.key === "End") {
        event.preventDefault()
        focusActionItem(Math.max(0, actionItems.length - 1))
      }
      return
    }

    if (actionIdx >= 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault()
        if (actionIdx + 1 < actionItems.length) focusActionItem(actionIdx + 1)
        else if (gridCells.length) focusGridCell(0)
        else focusActionItem(0)
      } else if (event.key === "ArrowUp") {
        event.preventDefault()
        if (actionIdx > 0) focusActionItem(actionIdx - 1)
        else if (gridCells.length) focusGridCell(Math.min(gridCells.length - 1, GRID_COLS))
        else focusActionItem(actionItems.length - 1)
      } else if (event.key === "Home") {
        event.preventDefault()
        if (gridCells.length) focusGridCell(0)
        else focusActionItem(0)
      } else if (event.key === "End") {
        event.preventDefault()
        focusActionItem(actionItems.length - 1)
      } else if (event.key === "ArrowRight" || event.key === "Enter" || event.key === " ") {
        const sub = activeEl?.getAttribute("data-submenu") as SubmenuKind | null
        if (sub) {
          event.preventDefault()
          openSubmenuPanel(sub, true)
        }
      }
    }
    if (gridIdx < 0 && actionIdx < 0) {
      if (event.key === "ArrowDown" || event.key === "Home") {
        event.preventDefault()
        if (gridCells.length) focusGridCell(0)
        else if (actionItems.length) focusActionItem(0)
      } else if (event.key === "ArrowUp" || event.key === "End") {
        event.preventDefault()
        if (actionItems.length) focusActionItem(actionItems.length - 1)
        else if (gridCells.length) focusGridCell(gridCells.length - 1)
      }
      return
    }
  }

  const onSubmenuKeyDown = (kind: SubmenuKind, event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" || event.key === "ArrowLeft") {
      event.preventDefault()
      event.stopPropagation()
      closeSubmenuToTrigger(kind)
      return
    }
    if (event.key === "Tab") {
      event.preventDefault()
      return
    }
    if (kind === "color") return
    const items = Array.from(submenuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])
    const idx = event.target instanceof HTMLButtonElement ? items.indexOf(event.target) : -1
    if (idx < 0) return
    if (event.key === "ArrowDown") {
      event.preventDefault()
      items[(idx + 1) % items.length]?.focus()
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      items[(idx - 1 + items.length) % items.length]?.focus()
    } else if (event.key === "Home") {
      event.preventDefault()
      items[0]?.focus()
    } else if (event.key === "End") {
      event.preventDefault()
      items[items.length - 1]?.focus()
    }
  }

  const isActionCurrent = (): boolean => (
    !closing
    && editor.isEditable
    && surfaceStore.getState().blockMenu.ownerToken === blockMenu.ownerToken
  )

  const scheduleHoverTip = (id: string) => {
    clearTimeout(hoverTipTimerRef.current)
    hoverTipTimerRef.current = setTimeout(() => {
      setHoveredTipId(id)
    }, GRID_HOVER_TIP_DELAY_MS)
  }

  const clearHoverTip = () => {
    clearTimeout(hoverTipTimerRef.current)
    hoverTipTimerRef.current = undefined
    setHoveredTipId(null)
  }

  const handleTurnInto = (entry: (typeof TURN_INTO_BLOCK_TYPES)[number]) => {
    if (!isActionCurrent() || !canTurnInto) return
    executeTurnIntoBlocks(editor, targetIds, turnIntoUpdateFor(entry))
    onDismiss({ focusMode: "restore-target-block" })
  }

  const handleInsertBelow = () => {
    if (!isActionCurrent()) return
    onDismiss({ focusMode: "none" })
    const inserted = editor.insertBlocks([{ type: "paragraph" }], anchorBlock, "after")[0]
    if (inserted) {
      editor.focus()
      editor.setTextCursorPosition(inserted, "start")
      try {
        suggestionMenu?.openSuggestionMenu("/")
      } catch {
        // Ignore if suggestion menu is absent.
      }
    }
  }

  const applyAlignment = (choice: BlockAlignmentChoice) => {
    if (!isActionCurrent()) return
    const tr = createBlockAlignmentTransaction(editor.prosemirrorState, targetIds, choice, noteTextJustify)
    dispatchEditableTransaction(editor, tr)
    onDismiss({ focusMode: blockMenu.bookmark ? "restore-bookmark" : "restore-target-block" })
  }

  const handleNest = (direction: "in" | "out") => {
    if (!isActionCurrent()) return
    if (direction === "in" ? !capabilities.canNest : !capabilities.canUnnest) return
    if (targetBlocks.length === 1 && editor.getTextCursorPosition().block.id !== anchorBlock.id) {
      editor.setTextCursorPosition(anchorBlock, "end")
    }
    if (direction === "in") editor.nestBlock()
    else editor.unnestBlock()
    onDismiss({ focusMode: "restore-target-block" })
  }

  const handleDuplicate = () => {
    if (!isActionCurrent()) return
    const result = createDuplicateBlocksTransaction(editor.prosemirrorState, targetIds)
    if (result && dispatchEditableTransaction(editor, result.transaction)) {
      editor.prosemirrorView.dispatch(closeHistory(editor.prosemirrorState.tr))
    }
    onDismiss({ focusMode: "keep-selection" })
  }

  const handleMove = (direction: "up" | "down") => {
    if (!isActionCurrent()) return
    if (direction === "up" ? !capabilities.canMoveUp : !capabilities.canMoveDown) return
    if (targetBlocks.length === 1 && editor.getTextCursorPosition().block.id !== anchorBlock.id) {
      editor.setTextCursorPosition(anchorBlock, "end")
    }
    if (direction === "up") editor.moveBlocksUp()
    else editor.moveBlocksDown()
    onDismiss({ focusMode: "restore-target-block" })
  }

  const handleCopyMarkdown = async () => {
    if (closing || surfaceStore.getState().blockMenu.ownerToken !== blockMenu.ownerToken) return
    const currentBlocks = targetIds
      .map(id => {
        try { return editor.getBlock(id) as Block<any, any, any> | undefined } catch { return undefined } // eslint-disable-line @typescript-eslint/no-explicit-any
      })
      .filter((b): b is Block<any, any, any> => Boolean(b)) // eslint-disable-line @typescript-eslint/no-explicit-any
    const markdown = currentBlocks.length ? editor.blocksToMarkdownLossy(currentBlocks) : ""
    await copyTextToClipboard(markdown)
    onDismiss({ focusMode: blockMenu.bookmark ? "restore-bookmark" : "restore-target-block" })
  }

  const handleDelete = () => {
    if (!isActionCurrent()) return
    const result = createDeleteBlocksTransaction(editor.prosemirrorState, targetIds)
    dispatchEditableTransaction(editor, result?.transaction)
    onDismiss({ focusMode: "keep-selection" })
  }

  const handleTableAction = (action: TableMenuAction) => {
    if (!isActionCurrent() || !tableContext) return
    executeTableMenuAction(editor, action, {
      tableBlockId: tableContext.tableBlockId,
      expectedCellPos: tableContext.activeCellPos,
    })
    onDismiss({ focusMode: "keep-selection" })
  }

  const blockHasLeftOverride = Boolean(findBlockInDoc(pmState.doc, targetIds[0] ?? "")?.node.firstChild?.attrs?.textAlignOverride)

  const toggleLiveTableHeader = (field: "headerRows" | "headerCols") => {
    if (!isActionCurrent() || !anchorBlock) return
    const liveBlock = (() => {
      try { return editor.getBlock(anchorBlock.id) } catch { return undefined }
    })()
    if (!liveBlock || liveBlock.type !== "table") return
    const liveContent =
      liveBlock.content && !Array.isArray(liveBlock.content) && liveBlock.content.type === "tableContent"
        ? liveBlock.content
        : undefined
    if (!liveContent) return
    const currentlySet = Boolean(liveContent[field])
    editor.updateBlock(liveBlock, {
      content: { ...liveContent, [field]: currentlySet ? undefined : 1 },
    })
    onDismiss({ focusMode: "restore-target-block" })
  }

  const renderTableMenuSection = () => {
    if (!isTable) return null
    const tableContent =
      anchorBlock.content && !Array.isArray(anchorBlock.content) && anchorBlock.content.type === "tableContent"
        ? anchorBlock.content
        : undefined
    if (!tableContent) return null
    const isHeaderRow = Boolean(tableContent.headerRows)
    const isHeaderCol = Boolean(tableContent.headerCols)
    return (
      <>
        <div className="one-menu-divider" role="separator" />
        {tableContext && (
          <button
            ref={el => { triggerRefs.current.table = el }}
            type="button"
            role="menuitem"
            aria-haspopup="true"
            aria-expanded={!closing && openSubmenu === "table"}
            data-submenu="table"
            className="bn-menu-item one-block-menu-item"
            data-menu-active={!closing && openSubmenu === "table" ? "" : undefined}
            onMouseDown={event => event.preventDefault()}
            onMouseEnter={() => {
              clearHoverTip()
              setOpenSubmenu("table")
            }}
            onClick={event => openSubmenuPanel("table", event.detail === 0)}
          >
            <span className="one-block-menu-icon"><Table2Icon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
            <span className="one-block-menu-row">
              <span>Table rows &amp; columns</span>
              <ChevronRight size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} className="one-block-menu-chevron" />
            </span>
          </button>
        )}
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={isHeaderRow}
          className="bn-menu-item one-block-menu-item"
          onMouseDown={event => event.preventDefault()}
          onMouseEnter={() => {
            clearHoverTip()
            setOpenSubmenu(null)
          }}
          onClick={() => toggleLiveTableHeader("headerRows")}
        >
          <span className="one-block-menu-icon">{isHeaderRow ? ALIGN_CHECK : ""}</span>
          <span className="one-block-menu-row">
            <span>{dict.drag_handle.header_row_menuitem}</span>
          </span>
        </button>
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={isHeaderCol}
          className="bn-menu-item one-block-menu-item"
          onMouseDown={event => event.preventDefault()}
          onMouseEnter={() => {
            clearHoverTip()
            setOpenSubmenu(null)
          }}
          onClick={() => toggleLiveTableHeader("headerCols")}
        >
          <span className="one-block-menu-icon">{isHeaderCol ? ALIGN_CHECK : ""}</span>
          <span className="one-block-menu-row">
            <span>{dict.drag_handle.header_column_menuitem}</span>
          </span>
        </button>
      </>
    )
  }

  return (
    <>
      <div
        ref={menuRef}
        role="menu"
        tabIndex={-1}
        aria-label="Block actions"
        data-state={closing ? "closed" : "open"}
        data-scroll-more={hasScrollMore ? "true" : undefined}
        className="bn-menu-dropdown bn-drag-handle-menu one-block-menu"
        style={{
          position: "fixed",
          left: menuPos.left,
          top: menuPos.top,
          ["--one-block-menu-avail" as string]: `${menuPos.maxHeight}px`,
        }}
        inert={closing ? true : undefined}
        onKeyDown={onMenuKeyDown}
      >
        <div ref={scrollRef} className="one-block-menu-scroll" onScroll={syncScrollCue}>
          {canTurnInto && (
            <>
              <div className="one-block-menu-label-row">
                <span className="one-block-menu-label">Turn into</span>
                {activeTip && (
                  <span id="one-block-grid-tooltip" role="status" className="one-block-grid-inline-hint">
                    <span>{activeTip.title}</span>
                    {activeTip.hint && <kbd className="one-block-menu-kbd">{activeTip.hint}</kbd>}
                  </span>
                )}
              </div>
              <div
                className="one-block-turn-grid"
                role="group"
                aria-label="Turn into"
                onMouseLeave={clearHoverTip}
              >
                {TURN_INTO_BLOCK_TYPES.map((entry) => {
                  const Icon = BLOCK_TYPE_ICONS[entry.id]
                  const pressed = targetBlocks.length === 1 && isTurnIntoMatch(entry, targetBlocks[0]!)
                  const tip = formatTurnIntoTooltip(entry, apple)
                  const isTipVisible = activeTip?.title === entry.title
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      role="menuitemradio"
                      className="one-block-turn-cell"
                      aria-label={tip.label}
                      aria-checked={pressed}
                      aria-pressed={pressed}
                      aria-describedby={isTipVisible ? "one-block-grid-tooltip" : undefined}
                      onMouseDown={event => event.preventDefault()}
                      onMouseEnter={() => {
                        setOpenSubmenu(null)
                        scheduleHoverTip(entry.id)
                      }}
                      onFocus={event => {
                        if (event.currentTarget.matches?.(":focus-visible")) {
                          setFocusedTipId(entry.id)
                        }
                      }}
                      onBlur={() => setFocusedTipId(current => (current === entry.id ? null : current))}
                      onClick={() => handleTurnInto(entry)}
                    >
                      <Icon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />
                    </button>
                  )
                })}
              </div>
              <div className="one-menu-divider" role="separator" />
            </>
          )}

          {hasColorProp && (
            <button
              ref={el => { triggerRefs.current.color = el }}
              type="button"
              role="menuitem"
              aria-haspopup="true"
              aria-expanded={!closing && openSubmenu === "color"}
              data-submenu="color"
              className="bn-menu-item one-block-menu-item"
              data-menu-active={!closing && openSubmenu === "color" ? "" : undefined}
              onMouseDown={event => event.preventDefault()}
              onMouseEnter={() => {
                clearHoverTip()
                setOpenSubmenu("color")
              }}
              onClick={event => openSubmenuPanel("color", event.detail === 0)}
            >
              <span className="one-block-menu-icon"><PaletteIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
              <span className="one-block-menu-row">
                <span>Color</span>
                <ChevronRight size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} className="one-block-menu-chevron" />
              </span>
            </button>
          )}

          {alignmentState && (
            <button
              ref={el => { triggerRefs.current.align = el }}
              type="button"
              role="menuitem"
              aria-haspopup="true"
              aria-expanded={!closing && openSubmenu === "align"}
              data-submenu="align"
              className="bn-menu-item one-block-menu-item"
              data-menu-active={!closing && openSubmenu === "align" ? "" : undefined}
              onMouseDown={event => event.preventDefault()}
              onMouseEnter={() => {
                clearHoverTip()
                setOpenSubmenu("align")
              }}
              onClick={event => openSubmenuPanel("align", event.detail === 0)}
            >
              <span className="one-block-menu-icon"><AlignLeftIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
              <span className="one-block-menu-row">
                <span>Align</span>
                <ChevronRight size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} className="one-block-menu-chevron" />
              </span>
            </button>
          )}

          {aiState.visible && opportunity && noteActions?.formatBlock && (
            <button
              type="button"
              role="menuitem"
              className="bn-menu-item one-block-menu-item one-block-menu-ai"
              aria-disabled={!aiState.enabled}
              aria-busy={aiState.busy || undefined}
              onPointerDown={event => {
                event.preventDefault()
                if (aiState.enabled) noteActions.pointerDownBlock(opportunity, event)
              }}
              onMouseDown={event => event.preventDefault()}
              onMouseEnter={() => {
                clearHoverTip()
                setOpenSubmenu(null)
              }}
              onClick={event => {
                if (!isActionCurrent() || !aiState.enabled) return
                const triggerEl = event.currentTarget
                onDismiss({ focusMode: "restore-target-block" })
                void noteActions.formatBlock!(opportunity, triggerEl)
              }}
            >
              <span className="one-block-menu-icon one-block-menu-ai-icon">
                {aiState.busy
                  ? <LoaderCircle size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} className="one-spin" />
                  : <SparklesIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} />}
              </span>
              <span className="one-block-menu-row">
                <span>{aiState.busy ? "Formatting…" : opportunity.label}</span>
              </span>
            </button>
          )}

          {renderTableMenuSection()}

          <button
            type="button"
            role="menuitem"
            className="bn-menu-item one-block-menu-item"
            onMouseDown={event => event.preventDefault()}
            onMouseEnter={() => {
              clearHoverTip()
              setOpenSubmenu(null)
            }}
            onClick={handleInsertBelow}
          >
            <span className="one-block-menu-icon"><Plus size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
            <span className="one-block-menu-row">
              <span>Insert block below</span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="bn-menu-item one-block-menu-item"
            aria-disabled={!capabilities.canNest}
            aria-keyshortcuts={ariaKeyshortcuts("Tab", apple)}
            onMouseDown={event => event.preventDefault()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() => handleNest("in")}
          >
            <span className="one-block-menu-icon"><IndentIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
            <span className="one-block-menu-row">
              <span>Indent</span>
              <kbd className="one-block-menu-kbd">{formatShortcut("Tab", apple)}</kbd>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="bn-menu-item one-block-menu-item"
            aria-disabled={!capabilities.canUnnest}
            aria-keyshortcuts={ariaKeyshortcuts("Shift-Tab", apple)}
            onMouseDown={event => event.preventDefault()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() => handleNest("out")}
          >
            <span className="one-block-menu-icon"><OutdentIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
            <span className="one-block-menu-row">
              <span>Outdent</span>
              <kbd className="one-block-menu-kbd">{formatShortcut("Shift-Tab", apple)}</kbd>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="bn-menu-item one-block-menu-item"
            aria-keyshortcuts={ariaKeyshortcuts(NOTE_SHORTCUTS.duplicate, apple)}
            onMouseDown={event => event.preventDefault()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={handleDuplicate}
          >
            <span className="one-block-menu-icon"><CopyIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
            <span className="one-block-menu-row">
              <span>Duplicate</span>
              <kbd className="one-block-menu-kbd">{formatShortcut(NOTE_SHORTCUTS.duplicate, apple)}</kbd>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="bn-menu-item one-block-menu-item"
            aria-disabled={!capabilities.canMoveUp}
            aria-keyshortcuts={ariaKeyshortcuts(NOTE_SHORTCUTS.moveUp, apple)}
            onMouseDown={event => event.preventDefault()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() => handleMove("up")}
          >
            <span className="one-block-menu-icon"><ArrowUp size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
            <span className="one-block-menu-row">
              <span>Move up</span>
              <kbd className="one-block-menu-kbd">{formatShortcut(NOTE_SHORTCUTS.moveUp, apple)}</kbd>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="bn-menu-item one-block-menu-item"
            aria-disabled={!capabilities.canMoveDown}
            aria-keyshortcuts={ariaKeyshortcuts(NOTE_SHORTCUTS.moveDown, apple)}
            onMouseDown={event => event.preventDefault()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() => handleMove("down")}
          >
            <span className="one-block-menu-icon"><ArrowDownIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
            <span className="one-block-menu-row">
              <span>Move down</span>
              <kbd className="one-block-menu-kbd">{formatShortcut(NOTE_SHORTCUTS.moveDown, apple)}</kbd>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="bn-menu-item one-block-menu-item"
            onMouseDown={event => event.preventDefault()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() => { void handleCopyMarkdown() }}
          >
            <span className="one-block-menu-icon"><FileTextIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
            <span className="one-block-menu-row">
              <span>Copy as Markdown</span>
            </span>
          </button>

          <div className="one-menu-divider" role="separator" />

          <button
            type="button"
            role="menuitem"
            className="bn-menu-item one-block-menu-item one-block-menu-delete"
            aria-keyshortcuts={ariaKeyshortcuts("Delete", apple)}
            onMouseDown={event => event.preventDefault()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={handleDelete}
          >
            <span className="one-block-menu-icon"><Trash2 size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
            <span className="one-block-menu-row">
              <span>{formatDeleteLabel(targetIds.length)}</span>
              <kbd className="one-block-menu-kbd">{formatShortcut("Delete", apple)}</kbd>
            </span>
          </button>
        </div>
      </div>

      {!closing && openSubmenu === "color" && hasColorProp && (
        <div
          ref={submenuRef}
          role="dialog"
          aria-label="Color"
          data-state="open"
          className="bn-menu-dropdown one-block-submenu one-color-popover"
          style={{
            position: "fixed",
            left: submenuPos.left,
            top: submenuPos.top,
            maxBlockSize: submenuPos.maxHeight,
          }}
          onKeyDown={event => onSubmenuKeyDown("color", event)}
        >
          <ColorSwatchGrid
            scope={{ kind: "block", blockIds: targetIds }}
            autoFocus={submenuOpenedByKeyboard}
            onDone={opts => {
              if (opts?.restoreTrigger) closeSubmenuToTrigger("color")
              else onDismiss({ focusMode: "restore-target-block" })
            }}
          />
        </div>
      )}

      {!closing && openSubmenu === "align" && alignmentState && (
        <div
          ref={submenuRef}
          role="menu"
          aria-label="Align"
          data-state="open"
          className="bn-menu-dropdown one-block-submenu"
          style={{
            position: "fixed",
            left: submenuPos.left,
            top: submenuPos.top,
            maxBlockSize: submenuPos.maxHeight,
          }}
          onKeyDown={event => onSubmenuKeyDown("align", event)}
        >
          {noteTextJustify !== "left" && (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={alignmentState.justify && !blockHasLeftOverride}
              className="bn-menu-item one-block-menu-item"
              onMouseDown={event => event.preventDefault()}
              onClick={() => applyAlignment("justify")}
            >
              <span className="one-block-menu-icon"><AlignJustifyIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
              <span className="one-block-menu-row">
                <span>Justify (note default)</span>
                {alignmentState.justify && !blockHasLeftOverride && (
                  <kbd className="one-block-menu-kbd">{ALIGN_CHECK}</kbd>
                )}
              </span>
            </button>
          )}
          <button
            type="button"
            role="menuitemradio"
            aria-checked={alignmentState.left}
            className="bn-menu-item one-block-menu-item"
            onMouseDown={event => event.preventDefault()}
            onClick={() => applyAlignment("left")}
          >
            <span className="one-block-menu-icon"><AlignLeftIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
            <span className="one-block-menu-row">
              <span>Left</span>
              {alignmentState.left && <kbd className="one-block-menu-kbd">{ALIGN_CHECK}</kbd>}
            </span>
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={alignmentState.center}
            className="bn-menu-item one-block-menu-item"
            onMouseDown={event => event.preventDefault()}
            onClick={() => applyAlignment("center")}
          >
            <span className="one-block-menu-icon"><AlignCenterIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
            <span className="one-block-menu-row">
              <span>Center</span>
              {alignmentState.center && <kbd className="one-block-menu-kbd">{ALIGN_CHECK}</kbd>}
            </span>
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={alignmentState.right}
            className="bn-menu-item one-block-menu-item"
            onMouseDown={event => event.preventDefault()}
            onClick={() => applyAlignment("right")}
          >
            <span className="one-block-menu-icon"><AlignRightIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} /></span>
            <span className="one-block-menu-row">
              <span>Right</span>
              {alignmentState.right && <kbd className="one-block-menu-kbd">{ALIGN_CHECK}</kbd>}
            </span>
          </button>
        </div>
      )}

      {!closing && openSubmenu === "table" && tableContext && (
        <div
          ref={submenuRef}
          role="menu"
          aria-label={`Table rows and columns (${tableContext.targetLabel})`}
          data-state="open"
          className="bn-menu-dropdown one-block-submenu"
          style={{
            position: "fixed",
            left: submenuPos.left,
            top: submenuPos.top,
            maxBlockSize: submenuPos.maxHeight,
          }}
          onKeyDown={event => onSubmenuKeyDown("table", event)}
        >
          <div className="one-block-menu-subcaption">
            {tableContext.targetLabel}
            {!tableContext.hasActiveCell && " · Select cell to edit/delete"}
          </div>
          {(
            [
              [
                "add-row-above",
                tableContext.hasActiveCell ? dict.table_handle.add_above_menuitem : "Add row at top",
                tableContext.canAddRowAbove,
              ],
              [
                "add-row-below",
                tableContext.hasActiveCell ? dict.table_handle.add_below_menuitem : "Add row at bottom",
                tableContext.canAddRowBelow,
              ],
              [
                "add-col-left",
                tableContext.hasActiveCell ? dict.table_handle.add_left_menuitem : "Add column at start",
                tableContext.canAddColLeft,
              ],
              [
                "add-col-right",
                tableContext.hasActiveCell ? dict.table_handle.add_right_menuitem : "Add column at end",
                tableContext.canAddColRight,
              ],
              ["split-cell", "Split cell", tableContext.canSplitCell],
              ["merge-cells", "Merge cells", tableContext.canMergeCells],
              [
                "delete-row",
                tableContext.hasActiveCell && tableContext.rowIndex !== null
                  ? (tableContext.selectedRowCount ?? 1) > 1
                    ? `Delete ${tableContext.selectedRowCount} rows`
                    : `Delete row ${tableContext.rowIndex + 1}`
                  : dict.table_handle.delete_row_menuitem,
                tableContext.canDeleteRow,
              ],
              [
                "delete-col",
                tableContext.hasActiveCell && tableContext.colIndex !== null
                  ? (tableContext.selectedColCount ?? 1) > 1
                    ? `Delete ${tableContext.selectedColCount} columns`
                    : `Delete column ${columnLetters(tableContext.colIndex)}`
                  : dict.table_handle.delete_column_menuitem,
                tableContext.canDeleteCol,
              ],
            ] as readonly [TableMenuAction, string, boolean][]
          ).map(([action, text, enabled]) => (
            <button
              key={action}
              type="button"
              role="menuitem"
              aria-disabled={!enabled}
              title={!enabled && !tableContext.hasActiveCell ? "Select a cell in this table" : undefined}
              className={`bn-menu-item one-block-menu-item${action.startsWith("delete-") ? " one-block-menu-delete" : ""}`}
              onMouseDown={event => event.preventDefault()}
              onClick={() => { if (enabled) handleTableAction(action) }}
            >
              <span className="one-block-menu-row">
                <span>{text}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </>
  )
}

/**
 * Mounted inside `NoteEditorSurface`. Owns the single portaled `BlockActionsMenu` for grip clicks,
 * coarse-pointer taps, `Mod+/`, and step-1 Escape -> `Enter`, plus the screen-reader announcement
 * for step-1 block selection.
 */
export function NoteBlockMenuHost() {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const surfaceStore = getEditorSurfaceStore(editor)
  const surfaceState = useEditorSurfaceState(editor)
  const isEditable = useEditorState({ editor, selector: ({ editor: ed }) => ed.isEditable })
  const reducedMotion = usePrefersReducedMotion()

  const keyboardExt = useMemo(() => {
    try { return editor.getExtension(createNoteKeyboardExtension) } catch { return undefined }
  }, [editor])
  const selectedBlockId = useExtensionState(createNoteKeyboardExtension, {
    selector: state => state?.selectedBlockId ?? null,
  })

  const [renderedState, setRenderedState] = useState<BlockMenuSurfaceState | null>(null)
  const renderedStateRef = useRef<BlockMenuSurfaceState | null>(null)
  const [closing, setClosing] = useState(false)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useLayoutEffect(() => {
    clearTimeout(closeTimerRef.current)
    closeTimerRef.current = undefined

    if (!isEditable) {
      surfaceStore.closeBlockMenu()
      keyboardExt?.closeBlockMenu()
      renderedStateRef.current = null
      setClosing(false)
      setRenderedState(null)
      return
    }

    if (surfaceState.blockMenu.open) {
      renderedStateRef.current = surfaceState.blockMenu
      setRenderedState(surfaceState.blockMenu)
      setClosing(false)
      return
    }

    if (!renderedStateRef.current) {
      setClosing(false)
      return
    }

    if (reducedMotion || surfaceState.activeOwner.kind !== null) {
      renderedStateRef.current = null
      setClosing(false)
      setRenderedState(null)
      return
    }

    setClosing(true)
    closeTimerRef.current = setTimeout(() => {
      renderedStateRef.current = null
      setClosing(false)
      setRenderedState(null)
    }, MOTION.exit + 24)
  }, [isEditable, keyboardExt, reducedMotion, surfaceState.activeOwner.kind, surfaceState.blockMenu, surfaceStore])

  useEffect(() => () => clearTimeout(closeTimerRef.current), [])

  const onDismiss = useCallback((
    options?: { focusMode?: BlockMenuFocusMode },
  ) => {
    const active = renderedState ?? surfaceState.blockMenu
    const focusMode = options?.focusMode ?? "restore-bookmark"
    surfaceStore.closeBlockMenu()
    keyboardExt?.closeBlockMenu()

    if (focusMode === "restore-block-selected" && active.selectedBlockIdBeforeOpen) {
      try {
        const view = editor.prosemirrorView
        const found = findBlockInDoc(view.state.doc, active.selectedBlockIdBeforeOpen)
        if (found) {
          editor.focus()
          view.dispatch(
            view.state.tr.setMeta(noteKeyboardPluginKey, { selectedBlockId: active.selectedBlockIdBeforeOpen }),
          )
          return
        }
      } catch {
        // Fall back to focus below.
      }
    }

    if (focusMode === "restore-target-block") {
      try {
        const view = editor.prosemirrorView
        const targetBlockId = active.blockId
        if (targetBlockId && findBlockInDoc(view.state.doc, targetBlockId)) {
          editor.focus()
          editor.setTextCursorPosition(targetBlockId, "end")
          return
        }
      } catch {
        // Fall back to bookmark/focus.
      }
    }

    if (focusMode === "restore-bookmark") {
      try {
        const view = editor.prosemirrorView
        const resolved = resolveSafeSelectionBookmark(view.state.doc, active.bookmark)
        if (resolved) {
          editor.focus()
          view.dispatch(view.state.tr.setSelection(resolved))
          return
        }
        if (active.blockId && findBlockInDoc(view.state.doc, active.blockId)) {
          editor.focus()
          editor.setTextCursorPosition(active.blockId, "end")
          return
        }
      } catch {
        // Fall back to focus.
      }
      editor.focus()
    } else if (focusMode === "keep-selection") {
      try {
        editor.focus()
      } catch {
        // Ignore.
      }
    } else if (focusMode === "restore-if-lost") {
      requestAnimationFrame(() => {
        try {
          const doc = editor.domElement?.ownerDocument ?? document
          const activeEl = doc.activeElement
          if (!activeEl || activeEl === doc.body || activeEl === doc.documentElement) {
            editor.focus()
          }
        } catch {
          // Ignore.
        }
      })
    }
  }, [editor, keyboardExt, renderedState, surfaceState.blockMenu, surfaceStore])

  const portalTarget = editor.portalElement ?? (typeof document !== "undefined" ? document.body : null)
  const selectedAnnouncement = selectedBlockId
    ? "Block selected. Press Enter for actions, Backspace or Delete to remove, or Escape again to exit the editor."
    : ""

  return (
    <>
      <div className="one-sr-only" aria-live="polite">
        {selectedAnnouncement}
      </div>
      {renderedState && portalTarget && createPortal(
        <BlockActionsMenu blockMenu={renderedState} closing={closing} onDismiss={onDismiss} />,
        portalTarget,
      )}
    </>
  )
}
