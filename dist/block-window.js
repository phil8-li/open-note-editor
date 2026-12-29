// src/block-window.ts
import { DOMSerializer } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
var BLOCK_WINDOW_KEY = /* @__PURE__ */ new PluginKey("one-block-window");
var INITIAL_BLOCKS = 40;
var GROW_BLOCKS = 40;
var MIN_OVERSCAN_PX = 1250;
var MOUNTED = { mounted: true };
var COMPOSITION_READ_MS = 40;
var COMPOSITION_LIMIT_MS = 3e4;
async function compositionSettled(view, signal, limit = COMPOSITION_LIMIT_MS) {
  const deadline = Date.now() + limit;
  const pause = () => new Promise((resolve) => setTimeout(resolve, COMPOSITION_READ_MS));
  signal.throwIfAborted();
  while (view.composing) {
    if (Date.now() >= deadline) throw new Error("The current word was not finished in time.");
    await pause();
    signal.throwIfAborted();
    if (view.composing) continue;
    await pause();
    signal.throwIfAborted();
  }
}
var blockCount = (doc) => doc.firstChild?.childCount ?? 0;
function indexAt(group, pos) {
  let end = 1;
  for (let i = 0; i < group.childCount; i++) {
    end += group.child(i).nodeSize;
    if (pos < end) return i;
  }
  return Math.max(0, group.childCount - 1);
}
function positionOf(group, index) {
  let pos = 1;
  for (let i = 0; i < index; i++) pos += group.child(i).nodeSize;
  return pos;
}
function indexOfId(group, id, hint) {
  if (hint < group.childCount && group.child(hint).attrs.id === id) return hint;
  for (let i = 0; i < group.childCount; i++) if (group.child(i).attrs.id === id) return i;
  return -1;
}
function clampRange([a, b], last) {
  const clamp = (index) => Math.max(0, Math.min(last, Math.trunc(index)));
  return [clamp(Math.min(a, b)), clamp(Math.max(a, b))];
}
function wholeNote(doc) {
  const count = blockCount(doc);
  return count ? [{ from: 1, to: 1 + doc.firstChild.content.size, firstIndex: 0, lastIndex: count - 1 }] : [];
}
function placeRanges(group, wanted) {
  const last = group.childCount - 1;
  const merged = [];
  for (const [first, end] of wanted.map((range) => clampRange(range, last)).sort((a, b) => a[0] - b[0])) {
    const previous = merged.at(-1);
    if (previous && first <= previous[1] + 1) previous[1] = Math.max(previous[1], end);
    else merged.push([first, end]);
  }
  let index = 0;
  let pos = 1;
  return merged.map(([firstIndex, lastIndex]) => {
    for (; index < firstIndex; index++) pos += group.child(index).nodeSize;
    const from = pos;
    for (; index <= lastIndex; index++) pos += group.child(index).nodeSize;
    return { from, to: pos, firstIndex, lastIndex };
  });
}
function mapViewport(tr, [first, last]) {
  const before = tr.before.firstChild, after = tr.doc.firstChild;
  const same = (index) => index < before.childCount && index < after.childCount && before.child(index).attrs.id === after.child(index).attrs.id;
  if (before.childCount === after.childCount && same(first) && same(last)) return [first, last];
  const pos = positionOf(before, Math.min(first, before.childCount));
  const moved = tr.mapping.mapResult(pos, 1), end = indexAt(after, moved.pos);
  const start = moved.deletedAfter ? Math.min(end, Math.max(first, indexAt(after, tr.mapping.map(pos, -1)))) : end;
  const length = last - first, tail = indexAt(after, Math.max(1, tr.mapping.map(positionOf(before, Math.min(last + 1, before.childCount)), -1) - 1));
  return [start, start + Math.max(length, Math.min(length + GROW_BLOCKS, tail - start))];
}
var windowState = (state) => BLOCK_WINDOW_KEY.getState(state);
function mountedRanges(state) {
  return windowState(state)?.ranges ?? wholeNote(state.doc);
}
function isMounted(state, inner) {
  if (!state?.on) return true;
  let mounted = false;
  inner.forEachSet((set) => {
    if (!mounted && set.find(0, 0, (spec) => spec.mounted).length) mounted = true;
  });
  return mounted;
}
function estimateHeight(block, width) {
  let height = 0;
  block.forEach((part) => {
    if (part.isTextblock) {
      if (part.type.spec.code) height += 30 + 21 * part.textContent.split("\n").length;
      else {
        const wide = (part.firstChild?.text?.charCodeAt(0) ?? 0) >= 11904;
        height += 8 + 25 * Math.max(1, Math.ceil(part.content.size * (wide ? 16 : 7.6) / Math.max(120, width)));
      }
    } else if (part.type.name === "table") height += 24 + 38 * part.childCount;
    else if (part.childCount) part.forEach((child) => {
      height += estimateHeight(child, width);
    });
    else height += 40;
  });
  return height;
}
function createBlockWindowPlugin(options = {}) {
  const option = (value, fallback, least = 0) => value === void 0 || Number.isNaN(value) ? fallback : Math.max(least, value);
  const threshold = option(options.threshold, 2e3, 1), overscan = option(options.overscan, 1.5);
  const caretMargin = option(options.caretMargin, 8), printLimit = option(options.printLimit, 1e4);
  const shared = { elements: /* @__PURE__ */ new WeakMap(), enter: null };
  const build = (doc, selection, on, viewport, focus, all, prev) => {
    const mark = (ranges2) => DecorationSet.create(doc, ranges2.map(({ from, to }) => Decoration.inline(from, to, {}, MOUNTED)));
    if (!on) {
      const ranges2 = wholeNote(doc);
      return { on, viewport, ranges: ranges2, decorations: mark(ranges2), focus: null, all };
    }
    const group = doc.firstChild;
    const around = (pos, margin) => {
      const index = indexAt(group, pos);
      return [index - margin, index + margin];
    };
    const ranges = all ? wholeNote(doc) : placeRanges(group, [
      viewport,
      around(selection.anchor, caretMargin),
      ...selection.empty ? [] : [around(selection.head, caretMargin)],
      ...focus === null ? [] : [around(focus, 0)]
    ]);
    if (prev?.on && prev.ranges.length === ranges.length && ranges.every((range, i) => range.from === prev.ranges[i].from && range.to === prev.ranges[i].to && range.firstIndex === prev.ranges[i].firstIndex)) {
      return { on, viewport, ranges: prev.ranges, decorations: prev.decorations, focus, all };
    }
    return { on, viewport, ranges, decorations: mark(ranges), focus, all };
  };
  return new Plugin({
    key: BLOCK_WINDOW_KEY,
    state: {
      init: (_, state) => build(
        state.doc,
        state.selection ?? Selection.atStart(state.doc),
        blockCount(state.doc) > threshold,
        [0, INITIAL_BLOCKS],
        null,
        false
      ),
      apply(tr, value) {
        const prev = value;
        const meta = tr.getMeta(BLOCK_WINDOW_KEY);
        if (!meta && !tr.docChanged && !(prev.on && tr.selectionSet)) return prev;
        const count = blockCount(tr.doc);
        const on = prev.on ? count >= threshold * 0.9 : count > threshold;
        if (!on) return build(tr.doc, tr.selection, on, prev.viewport, null, false);
        let { viewport, focus } = prev;
        if (!prev.on) {
          const entry = shared.enter?.() ?? null;
          const seen = entry ? indexOfId(tr.doc.firstChild, entry.id, entry.index) : -1;
          const middle = seen >= 0 ? seen : indexAt(tr.doc.firstChild, tr.selection.head);
          viewport = [middle - INITIAL_BLOCKS / 2, middle + INITIAL_BLOCKS];
          focus = entry?.focus ?? null;
        } else if (tr.docChanged) viewport = mapViewport(tr, viewport);
        if (focus !== null && tr.docChanged) {
          const moved = tr.mapping.mapResult(focus, 1);
          focus = moved.deleted ? null : moved.pos;
        }
        if (meta?.focus !== void 0) focus = meta.focus;
        if (meta?.viewport && !meta.viewport.some(Number.isNaN)) viewport = meta.viewport;
        return build(
          tr.doc,
          tr.selection,
          on,
          clampRange(viewport, count - 1),
          focus,
          meta?.all ?? prev.all,
          tr.docChanged ? void 0 : prev
        );
      }
    },
    props: {
      decorations: (state) => windowState(state)?.decorations,
      // Scroll anchoring of the browser would correct a second time what `hold` corrects below.
      attributes: (state) => windowState(state)?.on ? { "data-one-windowed": "true", style: "overflow-anchor:none" } : {},
      nodeViews: { blockContainer: (node, view, _getPos, _outer, inner) => blockView(node, view, inner, shared) },
      handleKeyDown: (view, event) => Boolean(windowState(view.state)?.on) && jumpToNoteEdge(view, event)
    },
    view: (view) => trackViewport(view, shared, { overscan, printLimit })
  });
}
var renderSpec = DOMSerializer.renderSpec;
function blockView(node, view, inner, { elements }) {
  if (isMounted(windowState(view.state), inner)) {
    const { dom: dom2, contentDOM } = renderSpec(document, node.type.spec.toDOM(node), null, node.attrs);
    elements.set(node, dom2);
    return {
      dom: dom2,
      contentDOM,
      update(next, _outer, nextInner) {
        if (!next.sameMarkup(node) || !isMounted(windowState(view.state), nextInner)) return false;
        elements.set(next, dom2);
        return true;
      }
    };
  }
  const dom = document.createElement("div");
  dom.setAttribute("data-node-type", "blockOuter");
  dom.setAttribute("data-one-far", "");
  dom.style.display = "none";
  const place = (block) => {
    dom.setAttribute("data-id", String(block.attrs.id));
    elements.set(block, dom);
  };
  place(node);
  return {
    dom,
    ignoreMutation: () => true,
    update(next, _outer, nextInner) {
      if (next.type !== node.type || isMounted(windowState(view.state), nextInner)) return false;
      place(next);
      return true;
    }
  };
}
function jumpToNoteEdge(view, event) {
  if (view.composing || event.altKey || event.metaKey === event.ctrlKey) return false;
  const arrow = event.metaKey && !event.shiftKey;
  const start = event.key === "Home" || arrow && event.key === "ArrowUp";
  if (!start && event.key !== "End" && !(arrow && event.key === "ArrowDown")) return false;
  const { doc, selection } = view.state;
  const edge = start ? Selection.atStart(doc) : Selection.atEnd(doc);
  view.dispatch(view.state.tr.setSelection(event.shiftKey ? TextSelection.between(selection.$anchor, edge.$head, start ? 1 : -1) : edge).scrollIntoView());
  return true;
}
function scrollerOf(el) {
  const doc = el.ownerDocument;
  const root = doc.scrollingElement ?? doc.documentElement;
  for (let node = el.parentElement; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
    const overflow = doc.defaultView.getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll" || overflow === "overlay") return node;
  }
  return root;
}
function trackViewport(view, shared, { overscan, printLimit }) {
  const doc = view.dom.ownerDocument;
  const win = doc.defaultView;
  let destroyed = false;
  let frame = 0;
  let composed = false;
  let edited = false;
  let placed = 0;
  let compositionTimer;
  let heights = /* @__PURE__ */ new WeakMap();
  let estimates = /* @__PURE__ */ new WeakMap();
  let width = 0;
  let spacers = [];
  let anchors = [];
  let shownGroup = null;
  let groupEl = null;
  let scroller = null;
  const current = () => windowState(view.state);
  const group = () => view.state.doc.firstChild;
  const metaTransaction = (meta) => view.state.tr.setMeta(BLOCK_WINDOW_KEY, meta).setMeta("addToHistory", false);
  const elementAt = (parent, index) => {
    const node = parent.child(index);
    const known = shared.elements.get(node);
    if (known?.isConnected) return known;
    const found = view.nodeDOM(positionOf(parent, index));
    if (found?.nodeType !== 1) return null;
    shared.elements.set(node, found);
    return found;
  };
  const heightOf = (node) => {
    const measured = heights.get(node) ?? estimates.get(node);
    if (measured !== void 0) return measured;
    const height = estimateHeight(node, width || 700);
    estimates.set(node, height);
    return height;
  };
  const origin = () => {
    if (!scroller) return 0;
    const root = scroller === doc.scrollingElement || scroller === doc.documentElement;
    return (root ? 0 : scroller.getBoundingClientRect().top) - scroller.scrollTop;
  };
  const band = () => {
    if (!win || !scroller) return null;
    const root = scroller === doc.scrollingElement || scroller === doc.documentElement;
    const box = root ? { top: 0, bottom: win.innerHeight } : scroller.getBoundingClientRect();
    const top = Math.max(0, box.top), bottom = Math.min(win.innerHeight, box.bottom);
    return bottom > top ? { top, bottom } : null;
  };
  const setHeight = (spacer, height) => {
    spacer.height = height;
    const value = `${height}px`;
    if (spacer.el.style.height !== value) spacer.el.style.height = value;
  };
  const hold = (resize) => {
    if (!scroller) return;
    const parent = group();
    for (const anchor of anchors) {
      const index = indexOfId(parent, anchor.id, anchor.index);
      const el = index < 0 ? null : anchor.el?.isConnected ? anchor.el : elementAt(parent, index);
      if (!el || el.hasAttribute("data-one-far")) continue;
      const delta = el.getBoundingClientRect().top - origin() - anchor.y;
      if (Math.abs(delta) < 0.05) return;
      const above = resize ? spacers.findLast((spacer) => spacer.last < index) : void 0;
      const height = above ? above.height - delta : 0;
      if (above && height >= above.sum / 2 && height <= above.sum * 2) return setHeight(above, height);
      if (above) {
        const correction = above.sum - above.height;
        setHeight(above, above.sum);
        scrollBy(delta + correction);
      } else scrollBy(delta);
      return;
    }
  };
  const scrollBy = (delta) => {
    if (Math.abs(delta) < 0.5) return;
    scroller.scrollTo({ top: scroller.scrollTop + delta, behavior: "instant" });
    for (const anchor of anchors) anchor.y += delta;
  };
  const sync = () => {
    const state = current();
    if (!state) return;
    if (!state.on && !spacers.length) {
      shownGroup = null;
      anchors = [];
      return;
    }
    const parent = group(), before = shownGroup;
    const next = [];
    const kept = /* @__PURE__ */ new Set();
    const add = (first, last) => {
      if (first > last) return;
      const el = elementAt(parent, first);
      if (!el) return;
      const old = before && spacers.find((spacer) => spacer.last - spacer.first === last - first && spacer.sum >= 0 && before.child(spacer.first) === parent.child(first));
      let same = Boolean(old);
      for (let i = 0; same && i <= last - first; i++) same = before.child(old.first + i) === parent.child(first + i);
      if (old && same) {
        kept.add(old);
        next.push({ ...old, el, first, last });
        return;
      }
      let sum = 0;
      for (let i = first; i <= last; i++) sum += heightOf(parent.child(i));
      next.push({ el, first, last, sum, height: sum });
    };
    if (state.on) {
      let index = 0;
      for (const range of state.ranges) {
        add(index, range.firstIndex - 1);
        index = range.lastIndex + 1;
      }
      add(index, parent.childCount - 1);
    }
    const shown = new Set(next.map((spacer) => spacer.el));
    for (const { el } of spacers) if (!shown.has(el)) {
      el.style.display = "none";
      el.style.height = "";
      el.removeAttribute("aria-hidden");
    }
    for (const spacer of next) {
      if (spacer.el.style.display !== "block") spacer.el.style.display = "block";
      spacer.el.setAttribute("aria-hidden", "true");
      setHeight(spacer, spacer.height);
    }
    const [anchor] = anchors;
    let steady = !anchor || Boolean(before && anchor.index < parent.childCount && parent.child(anchor.index).attrs.id === anchor.id && spacers.filter((spacer) => spacer.last < anchor.index).every((spacer) => kept.has(spacer)) && next.filter((spacer) => spacer.last < anchor.index).length === spacers.filter((spacer) => spacer.last < anchor.index).length);
    for (let i = 0; steady && anchor && i < anchor.index; i++) steady = before.child(i) === parent.child(i);
    spacers = next;
    shownGroup = parent;
    if (!steady) hold(true);
    if (!state.on) {
      shownGroup = null;
      anchors = [];
    }
  };
  const attach = () => {
    if (!win || destroyed || !view.dom.isConnected || !blockCount(view.state.doc)) return false;
    const parent = elementAt(group(), 0)?.parentElement ?? null;
    if (!parent || !parent.getClientRects().length) return false;
    if (parent !== groupEl || !scroller?.isConnected) {
      groupEl = parent;
      scroller = scrollerOf(parent);
      observer?.disconnect();
      for (let el = parent; el && el !== scroller; el = el.parentElement) observer?.observe(el);
    }
    return true;
  };
  const measure = (visible) => {
    const parent = group(), start = origin();
    anchors = [];
    for (const { firstIndex, lastIndex } of mountedRanges(view.state)) {
      let previous = null;
      for (let index = firstIndex; index <= lastIndex; index++) {
        const el = elementAt(parent, index);
        if (!el) {
          previous = null;
          continue;
        }
        const box = el.getBoundingClientRect(), node = parent.child(index);
        if (previous) heights.set(previous.node, box.top - previous.top);
        heights.set(node, box.height);
        previous = { node, top: box.top };
        if (anchors.length < 8 && box.bottom > visible.top && box.top < visible.bottom) {
          anchors.push({ id: node.attrs.id, index, el, y: box.top - start });
        }
      }
    }
  };
  const locate = (y) => {
    const parent = group();
    const parts = [
      ...spacers.map(({ el, first, last, sum }) => ({ first, last, sum, start: el, end: el })),
      ...mountedRanges(view.state).map(({ firstIndex: first, lastIndex: last }) => ({ first, last, sum: -1, start: elementAt(parent, first), end: elementAt(parent, last) }))
    ].sort((a, b) => a.first - b.first);
    let found = { index: 0, top: 0 };
    for (const { first, last, sum, start, end } of parts) {
      if (!start || !end) continue;
      const top = start.getBoundingClientRect().top, bottom = end.getBoundingClientRect().bottom;
      if (sum < 0) {
        for (let index = first; index <= last; index++) {
          const box = elementAt(parent, index)?.getBoundingClientRect();
          if (!box) continue;
          found = { index, top: box.top };
          if (box.bottom > y) return found;
        }
        continue;
      }
      if (bottom <= y) {
        found = { index: last, top: bottom };
        continue;
      }
      const scale = sum > 0 ? (bottom - top) / sum : 1;
      let edge = top;
      for (let index = first; index <= last; index++) {
        found = { index, top: edge };
        edge += heightOf(parent.child(index)) * scale;
        if (edge > y) return found;
      }
    }
    return found;
  };
  const hiddenWithin = (visible, margin) => spacers.some(({ el }) => {
    const box = el.getBoundingClientRect();
    return box.bottom > visible.top - margin && box.top < visible.bottom + margin;
  });
  const nextViewport = (visible) => {
    const size = visible.bottom - visible.top;
    const [first, last] = current().viewport;
    placed ||= last - first;
    if (!hiddenWithin(visible, size / 2) && last - first <= placed + GROW_BLOCKS) return null;
    const reach = Math.max(MIN_OVERSCAN_PX, overscan * size);
    const next = [locate(visible.top - reach).index, locate(visible.bottom + reach).index];
    if (next[0] === first && next[1] === last) {
      placed = last - first;
      return null;
    }
    if (!anchors.length) {
      const { index, top } = locate(visible.top);
      anchors = [{ id: group().child(index).attrs.id, index, el: null, y: top - origin() }];
    }
    return next;
  };
  const focusedPosition = () => {
    const active = view.root.activeElement;
    if (!active || active === view.dom || !view.dom.contains(active)) return null;
    let el = active;
    while (el.parentElement && el.parentElement !== groupEl) el = el.parentElement;
    if (el.parentElement !== groupEl) return null;
    const pos = view.posAtDOM(el, 0);
    return pos < 0 ? null : pos;
  };
  const syncFocus = () => {
    const state = current();
    if (!state?.on || view.composing || !attach()) return;
    const focus = focusedPosition();
    if (focus !== state.focus) view.dispatch(metaTransaction({ focus }));
  };
  const check = () => {
    frame = 0;
    if (!current()?.on || current().all) return;
    if (view.composing || composed) {
      composed = view.composing;
      clearTimeout(compositionTimer);
      compositionTimer = setTimeout(schedule, COMPOSITION_READ_MS);
      return;
    }
    if (!attach()) return;
    if (groupEl.clientWidth !== width) {
      width = groupEl.clientWidth;
      heights = /* @__PURE__ */ new WeakMap();
      estimates = /* @__PURE__ */ new WeakMap();
      for (const spacer of spacers) spacer.sum = -1;
      sync();
    }
    syncFocus();
    const visible = band();
    if (!visible) return;
    for (let pass = 0; pass < 4; pass++) {
      measure(visible);
      const viewport = nextViewport(visible);
      if (!viewport) break;
      if (edited && !hiddenWithin(visible, 0)) {
        edited = false;
        schedule();
        return;
      }
      placed = viewport[1] - viewport[0];
      view.dispatch(metaTransaction({ viewport }));
      if (destroyed || !current()?.on) return;
      if (pass === 3) schedule();
    }
    edited = false;
  };
  const schedule = () => {
    if (!frame && !destroyed && win && current()?.on) frame = win.requestAnimationFrame(check);
  };
  shared.enter = () => {
    if (!attach()) return null;
    const visible = band();
    if (!visible) return null;
    width = groupEl.clientWidth;
    heights = /* @__PURE__ */ new WeakMap();
    estimates = /* @__PURE__ */ new WeakMap();
    shownGroup = group();
    measure(visible);
    const [anchor] = anchors;
    return anchor ? { id: anchor.id, index: anchor.index, focus: focusedPosition() } : null;
  };
  const enter = shared.enter;
  const observer = win?.ResizeObserver ? new win.ResizeObserver(() => {
    if (!current()?.on || current().all) return;
    hold(false);
    schedule();
  }) : null;
  const onResize = () => {
    scroller = null;
    schedule();
  };
  const onBeforePrint = () => {
    const state = current();
    if (state?.on && !state.all && !view.composing && blockCount(view.state.doc) <= printLimit) view.dispatch(metaTransaction({ all: true }));
  };
  const onAfterPrint = () => {
    if (current()?.all) view.dispatch(metaTransaction({ all: false }));
    schedule();
  };
  win?.addEventListener("scroll", schedule, { capture: true, passive: true });
  win?.addEventListener("resize", onResize);
  win?.addEventListener("beforeprint", onBeforePrint);
  win?.addEventListener("afterprint", onAfterPrint);
  view.dom.addEventListener("focusin", syncFocus);
  view.dom.addEventListener("focusout", schedule);
  sync();
  schedule();
  return {
    update(_view, prevState) {
      if (view.state.doc === prevState.doc && current() === windowState(prevState)) return;
      edited ||= view.state.doc !== prevState.doc;
      sync();
      schedule();
    },
    destroy() {
      destroyed = true;
      if (shared.enter === enter) shared.enter = null;
      if (frame) win?.cancelAnimationFrame(frame);
      clearTimeout(compositionTimer);
      observer?.disconnect();
      win?.removeEventListener("scroll", schedule, true);
      win?.removeEventListener("resize", onResize);
      win?.removeEventListener("beforeprint", onBeforePrint);
      win?.removeEventListener("afterprint", onAfterPrint);
      view.dom.removeEventListener("focusin", syncFocus);
      view.dom.removeEventListener("focusout", schedule);
    }
  };
}
export {
  BLOCK_WINDOW_KEY,
  COMPOSITION_READ_MS,
  compositionSettled,
  createBlockWindowPlugin,
  jumpToNoteEdge,
  mountedRanges,
  scrollerOf
};
