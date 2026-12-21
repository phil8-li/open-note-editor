import type { Block, BlockNoteEditor } from "@blocknote/core"
import type { Node } from "@tiptap/pm/model"
import type { NoteEditorSnapshot } from "./note-editor.tsx"
import type { VoiceNoteRecord } from "./voice.ts"

const markdownByRevision = new WeakMap<Node, string>()

/** Capture the immutable revision now; serialize only if the host asks for Markdown. */
export function noteSnapshot(
  editor: Pick<BlockNoteEditor<any, any, any>, "document" | "prosemirrorState" | "blocksToMarkdownLossy">,
  voiceRecords?: VoiceNoteRecord[],
): NoteEditorSnapshot {
  const doc = editor.prosemirrorState.doc
  const blocks = editor.document as Block[]
  let markdown: string
  let resolved = false
  return {
    blocks,
    get markdown() {
      if (resolved) return markdown
      const cached = markdownByRevision.get(doc)
      markdown = cached ?? editor.blocksToMarkdownLossy(blocks)
      if (cached === undefined) markdownByRevision.set(doc, markdown)
      resolved = true
      return markdown
    },
    set markdown(value: string) {
      // Assignments override this snapshot, never another reader of the same revision.
      markdown = value
      resolved = true
    },
    ...(voiceRecords ? { voiceRecords: [...voiceRecords] } : {}),
  }
}
