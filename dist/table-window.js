// src/table-window.ts
import { DOMSerializer } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { BLOCK_WINDOW_KEY, COMPOSITION_READ_MS, jumpToNoteEdge, mountedRanges, scrollerOf } from "./block-window.js";
var THRESHOLD = 2e3;
var INITIAL_ROWS = 60;
var ROW_HEIGHT = 39;
var PRINT_LIMIT = 1e4;
var TABLE_WINDOW_KEY = new PluginKey("one-table-window");
function rowIndex(table) {
  const spans = [], offsets = [];
  let end = -1;
  table.forEach((row, offset, i) => {
    offsets.push(offset);
    let last = i;
    row.forEach((cell) => {
      last = Math.max(last, i + (cell.attrs.rowspan || 1) - 1);
    });
    if (last <= end || last === i) return;
    if (i <= end) spans.at(-1)[1] = last;
    else spans.push([i, last]);
    end = last;
  });
  offsets.push(table.content.size);
  return { offsets, spans };
}
function mergeRanges(wanted, spans, last) {
  const ranges = [];
  for (let [start, end] of wanted.sort((a, b) => a[0] - b[0])) {
    for (const [from, to] of spans) {
      if (from > end) break;
      if (to >= start) {
        start = Math.min(start, from);
        end = Math.max(end, to);
      }
    }
    const prev = ranges.at(-1);
    if (prev && start <= prev[1] + 1) prev[1] = Math.min(last, Math.max(end, prev[1]));
    else ranges.push([Math.max(0, start), Math.min(last, end)]);
  }
  return ranges;
}
function createTableWindowPlugin() {
  const heights = /* @__PURE__ */ new WeakMap();
  const indexes = /* @__PURE__ */ new WeakMap();
  const build = (state, prev, tr) => {
    const { doc, selection } = state, meta = tr?.getMeta(TABLE_WINDOW_KEY);
    const print = meta?.print ?? prev?.print ?? false;
    let focus = prev?.focus ?? null;
    if (tr?.docChanged && focus !== null) {
      const moved = tr.mapping.mapResult(focus);
      focus = moved.deleted ? null : moved.pos;
    }
    if (meta?.focus !== void 0) focus = meta.focus;
    const ends = selection instanceof CellSelection ? [selection.$anchorCell, selection.$headCell] : [selection.$anchor, selection.$head];
    if (focus !== null) ends.push(doc.resolve(focus));
    const tables = [], decorations = [];
    const previous = new Map(prev?.tables.map((table) => [tr?.mapping.map(table.pos) ?? table.pos, table]));
    for (const range of mountedRanges(state)) doc.nodesBetween(range.from, range.to, (node, pos) => {
      if (node.type.name !== "table") return !node.isTextblock;
      if (node.childCount <= THRESHOLD) return false;
      const last = node.childCount - 1, old = previous.get(pos);
      let viewport = old?.viewport ?? [0, INITIAL_ROWS - 1];
      if (old && tr?.docChanged && old.node.childCount !== node.childCount) {
        const at = old.pos + 1 + indexes.get(old.node).offsets[viewport[0]];
        const $moved = doc.resolve(tr.mapping.map(at));
        if ($moved.parent === node) viewport = [$moved.index(), $moved.index() + INITIAL_ROWS];
      }
      if (meta?.pos === pos && meta.viewport?.every(Number.isSafeInteger)) viewport = meta.viewport;
      const firstRow = Math.max(0, Math.min(viewport[0], last));
      viewport = [firstRow, Math.max(firstRow, Math.min(viewport[1], last))];
      const wanted = [print && node.childCount <= PRINT_LIMIT ? [0, last] : viewport];
      for (const $end of ends) {
        if ($end.pos <= pos || $end.pos >= pos + node.nodeSize) continue;
        for (let depth = $end.depth; depth > 0; depth--) if ($end.node(depth) === node) {
          const row = $end.index(depth);
          wanted.push([row - 2, row + 2]);
          break;
        }
      }
      let index = indexes.get(node);
      if (!index) indexes.set(node, index = rowIndex(node));
      const { offsets, spans } = index, ranges = mergeRanges(wanted, spans, last);
      tables.push({ pos, node, viewport, ranges });
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { "data-one-table-window": "" }));
      let first = 0;
      for (const [start, end] of [...ranges, [node.childCount, node.childCount]]) {
        if (first < start) {
          let height = 0;
          for (let i = first; i < start; i++) height += heights.get(node.child(i)) ?? ROW_HEIGHT;
          const from = pos + 1 + offsets[first], next = pos + 1 + offsets[first + 1], to = pos + 1 + offsets[start];
          decorations.push(Decoration.inline(from, next, {}, { rowGap: height }));
          if (next < to) decorations.push(Decoration.inline(next, to, {}, { rowGap: 0 }));
        }
        first = end + 1;
      }
      return false;
    });
    return { tables, print, focus, decorations: DecorationSet.create(doc, decorations) };
  };
  return new Plugin({
    key: TABLE_WINDOW_KEY,
    state: {
      init: (_, state) => build(state),
      apply(tr, prev, old, state) {
        const blocksMoved = BLOCK_WINDOW_KEY.getState(old)?.ranges !== BLOCK_WINDOW_KEY.getState(state)?.ranges;
        if (tr.docChanged || blocksMoved || tr.getMeta(TABLE_WINDOW_KEY) || tr.selectionSet && prev.tables.length) return build(state, prev, tr);
        return prev;
      }
    },
    props: {
      decorations: (state) => TABLE_WINDOW_KEY.getState(state)?.decorations,
      handleKeyDown: (view, event) => {
        const { head } = view.state.selection;
        return !!TABLE_WINDOW_KEY.getState(view.state)?.tables.some(({ pos, node }) => head > pos && head < pos + node.nodeSize) && jumpToNoteEdge(view, event);
      },
      nodeViews: { tableRow: (node, view, _getPos, _outer, inner) => rowView(node, view, inner) }
    },
    view: (view) => trackRows(view, heights)
  });
}
function gapHeight(inner) {
  let height;
  inner.forEachSet((set) => {
    const [gap] = set.find(0, 0, (spec) => spec.rowGap !== void 0);
    if (gap) height = gap.spec.rowGap;
  });
  return height;
}
function rowView(node, view, inner) {
  const doc = view.dom.ownerDocument, height = gapHeight(inner);
  if (height === void 0) {
    const { dom: dom2, contentDOM } = DOMSerializer.renderSpec(doc, node.type.spec.toDOM(node));
    return { dom: dom2, contentDOM, update: (next, _outer, inner2) => next.sameMarkup(node) && gapHeight(inner2) === void 0 };
  }
  const dom = doc.createElement("tr");
  dom.setAttribute("data-one-far-row", "");
  dom.setAttribute("aria-hidden", "true");
  if (height) dom.style.height = `${height}px`;
  else dom.style.display = "none";
  return { dom, ignoreMutation: () => true, update: (next, _outer, inner2) => next.type === node.type && gapHeight(inner2) === height };
}
function trackRows(view, heights) {
  const doc = view.dom.ownerDocument, win = doc.defaultView;
  let frame = 0, destroyed = false, composed = false, settleUntil = 0;
  let timer;
  const current = () => TABLE_WINDOW_KEY.getState(view.state);
  const send = (meta) => view.dispatch(view.state.tr.setMeta(TABLE_WINDOW_KEY, meta).setMeta("addToHistory", false));
  const schedule = () => {
    if (!destroyed && !frame && current()?.tables.length) frame = win.requestAnimationFrame(check);
  };
  const frozen = () => view.composing || composed || Date.now() < settleUntil;
  const syncFocus = () => {
    const state = current();
    if (!state?.tables.length || frozen()) return;
    const row = view.root.activeElement?.closest("tr");
    const focus = row && view.dom.contains(row) ? view.posAtDOM(row, 0) : null;
    if (focus !== state.focus) send({ focus });
  };
  const check = () => {
    frame = 0;
    if (!current()?.tables.length || current()?.print) return;
    if (view.composing) composed = true;
    else if (composed) compositionEnd();
    if (frozen()) {
      clearTimeout(timer);
      timer = setTimeout(schedule, view.composing ? COMPOSITION_READ_MS : settleUntil - Date.now());
      return;
    }
    syncFocus();
    const scroll = scrollerOf(view.dom);
    const box = scroll === doc.scrollingElement ? { top: 0, bottom: win.innerHeight } : scroll.getBoundingClientRect();
    const top = Math.max(0, box.top), bottom = Math.min(win.innerHeight, box.bottom), size = bottom - top;
    if (size <= 0) return;
    for (const { pos, node, ranges, viewport } of current()?.tables ?? []) {
      if (ranges.length === 1 && ranges[0][0] === 0 && ranges[0][1] === node.childCount - 1) continue;
      const root = view.nodeDOM(pos);
      const body = root?.querySelector("tbody");
      if (!body) continue;
      const bounds = body.getBoundingClientRect();
      if (bounds.bottom < top - size || bounds.top > bottom + size) continue;
      const rows = body.rows;
      const locate = (y) => {
        let i = 0, start = bounds.top;
        for (const [first, last] of [...ranges, [node.childCount, node.childCount]]) {
          const end = first === node.childCount ? bounds.bottom : rows[first].getBoundingClientRect().top;
          if (i < first && y < end) {
            const height = (end - start) / (first - i);
            const index = height > 0 ? i + Math.max(0, Math.floor((y - start) / height)) : i;
            return { index, top: start + (index - i) * height };
          }
          if (first === node.childCount) break;
          for (i = first; i <= last; i++) {
            const rect = rows[i].getBoundingClientRect();
            if (rect.height) heights.set(node.child(i), rect.height);
            start = rect.bottom;
            if (y < start) return { index: i, top: rect.top };
          }
        }
        return { index: node.childCount - 1, top: bounds.bottom };
      };
      if (locate(top - size / 2).index >= viewport[0] && locate(bottom + size / 2).index <= viewport[1]) continue;
      const next = [locate(top - 1.5 * size).index, locate(bottom + 1.5 * size).index];
      const anchor = locate(top);
      send({ pos, viewport: next });
      if (destroyed) return;
      if (!body.isConnected || bounds.top >= top) continue;
      const delta = bounds.bottom <= bottom ? body.getBoundingClientRect().bottom - bounds.bottom : rows[anchor.index].getBoundingClientRect().top - anchor.top;
      if (Math.abs(delta) >= 0.5) scroll.scrollTo({ top: scroll.scrollTop + delta, behavior: "instant" });
    }
  };
  const compositionEnd = () => {
    composed = false;
    settleUntil = Date.now() + COMPOSITION_READ_MS;
    schedule();
  };
  const beforePrint = () => {
    if (current()?.tables.length && !frozen()) send({ print: true });
  };
  const afterPrint = () => {
    if (current()?.print) send({ print: false });
  };
  const observer = win.ResizeObserver ? new win.ResizeObserver(schedule) : null;
  observer?.observe(view.dom);
  win.addEventListener("scroll", schedule, { capture: true, passive: true });
  win.addEventListener("resize", schedule);
  win.addEventListener("beforeprint", beforePrint);
  win.addEventListener("afterprint", afterPrint);
  view.dom.addEventListener("focusin", syncFocus);
  view.dom.addEventListener("focusout", schedule);
  view.dom.addEventListener("compositionend", compositionEnd);
  schedule();
  return {
    update(_view, prev) {
      if (current() !== TABLE_WINDOW_KEY.getState(prev)) schedule();
    },
    destroy() {
      destroyed = true;
      win.cancelAnimationFrame(frame);
      clearTimeout(timer);
      observer?.disconnect();
      win.removeEventListener("scroll", schedule, true);
      win.removeEventListener("resize", schedule);
      win.removeEventListener("beforeprint", beforePrint);
      win.removeEventListener("afterprint", afterPrint);
      view.dom.removeEventListener("focusin", syncFocus);
      view.dom.removeEventListener("focusout", schedule);
      view.dom.removeEventListener("compositionend", compositionEnd);
    }
  };
}
export {
  TABLE_WINDOW_KEY,
  createTableWindowPlugin
};
