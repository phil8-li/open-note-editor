"use client"

/**
 * One colour control for both scopes (one-design/SPEC.md §2): a 2×10 swatch grid (row 1 text
 * colour, row 2 highlight; first cell of each row is "None"). Applies to the selection when
 * opened from the selection bar and to whole blocks when opened from the Block menu.
 * SEAM owned by pkg:menus (layout, roving focus, styling).
 */
import { useBlockNoteEditor, useEditorState } from "@blocknote/react"
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
import { isComposingKey } from "./editor-ui.ts"
import { COLOR_KINDS, selectionColorKinds } from "./selection-commands.ts"

export const NOTE_COLORS = ["default", "gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"] as const
export type NoteColor = typeof NOTE_COLORS[number]
export type ColorScope = { kind: "selection" } | { kind: "block"; blockIds: readonly string[] }

const COLS = NOTE_COLORS.length
const TOTAL_CELLS = COLOR_KINDS.length * COLS

const COLOR_FORCED_CODE: Record<NoteColor, string> = {
  default: "Ø",
  gray: "Gy",
  brown: "Br",
  red: "Rd",
  orange: "Or",
  yellow: "Yl",
  green: "Gn",
  blue: "Bl",
  purple: "Pu",
  pink: "Pk",
}

const colorLabel = (color: NoteColor) => color === "default" ? "None" : color[0]!.toUpperCase() + color.slice(1)

function describeCell(index: number): string {
  const safe = ((index % TOTAL_CELLS) + TOTAL_CELLS) % TOTAL_CELLS
  const row = Math.floor(safe / COLS)
  const col = safe % COLS
  const kindLabel = row === 0 ? "Text" : "Highlight"
  return `${kindLabel}: ${colorLabel(NOTE_COLORS[col]!)}`
}

/** Computes the next flat cell index (0..19) for roving arrow-key navigation (default 2×10, or 4×5 on coarse screens). */
export function moveSwatchFocus(index: number, key: string, cols: number = COLS, rtl = false): number | null {
  const safeCols = Math.max(1, Math.min(COLS, cols))
  const safe = ((index % TOTAL_CELLS) + TOTAL_CELLS) % TOTAL_CELLS
  const visualRows = Math.ceil(TOTAL_CELLS / safeCols)
  const vRow = Math.floor(safe / safeCols)
  const vCol = safe % safeCols
  if (rtl && (key === "ArrowLeft" || key === "ArrowRight")) {
    key = key === "ArrowLeft" ? "ArrowRight" : "ArrowLeft"
  }
  switch (key) {
    case "ArrowRight": {
      const nextCol = (vCol + 1) % safeCols
      const nextIdx = vRow * safeCols + nextCol
      return nextIdx < TOTAL_CELLS ? nextIdx : vRow * safeCols
    }
    case "ArrowLeft": {
      const prevCol = (vCol - 1 + safeCols) % safeCols
      const prevIdx = vRow * safeCols + prevCol
      return prevIdx < TOTAL_CELLS ? prevIdx : Math.min(TOTAL_CELLS - 1, vRow * safeCols + safeCols - 1)
    }
    case "ArrowDown":
      return ((vRow + 1) % visualRows) * safeCols + vCol
    case "ArrowUp":
      return ((vRow - 1 + visualRows) % visualRows) * safeCols + vCol
    case "Home":
      return vRow * safeCols
    case "End":
      return Math.min(TOTAL_CELLS - 1, vRow * safeCols + safeCols - 1)
    default:
      return null
  }
}

export function ColorSwatchGrid({
  scope,
  autoFocus = false,
  onLayout,
  onDone,
}: {
  scope: ColorScope
  autoFocus?: boolean
  onLayout?: () => void
  onDone?: (options?: { restoreTrigger?: boolean }) => void
}) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const cellRefs = useRef<(HTMLButtonElement | null)[]>([])

  // A cold submenu's outer box exists before the grid chunk has supplied its dimensions.
  useLayoutEffect(() => { onLayout?.() }, [onLayout])

  const active = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      if (scope.kind === "selection") {
        const styles = ed.getActiveStyles()
        return {
          textColor: (styles.textColor as string | undefined) || "default",
          backgroundColor: (styles.backgroundColor as string | undefined) || "default",
        }
      }
      const blocks = scope.blockIds.map(id => {
        try { return ed.getBlock(id) } catch { return undefined }
      }).filter(Boolean)
      const readProp = (prop: "textColor" | "backgroundColor"): string => {
        if (!blocks.length) return "default"
        const first = (blocks[0]?.props?.[prop] as string | undefined) || "default"
        return blocks.every(b => ((b?.props?.[prop] as string | undefined) || "default") === first) ? first : ""
      }
      return {
        textColor: readProp("textColor"),
        backgroundColor: readProp("backgroundColor"),
      }
    },
  })

  const kinds = scope.kind === "selection" ? selectionColorKinds(editor) : COLOR_KINDS
  const activeTextIdx = kinds.includes("textColor") ? NOTE_COLORS.indexOf(active.textColor as NoteColor) : -1
  const activeBgIdx = kinds.includes("backgroundColor") ? NOTE_COLORS.indexOf(active.backgroundColor as NoteColor) : -1
  const initialFocusIndex = activeTextIdx > 0 ? activeTextIdx
    : activeBgIdx > 0 || !kinds.includes("textColor") ? COLS + Math.max(0, activeBgIdx) : 0

  const [focusedIndex, setFocusedIndex] = useState(initialFocusIndex)
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)

  useEffect(() => {
    setFocusedIndex(current => (current >= 0 && current < TOTAL_CELLS ? current : 0))
  }, [])

  useEffect(() => {
    if (!autoFocus) return
    const target = cellRefs.current[initialFocusIndex] ?? cellRefs.current[0]
    if (!target) return
    const frame = requestAnimationFrame(() => {
      target.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [autoFocus, initialFocusIndex])

  const apply = useCallback((kind: "textColor" | "backgroundColor", color: NoteColor) => {
    if (!editor.isEditable || editor.prosemirrorView.composing) return
    if (scope.kind === "selection") {
      if (color === "default") editor.removeStyles({ [kind]: color })
      else editor.addStyles({ [kind]: color })
    } else {
      editor.transact(() => {
        for (const id of scope.blockIds) {
          const block = editor.getBlock(id)
          if (block && kind in (block.props ?? {})) editor.updateBlock(block, { props: { [kind]: color } })
        }
      })
    }
    onDone?.({ restoreTrigger: false })
    setTimeout(() => editor.focus())
  }, [editor, onDone, scope])

  const onCellKeyDown = useCallback((index: number, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (isComposingKey(event.nativeEvent, editor.prosemirrorView)) {
      event.stopPropagation()
      return
    }
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      onDone?.({ restoreTrigger: true })
      return
    }
    const coarse = typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(pointer: coarse)").matches
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl"
    const next = moveSwatchFocus(index, event.key, coarse ? 5 : COLS, rtl)
    if (next === null) return
    event.preventDefault()
    event.stopPropagation()
    // Keep the original row indices for labels even with a single supported row.
    const target = cellRefs.current[next] ? next : (next + COLS) % TOTAL_CELLS
    setFocusedIndex(target)
    setPreviewIndex(target)
    cellRefs.current[target]?.focus()
  }, [editor, onDone])

  const statusText = describeCell(previewIndex ?? focusedIndex)

  return (
    <div className="one-swatches" role="group" aria-label="Colour">
      <div className="one-swatch-status" aria-live="polite">{statusText}</div>
      {COLOR_KINDS.map((kind, rowIndex) => {
        if (!kinds.includes(kind)) return null
        const isText = kind === "textColor"
        const activeColor = isText ? active.textColor : active.backgroundColor
        const groupLabel = isText ? "Text" : "Highlight"
        return (
          <div key={kind} className="one-swatch-group" role="group" aria-label={isText ? "Text colour" : "Highlight colour"}>
            <span className="one-swatch-label" aria-hidden="true">{groupLabel}</span>
            <div className="one-swatch-row">
              {NOTE_COLORS.map((color, colIndex) => {
                const flatIndex = rowIndex * COLS + colIndex
                const pressed = activeColor === color
                const isNone = color === "default"
                return (
                  <button
                    key={color}
                    ref={el => { cellRefs.current[flatIndex] = el }}
                    type="button"
                    className="one-swatch"
                    tabIndex={flatIndex === focusedIndex ? 0 : -1}
                    aria-label={`${isText ? "Text" : "Highlight"}: ${colorLabel(color)}`}
                    aria-pressed={pressed}
                    data-none={isNone ? "" : undefined}
                    data-forced-code={COLOR_FORCED_CODE[color]}
                    {...(isText ? { "data-text-color": color } : { "data-background-color": color })}
                    onMouseEnter={() => setPreviewIndex(flatIndex)}
                    onMouseLeave={() => setPreviewIndex(null)}
                    onFocus={() => {
                      setFocusedIndex(flatIndex)
                      setPreviewIndex(flatIndex)
                    }}
                    onMouseDown={event => event.preventDefault()}
                    onKeyDown={event => onCellKeyDown(flatIndex, event)}
                    onClick={() => apply(kind, color)}
                  >
                    {isNone ? null : isText ? <span>A</span> : null}
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}
