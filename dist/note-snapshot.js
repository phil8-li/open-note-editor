// src/note-snapshot.ts
var markdownByRevision = /* @__PURE__ */ new WeakMap();
function noteSnapshot(editor, voiceRecords) {
  const doc = editor.prosemirrorState.doc;
  const blocks = editor.document;
  let markdown;
  return {
    blocks,
    get markdown() {
      if (markdown !== void 0) return markdown;
      markdown = markdownByRevision.get(doc);
      if (markdown === void 0) {
        markdown = editor.blocksToMarkdownLossy(blocks);
        markdownByRevision.set(doc, markdown);
      }
      return markdown;
    },
    ...voiceRecords ? { voiceRecords: [...voiceRecords] } : {}
  };
}
export {
  noteSnapshot
};
