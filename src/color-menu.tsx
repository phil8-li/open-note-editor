"use client"

/**
 * One colour control for both scopes (one-design/SPEC.md §2): a 2×10 swatch grid (row 1 text
 * colour, row 2 highlight; first cell of each row is "none"). Applies to the selection when
 * opened from the selection bar and to whole blocks when opened from the Block menu.
 * SEAM owned by pkg:menus (layout, roving focus, styling). Foundation: working, minimally styled.
 */
import { useBlockNoteEditor } from "@blocknote/react"

export const NOTE_COLORS = ["default", "gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"] as const
export type NoteColor = typeof NOTE_COLORS[number]
export type ColorScope = { kind: "selection" } | { kind: "block"; blockIds: readonly string[] }

const label = (color: NoteColor) => color === "default" ? "None" : color[0]!.toUpperCase() + color.slice(1)

export function ColorSwatchGrid({ scope, onDone }: { scope: ColorScope; onDone?: () => void }) {
  const editor = useBlockNoteEditor<any, any, any>() // eslint-disable-line @typescript-eslint/no-explicit-any
  const apply = (kind: "textColor" | "backgroundColor", color: NoteColor) => {
    if (scope.kind === "selection") {
      if (color === "default") editor.removeStyles({ [kind]: color })
      else editor.addStyles({ [kind]: color })
    } else {
      for (const id of scope.blockIds) {
        const block = editor.getBlock(id)
        if (block && kind in (block.props ?? {})) editor.updateBlock(block, { props: { [kind]: color } })
      }
    }
    onDone?.()
    setTimeout(() => editor.focus())
  }
  return <div className="one-swatches" role="group" aria-label="Colour">
    {(["textColor", "backgroundColor"] as const).map(kind =>
      <div key={kind} className="one-swatch-row" role="group" aria-label={kind === "textColor" ? "Text colour" : "Highlight"}>
        {NOTE_COLORS.map(color => <button key={color} type="button" className="one-swatch"
          aria-label={`${kind === "textColor" ? "Text" : "Highlight"}: ${label(color)}`}
          {...(kind === "textColor" ? { "data-text-color": color } : { "data-background-color": color })}
          onClick={() => apply(kind, color)}>A</button>)}
      </div>)}
  </div>
}
