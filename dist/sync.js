// src/sync.ts
import { closeHistory } from "@tiptap/pm/history";
import { Fragment, Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { AttrStep, Mapping, ReplaceStep, Step, StepMap, Transform } from "@tiptap/pm/transform";
var NoteSyncError = class extends Error {
  code;
  constructor(code, message, options) {
    super(message, options);
    this.name = "NoteSyncError";
    this.code = code;
  }
};
var MAX_BATCH_STEPS = 500;
var DEFAULT_LIMITS = { pendingSteps: 1e4, pendingBytes: 8e6, batchSteps: MAX_BATCH_STEPS, conflicts: 1e3 };
var SAVE_DELAY_MS = 200;
var BASE_INTERVAL_MS = 5e3;
var BASE_STEPS = 200;
var RECEIVE_STEPS = 500;
var REBASE_COPIES = 5e6;
var RUN_BYTES = 256e3;
var PART_BYTES = 16;
var MADE_BLOCKS = 1e4;
var syncKey = new PluginKey("openNoteEditorSync");
var loadedSteps = /* @__PURE__ */ new WeakMap();
var randomId = () => Array.from(crypto.getRandomValues(new Uint32Array(3)), (part) => part.toString(36)).join("");
var isBlock = (node) => node.type.name === "blockContainer";
var idOf = (block) => String(block.attrs.id);
var isCount = (value) => Number.isSafeInteger(value) && value >= 0;
var isName = (value) => typeof value === "string" && value !== "";
var stepJson = (entry) => entry.json ??= JSON.stringify(entry.step.toJSON());
function syncState(state) {
  const own = syncKey.getState(state);
  if (!own) throw new Error("This editor state has no noteSyncPlugin. Add it when you create the state.");
  return own;
}
var removeRun = ({ run }) => new ReplaceStep(run.from, run.from + run.size, Slice.empty);
function touched(step) {
  const { from, to, pos } = step;
  if (typeof from === "number" && typeof to === "number") return [from, to];
  return typeof pos === "number" ? [pos, pos + 1] : null;
}
var isInsert = (step) => step instanceof ReplaceStep && step.from === step.to;
function entryOf(step, inverted, addToHistory, seq = null) {
  const inserts = isInsert(step) && step.slice.size > 0;
  const json = JSON.stringify(step.toJSON());
  return { step, run: inserts ? { from: step.from, size: step.slice.size } : null, parts: { step, inverted, previous: null }, count: 1, bytes: json.length, addToHistory, seq, json };
}
var jsonSize = (doc, from, to) => JSON.stringify(doc.slice(Math.max(0, from - 1), Math.min(doc.content.size, to + 1)).toJSON()).length;
function plainText(step, before) {
  if (!isInsert(step)) return null;
  const { firstChild, childCount } = step.slice.content;
  return childCount === 1 && firstChild.isText && !firstChild.marks.length && !before.resolve(step.from).marks().length ? firstChild.text : null;
}
function appendLocal(own, tr) {
  const pending = own.pending.slice(), addToHistory = tr.getMeta("addToHistory") !== false;
  let { bytes, session, seq } = own;
  tr.steps.forEach((step, i) => {
    const before = tr.docs[i], after = tr.docs[i + 1] ?? tr.doc, inverted = step.invert(before);
    const loaded = loadedSteps.get(step), last = pending.at(-1), range = touched(step);
    if (loaded) {
      session = loaded.session;
      seq = Math.max(seq, loaded.lastSeq);
    }
    if (!loaded && range && last?.run && last.seq === null && last.bytes < RUN_BYTES && range[0] >= last.run.from && range[1] <= last.run.from + last.run.size) {
      const { from } = last.run, grown = after.content.size - before.content.size, size = last.run.size + grown;
      const plain2 = plainText(step, before);
      const cost = PART_BYTES + (plain2 === null ? Math.max(0, jsonSize(after, range[0], range[1] + grown) - jsonSize(before, ...range)) : JSON.stringify(plain2).length);
      pending[pending.length - 1] = {
        step: new ReplaceStep(from, from, after.slice(from, from + size)),
        run: { from, size },
        parts: { step, inverted, previous: last.parts },
        count: last.count + 1,
        bytes: last.bytes + cost,
        addToHistory: last.addToHistory || addToHistory,
        seq: null
      };
      bytes += cost;
    } else {
      const entry = entryOf(step, inverted, addToHistory, loaded?.seq);
      entry.repair = i >= (tr.getMeta("openNoteEditorSyncRepair") ?? Infinity);
      entry.tied = !loaded && (i > 0 || tr.getMeta("appendedTransaction") !== void 0);
      pending.push(entry);
      bytes += entry.bytes;
    }
  });
  if (tr.getMeta("openNoteEditorSyncRepair") === 0) for (let i = pending.findIndex(({ step }) => stepIds(step).length) + 1; i > 0 && i < pending.length; i++) pending[i] = { ...pending[i], tied: true };
  return { ...own, pending, bytes, session, seq };
}
function noteSyncPlugin(options) {
  const listeners = /* @__PURE__ */ new Set(), mounted = { view: null };
  let queued = false;
  const made = /* @__PURE__ */ new Set();
  const signal = () => {
    if (queued || !listeners.size) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      for (const listener of listeners) listener(false);
    });
  };
  return new Plugin({
    key: syncKey,
    // History must keep one item for each step, or it cannot follow a rebase.
    historyPreserveItems: true,
    noteSyncListeners: listeners,
    noteSyncMounted: mounted,
    view(view) {
      mounted.view = view;
      return {};
    },
    state: {
      // The clock starts the sequence above every number that an earlier page load with this id used.
      init: (_config, state) => ({ clientId: options.clientId, session: randomId(), version: options.version, seq: Date.now(), base: state.doc, pending: [], bytes: 0 }),
      apply(tr, own) {
        const received = tr.getMeta(syncKey);
        if (!received && !tr.docChanged) return own;
        signal();
        if (received) return received.state;
        if (tr.getMeta("openNoteEditorSyncRepair") === void 0) {
          for (const id of made) {
            if (made.size <= MADE_BLOCKS) break;
            made.delete(id);
          }
          for (const id of newIds(tr)) made.add(id);
        }
        return appendLocal(own, tr);
      }
    },
    // An undo is completed here and not in `appendTransaction`, because `history` records what a plugin adds after an undo
    // only in one of its two branches.
    filterTransaction(tr, state) {
      completeUndo(tr, state, made);
      return true;
    },
    appendTransaction(transactions, before, state) {
      const repairs = transactions.flatMap((tr2) => tr2.getMeta(syncKey)?.repairs ?? []);
      const { tr } = state;
      for (const one of transactions) completeHistory(state, one);
      for (const repair of repairs) {
        if (repairMovedBlock(tr, repair) || !repair.now) continue;
        const now = blocksIn(tr.doc), found = counter(tr.doc);
        if (![...blocksIn(repair.now).values()].some((block) => movedWords(block, now).some(([word]) => !found(word, true)))) continue;
        const list = conflictList("");
        list.add("unseen-removed", tr.doc, (findBlock(tr.doc, repair.id)?.pos ?? 0) + 1, [repair.now]);
        for (const conflict of list.list()) insertLost(tr, conflict);
      }
      if (tr.docChanged) tr.setMeta("addToHistory", false).setMeta("openNoteEditorSyncRepair", 0);
      return renameCopies(tr, [...transactions, tr], before.doc) || tr.docChanged ? tr : null;
    },
    props: {
      handleDOMEvents: {
        compositionend() {
          for (const listener of listeners) listener(true);
          return false;
        }
      }
    }
  });
}
var historyOf = (state) => state.plugins.find((plugin) => plugin.key.startsWith("history$"));
var branchesOf = (state) => historyOf(state).getState(state);
function completeHistory(state, tr) {
  const history = historyOf(state), { moves = [], shared = [] } = tr.getMeta(syncKey) ?? {};
  if (!history) return;
  const branches = branchesOf(state), { done, undone } = branches;
  const meta = tr.getMeta("appendedTransaction")?.getMeta(history);
  if (meta) {
    const other = meta.redo ? "undone" : "done";
    branches[other] = branches[other].addMaps(tr.mapping.maps);
  }
  for (const { items } of [done, undone]) for (const [from, to] of moves) {
    let inserted = 0;
    for (let at = items.length - 1, first = at - tr.steps.length; at > first && at >= 0; at--) {
      const item = items.get(at);
      if (item.map === tr.mapping.maps[to]) inserted = at;
      if (item.map === tr.mapping.maps[from] && inserted) items.get(inserted).mirrorOffset = inserted - at;
    }
  }
  for (const { items } of [done, undone]) for (const step of shared) for (let at = items.length - 1, first = at - tr.steps.length; at > first && at >= 0; at--) {
    if (items.get(at).map === tr.mapping.maps[step] && items.get(at).step) items.get(at).step = new ReplaceStep(0, 0, Slice.empty);
  }
}
function placesOf(from, to, maps, places = []) {
  const start = maps.mapResult(from, 1), end = maps.mapResult(to - 1, 1), middle = from + to >> 1;
  if (to - from === 1 || to - from > 256 && end.pos - start.pos === to - from - 1) return start.deleted ? places : joinRange(places, start.pos, end.pos + 1);
  return placesOf(middle, to, maps, placesOf(from, middle, maps, places));
}
function meantRanges({ items, remapping }, root) {
  const meant = [];
  let missing = "";
  let first = items.length - 1;
  while (first > 0 && !items.get(first).selection) first--;
  const maps = remapping.call({ items }, first, items.length);
  let at = maps.maps.length;
  for (let i = items.length - 1; i >= first; i--) {
    const { step } = items.get(i), since = maps.slice(at), now = step?.map(since), applied = root.steps[meant.length];
    at--;
    if (!step) continue;
    if (!now || !applied || JSON.stringify(now) !== JSON.stringify(applied)) {
      const { slice } = step;
      if (slice?.size) missing += `
${slice.content.textBetween(0, slice.content.size, "\n", "\uFFFC")}`;
      continue;
    }
    const ranges = [];
    step.getMap().forEach((from, to) => {
      if (to > from) ranges.push(...placesOf(from, to, since));
    });
    maps.appendMap(root.mapping.maps[meant.length], at);
    meant.push(ranges);
  }
  return { meant, missing };
}
function newIds(tr) {
  const ids = new Set(tr.steps.flatMap(stepIds));
  if (ids.size) tr.mapping.maps.forEach((map, i) => removedIds(tr.docs[i], map, (id) => ids.delete(id)));
  return ids;
}
function completeUndo(tr, state, made) {
  const history = historyOf(state), meta = history && tr.getMeta(history), count = tr.steps.length;
  if (!meta || !count || tr.getMeta("openNoteEditorSyncRepair") !== void 0) return;
  tr.setMeta("openNoteEditorSyncRepair", count);
  let kept = false;
  try {
    const meant = meantRanges(branchesOf(state)[meta.redo ? "undone" : "done"], tr), others = keepOthersText(tr, meant);
    if (!meta.redo) others.push(...keepMoved(tr, count, made));
    renameCopies(tr, [tr], state.doc);
    const now = tr.doc.textBetween(0, tr.doc.content.size, "\n", "\uFFFC");
    kept = others.every((text) => now.includes(text)) && !losesWords(tr, count, meant.meant);
  } catch {
  }
  if (!kept) for (let step = tr.steps.length - 1; step >= 0; step--) tr.step(tr.steps[step].invert(tr.docs[step]));
  if (tr.steps.length === count) return;
  const { historyState } = meta, added = { steps: tr.steps.slice(count), docs: tr.docs.slice(count), mapping: { maps: tr.mapping.maps.slice(count) } };
  const [to, other] = meta.redo ? ["done", "undone"] : ["undone", "done"];
  historyState[to] = historyState[to].addTransform(added, void 0, { depth: Infinity }, true);
  historyState[other] = historyState[other].addMaps(added.mapping.maps);
}
function keepOthersText(tr, { meant, missing }) {
  const others = [];
  for (let step = tr.steps.length - 1; step >= 0; step--) {
    const doc = tr.docs[step];
    let lost = [];
    const removes = (meant[step] ?? []).flatMap(([from, to]) => leavesBetween(doc, from, to, [])).filter(([from, to]) => !missing.includes(doc.textBetween(from, to, "", "\uFFFC")));
    let own = false;
    tr.mapping.maps[step].forEach((from, to) => {
      if (to <= from) return;
      lost.push(...piecesOf(doc, from, to, removes));
      own ||= removes.some((range) => range[0] < to && range[1] > from);
    });
    if (!lost.length) continue;
    for (const { from, to } of lost) for (const leaf of leavesBetween(doc, from, to, removes)) others.push(doc.textBetween(...leaf, "", "\uFFFC"));
    const words2 = (root, ranges) => ranges.map(([from, to]) => root.textBetween(from, to, "", "\uFFFC")).join("");
    tr.mapping.maps[step].forEach((from, to) => {
      if (to > from) for (const [id, { node, pos }] of wholeBlocks(doc, from, to)) {
        const end = pos + node.nodeSize, old = findBlock(tr.doc, id);
        const isSame = old?.node.eq(node);
        if (!lost.some((piece) => piece.from >= pos && piece.to <= end) || !old || !isSame && words2(doc, removes.filter((range) => range[0] >= pos && range[1] <= end)) !== words2(old.node, leavesBetween(old.node, 0, old.node.content.size, []))) continue;
        if (!isSame) tr.replaceWith(old.pos, old.pos + old.node.nodeSize, node);
        lost = lost.filter((piece) => piece.from < pos || piece.to > end);
      }
    });
    if (!lost.length) continue;
    if (!own) {
      const undone = tr.steps[step], put = undone.slice, removed = undone instanceof ReplaceStep ? doc.slice(undone.from, undone.to) : null;
      if (removed && put.size && [put, removed].every(({ openStart, openEnd }) => !openStart && !openEnd)) {
        const at = tr.mapping.slice(step).map(undone.to, 1);
        if (!tr.maybeStep(new ReplaceStep(at, at, removed)).failed) continue;
      }
      const back = undone.invert(doc).map(tr.mapping.slice(step + 1));
      if (back && !tr.maybeStep(back).failed) {
        const { slice } = undone;
        if (slice?.size) {
          const at = tr.mapping.slice(step).map(undone.from, -1);
          if (tr.maybeStep(new ReplaceStep(at, at, slice)).failed) throw new RangeError("place");
        }
        continue;
      }
    }
    const ends = /* @__PURE__ */ new Map(), reached = /* @__PURE__ */ new Map();
    for (let { from, to, whole } of lost) {
      const $from = doc.resolve(from), id = blockAt(doc, from), block = whole || id === null ? null : findBlock(tr.doc, id);
      let at = tr.mapping.slice(step).map(from, 1);
      const inPlace = !whole && $from.parent.isTextblock && blockAt(tr.doc, at) === id && tr.doc.resolve(at).parent.isTextblock;
      if (inPlace || block?.node.firstChild.isTextblock && $from.parent.isTextblock) {
        if (!inPlace) {
          const body = block.node.firstChild, { size } = body.content;
          if (!ends.has(id) && plain(body).includes(plain($from.parent))) continue;
          const offset = Math.min($from.parentOffset, size), words3 = edges($from.parent), start = $from.start();
          while (!words3.has(from - start)) from--;
          while (!words3.has(to - start)) to++;
          if (from < (reached.get(id) ?? 0)) continue;
          reached.set(id, to);
          at = ends.get(id) ?? block.pos + 2 + (edges(body).has(offset) ? offset : size);
          ends.set(id, at + to - from);
        }
        tr.replace(at, at, doc.slice(from, to));
      } else {
        const list = conflictList(""), home = id === null ? null : findBlock(doc, id);
        if (home && !home.node.firstChild.isTextblock) {
          if (ends.has(id)) continue;
          ends.set(id, 0);
        }
        list.add("unseen-removed", doc, from, whole ? [doc.nodeAt(from)] : home && !home.node.firstChild.isTextblock ? [home.node] : blocksBetween(doc, from, to, () => false));
        for (const conflict of list.list()) insertLost(tr, conflict);
      }
    }
  }
  return others;
}
var addCount = (counts, key, by = 1) => counts.set(key, (counts.get(key) ?? 0) + by);
function losesWords(tr, count, meant) {
  const now = blocksIn(tr.doc), gone = /* @__PURE__ */ new Map(), allowed = /* @__PURE__ */ new Map();
  eachBlock(tr.docs[0], (block) => {
    for (const [word, less] of movedWords(block, now)) addCount(gone, word, less);
  });
  for (let step = 0; step < count && gone.size; step++) {
    const doc = tr.docs[step], ranges = [...meant[step] ?? []], { pos: changed } = tr.steps[step];
    if (changed !== void 0) ranges.push([changed, changed + 1]);
    tr.mapping.maps[step].forEach((from, to) => ranges.push([from, from], [to, to]));
    for (const [from, to] of ranges) doc.nodesBetween(Math.max(0, from - 1), Math.min(doc.content.size, to + 1), (node, pos) => {
      let text = "";
      if (node.isTextblock) {
        const line = plain(node);
        let start = Math.max(0, from - pos - 1), end = Math.min(line.length, to - pos - 1);
        while (start > 0 && LETTER.test(line[start - 1])) start--;
        while (end < line.length && LETTER.test(line[end])) end++;
        text = line.slice(start, end);
      } else if (node.isLeaf && from <= pos && to > pos) text = String(node.attrs.url ?? "");
      for (const word of wordsIn(text)) addCount(allowed, word);
      return !node.isTextblock;
    });
  }
  const rest = [...gone].filter(([word, less]) => less > (allowed.get(word) ?? 0));
  if (!rest.length) return false;
  const before = counter(tr.docs[0]), after = counter(tr.doc);
  return rest.some(([word]) => [false, true].every((exact) => after(word, exact) < before(word, exact) - (allowed.get(word) ?? 0)));
}
function keepMoved(tr, count, made) {
  const others = [];
  for (let step = 0; step < count; step++) {
    const doc = tr.docs[step];
    tr.mapping.maps[step].forEach((from, to) => {
      if (to > from) doc.nodesBetween(from, to, (node, pos) => {
        if (!isBlock(node) || pos < from || pos + node.nodeSize > to || made.has(idOf(node)) || findBlock(tr.doc, idOf(node))) return !node.isTextblock;
        const list = conflictList("");
        list.add("unseen-removed", doc, pos, [node]);
        for (const conflict of list.list()) insertLost(tr, conflict);
        for (const leaf of leavesBetween(node, 0, node.content.size, [])) others.push(node.textBetween(...leaf, "", "\uFFFC"));
        return false;
      });
    });
  }
  return others;
}
function piecesOf(doc, from, to, except) {
  const pieces = [];
  doc.nodesBetween(from, to, (node, pos) => {
    const end = pos + node.nodeSize;
    if (isBlock(node) && pos >= from && end <= to && hasContent(node) && !except.some((range) => range[0] < end && range[1] > pos)) {
      pieces.push({ from: pos, to: end, whole: true });
      return false;
    }
    if (!node.isLeaf) return true;
    for (const [start, stop] of leavesBetween(doc, Math.max(from, pos), Math.min(to, end), except)) pieces.push({ from: start, to: stop, whole: false });
    return false;
  });
  return pieces;
}
function createdIds(content, openStart, ids = []) {
  content.forEach((node, _offset, i) => {
    const continues = i === 0 && openStart > 0;
    if (!continues && isBlock(node)) ids.push(idOf(node));
    createdIds(node.content, continues ? openStart - 1 : 0, ids);
  });
  return ids;
}
var stepIds = (step) => {
  if (setsId(step)) return [String(step.value)];
  const { slice } = step;
  return slice ? createdIds(slice.content, slice.openStart) : [];
};
var setsId = (step) => step instanceof AttrStep && step.attr === "id";
function findBlock(doc, id) {
  let found = null;
  doc.descendants((node, pos) => {
    if (!found && isBlock(node) && node.attrs.id === id) found = { node, pos };
    return !found && !node.isTextblock;
  });
  return found;
}
function eachBlock(doc, visit) {
  doc.descendants((node, pos) => {
    if (isBlock(node)) visit(node, pos);
    return !node.isTextblock;
  });
}
function blockPlaces(doc, ids) {
  const places = [];
  eachBlock(doc, (node, pos) => {
    const id = idOf(node);
    if (!ids || ids.has(id)) places.push({ id, pos });
  });
  return places;
}
function makesCopies(before, after, steps) {
  const ids = new Set(steps.flatMap(stepIds)), count = (doc) => {
    const counts = /* @__PURE__ */ new Map();
    for (const { id } of blockPlaces(doc, ids)) addCount(counts, id);
    return counts;
  };
  if (!ids.size) return false;
  const old = count(before);
  return [...count(after)].some(([id, found]) => found > Math.max(1, old.get(id) ?? 0));
}
function renameCopies(tr, transactions, before) {
  const ids = new Set(transactions.flatMap((one) => (one.getMeta(syncKey)?.state.pending.map(({ step }) => step) ?? one.steps).flatMap(stepIds)));
  const places = ids.size ? blockPlaces(tr.doc, ids) : [];
  if (places.length < 2 || new Set(places.map(({ id }) => id)).size === places.length) return false;
  const kept = /* @__PURE__ */ new Map();
  for (const { id, pos } of blockPlaces(before, ids)) {
    let place = pos;
    for (const { mapping } of transactions) if (place !== null) {
      const { pos: at, deletedAcross } = mapping.mapResult(place + 1);
      place = deletedAcross ? null : at - 1;
    }
    if (place !== null && !kept.has(id)) kept.set(id, place);
  }
  for (const { id, pos } of places) if (!kept.has(id)) kept.set(id, pos);
  const start = tr.steps.length;
  for (const { id, pos } of places.reverse()) {
    if (kept.get(id) === pos) continue;
    const node = tr.doc.nodeAt(pos), original = tr.doc.nodeAt(tr.mapping.slice(start).map(kept.get(id)));
    if (original?.eq(node) && tr.doc.resolve(pos).parent.childCount > 1) tr.delete(pos, pos + node.nodeSize);
    else tr.setNodeAttribute(pos, "id", randomId());
  }
  return tr.steps.length > start;
}
function wholeBlocks(doc, from, to) {
  const blocks = /* @__PURE__ */ new Map();
  doc.nodesBetween(from, to, (node, pos) => {
    if (!isBlock(node) || pos < from || pos + node.nodeSize > to) return !node.isTextblock;
    blocks.set(idOf(node), { node, pos });
    return false;
  });
  return blocks;
}
function removedIds(doc, map, visit) {
  map.forEach((from, to) => {
    if (to > from) for (const { node } of wholeBlocks(doc, from, to).values()) for (const id of blocksIn(node).keys()) visit(id);
  });
}
function blockAt(doc, pos) {
  const $pos = doc.resolve(Math.min(pos, doc.content.size));
  for (let depth = $pos.depth; depth > 0; depth--) if (isBlock($pos.node(depth))) return idOf($pos.node(depth));
  return null;
}
function blocksIn(root) {
  const blocks = new Map(isBlock(root) ? [[idOf(root), root]] : []);
  eachBlock(root, (node) => blocks.set(idOf(node), node));
  return blocks;
}
function blocksBetween(doc, from, to, isPresent) {
  const blocks = [], { blockContainer, paragraph } = doc.type.schema.nodes;
  doc.nodesBetween(from, to, (node, pos, parent) => {
    const whole = pos >= from && pos + node.nodeSize <= to, body = Boolean(parent && isBlock(parent) && parent.firstChild === node);
    if (isBlock(node)) {
      if (!whole || [...blocksIn(node).values()].some(isPresent)) return true;
      blocks.push(node);
    } else if (body && isPresent(parent)) return false;
    else if (body && whole) blocks.push(blockContainer.create(null, node));
    else if (node.isTextblock) {
      const text = node.content.cut(Math.max(0, from - pos - 1), Math.min(node.content.size, to - pos - 1));
      if (text.size) blocks.push(blockContainer.create(null, body ? node.type.create(node.attrs, text) : paragraph.create(null, text)));
    } else return true;
    return false;
  });
  return blocks;
}
function hasContent(block) {
  let found = false;
  block.descendants((node) => {
    found ||= node.isLeaf;
    return !found;
  });
  return found;
}
var textOf = (blocks) => blocks.map((block) => block.textBetween(0, block.content.size, "\n").trim()).join("\n");
function conflictList(prefix) {
  let all = "";
  const found = /* @__PURE__ */ new Map(), outlines = /* @__PURE__ */ new Map();
  return {
    list: () => [...found.values()],
    /** The text and the addresses of all that is in the list. */
    text: () => all,
    add(reason, doc, pos, blocks) {
      for (const block of blocks) all += `${allText(block)}
`;
      const blockId = blockAt(doc, pos), text = textOf(blocks), content = blocks.map((block) => block.toJSON());
      const known = blockId === null ? void 0 : found.get(`${reason}/${blockId}`);
      if (known) {
        known.text = [known.text, text].filter(Boolean).join("\n");
        known.content.push(...content);
        return;
      }
      let outline = outlines.get(doc);
      if (!outline) outlines.set(doc, outline = blockPlaces(doc));
      const before = outline.filter((block) => block.pos < pos).slice(-64).map((block) => block.id).reverse();
      const near = blockId === null ? before : [blockId, ...before.filter((id) => id !== blockId)];
      found.set(`${reason}/${blockId ?? `:${found.size}`}`, { id: `${prefix}:${found.size}`, reason, text, content, blockId, near });
    }
  };
}
var PAGE = 256;
var Pages = class _Pages extends Fragment {
  constructor(pages, size) {
    super([], size);
    this.pages = pages;
    let flat;
    Object.defineProperty(this, "content", { get: () => flat ??= pages.flatMap((page) => page.content) });
  }
  pages;
  child(i) {
    return (this.pages[Math.floor(i / PAGE)] ?? Fragment.empty).child(i % PAGE);
  }
  replaceChild(i, node) {
    const page = Math.floor(i / PAGE), copy = this.pages.slice();
    copy[page] = copy[page].replaceChild(i % PAGE, node);
    return new _Pages(copy, this.size + copy[page].size - this.pages[page].size);
  }
  findIndex(pos) {
    let page = 0, start = 0;
    while (this.pages[page + 1] && start + this.pages[page].size < pos) start += this.pages[page++].size;
    const { index, offset } = this.pages[page].findIndex(pos - start);
    return { index: page * PAGE + index, offset: start + offset };
  }
};
function rebase(state, own, version, received, joined = /* @__PURE__ */ new Set()) {
  const { pending } = own, { tr } = state, local = state.doc, group = local.firstChild;
  if (local.childCount === 1 && group.childCount > 2e3 && !group.inlineContent && pending.length + received.length > 8) {
    const pages = [];
    for (let i = 0; i < group.childCount; i += PAGE) pages.push(Fragment.from(group.children.slice(i, i + PAGE)));
    tr.doc = local.copy(Fragment.from(group.copy(new Pages(pages, group.content.size))));
  }
  const places = new Mapping(), originals = [];
  let undone = 0;
  const undoIndex = [];
  for (let i = pending.length - 1; i >= 0; i--) {
    const entry = pending[i];
    if (joined.has(entry)) {
      for (let extra = 1; extra < entry.count; extra++) tr.step(new ReplaceStep(0, 0, Slice.empty));
      tr.step(removeRun(entry));
    } else for (let part = entry.parts; part; part = part.previous) tr.step(part.inverted);
    undone += entry.count;
    undoIndex[i] = undone - 1;
    places.appendMap(entry.step.getMap().invert());
    originals[i] = tr.doc;
  }
  const fails = (step, apply = true) => {
    try {
      return (apply ? tr.maybeStep(step) : step.apply(tr.doc)).failed;
    } catch {
      return true;
    }
  };
  let foreign = [];
  const receivedAt = tr.steps.length, moves = [], shared = [], tookAway = /* @__PURE__ */ new Set(), leftPlace = /* @__PURE__ */ new Set();
  for (const step of received) {
    const last = tr.steps.length > receivedAt ? tr.steps.at(-1) : void 0, parts = moveAndEdit(last, tr.docs.at(-1), tr.doc, step);
    if (parts) moves.push([tr.steps.length - 1, tr.steps.length]);
    for (const part of parts ?? [step]) {
      if (fails(part)) throw new NoteSyncError("invalid-batch", "A received edit does not fit this document. Load the note again from the server.");
      if (!pending.length) continue;
      const map = part.getMap();
      places.appendMap(map);
      foreign = mapRanges(foreign, map);
      map.forEach((_from, _to, from, to) => {
        if (to > from) foreign = joinRange(foreign, from, to);
      });
    }
  }
  tr.docs[0] = local;
  const flat = (doc, group2 = doc.firstChild) => group2?.content instanceof Pages ? doc.copy(doc.content.replaceChild(0, group2.copy(Fragment.from(group2.children)))) : doc;
  const base = flat(tr.doc), servedAt = tr.steps.length;
  if (!pending.length) {
    tr.doc = base;
    keepSelection(tr, state, tr.mapping);
    return { tr, base, pending: [], repairs: [], conflicts: [], moves, shared };
  }
  const steps = pending.map((entry) => entry.step);
  const others = tr.steps.slice(receivedAt).some((step, i) => isStructural(step, tr.docs[receivedAt + i])), mine = steps.some((step, i) => isStructural(step, originals[i]));
  const foreignIds = new Set(received.flatMap(stepIds));
  let foreignAt = tr.steps.length;
  let notNew;
  const isOld = (text) => (notNew ??= [...tr.mapping.maps.slice(receivedAt, servedAt).flatMap((map, i) => {
    const gone = [];
    map.forEach((from, to) => {
      if (to > from) gone.push(tr.docs[receivedAt + i].textBetween(from, to, "\n", "\uFFFC"));
    });
    return gone;
  }), ...pending.map(({ step }) => step.slice?.content).map((content) => content?.textBetween(0, content.size, "\n", "\uFFFC") ?? "")].join("\n")).includes(text);
  let foreignText, localText;
  const textIsElsewhere = (id, { node, pos }, map, now) => {
    const { textContent, content: { size } } = node.firstChild, from = map.map(pos + 2, 1), to = map.map(pos + 2 + size, -1);
    if (textContent && to > from && now.textBetween(from, to) === textContent) return true;
    foreignText ??= received.map((step) => {
      const { slice } = step;
      return slice ? slice.content.textBetween(0, slice.content.size, "\n") : "";
    }).join("\n");
    return [node, findBlock(originals[0], id)?.node].some((block) => block?.textContent && foreignText.includes(block.textContent));
  };
  const later = new Mapping(steps.map((step) => step.getMap()));
  const kept = [], dropped = [];
  const swallowed = [], moved = /* @__PURE__ */ new Map(), notRemoved = /* @__PURE__ */ new Set();
  const holdsOther = /* @__PURE__ */ new Set();
  const created = steps.map(stepIds), lastCreated = new Map(created.flatMap((ids, i) => ids.map((id) => [id, i])));
  const rewritten = /* @__PURE__ */ new Set(), strayed = [];
  const seen = lastCreated.size ? blocksIn(own.base) : null;
  const knownIds = new Set(seen?.size ? [...seen.keys(), ...foreignIds] : []);
  for (let i = 0; i < pending.length; i++) {
    const entry = pending[i], original = originals[i], now = tr.doc, map = places.slice(pending.length - i), originalMap = later.maps[i];
    const drop = (reason) => {
      dropped.push({ index: i, reason });
      originalMap.forEach((from, to) => {
        if (to <= from) return;
        for (const [id, block] of wholeBlocks(original, from, to)) if (reason === "step-failed" || textIsElsewhere(id, block, map, now)) notRemoved.add(id);
        const [start, end] = [from, to].map((pos) => blockAt(original, pos));
        if (start && start !== end) holdsOther.add(start);
      });
    };
    let step = entry.step.map(map) ?? followMovedBlock(entry.step, original, now, foreignIds);
    if (!step) {
      drop("target-removed");
      continue;
    }
    if (entry.run && step instanceof ReplaceStep && step.to > step.from) step = new ReplaceStep(step.from, step.from, step.slice);
    if (entry.repair && isInsert(step)) {
      const { from, slice } = step;
      if ([from, from - slice.size].some((at) => slice.size && at >= 0 && at + slice.size <= now.content.size && now.slice(at, at + slice.size).eq(slice))) continue;
    }
    const copies = created[i].some((id) => notRemoved.has(id) || holdsOther.has(id) && !moved.has(id) || knownIds.has(id) && findBlock(now, id) && !findBlock(original, id));
    for (const id of created[i]) knownIds.add(id);
    if (copies) {
      drop("step-failed");
      continue;
    }
    const taken = [], changed = [], elsewhere = [], rewrites = [];
    if (!entry.run) {
      const before = [], after = [];
      originalMap.forEach((from, to) => {
        if (to > from) before.push([from, to]);
      });
      step.getMap().forEach((from, to) => {
        if (to > from) after.push([from, to]);
      });
      const known = new Map(before.flatMap(([from, to]) => [...wholeBlocks(original, from, to)]));
      const covered = new Set(after.flatMap(([from, to]) => [...wholeBlocks(now, from, to).keys()])), missing = [...known.keys()].filter((id) => !covered.has(id));
      if (missing.length) {
        if (blockPlaces(now, new Set(missing)).some(({ pos }) => !after.some(([from, to]) => pos >= from && pos < to))) {
          drop("step-failed");
          continue;
        }
        for (const id of missing) if (textIsElsewhere(id, known.get(id), map, now)) elsewhere.push(id);
      }
      if (!after.length && before.some(([from, to]) => {
        const end = blockAt(original, to);
        return end !== null && end !== blockAt(original, from) && findBlock(now, end);
      })) {
        drop("step-failed");
        continue;
      }
      if (after.length) {
        for (; foreignAt < tr.steps.length; foreignAt++) foreign = mapRanges(foreign, tr.mapping.maps[foreignAt]);
        const back = map.invert();
        const wasSelected = (from, to) => {
          const start = back.map(from, 1), end = back.map(to - 1, 1), middle = from + to >> 1;
          if (![start, end].every((old) => before.some((range) => old >= range[0] && old < range[1]))) return false;
          return to - from === 1 || to - from > 256 && end - start === to - from - 1 || wasSelected(from, middle) && wasSelected(middle, to);
        };
        const arrived = after.flatMap(([from, to]) => foreign.map(([start, end]) => [Math.max(start, from), Math.min(end, to)]).filter(([start, end]) => end > start));
        if (after.some(([from, to]) => !leavesBetween(now, from, to, arrived).every((piece) => wasSelected(...piece)))) {
          drop("step-failed");
          continue;
        }
        let unseen = arrived;
        for (const [from, to] of after) {
          for (const [id, { node, pos }] of wholeBlocks(now, from, to)) {
            const was = known.get(id);
            if (was && !was.node.eq(node)) {
              changed.push({ id, was: was.node, now: node });
              const old = blocksIn(was.node), after2 = originals[i + 1] ?? local;
              now.nodesBetween(pos, pos + node.nodeSize, (block, at) => {
                if (at < pos || !isBlock(block)) return !block.isTextblock;
                const child = idOf(block), body = block.firstChild, before2 = old.get(child)?.firstChild;
                if (!before2 || body.eq(before2) || (lastCreated.get(child) ?? -1) < i) return true;
                const isRewrite = created[i].includes(child) && findBlock(after2, child)?.node.firstChild.textContent !== before2.textContent;
                if (isRewrite) rewrites.push(child);
                if (isRewrite || arrived.some(([from2, to2]) => from2 > at && to2 < at + 1 + body.nodeSize)) unseen = joinRange(unseen, at + 1, at + 1 + body.nodeSize);
                return true;
              });
            }
            if (!was && (foreignIds.has(id) || ![...known.values()].some((block) => blocksIn(block.node).has(id)))) unseen = joinRange(unseen, pos, pos + node.nodeSize);
          }
        }
        const selected = unseen.length ? before.map(([from, to]) => original.textBetween(from, to, "\n")).join("\n") : "";
        for (const [from, to] of unseen) {
          const text = now.textBetween(from, to, "\n", "\uFFFC");
          const isKnown = !text.includes("\uFFFC") && (text.length > 5 ? selected.includes(text) : text !== "" && selected.split("\n").includes(text)) && isOld(text);
          if (!isKnown || (localText ??= local.textBetween(0, local.content.size, "\n", "\uFFFC")).includes(text)) taken.push({ doc: now, from, to });
        }
      }
    }
    const first = undoIndex[i], shift = entry.run ? StepMap.offset(step.from - entry.run.from) : null;
    let next;
    const single = entry.count === 1 || joined.has(entry);
    if (fails(step, single)) {
      drop("step-failed");
      continue;
    }
    swallowed.push(...taken);
    for (const repair of changed) moved.set(repair.id, repair);
    for (const id of elsewhere) notRemoved.add(id);
    for (const id of rewrites) rewritten.add(id);
    if (single) {
      mirror(tr, first);
      next = { ...entryOf(step, step.invert(now), entry.addToHistory), repair: entry.repair, tied: entry.tied };
    } else {
      const parts = [];
      for (let part = entry.parts; part; part = part.previous) parts.push(part);
      let previous = null;
      for (let j = parts.length - 1, index = first; j >= 0; j--, index--) {
        const part = parts[j].step.map(shift), at = tr.doc;
        if (!part || fails(part)) return rebase(state, own, version, received, new Set(pending.filter(({ run: run2, count }) => run2 && count > 1)));
        mirror(tr, index);
        previous = { step: part, inverted: part.invert(at), previous };
      }
      next = { ...entry, step, run: { from: step.from, size: entry.run.size }, parts: previous, seq: null, json: void 0 };
    }
    places.appendMap(step.getMap(), pending.length - 1 - i);
    kept.push(next);
    removedIds(original, originalMap, (id) => leftPlace.add(id));
    removedIds(now, step.getMap(), (id) => tookAway.add(id));
    if (entry.shared || isInsert(step) && created[i].some((id) => (seen?.has(id) || leftPlace.has(id)) && !tookAway.has(id))) {
      next.shared = true;
      shared.push(tr.steps.length - (single ? 1 : entry.count));
    }
    const run = entry.run ?? (entry.step instanceof ReplaceStep && entry.step.slice.content.firstChild?.isInline ? { from: entry.step.from, size: entry.step.slice.size } : null);
    if (others && mine && run && step instanceof ReplaceStep) {
      const { from } = step, isMoved = blockAt(original, run.from) !== blockAt(now, from) || later.slice(i + 1).mapResult(run.from, 1).deleted, after = originals[i + 1] ?? local;
      after.nodesBetween(run.from, run.from + run.size, (node, pos) => {
        if (!node.isTextblock) return true;
        const start = Math.max(run.from, pos + 1), end = Math.min(run.from + run.size, pos + 1 + node.content.size);
        if (end > start && (isMoved || later.slice(i + 1).mapResult(start, 1).deleted)) strayed.push({ index: i, text: after.textBetween(start, end, "", "\uFFFC"), from: start, to: from + start - run.from, next: tr.steps.length });
        return false;
      });
    }
  }
  const trial = new Transform(tr.doc), repairs = [], served = moved.size ? blocksIn(base) : void 0;
  const removed = served ? [...seen ?? blocksIn(own.base)].filter(([id]) => !served.has(id)) : [];
  const applied = /* @__PURE__ */ new Map();
  const plan = ({ id, was, now }) => {
    const inside = blocksIn(now), old = blocksIn(was);
    let target = findBlock(trial.doc, id);
    if (!target) return;
    const own2 = blocksIn(target.node);
    for (const [child, block] of inside) if (child !== id && old.has(child) && !own2.has(child) && !old.get(child).firstChild.eq(block.firstChild)) plan({ id: child, was: old.get(child), now: block });
    target = findBlock(trial.doc, id);
    const { pos, node: mine2 } = target, held = blocksIn(mine2), movedOut = [];
    const skip = new Set(removed.filter(([child, seen2]) => {
      const block = held.get(child);
      if (inside.has(child)) return false;
      return !block || block.eq(seen2) || block.textContent && now.textContent.includes(block.textContent);
    }).map(([child]) => child));
    trial.doc.descendants((node, at) => {
      if (at !== pos && isBlock(node)) {
        skip.add(idOf(node));
        if (old.has(idOf(node))) movedOut.push(node.firstChild);
      }
      return at !== pos && !node.isTextblock;
    });
    const around = () => trial.doc.textBetween(0, pos, "\n") + "\n" + trial.doc.textBetween(pos + mine2.nodeSize, trial.doc.content.size, "\n");
    const repair = { id, was: mine2, now: mergeMoved(mine2, was, now, skip, around, movedOut, applied, rewritten) };
    if (!repair.now.eq(mine2) && repairMovedBlock(trial, repair)) repairs.push(repair);
  };
  for (const repair of [...moved.values()].sort((a, b) => b.was.nodeSize - a.was.nodeSize)) plan(repair);
  if (others && mine) {
    const found = { old: originals[0], served: base, local, tr, trial, receivedAt, servedAt, steps, originals, places, repairs, strayed };
    for (const cut of repeats(found)) {
      const repair = cut();
      if (repairMovedBlock(trial, repair)) repairs.push(repair);
    }
  }
  const present = dropped.length || swallowed.length ? blocksIn(trial.doc) : void 0;
  const isPresent = (block) => Boolean(applied.get(idOf(block))?.includes(block.firstChild)) || Boolean(present.get(idOf(block))?.firstChild.eq(block.firstChild));
  const conflicts = conflictList(`${own.clientId}:${version}`);
  const lost = [];
  const trace = (index, from, to) => {
    for (let i = index; i < pending.length && to > from; i++) {
      const map = pending[i].step.getMap(), start = map.map(from, 1), end = map.map(to, -1);
      if (end > start) {
        from = start;
        to = end;
        continue;
      }
      const before = originals[i], id = blockAt(before, from), text = before.textBetween(from, to, "\n", "\uFFFC");
      while (i < pending.length && !(id !== null && created[i].includes(id))) i++;
      const place = i < pending.length ? findBlock(originals[i + 1] ?? local, id) : null;
      if (!place) return null;
      const body = place.node.firstChild, at = body.isTextblock ? body.textBetween(0, body.content.size, "\n", "\uFFFC").indexOf(text) : -1;
      from = at < 0 ? place.pos + 1 : place.pos + 2 + at;
      to = at < 0 ? place.pos + 1 + body.nodeSize : from + text.length;
    }
    return to > from ? { from, to } : null;
  };
  for (const { index, reason } of dropped) {
    const rest = later.slice(index + 1), { step, run } = pending[index];
    if (run && !run.size) continue;
    let inserts = false, removes = false;
    step.getMap().forEach((from, to, start, end) => {
      removes ||= to > from;
      if (end <= start) return;
      inserts = true;
      const range = { from: rest.map(start, 1), to: rest.map(end, -1), reason };
      if (range.to > range.from) lost.push(range);
      const after = originals[index + 1] ?? local;
      after.nodesBetween(start, end, (node, pos) => {
        const text = node.isTextblock;
        if (!text && !(node.isLeaf && node.isBlock)) return true;
        const from2 = text ? Math.max(start, pos + 1) : pos, to2 = text ? Math.min(end, pos + 1 + node.content.size) : pos + node.nodeSize;
        const place = rest.map(to2, -1) > rest.map(from2, 1) ? null : trace(index + 1, from2, to2);
        if (place) lost.push({ ...place, reason });
        return false;
      });
    });
    if (!inserts || removes) conflicts.add(reason, local, rest.map(touched(step)?.[0] ?? 0), []);
  }
  lost.sort((a, b) => a.from - b.from);
  let reached = 0;
  for (const { from, to, reason } of lost) {
    if (to <= reached) continue;
    conflicts.add(reason, local, from, blocksBetween(local, Math.max(from, reached), to, isPresent));
    reached = to;
  }
  for (const { doc, from, to } of swallowed) {
    const blocks = blocksBetween(doc, from, to, isPresent).filter(hasContent);
    if (blocks.length) conflicts.add("unseen-removed", doc, from, blocks);
  }
  if (repairs.length || dropped.length || others || mine) keepWords(own.base, base, local, trial.doc, conflicts, present);
  tr.doc = flat(tr.doc);
  keepSelection(tr, state, places);
  return { tr: tr.setMeta("rebased", undone), base, pending: kept, repairs, conflicts: conflicts.list(), moves, shared };
}
var wordsIn = (text) => Array.from(words.segment(text), ({ segment }) => segment.match(/[\p{L}\p{N}\p{M}]+|\p{Extended_Pictographic}/gu) ?? []).flat();
var allText = (doc) => doc.textBetween(0, doc.content.size, "\n", (node) => typeof node.attrs.url === "string" ? ` ${node.attrs.url} ` : "\uFFFC");
function countIn(text, word) {
  const isAscii = !/[^\0-\x7f]/.test(word);
  let count = 0;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) if (!isAscii || !/[A-Za-z0-9]/.test(text.charAt(at - 1) + text.charAt(at + word.length))) count++;
  return count;
}
function counter(doc) {
  const text = allText(doc);
  let table, joined, searches = 0;
  return (word, exact = false) => {
    if (exact || searches++ < 64) return Math.max(countIn(text, word), countIn(joined ??= text.replaceAll("\n", ""), word));
    if (!table) {
      table = /* @__PURE__ */ new Map();
      for (const one of wordsIn(text)) addCount(table, one);
    }
    return table.get(word) ?? 0;
  };
}
function movedWords(block, now) {
  const body = block.firstChild, other = now.get(idOf(block))?.firstChild;
  if (other?.eq(body)) return [];
  const count = (node) => {
    const counts = /* @__PURE__ */ new Map();
    if (node) for (const word of wordsIn(allText(block.copy(Fragment.from(node))))) addCount(counts, word);
    return counts;
  };
  const there = count(other);
  return [...count(body)].map(([word, found]) => [word, found - (there.get(word) ?? 0)]).filter(([, more]) => more > 0);
}
function keepWords(old, served, local, result, conflicts, now = blocksIn(result)) {
  let versions;
  const hasBoth = (id) => {
    const [mine, was, theirs, body] = [...versions ??= [local, old, served].map(blocksIn), now].map((blocks) => blocks.get(id)?.firstChild);
    return Boolean(mine && was && theirs && body && !body.eq(mine) && !body.eq(theirs) && body.eq(mergeBody(mine, was, theirs, diff)));
  };
  let all, oldWords;
  for (const doc of [local, served]) eachBlock(doc, (block, pos) => {
    const maybe = movedWords(block, now);
    if (!maybe.length) return;
    const found = all ??= { old: counter(old), served: counter(served), local: counter(local), result: counter(result) }, reported = conflicts.text();
    const [here, there] = doc === local ? [found.local, found.served] : [found.served, found.local];
    const isMissing = (word, exact) => {
      const [before, mine, theirs] = [found.old, here, there].map((count) => count(word, exact));
      return found.result(word, exact) + countIn(reported, word) < Math.min(mine + theirs - before, Math.max(mine, theirs));
    };
    const isThere = (word) => found.result(word) + countIn(reported, word) > 0, isNew = (part) => !found.old(part);
    const isLost = (word) => isMissing(word, false) && isMissing(word, true) && (found.old(word) ? !Array.from(word).some((_letter, i) => i > 0 && [word.slice(0, i), word.slice(i)].every((part) => isNew(part) && isThere(part))) : !(oldWords ??= allText(old).match(/[\p{L}\p{N}]+/gu) ?? []).some((whole) => [[whole.startsWith(word), whole.slice(word.length)], [whole.endsWith(word), whole.slice(0, -word.length)]].some(([fits, rest]) => fits && isNew(rest) && here(rest)) && (isThere(whole) || !there(whole))));
    if (maybe.some(([word]) => isLost(word)) && !hasBoth(idOf(block))) conflicts.add(doc === local ? "target-removed" : "unseen-removed", doc, pos + 1, [withChildren(block, [])]);
  });
}
function moveAndEdit(last, before, doc, step) {
  if (!(last instanceof ReplaceStep) || last.slice.size || !isInsert(step) || !step.slice.size) return null;
  const slice = before.slice(last.from, last.to), [was, now] = [slice, step.slice].map(({ content, openStart, openEnd }) => content.childCount === 1 && !openStart && !openEnd ? content.firstChild : null);
  if (slice.eq(step.slice)) return [step];
  if (!was || !now || !isBlock(was) || !isBlock(now) || idOf(was) !== idOf(now)) return null;
  const trial = new Transform(doc);
  if (trial.maybeStep(new ReplaceStep(step.from, step.from, slice)).failed) return null;
  putBack(trial, step.from, was, now);
  return trial.doc.eq(step.apply(doc).doc) ? trial.steps : null;
}
var isStructural = (step, before) => [step, step.invert(before)].some((one) => {
  const { slice } = one;
  return Boolean(slice && (slice.openStart || slice.openEnd || slice.content.firstChild?.isBlock));
});
var LETTER = /[\p{L}\p{N}]/u;
var isEdge = (body, text, at) => !(LETTER.test(text.charAt(at - 1)) && LETTER.test(text.charAt(at))) || edges(body).has(at);
function findPiece(doc, piece, ids) {
  for (const id of ids) {
    const block = findBlock(doc, id), body = block?.node.firstChild;
    if (!body?.isTextblock) continue;
    const text = plain(body), places = id === piece.id ? [piece.offset] : [];
    for (let at2 = text.indexOf(piece.text); at2 >= 0; at2 = text.indexOf(piece.text, at2 + 1)) places.push(at2);
    const at = text === piece.text ? 0 : piece.text.length > 5 ? places.find((place) => text.startsWith(piece.text, place) && isEdge(body, text, place) && isEdge(body, text, place + piece.text.length)) : void 0;
    if (at !== void 0) return { ...piece, pos: block.pos + 2 + at };
  }
  return piece;
}
function follow(pieces, step, before, after, home = false) {
  const map = step.getMap(), ids = stepIds(step);
  const again = (piece) => ids.length ? findPiece(after, piece, [piece.id, ...home ? [] : ids].filter((id) => ids.includes(id))) : piece;
  return pieces.flatMap((piece) => {
    const { pos, at, text } = piece;
    if (pos === null) return [again(piece)];
    const end = pos + text.length, cuts = /* @__PURE__ */ new Set([pos, end]), gone = [];
    map.forEach((from, to) => {
      for (const cut of [from, to]) if (cut > pos && cut < end) cuts.add(cut);
      gone.push([from, to]);
    });
    return [...cuts].sort((a, b) => a - b).slice(0, -1).map((from, i, all) => {
      const to = all[i + 1] ?? end, part = { ...piece, at: at + from - pos, text: text.slice(from - pos, to - pos), pos: map.map(from, 1) };
      if (!gone.some((range) => range[0] <= from && range[1] >= to)) return part;
      return again({ ...part, pos: null, id: blockAt(before, from), offset: from - before.resolve(from).start() });
    });
  });
}
function repeats({ old, served, local, tr, trial, receivedAt, servedAt, steps, originals, places, repairs, strayed }) {
  const mine = blocksIn(local), theirs = blocksIn(served), repaired = new Set(repairs.flatMap(({ was, now }) => [was, now].flatMap((block) => block ? [...blocksIn(block).keys()] : [])));
  const cuts = /* @__PURE__ */ new Map(), parts = /* @__PURE__ */ new Map();
  const stay = [], go = [];
  const meets = (ranges, [from, to]) => ranges.some(([start, end]) => start < to && end > from);
  const lost = (blocks, id, body) => {
    const now = blocks.get(id)?.firstChild;
    return !now || now !== body && diff(body, now).end > diff(body, now).start;
  };
  const placed = (pieces, doc) => pieces.filter(({ pos }) => pos !== null).map((piece) => ({ ...piece, id: blockAt(doc, piece.pos), offset: piece.pos - doc.resolve(piece.pos).start() }));
  const joined = (pieces, { at, text }, doc) => {
    const whole = pieces.length && (pieces.length > 1 || pieces[0].text !== text) ? findPiece(doc, { ...pieces[0], at, text, pos: null }, [pieces[0].id]) : null;
    return whole && whole.pos !== null ? [whole] : pieces;
  };
  const through = (pieces, from, to, home) => {
    for (let i = from; i < to; i++) pieces = follow(pieces, tr.steps[i], tr.docs[i], tr.docs[i + 1] ?? tr.doc, home);
    return pieces;
  };
  const last = (piece) => {
    const [found] = placed([piece], tr.doc);
    return found && !repaired.has(found.id) ? trial.mapping.map(found.pos, 1) : findPiece(trial.doc, { ...found ?? piece, pos: null }, [found?.id ?? piece.id]).pos;
  };
  const locally = (pieces, i) => {
    for (; i < steps.length; i++) pieces = follow(pieces, steps[i], originals[i], originals[i + 1] ?? local);
    return placed(pieces.map((piece) => piece.pos === null ? findPiece(local, piece, [piece.id]) : piece), local);
  };
  const isCopy = (id) => id !== null && steps.some((step, i) => stepIds(step).includes(id) && ![void 0, findBlock(originals[i + 1] ?? local, id)?.node.firstChild.textContent].includes(findBlock(originals[i], id)?.node.firstChild.textContent));
  const compare = (id, ours, theirs2, from) => {
    for (const b of theirs2) for (const a of ours) {
      const at = Math.max(a.at, b.at), size = Math.min(a.at + a.text.length, b.at + b.text.length) - at;
      const [first, second] = [a, b].map((piece) => ({ ...piece, at, text: piece.text.substr(at - piece.at, size), pos: piece.pos + at - piece.at, offset: piece.offset + at - piece.at }));
      if (size <= 0 || !first.text.trim()) continue;
      const { pos: start, deleted } = places.mapResult(first.pos, 1), end = places.mapResult(first.pos + size, -1);
      const left = last({ ...first, pos: deleted || end.deleted || end.pos - start !== size ? null : start });
      for (const part of [...joined(through([second], from, tr.steps.length, true), second, tr.doc), ...repaired.has(b.id) ? [{ ...second, pos: null }] : []]) {
        const right = last(part);
        if (left === null || right === null || Math.abs(left + part.at - at - right) < part.text.length) continue;
        const size2 = part.text.length, own = left + part.at - at, [copy, other] = a.id !== id && b.id === id && !isCopy(a.id) ? [right, own] : [own, right], block = blockAt(trial.doc, copy);
        const $copy = trial.doc.resolve(copy), text = plain($copy.parent), start2 = $copy.parentOffset;
        if (meets(stay, [copy, copy + size2]) || meets(go, [other, other + size2]) || !isEdge($copy.parent, text, start2) || !isEdge($copy.parent, text, start2 + size2)) continue;
        stay.push([other, other + size2]);
        go.push([copy, copy + size2]);
        cuts.set(block, joinRange(cuts.get(block) ?? [], start2, start2 + size2));
        parts.set(block, [...parts.get(block) ?? [], [start2, start2 + size2]]);
      }
    }
  };
  eachBlock(old, (node, pos) => {
    const id = idOf(node), body = node.firstChild;
    if (!body.isTextblock || !body.content.size || !lost(mine, id, body) && !lost(theirs, id, body)) return;
    const start = [{ at: 0, text: plain(body), pos: pos + 2, id, offset: 0 }];
    const there = joined(placed(through(start, receivedAt, servedAt, false), served), start[0], served);
    if (there.length) compare(id, joined(locally(start, 0), start[0], local), there, servedAt);
  });
  for (const { index, text, from, to, next } of strayed) {
    const start = { at: 0, text, pos: from, id: null, offset: 0 };
    compare(blockAt(originals[index + 1] ?? local, from), locally([start], index + 1), placed([{ ...start, pos: to }], tr.docs[next] ?? tr.doc), next);
  }
  return [...cuts].map(([id, ranges]) => () => {
    const { node, pos } = findBlock(trial.doc, id), body = node.firstChild;
    let { content } = body;
    const around = trial.doc.textBetween(0, pos + 1, "\n", "\uFFFC") + "\n" + trial.doc.textBetween(pos + 1 + body.nodeSize, trial.doc.content.size, "\n", "\uFFFC");
    for (const [from, to] of ranges.sort((a, b) => b[0] - a[0])) {
      const rest = content.cut(0, from).append(content.cut(to)), others = `${around}
${plain(body.copy(rest))}`;
      if (parts.get(id).every(([start, end]) => start < from || end > to || others.includes(plain(body).slice(start, end)))) content = rest;
    }
    const isEmpty = !content.size && node.childCount === 1 && trial.doc.resolve(pos).parent.childCount > 1;
    return { id, was: node, now: isEmpty ? null : node.copy(node.content.replaceChild(0, body.copy(content))) };
  });
}
function keepSelection(tr, { selection, storedMarks }, places) {
  if (selection instanceof TextSelection) {
    const anchor = places.map(selection.anchor, -1), head = places.map(selection.head, -1);
    if (tr.selection.anchor !== anchor || tr.selection.head !== head) tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head), -1));
  } else tr.setSelection(selection.map(tr.doc, places));
  if (storedMarks) tr.setStoredMarks(storedMarks);
}
function mirror(tr, undoIndex) {
  tr.mapping.setMirror(undoIndex, tr.steps.length - 1);
}
function leavesBetween(doc, from, to, except) {
  const pieces = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isLeaf) return true;
    const end = Math.min(to, pos + node.nodeSize);
    for (let at = Math.max(from, pos); at < end; ) {
      const hole = except.find((range) => range[0] <= at && range[1] > at);
      const next = hole ? hole[1] : Math.min(end, ...except.filter((range) => range[0] > at).map((range) => range[0]));
      if (!hole) pieces.push([at, next]);
      at = next;
    }
    return false;
  });
  return pieces;
}
function mapRanges(ranges, map) {
  return ranges.flatMap(([from, to]) => {
    const start = map.map(from, 1), end = map.map(to, -1);
    return end > start ? [[start, end]] : [];
  });
}
function joinRange(ranges, from, to) {
  const apart = ranges.filter(([start, end]) => {
    if (end < from || start > to) return true;
    from = Math.min(from, start);
    to = Math.max(to, end);
    return false;
  });
  return [...apart, [from, to]];
}
function followMovedBlock(step, original, now, foreignIds) {
  const range = touched(step);
  if (!range) return null;
  const $from = original.resolve(range[0]);
  for (let depth = $from.sharedDepth(range[1]); depth > 0; depth--) {
    const node = $from.node(depth);
    if (!isBlock(node)) continue;
    const target = foreignIds.has(idOf(node)) ? findBlock(now, idOf(node)) : null;
    return target?.node.eq(node) ? step.map(StepMap.offset(target.pos - $from.before(depth))) : null;
  }
  return null;
}
function putBack(tr, pos, was, now) {
  if (was.eq(now)) return;
  if (!was.sameMarkup(now)) {
    tr.replaceWith(pos, pos + was.nodeSize, now);
    return;
  }
  if (was.isTextblock) {
    const { start, end: end2, newEnd } = change(was, now);
    tr.replace(pos + 1 + start, pos + 1 + end2, now.slice(start, newEnd));
    return;
  }
  let first = 0, last = was.childCount, end = now.childCount;
  while (first < last && first < end && was.child(first).eq(now.child(first))) first++;
  while (last > first && end > first && was.child(last - 1).eq(now.child(end - 1))) {
    last--;
    end--;
  }
  const starts = [pos + 1];
  was.forEach((child, offset) => starts.push(pos + 1 + offset + child.nodeSize));
  if (last === end) while (last > first) putBack(tr, starts[--last], was.child(last), now.child(last));
  else tr.replaceWith(starts[first], starts[last], now.children.slice(first, end));
}
var childrenOf = (block) => block.childCount > 1 ? block.child(1).children : [];
var withChildren = (block, children) => block.copy(Fragment.from(children.length ? [block.firstChild, block.type.schema.nodes.blockGroup.create(null, children)] : [block.firstChild]));
function diff(was, now) {
  const start = was.content.findDiffStart(now.content), end = was.content.findDiffEnd(now.content);
  if (start === null || !end) return { start: 0, end: 0, newEnd: 0 };
  const overlap = Math.max(0, start - Math.min(end.a, end.b));
  return { start, end: end.a + overlap, newEnd: end.b + overlap };
}
function change(was, now) {
  const { start, end, newEnd } = diff(was, now), isInsert2 = end === start;
  if (isInsert2 || newEnd === start) {
    const [short, long] = isInsert2 ? [was, now] : [now, was], size = (isInsert2 ? newEnd : end) - start, text = plain(long), rest = plain(short);
    for (let at = start; at >= 0; at--) {
      if (isEdge(short, rest, at) && isEdge(long, text, at) && isEdge(long, text, at + size)) {
        if (short.content.cut(0, at).append(long.content.cut(at, at + size)).append(short.content.cut(at)).eq(long.content)) return { start: at, end: isInsert2 ? at : at + size, newEnd: isInsert2 ? at + size : at };
        break;
      }
      if (text.charAt(at - 1) !== text.charAt(at + size - 1)) break;
    }
  }
  return wordDiff(was, now);
}
var words = /* @__PURE__ */ new Intl.Segmenter("en", { granularity: "word" });
var plain = (node) => node.textBetween(0, node.content.size, "", "\uFFFC");
var edges = (node) => /* @__PURE__ */ new Set([node.content.size, ...Array.from(words.segment(plain(node)), ({ index }) => index)]);
function wordDiff(was, now) {
  let { start, end, newEnd } = diff(was, now);
  const old = edges(was), fresh = edges(now);
  while (!old.has(start) || !fresh.has(start)) start--;
  while (!old.has(end) || !fresh.has(newEnd)) {
    end++;
    newEnd++;
  }
  return { start, end, newEnd };
}
function mergeBody(mine, was, now, find = wordDiff) {
  if (mine.eq(was)) return now;
  if (now.eq(was) || ![mine, was, now].every((node) => node.isTextblock)) return mine;
  const theirs = find(was, now), own = find(was, mine);
  if (theirs.start === own.start && theirs.end === own.end && now.content.cut(theirs.start, theirs.newEnd).eq(mine.content.cut(own.start, own.newEnd))) return was.sameMarkup(mine) ? now : mine;
  const shift = own.end <= theirs.start ? own.newEnd - own.end : theirs.end <= own.start ? 0 : null;
  if (shift === null) return mine;
  const content = mine.content.cut(0, theirs.start + shift).append(now.content.cut(theirs.start, theirs.newEnd)).append(mine.content.cut(theirs.end + shift));
  const kind = was.sameMarkup(mine) ? now : mine;
  return kind.type.validContent(content) ? kind.copy(content) : mine;
}
function mergeMoved(mine, was, now, skip, around, movedOut, applied, rewritten) {
  const own = blocksIn(mine), old = blocksIn(was), theirs = blocksIn(now), placed = /* @__PURE__ */ new Set();
  const stays = (block) => {
    const id = idOf(block), before = old.get(id);
    return !placed.has(id) && (own.has(id) ? !(skip.has(id) && before?.eq(block)) : !before && !skip.has(id));
  };
  const bodyOf = (id) => rewritten.has(id) ? own.get(id).firstChild : mergeBody(own.get(id).firstChild, old.get(id).firstChild, theirs.get(id).firstChild);
  const kept = (id) => own.has(id) && old.has(id) && theirs.has(id) && !old.get(id).firstChild.eq(theirs.get(id).firstChild) && bodyOf(id).eq(own.get(id).firstChild);
  const merge = (block) => {
    const id = idOf(block), before = old.get(id), other = theirs.get(id), children = [];
    placed.add(id);
    const add = (child, at = children.length) => {
      if (stays(child)) children.splice(at, 0, merge(own.get(idOf(child)) ?? child));
    };
    const ids = (parent) => childrenOf(parent).map(idOf).join("\n");
    if (before && other && ids(before) === ids(block)) {
      childrenOf(other).forEach((child) => add(child));
      childrenOf(block).forEach((child, i) => {
        if (!theirs.has(idOf(child))) add(child, i);
      });
    } else {
      childrenOf(block).forEach((child) => add(child));
      if (other) childrenOf(other).forEach((child, i, all2) => {
        const previous = i ? idOf(all2[i - 1]) : id, at = children.findIndex((node) => idOf(node) === previous);
        const { textContent } = child, isCopy = Boolean(textContent) && was.textContent.includes(textContent) && movedOut.some((body) => body.textContent.includes(textContent));
        if (!own.has(idOf(child)) && !old.has(idOf(child)) && !kept(previous) && !isCopy) add(child, i && at < 0 ? children.length : at + 1);
      });
    }
    return withChildren(before && other ? block.copy(Fragment.from(bodyOf(id))) : block, children);
  };
  const merged = merge(mine), all = blocksIn(merged);
  const complete = [...own].every(([id, block]) => {
    if (!all.has(id) && stays(block)) return false;
    const before = block.firstChild, after = all.get(id)?.firstChild;
    if (after?.eq(before) || !before.isTextblock) return true;
    const { start, end } = after ? diff(before, after) : { start: 0, end: before.content.size }, gone = before.textBetween(start, end, "\n");
    return !gone || !now.textContent.includes(gone) || merged.textContent.includes(gone) || around().includes(gone);
  });
  if (!complete) return mine;
  for (const [id, block] of all) if (own.has(id) && !own.get(id).firstChild.eq(block.firstChild)) applied.delete(id);
  for (const [id, block] of theirs) if (all.has(id) && (!own.has(id) || old.has(id) && !kept(id))) applied.set(id, [...applied.get(id) ?? [], block.firstChild]);
  return merged;
}
function repairMovedBlock(tr, { id, was, now }) {
  const target = findBlock(tr.doc, id);
  if (!target?.node.eq(was)) return false;
  if (now) putBack(tr, target.pos, was, now);
  else tr.delete(target.pos, target.pos + was.nodeSize);
  return true;
}
function parseSteps(schema, steps) {
  try {
    return steps.map((step) => Step.fromJSON(schema, step));
  } catch {
    throw new NoteSyncError("invalid-batch", "An edit has a format that this editor cannot read. Update the editor, then load the note again.");
  }
}
var copyOf = ({ id, reason, text, content, blockId }) => ({ id, reason, text, content: structuredClone(content), blockId });
function receiveNoteBatches(state, batches) {
  const { transaction, conflicts } = receiveBatches(state, batches);
  return { transaction, conflicts: conflicts.map(copyOf) };
}
function receiveBatches(state, batches) {
  let own = syncState(state);
  const received = [], { schema } = state;
  let { version } = own;
  for (const batch of batches) {
    if (batch.version < version) continue;
    if (batch.version > version) throw new NoteSyncError("version-gap", `The server answered from version ${batch.version}, but this note is at version ${version}. Load the note again. Unsent edits stay in the storage.`);
    if (batch.clientId === own.clientId && own.pending.length && own.pending[0].seq === batch.seq) {
      if (received.length) throw new NoteSyncError("invalid-batch", "The server returned an edit of this client after edits that it did not know. Load the note again.");
      const count = own.pending.findIndex((entry) => entry.seq !== batch.seq), sent = own.pending.slice(0, count < 0 ? void 0 : count), rest = own.pending.slice(sent.length);
      if (sent.length !== batch.steps.length) throw new NoteSyncError("invalid-batch", "The server has another version of an edit of this client. Give each editor its own client id, and load the note again.");
      const base2 = rest.length ? sent.reduce((doc, { step }) => step.apply(doc).doc, own.base) : state.doc;
      own = { ...own, base: base2, pending: rest, seq: Math.max(own.seq, batch.seq), bytes: rest.reduce((sum, entry) => sum + entry.bytes, 0) };
    } else {
      received.push(...parseSteps(schema, batch.steps));
      if (batch.clientId === own.clientId) own = { ...own, seq: Math.max(own.seq, batch.seq) };
    }
    version++;
  }
  if (!received.length) {
    const transaction = state.tr.setMeta("addToHistory", false).setMeta(syncKey, { state: { ...own, version }, repairs: [] });
    return { transaction, conflicts: [] };
  }
  const parts = own.pending.reduce((sum, entry) => sum + entry.count, 0);
  const heavy = parts * (state.doc.firstChild?.childCount ?? 0) > REBASE_COPIES ? own.pending.filter((entry) => entry.run && entry.count > 1) : [];
  const { tr, base, pending, repairs, conflicts, moves, shared } = rebase(state, own, version, received, new Set(heavy));
  const next = { ...own, version, base, pending, bytes: pending.reduce((sum, entry) => sum + entry.bytes, 0) };
  return { transaction: tr.setMeta("addToHistory", false).setMeta(syncKey, { state: next, repairs, moves, shared }), conflicts };
}
function nextNoteBatch(state, limit = MAX_BATCH_STEPS, maxBytes = Infinity) {
  const { clientId, version, seq, pending, base } = syncState(state);
  if (!pending.length) return null;
  if (pending[0].seq === null) {
    let bytes = 0, end = pending.findIndex((entry, i) => {
      bytes += entry.bytes;
      return i > 0 && (i >= MAX_BATCH_STEPS || i >= limit || bytes > maxBytes);
    });
    let border = end;
    while (border > 0 && pending[border].tied) border--;
    if (border > 0) end = border;
    const steps = pending.slice(0, end < 0 ? 0 : end).map((entry) => entry.step);
    while (end > 1 && makesCopies(base, steps.slice(0, end).reduce((doc, step) => step.apply(doc).doc, base), steps)) end--;
    for (const entry of end < 0 ? pending : pending.slice(0, end)) entry.seq = seq + 1;
  }
  const sent = pending.filter((entry) => entry.seq === pending[0].seq);
  return { clientId, seq: pending[0].seq, version, steps: sent.map((entry) => entry.step.toJSON()) };
}
function unsentNoteSteps(state) {
  return syncState(state).pending.map((entry) => ({ step: entry.step, inverted: entry.run ? removeRun(entry) : entry.parts.inverted, addToHistory: entry.addToHistory }));
}
function createNoteAuthority(options) {
  const start = options.version ?? 0, log = [], clients = /* @__PURE__ */ new Map();
  let { doc } = options;
  const version = () => start + log.length;
  const invalid = (message) => new NoteSyncError("invalid-batch", message);
  return {
    get doc() {
      return doc;
    },
    get version() {
      return version();
    },
    async pull(since, signal) {
      signal?.throwIfAborted();
      return { version: version(), batches: log.slice(Math.max(0, since - start)).map(({ json, ...batch }) => ({ ...batch, steps: JSON.parse(json) })) };
    },
    async push(batch, signal) {
      signal?.throwIfAborted();
      if (!batch || typeof batch !== "object" || typeof batch.clientId !== "string" || !batch.clientId || !isCount(batch.seq) || !isCount(batch.version) || !Array.isArray(batch.steps) || !batch.steps.length || batch.steps.length > MAX_BATCH_STEPS) {
        throw invalid(`A batch needs a client id, a sequence number, a version and 1 to ${MAX_BATCH_STEPS} steps.`);
      }
      const { clientId, seq } = batch;
      let json;
      try {
        json = JSON.stringify(batch.steps);
      } catch {
        throw invalid("A step is not a JSON value.");
      }
      if (seq <= (clients.get(clientId) ?? -1)) {
        const stored = log.findLast((entry) => entry.clientId === clientId && entry.seq === seq);
        if (!stored || stored.json !== json) throw invalid("Two editors use one client id. Give each editor its own id.");
        return { status: "accepted", version: version() };
      }
      if (batch.version !== version()) return { status: "behind", version: version() };
      const steps = parseSteps(doc.type.schema, JSON.parse(json));
      let next = doc, changed = [];
      for (const step of steps) {
        try {
          next = step.apply(next).doc;
        } catch {
          next = null;
        }
        if (!next) throw invalid("A step does not fit the document. Pull, rebase and send the batch again.");
        const map = step.getMap(), range = touched(step);
        changed = changed.map(([from, to]) => [map.map(from, -1), map.map(to, 1)]);
        if (range) changed.push([map.map(range[0], -1), map.map(range[1], 1)]);
      }
      if (makesCopies(doc, next, steps)) throw invalid("The batch puts one block id into the note twice. Give the new block its own id.");
      try {
        const group = next.childCount === 1 ? next.firstChild : next, inside = group === next ? 0 : 1;
        if (!group.type.validContent(group.content)) throw new RangeError();
        group.forEach((node, offset) => {
          const from = offset + inside;
          if (changed.some((range) => range[0] <= from + node.nodeSize && range[1] >= from)) node.check();
        });
      } catch {
        throw invalid("The batch makes a document that the schema does not allow.");
      }
      doc = next;
      log.push({ clientId, seq, version: batch.version, json });
      clients.set(clientId, seq);
      return { status: "accepted", version: version() };
    }
  };
}
var ledgerOf = (state) => state.plugins.find((plugin) => plugin.spec.noteOperationLedger)?.getState(state) ?? null;
var damaged = () => new NoteSyncError("storage-failed", "The saved copy of this note is damaged. Load the note from the server. Nothing was deleted.");
function parseHead(text) {
  let head;
  try {
    head = JSON.parse(text);
  } catch {
    throw damaged();
  }
  if (head?.v !== 1 || ![head.clientId, head.session].every(isName) || ![head.version, head.base, head.pending, head.unsent, head.lastSeq, head.seq ?? 0].every(isCount) || !Array.isArray(head.trash) || !Array.isArray(head.conflicts) || !head.conflicts.every((entry) => isName(entry?.id) && typeof entry.text === "string" && Array.isArray(entry.content) && Array.isArray(entry.near)) || head.applied !== void 0 && !(Array.isArray(head.applied) && head.applied.every(isName))) throw damaged();
  return head;
}
async function loadNoteSync(storage, key, schema) {
  const read = async (name) => {
    try {
      return await storage.get(`${key}/${name}`);
    } catch (cause) {
      throw new NoteSyncError("storage-failed", "The saved copy of this note could not be read. Try again.", { cause });
    }
  };
  const text = await read("head");
  if (text === null) return null;
  const head = parseHead(text), [base, record] = [await read(`base/${head.base}`), await read(`pending/${head.pending}`)];
  try {
    const { since, pending } = JSON.parse(record);
    let doc = schema.nodeFromJSON(JSON.parse(base));
    for (const step of since.flat()) doc = Step.fromJSON(schema, step).apply(doc).doc;
    let end = doc;
    if (pending.length !== head.unsent || !pending.every(([seq]) => isCount(seq ?? 0))) throw damaged();
    const steps = pending.map(([seq, json]) => {
      const step = Step.fromJSON(schema, json);
      end = step.apply(end).doc;
      loadedSteps.set(step, { seq, session: head.session, lastSeq: head.lastSeq });
      return step;
    });
    end.check();
    return { clientId: steps.length ? head.clientId : randomId(), version: head.version, doc, pending: steps, appliedOperations: head.applied ?? [] };
  } catch {
    throw damaged();
  }
}
function insertLost(tr, conflict) {
  const ends = /* @__PURE__ */ new Map(), used = /* @__PURE__ */ new Set();
  eachBlock(tr.doc, (node, pos) => ends.set(idOf(node), pos + node.nodeSize));
  const fresh = (node) => {
    const content = [];
    node.forEach((child) => content.push(child.isText ? child : fresh(child)));
    const { id } = node.attrs, copy = isBlock(node) && (!id || ends.has(String(id)) || used.has(String(id)));
    if (id) used.add(String(id));
    const attrs = copy ? { ...node.attrs, id: randomId() } : node.attrs;
    return node.type.create(attrs, content, node.marks);
  };
  try {
    const blocks = conflict.content.map((json) => fresh(tr.doc.type.schema.nodeFromJSON(json)));
    if (!blocks.length) return false;
    for (const block of blocks) block.check();
    const near = conflict.near.find((id) => ends.has(id));
    tr.insert(near === void 0 ? 1 : ends.get(near), blocks);
    return true;
  } catch {
    return false;
  }
}
function createNoteSync(options) {
  const { transport, storage, key = "open-note-editor" } = options, limits = { ...DEFAULT_LIMITS };
  const { noteSyncListeners: listeners, noteSyncMounted: mounted } = syncKey.get(options.view.state)?.spec ?? {};
  const live = () => options.view.isDestroyed && mounted.view || options.view;
  const current = () => syncState(live().state);
  for (const name of Object.keys(limits)) {
    const value = options.limits?.[name];
    if (Number.isFinite(value) && value >= 1) limits[name] = value;
  }
  const { session } = current();
  let online = true, closed = false, ended = null;
  let conflicts = [];
  let stop = null, failure = null, storageError = null;
  let news = 1, pulled = 0, serverVersion = 0, attempts = 0, hurry = false, cut = false;
  let request = null, saveTimer, composeTimer;
  let waiting = [];
  let wake = () => {
  }, woken = new Promise((resolve) => {
    wake = resolve;
  });
  const poke = () => {
    wake();
    woken = new Promise((resolve) => {
      wake = resolve;
    });
  };
  const tell = (callback, value) => {
    try {
      callback?.(value);
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  };
  const checkNote = () => {
    if (current().session !== session) throw stop = new NoteSyncError("version-gap", "The editor holds another note now. Close this sync, and mount one editor for each note.");
  };
  const full = ({ pending, bytes }) => pending.length >= limits.pendingSteps || bytes >= limits.pendingBytes;
  const crowded = () => conflicts.length >= limits.conflicts;
  const status = () => {
    const own = current(), { version, pending } = own;
    const durable = (!pending.length || Boolean(saved?.complete && saved.pending === pending)) && (!conflicts.length || saved?.conflicts === conflicts);
    const limit = full(own) ? new NoteSyncError("outbox-full", `${pending.length} edits wait for the server. Go online, or copy the note. New edits are not saved on this device.`) : crowded() ? new NoteSyncError("outbox-full", `${conflicts.length} conflicts wait for a decision. Restore or discard some of them.`) : null;
    return {
      phase: closed ? "closed" : stop || limit ? "blocked" : !online || failure ? "offline" : pending.length || pulled !== news ? "syncing" : "synced",
      version,
      pendingSteps: pending.length,
      durable,
      error: stop ?? limit ?? storageError ?? failure
    };
  };
  let last = null;
  const report = () => {
    const next = status();
    if (last && last.phase === next.phase && last.version === next.version && last.pendingSteps === next.pendingSteps && last.durable === next.durable && last.error?.code === next.error?.code && last.error?.message === next.error?.message) return;
    last = next;
    tell(options.onStatus, next);
  };
  let stored = null, saved = null;
  let opened = false, adopted = false, trash = [], baseVersion = null, baseTime = 0;
  let since = [];
  async function open() {
    const text = await storage.get(`${key}/head`), head = text === null ? null : parseHead(text);
    if (head?.unsent && head.session !== session) {
      throw new NoteSyncError("storage-failed", "The storage has unsent edits of an earlier session. Open the note with loadNoteSync and apply its pending steps first.");
    }
    if (head && !adopted) conflicts = [...head.conflicts, ...conflicts];
    adopted = opened = true;
    stored = head;
    saved = null;
    trash = head?.trash.filter((name) => typeof name === "string" && name.startsWith(`${key}/`) && /^(base|pending)\/\d+$/.test(name.slice(key.length + 1))) ?? [];
    baseVersion = null;
  }
  async function write() {
    if (!storage || stop?.code === "storage-failed") return;
    try {
      checkNote();
      if (!opened) await open();
      const own = current(), seq = own.pending[0]?.seq ?? null, lost = conflicts, ledger = ledgerOf(live().state);
      if (saved?.pending === own.pending && saved.conflicts === lost && saved.ledger === ledger && stored.version === own.version && stored.seq === seq) {
        storageError = null;
        return;
      }
      const number = (stored?.pending ?? 0) + 1, old = trash.slice(-1e3);
      let steps = since.filter((batch) => batch.version >= (baseVersion ?? Infinity) && batch.version < own.version), base = stored?.base ?? 0;
      const large = steps.reduce((sum, batch) => sum + batch.count + batch.steps.length / 5e3, 0) >= BASE_STEPS && Date.now() - baseTime >= BASE_INTERVAL_MS;
      const whole = baseVersion === null || steps.length !== own.version - baseVersion || large || steps.reduce((sum, batch) => sum + batch.steps.length, 0) > limits.pendingBytes;
      if (whole) {
        if (stored) old.push(`${key}/base/${base}`);
        base = number;
        steps = [];
        await storage.set(`${key}/base/${base}`, JSON.stringify(own.base.toJSON()));
      }
      let count = 0;
      for (let bytes = 0; count < own.pending.length; count++) {
        bytes += own.pending[count].bytes;
        if (own.pending[count].seq === null && (count >= limits.pendingSteps || bytes > limits.pendingBytes)) break;
      }
      const pending = own.pending.slice(0, count).map((entry) => `[${entry.seq},${stepJson(entry)}]`);
      await storage.set(`${key}/pending/${number}`, `{"since":[${steps.map((batch) => batch.steps).join()}],"pending":[${pending.join()}]}`);
      if (stored) old.push(`${key}/pending/${stored.pending}`);
      const head = { v: 1, clientId: own.clientId, session: own.session, version: own.version, base, pending: number, unsent: count, seq, lastSeq: own.seq, conflicts: [...lost], trash: old, ...ledger?.ids().length ? { applied: ledger.ids() } : {} };
      opened = false;
      await storage.set(`${key}/head`, JSON.stringify(head));
      opened = true;
      stored = head;
      saved = { pending: own.pending, conflicts: lost, ledger, complete: count === own.pending.length };
      if (whole) {
        baseVersion = own.version;
        baseTime = Date.now();
        since = since.filter((batch) => batch.version >= own.version);
      }
      storageError = null;
      trash = old;
      try {
        for (const name of old) if (name !== `${key}/base/${base}` && name !== `${key}/pending/${number}`) await storage.delete(name);
        trash = [];
      } catch {
      }
    } catch (cause) {
      if (cause instanceof NoteSyncError) stop = cause;
      else storageError = new NoteSyncError("storage-failed", "This device could not save the note. Free some space. The next edit tries again.", { cause });
    } finally {
      report();
    }
  }
  let saves = Promise.resolve();
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = void 0;
    return saves = saves.then(write);
  };
  const saveSoon = () => {
    if (storage && !closed) saveTimer ??= setTimeout(save, SAVE_DELAY_MS);
  };
  const mayPush = (batch) => !storage || opened && (!stored?.unsent || stored.seq === batch.seq && stored.version === batch.version);
  async function call(run2) {
    const controller = request = new AbortController();
    if (closed || !online) controller.abort();
    controller.signal.throwIfAborted();
    try {
      return await Promise.race([run2(controller.signal), new Promise((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason));
      })]);
    } finally {
      request = null;
    }
  }
  const composed = async () => {
    while (live().composing && online && !closed) await woken;
    return online && !closed;
  };
  function receive(batches) {
    checkNote();
    const { version } = current(), { transaction, conflicts: found } = receiveBatches(live().state, batches);
    let next = version;
    const added = batches.filter((batch) => batch.version === next && ++next);
    if (!added.length) return;
    let thrown;
    try {
      live().dispatch(transaction);
    } catch (cause) {
      thrown = { cause };
    }
    if (current().version !== next) throw new NoteSyncError("invalid-batch", "The editor did not accept the received edits. Check the plugins that filter transactions.", thrown);
    if (thrown) tell(() => {
      throw thrown.cause;
    }, null);
    if (since.length > 10 * BASE_STEPS) since = [];
    if (storage) for (const batch of added) since.push({ version: batch.version, steps: JSON.stringify(batch.steps), count: batch.steps.length });
    if (found.length) conflicts = [...conflicts, ...found];
    for (const conflict of found) tell(options.onConflict, copyOf(conflict));
    saveSoon();
    report();
  }
  async function pull() {
    if (storage && !adopted) await save();
    if (storage && !adopted) throw stop ?? storageError;
    const seen = news, { version } = current();
    const answer = await call((signal) => transport.pull(version, signal));
    if (!isCount(answer?.version) || !Array.isArray(answer.batches) || !answer.batches.every((batch) => isCount(batch?.version) && Array.isArray(batch.steps))) {
      throw new NoteSyncError("transport-failed", "The server sent an answer that is not a list of batches. Check the transport.");
    }
    if (answer.version < Math.max(serverVersion, version)) throw new NoteSyncError("transport-failed", `The server answered with version ${answer.version}, which is older than this note. It will be asked again.`);
    serverVersion = answer.version;
    const batches = answer.batches.filter((batch) => batch.version >= version);
    if (!batches.length && answer.version > version) throw new NoteSyncError("version-gap", `The server no longer has the edits after version ${version}. Load the note again. Unsent edits stay in the storage.`);
    for (let i = 0; i < batches.length && !crowded(); ) {
      const start = i;
      for (let steps = 0; i < batches.length && (i === start || steps + batches[i].steps.length <= RECEIVE_STEPS); i++) steps += batches[i].steps.length;
      if (!await composed()) return;
      receive(batches.slice(start, i));
      if (i < batches.length) await new Promise((resolve) => setTimeout(resolve));
    }
    if (current().version >= answer.version) pulled = seen;
  }
  async function push() {
    const batch = nextNoteBatch(live().state, Math.min(limits.batchSteps, limits.pendingSteps), limits.pendingBytes);
    if (storage) await save();
    if (!mayPush(batch)) throw stop ?? storageError;
    const answer = await call((signal) => transport.push(batch, signal));
    if (answer?.status !== "accepted" && answer?.status !== "behind" || !isCount(answer.version)) throw new NoteSyncError("transport-failed", "The server sent an answer that is not a push result. Check the transport.");
    serverVersion = Math.max(serverVersion, answer.version);
    if (answer.status === "accepted") {
      if (await composed()) receive([batch]);
    } else if (answer.version <= batch.version) throw new NoteSyncError("transport-failed", `The server is at version ${answer.version} and refused an edit for version ${batch.version}. It will be asked again.`);
    if (serverVersion > current().version) news++;
  }
  const settle = () => {
    for (const resolve of waiting.splice(0)) resolve();
  };
  async function run() {
    await null;
    if (storage) await save();
    while (!closed) {
      if (!online || stop || crowded() || pulled === news && !current().pending.length) {
        report();
        settle();
        await woken;
        continue;
      }
      report();
      hurry = cut = false;
      try {
        checkNote();
        if (pulled !== news) await pull();
        else await push();
        failure = null;
        attempts = 0;
      } catch (cause) {
        news++;
        if (closed || !online || cut) continue;
        const { code } = cause ?? {};
        if (code === "invalid-batch" || code === "version-gap") {
          stop = cause instanceof NoteSyncError ? cause : new NoteSyncError(code, "The server refused the edits of this note. Load the note again. Unsent edits stay in the storage.", { cause });
        } else if (code !== "storage-failed") {
          failure = cause instanceof NoteSyncError ? cause : new NoteSyncError("transport-failed", "The server could not be reached. It will be asked again.", { cause });
        }
        report();
        settle();
        if (stop) continue;
        let due = false;
        const delay = Math.min(3e4, 1e3 * 2 ** attempts++) * (0.5 + Math.random() / 2), timer = setTimeout(() => {
          due = true;
          poke();
        }, delay);
        while (!due && !hurry && online && !closed) await woken;
        clearTimeout(timer);
      }
    }
    settle();
  }
  const onEdit = (composed2) => {
    if (composed2) {
      if (!closed) {
        clearTimeout(composeTimer);
        composeTimer = setTimeout(poke, 30);
      }
      ;
      return;
    }
    if (current().pending !== saved?.pending) saveSoon();
    report();
    poke();
  };
  const restart = (again = true) => {
    news++;
    hurry = true;
    if (again) stop = null;
    poke();
  };
  listeners.add(onEdit);
  const loop = run();
  return {
    status,
    conflicts: () => conflicts.map(copyOf),
    resolve(id, action) {
      const conflict = conflicts.find((entry) => entry.id === id);
      if (!conflict || closed) return false;
      if (action === "restore") {
        const before = live().state, transaction = closeHistory(before.tr);
        if (live().composing || !insertLost(transaction, conflict)) return false;
        const index = conflicts.indexOf(conflict);
        conflicts = conflicts.filter((entry) => entry !== conflict);
        try {
          live().dispatch(transaction);
        } finally {
          if (live().state.doc === before.doc) conflicts = [...conflicts.slice(0, index), conflict, ...conflicts.slice(index)];
        }
        if (live().state.doc === before.doc) return false;
      }
      conflicts = conflicts.filter((entry) => entry !== conflict);
      saveSoon();
      report();
      poke();
      return true;
    },
    setOnline(next) {
      if (closed || online === next) return;
      online = next;
      if (next) restart();
      else {
        cut = true;
        request?.abort();
        poke();
      }
      report();
    },
    async flush() {
      if (closed) return status();
      const done = new Promise((resolve) => {
        waiting.push(resolve);
      });
      restart();
      await save();
      await done;
      await saves;
      return status();
    },
    notify() {
      if (!closed) restart(false);
    },
    close() {
      return ended ??= (async () => {
        closed = true;
        clearTimeout(composeTimer);
        request?.abort();
        poke();
        await loop;
        await save();
        listeners.delete(onEdit);
        report();
      })();
    }
  };
}
export {
  NoteSyncError,
  createNoteAuthority,
  createNoteSync,
  loadNoteSync,
  nextNoteBatch,
  noteSyncPlugin,
  receiveNoteBatches,
  unsentNoteSteps
};
