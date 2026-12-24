// src/note-snapshot.ts
import { nodeToBlock } from "@blocknote/core";
import { noteBlocks } from "./engine/document.js";
import { noteToMarkdown } from "./engine/markdown.js";
import { UNKNOWN_BLOCK_TYPE, UNKNOWN_INLINE_TYPE } from "./engine/placeholders.js";
var blocksByRevision = /* @__PURE__ */ new WeakMap();
var markdownByRevision = /* @__PURE__ */ new WeakMap();
function isProseMirrorDoc(doc) {
  return Boolean(doc && typeof doc === "object" && typeof doc.type === "object" && doc.type !== null);
}
function noteSnapshot(editor, voiceRecords) {
  const doc = editor.prosemirrorState.doc;
  const hasRealDoc = isProseMirrorDoc(doc);
  let blocksValue = hasRealDoc ? void 0 : editor.document;
  let blocksResolved = !hasRealDoc;
  let markdown;
  let markdownResolved = false;
  const readBlocks = () => {
    if (blocksResolved) return blocksValue;
    let cached = blocksByRevision.get(doc);
    if (cached === void 0) {
      cached = noteBlocks(doc);
      blocksByRevision.set(doc, cached);
    }
    blocksValue = cached.slice();
    blocksResolved = true;
    return blocksValue;
  };
  return {
    get blocks() {
      return readBlocks();
    },
    set blocks(value) {
      blocksValue = value;
      blocksResolved = true;
    },
    get markdown() {
      if (markdownResolved) return markdown;
      const cached = markdownByRevision.get(doc);
      if (cached !== void 0) {
        markdown = cached;
      } else {
        const blocks = readBlocks();
        try {
          markdown = editor.blocksToMarkdownLossy(blocks);
        } catch {
          markdown = noteToMarkdown(blocks);
        }
        markdownByRevision.set(doc, markdown);
      }
      markdownResolved = true;
      return markdown;
    },
    set markdown(value) {
      markdown = value;
      markdownResolved = true;
    },
    ...voiceRecords ? { voiceRecords: [...voiceRecords] } : {}
  };
}
function withoutUnknown(block) {
  const items = (content) => Array.isArray(content) ? content.filter((item) => item?.type !== UNKNOWN_INLINE_TYPE) : content?.type === "tableContent" ? { ...content, rows: content.rows.map((row) => ({ ...row, cells: row.cells.map(items) })) } : Array.isArray(content?.content) ? { ...content, content: items(content.content) } : content;
  return { ...block, content: items(block.content), children: (block.children ?? []).filter((child) => child.type !== UNKNOWN_BLOCK_TYPE).map(withoutUnknown) };
}
function lastNoteBlocks(doc, characters) {
  const group = doc.firstChild;
  const blocks = [];
  let length = 0;
  for (let index = (group?.childCount ?? 0) - 1; index >= 0 && length < characters; index--) {
    const node = group.child(index);
    if (node.firstChild?.type.name === UNKNOWN_BLOCK_TYPE) continue;
    length += node.textContent.length + 1;
    blocks.unshift(withoutUnknown(nodeToBlock(node, doc)));
  }
  return blocks;
}
export {
  lastNoteBlocks,
  noteSnapshot
};
