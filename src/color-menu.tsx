"use client"

/**
 * One colour control for both scopes (one-design/SPEC.md §2): a 2×10 swatch grid (row 1 text
 * colour, row 2 highlight; first cell of each row is "None"). Applies to the selection when
 * opened from the selection bar and to whole blocks when opened from the Block menu.
 * SEAM owned by pkg:menus (layout, roving focus, styling).
 */
import { useBlockNoteEditor, useEditorState } from "@blocknote/react"
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"

export const NOTE_COLORS = ["default", "gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"] as const
export type NoteColor = typeof NOTE_COLORS[number]
export type ColorScope = { kind: "selection" } | { kind: "block"; blockIds: readonly string[] }

const COLOR_KINDS = ["textColor", "backgroundColor"] as const
const COLS = NOTE_COLORS.length
const TOTAL_CELLS = COLOR_KINDS.length * COLS

const colorLabel = (color: NoteColor) => color === "default" ? "None" : color[0]!.toUpperCase() + color.slice(1)

/** Computes the next flat cell index (0..19) for 2×10 roving arrow-key navigation, or null if unhandled. */
export function moveSwatchFocus(index: number, key: string): number | null {
  const safe = ((index % TOTAL_CELLS) + TOTAL_CELLS) % TOTAL_CELLS
  const row = Math.floor(safe / COLS)
  const col = safe % COLS
  switch (key) {
    case "ArrowRight": return row * COLS + ((col + 1) % COLS)
    case "ArrowLeft": return row * COLS + ((col - 1 + COLS) % COLS)
    case "ArrowDown": return ((row + 1) % COLOR_KINDS.length) * COLS + col
    case "ArrowUp": return ((row - 1 + COLOR_KINDS.length) % COLOR_KINDS.length) * COLS + col
    case "Home": return row * COLS
    case "End": return row * COLS + (COLS - 1)
    default: return null
  }
}

export function ColorSwatchGrid({ scope, onDone }: { scope: ColorScope; onDone?: () => void }) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const cellRefs = useRef<(HTMLButtonElement | null)[]>([])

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

  const initialFocusIndex = Math.max(0, NOTE_COLORS.indexOf(active.textColor as NoteColor))
  const [focusedIndex, setFocusedIndex] = useState(initialFocusIndex)

  useEffect(() => {
    setFocusedIndex(current => (current >= 0 && current < TOTAL_CELLS ? current : 0))
  }, [])

  const apply = useCallback((kind: "textColor" | "backgroundColor", color: NoteColor) => {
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
    onDone?.()
    setTimeout(() => editor.focus())
  }, [editor, onDone, scope])

  const onCellKeyDown = useCallback((index: number, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      onDone?.()
      setTimeout(() => editor.focus())
      return
    }
    const next = moveSwatchFocus(index, event.key)
    if (next === null) return
    event.preventDefault()
    event.stopPropagation()
    setFocusedIndex(next)
    cellRefs.current[next]?.focus()
  }, [editor, onDone])

  return (
    <div className="one-swatches" role="group" aria-label="Colour">
      {COLOR_KINDS.map((kind, rowIndex) => {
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
                return (
                  <button
                    key={color}
                    ref={el => { cellRefs.current[flatIndex] = el }}
                    type="button"
                    className="one-swatch"
                    tabIndex={flatIndex === focusedIndex ? 0 : -1}
                    aria-label={`${isText ? "Text" : "Highlight"}: ${colorLabel(color)}`}
                    aria-pressed={pressed}
                    data-none={color === "default" ? "" : undefined}
                    {...(isText ? { "data-text-color": color } : { "data-background-color": color })}
                    onFocus={() => setFocusedIndex(flatIndex)}
                    onMouseDown={event => event.preventDefault()}
                    onKeyDown={event => onCellKeyDown(flatIndex, event)}
                    onClick={() => apply(kind, color)}
                  >
                    {isText ? "A" : null}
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
