// src/note-snapshot.ts
var markdownByRevision = /* @__PURE__ */ new WeakMap();
function noteSnapshot(editor, voiceRecords) {
  const doc = editor.prosemirrorState.doc;
  const blocks = editor.document;
  let markdown;
  let resolved = false;
  return {
    blocks,
    get markdown() {
      if (resolved) return markdown;
      const cached = markdownByRevision.get(doc);
      markdown = cached ?? editor.blocksToMarkdownLossy(blocks);
      if (cached === void 0) markdownByRevision.set(doc, markdown);
      resolved = true;
      return markdown;
    },
    set markdown(value) {
      markdown = value;
      resolved = true;
    },
    ...voiceRecords ? { voiceRecords: [...voiceRecords] } : {}
  };
}
export {
  noteSnapshot
};
