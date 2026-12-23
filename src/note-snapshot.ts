import { nodeToBlock, type Block, type BlockNoteEditor } from "@blocknote/core"
import type { Node } from "@tiptap/pm/model"
import { noteBlocks, type NoteBlock } from "./engine/document.ts"
import { noteToMarkdown } from "./engine/markdown.ts"
import { UNKNOWN_BLOCK_TYPE } from "./engine/placeholders.ts"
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
    let cached = blocksByRevision.get(doc)
    if (cached === undefined) {
      cached = noteBlocks(doc) as unknown as Block[]
      blocksByRevision.set(doc, cached)
    }
    blocksValue = cached.slice()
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
      if (cached !== undefined) {
        markdown = cached
      } else {
        const blocks = readBlocks()
        try {
          markdown = editor.blocksToMarkdownLossy(blocks)
        } catch {
          markdown = noteToMarkdown(blocks as unknown as NoteBlock[])
        }
        markdownByRevision.set(doc, markdown)
      }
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

/**
 * The last top-level blocks with about `characters` of text, for a reader that needs only the end of the note.
 * It never reads the rest, so a note with 100,000 blocks costs the same as a short one. Unknown blocks are left out.
 */
export function lastNoteBlocks(doc: Node, characters: number): any[] { // eslint-disable-line @typescript-eslint/no-explicit-any
  const group = doc.firstChild
  const blocks: any[] = [] // eslint-disable-line @typescript-eslint/no-explicit-any
  let length = 0
  for (let index = (group?.childCount ?? 0) - 1; index >= 0 && length < characters; index--) {
    const node = group!.child(index)
    if (node.firstChild?.type.name === UNKNOWN_BLOCK_TYPE) continue
    length += node.textContent.length + 1
    blocks.unshift(nodeToBlock(node, doc))
  }
  return blocks
}
