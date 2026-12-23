import type { Block, BlockNoteEditor } from "@blocknote/core"
import type { Node } from "@tiptap/pm/model"
import { noteBlocks } from "./engine/document.ts"
import type { NoteEditorSnapshot } from "./note-editor.tsx"
import type { VoiceNoteRecord } from "./voice.ts"

const blocksByRevision = new WeakMap<Node, Block[]>()
const markdownByRevision = new WeakMap<Node, string>()

function isProseMirrorDoc(doc: unknown): doc is Node {
  return Boolean(doc && typeof doc === "object" && typeof (doc as Partial<Node>).type === "object" && (doc as Partial<Node>).type !== null)
}

/** Capture the immutable revision now; decode blocks and serialize Markdown only on demand. */
export function noteSnapshot(
  editor: Pick<BlockNoteEditor<any, any, any>, "document" | "prosemirrorState" | "blocksToMarkdownLossy">, // eslint-disable-line @typescript-eslint/no-explicit-any
  voiceRecords?: VoiceNoteRecord[],
): NoteEditorSnapshot {
  const doc = editor.prosemirrorState.doc
  const hasRealDoc = isProseMirrorDoc(doc)
  let blocksValue: Block[] = hasRealDoc ? (undefined as unknown as Block[]) : (editor.document as Block[])
  let blocksResolved = !hasRealDoc
  let markdown: string
  let markdownResolved = false

  const readBlocks = (): Block[] => {
    if (blocksResolved) return blocksValue
    const cached = blocksByRevision.get(doc)
    blocksValue = cached ?? (noteBlocks(doc) as unknown as Block[])
    if (cached === undefined) blocksByRevision.set(doc, blocksValue)
    blocksResolved = true
    return blocksValue
  }

  return {
    get blocks() {
      return readBlocks()
    },
    set blocks(value: Block[]) {
      blocksValue = value
      blocksResolved = true
    },
    get markdown() {
      if (markdownResolved) return markdown
      const cached = markdownByRevision.get(doc)
      markdown = cached ?? editor.blocksToMarkdownLossy(readBlocks())
      if (cached === undefined) markdownByRevision.set(doc, markdown)
      markdownResolved = true
      return markdown
    },
    set markdown(value: string) {
      // Assignments override this snapshot, never another reader of the same revision.
      markdown = value
      markdownResolved = true
    },
    ...(voiceRecords ? { voiceRecords: [...voiceRecords] } : {}),
  }
}
