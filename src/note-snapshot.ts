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
  let markdown: string | undefined
  return {
    blocks,
    get markdown() {
      if (markdown !== undefined) return markdown
      markdown = markdownByRevision.get(doc)
      if (markdown === undefined) {
        markdown = editor.blocksToMarkdownLossy(blocks)
        markdownByRevision.set(doc, markdown)
      }
      return markdown
    },
    ...(voiceRecords ? { voiceRecords: [...voiceRecords] } : {}),
  }
}
