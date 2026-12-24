// src/window-schema.ts
import { BlockNoteSchema } from "@blocknote/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { mountedRanges } from "./block-window.js";
var isNumbered = (block) => block?.firstChild?.type.name === "numberedListItem";
function itemNumbers(doc, ranges) {
  const items = [];
  const last = /* @__PURE__ */ new Map();
  for (const { from, to } of ranges) doc.nodesBetween(from, to, (block, pos, parent, position) => {
    if (block.type.name === "blockContainer" && parent && isNumbered(block)) {
      const previous = last.get(parent);
      let first = position;
      let index;
      if (previous?.position === position - 1) {
        first = position - 1;
        index = previous.index + 1;
      } else {
        while (first > 0 && isNumbered(parent.child(first - 1))) first--;
        index = (parent.child(first).firstChild.attrs.start || 1) + position - first;
      }
      last.set(parent, { position, index });
      items.push({
        from: pos + 1,
        to: pos + 1 + block.firstChild.nodeSize,
        index,
        isFirst: first === position,
        hasStart: Boolean(block.firstChild.attrs.start)
      });
    }
    return !block.isTextblock;
  });
  return items;
}
var sameRanges = (a, b) => a === b || a.length === b.length && a.every((range, i) => range.from === b[i].from && range.to === b[i].to);
function renumber(state, value) {
  const { doc } = state, ranges = mountedRanges(state);
  if (value.done?.doc === doc && sameRanges(value.done.ranges, ranges)) return value.decorations;
  const stale = new Map(value.decorations.find().map((decoration) => [decoration.from, decoration]));
  const missing = [];
  for (const { from, to, index, isFirst, hasStart } of itemNumbers(doc, ranges)) {
    const old = stale.get(from);
    if (old && old.to === to && old.spec.index === index && old.spec.isFirst === isFirst && old.spec.hasStart === hasStart) stale.delete(from);
    else missing.push(Decoration.node(from, to, { "data-index": String(index) }, { index, isFirst, hasStart }));
  }
  if (stale.size) value.decorations = value.decorations.remove([...stale.values()]);
  if (missing.length) value.decorations = value.decorations.add(doc, missing);
  value.done = { doc, ranges };
  return value.decorations;
}
function createWindowedNumberingPlugin() {
  const key = new PluginKey("numbered-list-indexing-decorations");
  return new Plugin({
    key,
    state: {
      init: () => ({ decorations: DecorationSet.empty, done: null }),
      apply: (tr, value) => tr.docChanged ? { decorations: value.decorations.map(tr.mapping, tr.doc), done: null } : value
    },
    props: {
      // The window plugin can come later in the plugin list, so its ranges are only known here.
      decorations: (state) => renumber(state, key.getState(state))
    }
  });
}
var windowedSchemas = /* @__PURE__ */ new WeakMap();
function windowedNoteSchema(base) {
  const known = windowedSchemas.get(base);
  if (known) return known;
  const { numberedListItem } = base.blockSpecs;
  if (!numberedListItem?.extensions) return base;
  const windowed = (extension) => extension.key === "numbered-list-item-shortcuts" ? { ...extension, prosemirrorPlugins: [createWindowedNumberingPlugin()] } : extension;
  const extensions = numberedListItem.extensions.map(
    (extension) => (
      // eslint-disable-line @typescript-eslint/no-explicit-any
      typeof extension === "function" ? (options) => windowed(extension(options)) : windowed(extension)
    )
  );
  const schema = BlockNoteSchema.create({
    blockSpecs: { ...base.blockSpecs, numberedListItem: { ...numberedListItem, extensions } },
    inlineContentSpecs: base.inlineContentSpecs,
    styleSpecs: base.styleSpecs
  });
  windowedSchemas.set(base, schema);
  return schema;
}
export {
  windowedNoteSchema
};
