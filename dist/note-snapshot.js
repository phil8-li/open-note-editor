// src/note-snapshot.ts
import { noteBlocks } from "./engine/document.js";
import { noteToMarkdown } from "./engine/markdown.js";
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
export {
  noteSnapshot
};
