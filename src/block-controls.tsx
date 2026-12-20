"use client"

/**
 * Side menu (+ and grip), drag & drop feedback, and table handles. SEAM owned by pkg:block-handles
 * (one-design/SPEC.md §4, PACKAGES.md §1). Keeps the public exports `NoteSideMenuController`,
 * `NoteTableHandlesController`, and `NOTE_DROP_CURSOR` mounted by `note-editor.tsx`.
 */
import { EMPTY_CELL_HEIGHT, EMPTY_CELL_WIDTH, type Block, type PartialTableContent } from "@blocknote/core"
import {
  FormattingToolbarExtension, ShowSelectionExtension, SideMenuExtension, SuggestionMenu, TableHandlesExtension,
  type DropCursorOptions,
} from "@blocknote/core/extensions"
import {
  type ExtendButtonProps, type FloatingUIOptions, SideMenuController, type TableCellButtonProps,
  TableCellMenu, TableHandleMenu, type TableHandleMenuProps, type TableHandleProps, TableHandlesController,
  useBlockNoteEditor, useComponentsContext, useDictionary, useExtension, useExtensionState,
} from "@blocknote/react"
import { ChevronDown, Plus } from "@phil8-li/open-icon-library/react"
import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type DragEvent as ReactDragEvent, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react"
import { createPortal } from "react-dom"
import { GripVerticalIcon } from "./editor-icons.tsx"
import { floatingTransition, NOTE_ICON_SIZE, NOTE_ICON_STROKE } from "./editor-ui.ts"
import { createFirstLineMiddleware } from "./first-line.ts"
import { BlockActionsMenu } from "./block-menu.tsx"
import { createNoteKeyboardExtension } from "./keyboard.ts"

/** Drop indicator options passed to `useCreateNoteEditor` (`--one-accent` color applied in CSS). */
export const NOTE_DROP_CURSOR: DropCursorOptions = { width: 2, color: false }

const TOOLTIP_DELAY_MS = 500
const POINTER_REVEAL_DISTANCE_PX = 4
const BARE_MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"])

type PointerPoint = { x: number; y: number }

function columnLetters(index: number): string {
  let n = Math.max(0, Math.floor(index)) + 1
  let out = ""
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function collectDraggedBlockIds(editor: ReturnType<typeof useBlockNoteEditor<any, any, any>>, fallbackId: string): string[] {
  const ids = new Set<string>()
  try {
    const selection = editor.prosemirrorState.selection as unknown as {
      nodes?: ReadonlyArray<{ attrs?: { id?: unknown } }>
      node?: { attrs?: { id?: unknown } }
    }
    if (Array.isArray(selection.nodes)) {
      for (const node of selection.nodes) {
        if (typeof node.attrs?.id === "string" && node.attrs.id) ids.add(node.attrs.id)
      }
    }
    if (typeof selection.node?.attrs?.id === "string" && selection.node.attrs.id) {
      ids.add(selection.node.attrs.id)
    }
  } catch {
    // Selection inspection is best-effort.
  }
  if (!ids.size && fallbackId) ids.add(fallbackId)
  return [...ids]
}

const dragStyleSheets = new WeakMap<Document, CSSStyleSheet>()

function updateDragStyleSheet(doc: Document | null | undefined, blockIds: readonly string[]) {
  if (!doc || typeof CSSStyleSheet === "undefined" || !("adoptedStyleSheets" in doc)) return
  let sheet = dragStyleSheets.get(doc)
  const selectors = blockIds
    .filter(Boolean)
    .map(id => `.one-editor .one-body[data-dragging] .bn-block-outer[data-id="${CSS.escape(id)}"]`)
  if (selectors.length === 0) {
    if (sheet) {
      sheet.replaceSync("")
      doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(s => s !== sheet)
      dragStyleSheets.delete(doc)
    }
    return
  }
  if (!sheet) {
    sheet = new CSSStyleSheet()
    dragStyleSheets.set(doc, sheet)
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet]
  }
  sheet.replaceSync(`${selectors.join(",\n")} {\n  opacity: var(--one-disabled-opacity);\n}`)
}

function setBodyDraggingState(body: Element | null, dragging: boolean, blockIds: readonly string[] = []) {
  if (!body) return
  const doc = body.ownerDocument
  for (const prev of Array.from(body.querySelectorAll("[data-one-drag-source]"))) {
    prev.removeAttribute("data-one-drag-source")
  }
  if (!dragging) {
    body.removeAttribute("data-dragging")
    updateDragStyleSheet(doc, [])
    return
  }
  const uniqueIds = [...new Set(blockIds.filter(Boolean))]
  body.setAttribute("data-dragging", "")
  updateDragStyleSheet(doc, uniqueIds)
  for (const id of uniqueIds) {
    const outer = body.querySelector(`[data-node-type="blockOuter"][data-id="${CSS.escape(id)}"]`)
    outer?.setAttribute("data-one-drag-source", "")
  }
}

function useDelayedTooltip(options: {
  label: string
  disabled?: boolean
  portalRoot?: HTMLElement | null
}) {
  const { label, disabled = false, portalRoot } = options
  const tooltipId = useId()
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const tooltipRef = useRef<HTMLDivElement | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<{ top: number; left: number; place: "top" | "bottom" }>({
    top: 0, left: 0, place: "top",
  })

  const clear = useCallback(() => {
    clearTimeout(timerRef.current)
    timerRef.current = undefined
    setOpen(false)
  }, [])

  const schedule = useCallback(() => {
    if (disabled) return
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      const el = buttonRef.current
      if (!el || !el.isConnected) return
      const rect = el.getBoundingClientRect()
      const place = rect.top < 44 ? "bottom" : "top"
      setCoords({
        top: place === "top" ? rect.top - 6 : rect.bottom + 6,
        left: rect.left + rect.width / 2,
        place,
      })
      setOpen(true)
    }, TOOLTIP_DELAY_MS)
  }, [disabled])

  useEffect(() => {
    if (disabled) clear()
  }, [disabled, clear])

  useEffect(() => () => clearTimeout(timerRef.current), [])

  useLayoutEffect(() => {
    if (!open) return
    const tip = tooltipRef.current
    const anchor = buttonRef.current
    if (!tip || !anchor) return
    const anchorRect = anchor.getBoundingClientRect()
    const tipRect = tip.getBoundingClientRect()
    const winW = tip.ownerDocument.documentElement.clientWidth || window.innerWidth
    const half = tipRect.width / 2
    const clampedCenter = Math.max(8 + half, Math.min(winW - 8 - half, anchorRect.left + anchorRect.width / 2))
    tip.style.left = `${clampedCenter}px`
  }, [open, coords.top, coords.left])

  const triggerProps = {
    onMouseEnter: () => { schedule() },
    onMouseLeave: () => { clear() },
    onFocus: (event: ReactFocusEvent<HTMLButtonElement>) => {
      if (event.currentTarget.matches(":focus-visible")) schedule()
    },
    onBlur: () => { clear() },
    onPointerDown: () => { clear() },
  }

  const target = portalRoot ?? (typeof document !== "undefined" ? document.body : null)
  const tooltipNode = open && target
    ? createPortal(
      <div
        ref={tooltipRef}
        id={tooltipId}
        role="tooltip"
        className="bn-tooltip one-side-tooltip"
        data-place={coords.place}
        style={{ top: coords.top, left: coords.left }}
      >
        {label}
      </div>,
      target,
    )
    : null

  return {
    buttonRef,
    tooltipId: open ? tooltipId : undefined,
    triggerProps,
    clearTooltip: clear,
    tooltipNode,
  }
}

function NoteAddButton({ block }: { block: Block<any, any, any> }) {
  const editor = useBlockNoteEditor<any, any, any>()
  const suggestionMenu = useExtension(SuggestionMenu)

  const tooltip = useDelayedTooltip({
    label: "Add below · Alt-click to add above",
    portalRoot: editor.portalElement,
  })

  const activate = useCallback((insertAbove: boolean) => {
    tooltip.clearTooltip()
    const isEmptyInlineBlock =
      !insertAbove &&
      block.type !== "codeBlock" &&
      Array.isArray(block.content) &&
      block.content.length === 0

    if (isEmptyInlineBlock) {
      editor.setTextCursorPosition(block)
      suggestionMenu.openSuggestionMenu("/")
      return
    }

    const insertedBlock = editor.insertBlocks(
      [{ type: "paragraph" }],
      block,
      insertAbove ? "before" : "after",
    )[0]
    editor.setTextCursorPosition(insertedBlock)
    suggestionMenu.openSuggestionMenu("/")
  }, [block, editor, suggestionMenu, tooltip])

  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    activate(event.altKey)
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === " " || event.code === "Space") {
      event.preventDefault()
    }
  }

  const handleKeyUp = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === " " || event.code === "Space") {
      event.preventDefault()
      activate(event.altKey)
    }
  }

  return (
    <>
      <button
        ref={tooltip.buttonRef}
        type="button"
        tabIndex={-1}
        className="bn-button one-side-btn one-side-add"
        aria-label="Add block below"
        aria-describedby={tooltip.tooltipId}
        data-test="dragHandleAdd"
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onMouseEnter={tooltip.triggerProps.onMouseEnter}
        onMouseLeave={tooltip.triggerProps.onMouseLeave}
        onFocus={tooltip.triggerProps.onFocus}
        onBlur={tooltip.triggerProps.onBlur}
        onPointerDown={tooltip.triggerProps.onPointerDown}
      >
        <Plus size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} style={{ pointerEvents: "none" }} />
      </button>
      {tooltip.tooltipNode}
    </>
  )
}

function NoteGripButton({ block }: { block: Block<any, any, any> }) {
  const Components = useComponentsContext()!
  const editor = useBlockNoteEditor<any, any, any>()
  const sideMenu = useExtension(SideMenuExtension)
  const [menuOpen, setMenuOpen] = useState(false)
  const [dragging, setDragging] = useState(false)

  const tooltip = useDelayedTooltip({
    label: "Drag to move · Click for actions",
    disabled: menuOpen || dragging,
    portalRoot: editor.portalElement,
  })

  const handleOpenChange = (open: boolean) => {
    setMenuOpen(open)
    if (open) {
      tooltip.clearTooltip()
      sideMenu.freezeMenu()
    } else {
      sideMenu.unfreezeMenu()
      requestAnimationFrame(() => {
        const doc = editor.domElement?.ownerDocument
        if (editor.domElement?.isConnected && doc?.activeElement === doc?.body) {
          editor.focus()
        }
      })
    }
  }

  const handleDragStart = (event: ReactDragEvent<HTMLButtonElement>) => {
    tooltip.clearTooltip()
    setDragging(true)
    sideMenu.blockDragStart(event, block)
    const body = event.currentTarget.closest(".one-body")
    setBodyDraggingState(body, true, collectDraggedBlockIds(editor, block.id))
  }

  const handleDragEnd = (event: ReactDragEvent<HTMLButtonElement>) => {
    setDragging(false)
    setBodyDraggingState(event.currentTarget.closest(".one-body"), false)
    sideMenu.blockDragEnd()
    // Match BlockNote's closeDropCursor pattern so Escape-cancelled drags do not linger 5s.
    const dom = editor.domElement
    if (dom) {
      const evt = new Event("dragleave", { bubbles: false })
      ;(evt as { synthetic?: boolean }).synthetic = true
      dom.dispatchEvent(evt)
    }
  }

  return (
    <>
      <Components.Generic.Menu.Root onOpenChange={handleOpenChange} position="bottom-start">
        <Components.Generic.Menu.Trigger>
          <button
            ref={tooltip.buttonRef}
            type="button"
            tabIndex={-1}
            draggable={true}
            className="bn-button one-side-btn one-side-grip"
            aria-label="Block actions"
            aria-expanded={menuOpen}
            aria-describedby={tooltip.tooltipId}
            data-test="dragHandle"
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onMouseEnter={tooltip.triggerProps.onMouseEnter}
            onMouseLeave={tooltip.triggerProps.onMouseLeave}
            onFocus={tooltip.triggerProps.onFocus}
            onBlur={tooltip.triggerProps.onBlur}
            onPointerDown={tooltip.triggerProps.onPointerDown}
          >
            <GripVerticalIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} style={{ pointerEvents: "none" }} />
          </button>
        </Components.Generic.Menu.Trigger>
        <BlockActionsMenu />
      </Components.Generic.Menu.Root>
      {tooltip.tooltipNode}
    </>
  )
}

function NoteSideMenu() {
  const Components = useComponentsContext()!
  const block = useExtensionState(SideMenuExtension, {
    selector: state => state?.block,
  })

  if (!block) return null

  return (
    <Components.SideMenu.Root className="bn-side-menu">
      <NoteAddButton block={block} />
      <NoteGripButton block={block} />
    </Components.SideMenu.Root>
  )
}

function useOptionalExtensionFlag(
  editor: ReturnType<typeof useBlockNoteEditor<any, any, any>>,
  ext: unknown,
  pick: (state: any) => boolean,
): boolean {
  const store = useMemo(() => {
    try {
      return (editor.getExtension(ext as any) as { store?: { state: unknown; subscribe: (cb: () => void) => () => void } } | undefined)?.store
    } catch {
      return undefined
    }
  }, [editor, ext])
  return useSyncExternalStore(
    useCallback(cb => (store ? store.subscribe(cb) : () => {}), [store]),
    () => (store ? pick(store.state) : false),
    () => false,
  )
}

/** Mounted inside `NoteEditorSurface` (which is rendered with `sideMenu={false}`). */
export function NoteSideMenuController() {
  const editor = useBlockNoteEditor<any, any, any>()
  const sideMenu = useExtension(SideMenuExtension)
  const sideState = useExtensionState(SideMenuExtension, {
    selector: state => state ? { show: state.show, block: state.block } : undefined,
  })
  const suggestionOpen = useExtensionState(SuggestionMenu, {
    selector: state => Boolean(state?.show),
  })
  const formattingOpen = useOptionalExtensionFlag(editor, FormattingToolbarExtension, Boolean)
  const keyboardMenuOpen = useOptionalExtensionFlag(editor, createNoteKeyboardExtension, state => Boolean(state?.menuBlockId))
  const linkSelectionHeld = useOptionalExtensionFlag(editor, ShowSelectionExtension, state => Boolean(state?.enabledSet?.size))

  const [suppressed, setSuppressed] = useState(false)
  const [alignTick, setAlignTick] = useState(0)
  const suppressedRef = useRef(false)
  const lastPointerRef = useRef<PointerPoint | null>(null)
  const suppressedOriginRef = useRef<PointerPoint | null>(null)
  const showRef = useRef(false)
  showRef.current = Boolean(sideState?.show)

  const middleware = useMemo(() => createFirstLineMiddleware(), [])

  // Recompute alignment when blocks change type/size or fonts finish loading.
  useEffect(() => {
    const bump = () => {
      if (showRef.current) setAlignTick(tick => tick + 1)
    }
    const stopChange = editor.onChange(bump)
    const fonts = editor.domElement?.ownerDocument?.fonts
    fonts?.addEventListener?.("loadingdone", bump)
    return () => {
      stopChange()
      fonts?.removeEventListener?.("loadingdone", bump)
    }
  }, [editor])

  // Hide immediately on editor keydown; reveal only after pointermove > 4px.
  // Also manage `.one-body[data-dragging]` lifecycle cleanly across dragstart/dragend/drop.
  useEffect(() => {
    const dom = editor.domElement
    const doc = dom?.ownerDocument ?? (typeof document !== "undefined" ? document : null)
    const body = dom?.closest<HTMLElement>(".one-body") ?? null
    if (!dom || !doc) return

    const suppress = () => {
      if (sideMenu.menuFrozen) return
      suppressedOriginRef.current = lastPointerRef.current
      if (!suppressedRef.current) {
        suppressedRef.current = true
        setSuppressed(true)
      }
      body?.setAttribute("data-one-side-suppressed", "")
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (BARE_MODIFIER_KEYS.has(event.key)) return
      const target = event.target as Node | null
      if (!target || !dom.contains(target)) return
      suppress()
    }

    const onPointerMove = (event: MouseEvent) => {
      if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return
      const next = { x: event.clientX, y: event.clientY }
      lastPointerRef.current = next
      if (!suppressedRef.current) return
      const origin = suppressedOriginRef.current
      const movedEnough = !origin
        || Math.hypot(next.x - origin.x, next.y - origin.y) > POINTER_REVEAL_DISTANCE_PX
      if (!movedEnough) return
      suppressedRef.current = false
      suppressedOriginRef.current = null
      body?.removeAttribute("data-one-side-suppressed")
      setSuppressed(false)
    }

    const onBodyDragStart = (event: DragEvent) => {
      const target = event.target as Element | null
      // Grip drag starts call sideMenu.blockDragStart first, then setBodyDraggingState in React.
      if (target?.closest?.(".one-side-grip")) return
      const blockOuter = target?.closest?.('[data-node-type="blockOuter"][data-id]')
      const fallbackId = blockOuter?.getAttribute("data-id") ?? ""
      setBodyDraggingState(body, true, collectDraggedBlockIds(editor, fallbackId))
    }

    const clearDragging = () => {
      setBodyDraggingState(body, false)
    }

    dom.addEventListener("keydown", onKeyDown, true)
    doc.addEventListener("pointermove", onPointerMove, true)
    doc.addEventListener("mousemove", onPointerMove, true)
    body?.addEventListener("dragstart", onBodyDragStart, true)
    doc.addEventListener("dragend", clearDragging, true)
    doc.addEventListener("drop", clearDragging, true)

    return () => {
      dom.removeEventListener("keydown", onKeyDown, true)
      doc.removeEventListener("pointermove", onPointerMove, true)
      doc.removeEventListener("mousemove", onPointerMove, true)
      body?.removeEventListener("dragstart", onBodyDragStart, true)
      doc.removeEventListener("dragend", clearDragging, true)
      doc.removeEventListener("drop", clearDragging, true)
      body?.removeAttribute("data-one-side-suppressed")
      clearDragging()
    }
  }, [editor, sideMenu])

  const rtl = useMemo(() => {
    const dom = editor.domElement
    const view = dom?.ownerDocument?.defaultView
    return Boolean(dom && view && view.getComputedStyle(dom).direction === "rtl")
  }, [editor.domElement, sideState?.block?.id])

  const open = Boolean(sideState?.show) && editor.isEditable && !suppressed && !suggestionOpen && !formattingOpen && !keyboardMenuOpen && !linkSelectionHeld

  const floatingUIOptions = useMemo<Partial<FloatingUIOptions>>(() => {
    const baseTransition = floatingTransition("affordance")
    return {
      useFloatingOptions: {
        open,
        placement: rtl ? "right-start" : "left-start",
        middleware: [middleware],
      },
      useTransitionStylesProps: suppressed
        ? { ...baseTransition, duration: { open: 0, close: 0 } }
        : baseTransition,
    }
  }, [open, rtl, middleware, suppressed, alignTick]) // eslint-disable-line react-hooks/exhaustive-deps -- alignTick forces position recompute on block change/font load

  return <SideMenuController sideMenu={NoteSideMenu} floatingUIOptions={floatingUIOptions} />
}

// ---------------------------------------------------------------------------------------------
// Table handles & table handle menu
// ---------------------------------------------------------------------------------------------

function NoteTableHandleMenu(props: TableHandleMenuProps) {
  const Components = useComponentsContext()!
  const dict = useDictionary()
  const tableHandles = useExtension(TableHandlesExtension)
  const index = useExtensionState(TableHandlesExtension, {
    selector: state => (props.orientation === "column" ? state?.colIndex : state?.rowIndex),
  })

  if (tableHandles === undefined || index === undefined) return null

  const beforeSide = props.orientation === "row" ? "above" : "left"
  const afterSide = props.orientation === "row" ? "below" : "right"
  const beforeLabel = dict.table_handle[`add_${beforeSide}_menuitem`]
  const afterLabel = dict.table_handle[`add_${afterSide}_menuitem`]
  const deleteLabel = props.orientation === "row"
    ? dict.table_handle.delete_row_menuitem
    : dict.table_handle.delete_column_menuitem

  const add = (side: "above" | "below" | "left" | "right") => {
    if (props.orientation === "row" && (side === "above" || side === "below")) {
      tableHandles.addRowOrColumn(index, { orientation: "row", side })
    } else if (props.orientation === "column" && (side === "left" || side === "right")) {
      tableHandles.addRowOrColumn(index, { orientation: "column", side })
    }
  }

  return (
    <Components.Generic.Menu.Dropdown className="bn-menu-dropdown bn-table-handle-menu">
      <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => add(beforeSide)}>
        {beforeLabel}
      </Components.Generic.Menu.Item>
      <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => add(afterSide)}>
        {afterLabel}
      </Components.Generic.Menu.Item>
      <Components.Generic.Menu.Divider />
      <Components.Generic.Menu.Item
        className="bn-menu-item one-menu-item-danger"
        onClick={() => tableHandles.removeRowOrColumn(index, props.orientation)}
      >
        {deleteLabel}
      </Components.Generic.Menu.Item>
    </Components.Generic.Menu.Dropdown>
  )
}

function getColspanSafe(cell: unknown): number {
  if (!cell || typeof cell !== "object") return 1
  const props = (cell as { props?: { colspan?: number } }).props
  return typeof props?.colspan === "number" ? props.colspan : 1
}

function getRowspanSafe(cell: unknown): number {
  if (!cell || typeof cell !== "object") return 1
  const props = (cell as { props?: { rowspan?: number } }).props
  return typeof props?.rowspan === "number" ? props.rowspan : 1
}

function NoteTableHandle(props: TableHandleProps) {
  const Components = useComponentsContext()!
  const editor = useBlockNoteEditor<any, any, any>()
  const tableHandles = useExtension(TableHandlesExtension)
  const state = useExtensionState(TableHandlesExtension)
  const [isDragging, setIsDragging] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  const isDraggable = useMemo(() => {
    if (!tableHandles || !state?.block || state.block.type !== "table") return false
    if (props.orientation === "column") {
      if (state.colIndex === undefined) return false
      return tableHandles.getCellsAtColumnHandle(state.block, state.colIndex).every(({ cell }) => getColspanSafe(cell) === 1)
    }
    if (state.rowIndex === undefined) return false
    return tableHandles.getCellsAtRowHandle(state.block, state.rowIndex).every(({ cell }) => getRowspanSafe(cell) === 1)
  }, [props.orientation, state, tableHandles])

  if (!state) return null

  const label = props.orientation === "row"
    ? `Row ${(state.rowIndex ?? 0) + 1} options`
    : `Column ${columnLetters(state.colIndex ?? 0)} options`

  const MenuComponent = props.tableHandleMenu || TableHandleMenu

  return (
    <Components.Generic.Menu.Root
      onOpenChange={open => {
        setMenuOpen(open)
        if (open) {
          tableHandles.freezeHandles()
          props.hideOtherElements(true)
        } else {
          tableHandles.unfreezeHandles()
          props.hideOtherElements(false)
          editor.focus()
        }
      }}
      position={props.orientation === "row" ? "right-start" : "bottom-start"}
    >
      <Components.Generic.Menu.Trigger>
        <button
          type="button"
          tabIndex={-1}
          aria-label={label}
          aria-expanded={menuOpen}
          data-orientation={props.orientation}
          data-test="tableHandle"
          className={[
            "bn-table-handle",
            "one-table-handle",
            isDragging ? "bn-table-handle-dragging" : "",
            !isDraggable ? "bn-table-handle-not-draggable" : "",
          ].filter(Boolean).join(" ")}
          draggable={isDraggable}
          onDragStart={event => {
            setIsDragging(true)
            props.hideOtherElements(true)
            if (props.orientation === "column") tableHandles.colDragStart(event)
            else tableHandles.rowDragStart(event)
          }}
          onDragEnd={() => {
            tableHandles.dragEnd()
            props.hideOtherElements(false)
            setIsDragging(false)
          }}
        >
          <GripVerticalIcon size={NOTE_ICON_SIZE} strokeWidth={NOTE_ICON_STROKE} style={{ pointerEvents: "none" }} />
        </button>
      </Components.Generic.Menu.Trigger>
      {props.tableHandleMenu
        ? <MenuComponent orientation={props.orientation} />
        : <NoteTableHandleMenu orientation={props.orientation} />}
    </Components.Generic.Menu.Root>
  )
}

function marginRound(num: number, margin = 0.3): number {
  const lower = Math.floor(num) + margin
  const upper = Math.ceil(num) - margin
  if (num >= lower && num <= upper) return Math.round(num)
  return num < lower ? Math.floor(num) : Math.ceil(num)
}

function NoteTableExtendButton(props: ExtendButtonProps) {
  const { orientation, hideOtherElements } = props
  const editor = useBlockNoteEditor<any, any, any>()
  const tableHandles = useExtension(TableHandlesExtension)
  const block = useExtensionState(TableHandlesExtension, {
    selector: state => state?.block,
  })
  const blockRef = useRef(block)
  blockRef.current = block
  const movedMouse = useRef(false)
  const [editingState, setEditingState] = useState<{
    originalContent: PartialTableContent<any, any>
    originalCroppedContent: PartialTableContent<any, any>
    startPos: number
  } | undefined>()

  const isColumns = orientation === "addOrRemoveColumns"

  const onMouseDown = useCallback((event: ReactMouseEvent<HTMLButtonElement>) => {
    tableHandles.freezeHandles()
    hideOtherElements(true)
    const currentBlock = blockRef.current
    if (!currentBlock) return
    setEditingState({
      originalContent: currentBlock.content as PartialTableContent<any, any>,
      originalCroppedContent: {
        rows: tableHandles.cropEmptyRowsOrColumns(currentBlock, isColumns ? "columns" : "rows"),
      } as PartialTableContent<any, any>,
      startPos: isColumns ? event.clientX : event.clientY,
    })
    movedMouse.current = false
    event.preventDefault()
  }, [hideOtherElements, isColumns, tableHandles])

  const onClick = useCallback(() => {
    const currentBlock = blockRef.current
    if (!currentBlock || movedMouse.current) return
    editor.updateBlock(currentBlock, {
      type: "table",
      content: {
        ...currentBlock.content,
        rows: tableHandles.addRowsOrColumns(currentBlock, isColumns ? "columns" : "rows", 1),
      } as any,
    })
  }, [editor, isColumns, tableHandles])

  useEffect(() => {
    if (!editingState) return
    const onMove = (event: MouseEvent) => {
      const currentBlock = blockRef.current
      if (!currentBlock) return
      movedMouse.current = true
      const diff = (isColumns ? event.clientX : event.clientY) - editingState.startPos
      const numCropped = isColumns
        ? (editingState.originalCroppedContent.rows[0]?.cells.length ?? 0)
        : editingState.originalCroppedContent.rows.length
      const numOrig = isColumns
        ? (editingState.originalContent.rows[0]?.cells.length ?? 0)
        : editingState.originalContent.rows.length
      const current = isColumns ? currentBlock.content.rows[0].cells.length : currentBlock.content.rows.length
      const next = numOrig + marginRound(diff / (isColumns ? EMPTY_CELL_WIDTH : EMPTY_CELL_HEIGHT), 0.3)
      if (next >= numCropped && next > 0 && next !== current) {
        editor.updateBlock(currentBlock, {
          type: "table",
          content: {
            ...currentBlock.content,
            rows: tableHandles.addRowsOrColumns(
              { type: "table", content: editingState.originalCroppedContent } as any,
              isColumns ? "columns" : "rows",
              next - numCropped,
            ),
          } as any,
        })
        if (currentBlock.content) editor.setTextCursorPosition(currentBlock)
      }
    }
    const onUp = () => {
      hideOtherElements(false)
      tableHandles.unfreezeHandles()
      setEditingState(undefined)
    }
    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
    return () => {
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
    }
  }, [editingState, editor, hideOtherElements, isColumns, tableHandles])

  if (!editor.isEditable) return null

  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={isColumns ? "Add or remove columns" : "Add or remove rows"}
      data-test="extendButton"
      className={[
        "bn-extend-button",
        isColumns ? "bn-extend-button-add-remove-columns" : "bn-extend-button-add-remove-rows",
        editingState !== undefined ? "bn-extend-button-editing" : "",
      ].filter(Boolean).join(" ")}
      onClick={onClick}
      onMouseDown={onMouseDown}
    >
      <Plus size={14} strokeWidth={NOTE_ICON_STROKE} style={{ pointerEvents: "none" }} />
    </button>
  )
}

function NoteTableCellButton(props: TableCellButtonProps) {
  const Components = useComponentsContext()!
  const editor = useBlockNoteEditor<any, any, any>()
  const tableHandles = useExtension(TableHandlesExtension)
  const [menuOpen, setMenuOpen] = useState(false)

  if (
    !editor.settings.tables.splitCells
    && !editor.settings.tables.cellBackgroundColor
    && !editor.settings.tables.cellTextColor
  ) {
    return null
  }

  const MenuComponent = props.tableCellMenu || TableCellMenu

  return (
    <Components.Generic.Menu.Root
      onOpenChange={open => {
        setMenuOpen(open)
        if (open) {
          tableHandles.freezeHandles()
          props.hideOtherElements(true)
        } else {
          tableHandles.unfreezeHandles()
          props.hideOtherElements(false)
          editor.focus()
        }
      }}
      position="right-start"
    >
      <Components.Generic.Menu.Trigger>
        <button
          type="button"
          tabIndex={-1}
          aria-label="Cell options"
          aria-expanded={menuOpen}
          data-test="tableCellHandle"
          className="bn-table-cell-handle one-table-cell-handle"
        >
          <ChevronDown size={12} strokeWidth={NOTE_ICON_STROKE} style={{ pointerEvents: "none" }} />
        </button>
      </Components.Generic.Menu.Trigger>
      <MenuComponent />
    </Components.Generic.Menu.Root>
  )
}

/** Mounted inside `NoteEditorSurface` (which is rendered with `tableHandles={false}`). */
export function NoteTableHandlesController() {
  return (
    <TableHandlesController
      tableHandle={NoteTableHandle}
      extendButton={NoteTableExtendButton}
      tableCellHandle={NoteTableCellButton}
    />
  )
}
