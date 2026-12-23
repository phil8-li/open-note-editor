// src/sync.ts
import { closeHistory } from "@tiptap/pm/history";
import { Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Mapping, ReplaceStep, Step, StepMap } from "@tiptap/pm/transform";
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
var PART_BYTES = 16;
var syncKey = new PluginKey("openNoteEditorSync");
var loadedSteps = /* @__PURE__ */ new WeakMap();
var randomId = () => Array.from(crypto.getRandomValues(new Uint32Array(3)), (part) => part.toString(36)).join("");
var isBlock = (node) => node.type.name === "blockContainer";
var isCount = (value) => Number.isSafeInteger(value) && value >= 0;
var stepJson = (entry) => entry.json ??= JSON.stringify(entry.step.toJSON());
function syncState(state) {
  const own = syncKey.getState(state);
  if (!own) throw new Error("This editor state has no noteSyncPlugin. Add it when you create the state.");
  return own;
}
function touched(step) {
  const { from, to, pos } = step;
  if (typeof from === "number" && typeof to === "number") return [from, to];
  return typeof pos === "number" ? [pos, pos + 1] : null;
}
function entryOf(step, inverted, seq = null) {
  const inserts = step instanceof ReplaceStep && step.from === step.to && step.slice.size > 0;
  const json = JSON.stringify(step.toJSON());
  return { step, run: inserts ? { from: step.from, size: step.slice.size } : null, parts: { step, inverted, previous: null }, count: 1, bytes: json.length, seq, json };
}
function appendLocal(own, tr) {
  const pending = own.pending.slice();
  let { bytes, session, seq } = own;
  tr.steps.forEach((step, i) => {
    const before = tr.docs[i], after = tr.docs[i + 1] ?? tr.doc, inverted = step.invert(before);
    const loaded = loadedSteps.get(step), last = pending.at(-1), range = touched(step);
    if (loaded) {
      session = loaded.session;
      seq = Math.max(seq, loaded.lastSeq);
    }
    if (!loaded && range && last?.run && last.seq === null && range[0] >= last.run.from && range[1] <= last.run.from + last.run.size) {
      const { from } = last.run, grown = after.content.size - before.content.size, size = last.run.size + grown, cost = PART_BYTES + Math.max(0, grown);
      pending[pending.length - 1] = {
        step: new ReplaceStep(from, from, after.slice(from, from + size)),
        run: { from, size },
        parts: { step, inverted, previous: last.parts },
        count: last.count + 1,
        bytes: last.bytes + cost,
        seq: null
      };
      bytes += cost;
    } else {
      const entry = entryOf(step, inverted, loaded?.seq);
      pending.push(entry);
      bytes += entry.bytes;
    }
  });
  return { ...own, pending, bytes, session, seq };
}
function noteSyncPlugin(options) {
  const listeners = /* @__PURE__ */ new Set();
  let queued = false;
  const signal = () => {
    if (queued || !listeners.size) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      for (const listener of listeners) listener();
    });
  };
  return new Plugin({
    key: syncKey,
    // History must keep one item for each step, or it cannot follow a rebase.
    historyPreserveItems: true,
    noteSyncListeners: listeners,
    state: {
      // The clock starts the sequence above every number that an earlier page load with this id used.
      init: (_config, state) => ({ clientId: options.clientId, session: randomId(), version: options.version, seq: Date.now(), base: state.doc, pending: [], bytes: 0 }),
      apply(tr, own) {
        const received = tr.getMeta(syncKey);
        if (!received && !tr.docChanged) return own;
        signal();
        return received ? received.state : appendLocal(own, tr);
      }
    },
    appendTransaction(transactions, _before, state) {
      const repairs = transactions.flatMap((tr) => tr.getMeta(syncKey)?.repairs ?? []);
      return repairs.length ? repairMovedBlocks(state, repairs) : null;
    },
    props: {
      handleDOMEvents: {
        compositionend() {
          if (listeners.size) setTimeout(signal, 30);
          return false;
        }
      }
    }
  });
}
function createdIds(content, openStart, ids = []) {
  content.forEach((node, _offset, i) => {
    const continues = i === 0 && openStart > 0;
    if (!continues && isBlock(node)) ids.push(String(node.attrs.id));
    createdIds(node.content, continues ? openStart - 1 : 0, ids);
  });
  return ids;
}
var sliceIds = (step) => {
  const { slice } = step;
  return slice ? createdIds(slice.content, slice.openStart) : [];
};
function findBlock(doc, id) {
  let found = null;
  doc.descendants((node, pos) => {
    if (!found && isBlock(node) && node.attrs.id === id) found = { node, pos };
    return !found && !node.isTextblock;
  });
  return found;
}
function blockPlaces(doc, ids) {
  const places = [];
  doc.descendants((node, pos) => {
    if (isBlock(node) && ids.has(String(node.attrs.id))) places.push(pos);
    return !node.isTextblock;
  });
  return places;
}
function wholeBlocks(doc, from, to) {
  const blocks = /* @__PURE__ */ new Map();
  doc.nodesBetween(from, to, (node, pos) => {
    if (!isBlock(node) || pos < from || pos + node.nodeSize > to) return !node.isTextblock;
    blocks.set(String(node.attrs.id), { node, pos });
    return false;
  });
  return blocks;
}
function blocksBetween(doc, from, to, skip) {
  const blocks = [], { blockContainer, paragraph } = doc.type.schema.nodes;
  doc.nodesBetween(from, to, (node, pos, parent) => {
    const whole = pos >= from && pos + node.nodeSize <= to, body = Boolean(parent && isBlock(parent) && parent.firstChild === node);
    if (isBlock(node) && skip?.has(String(node.attrs.id))) return false;
    if (isBlock(node) && whole) blocks.push(node);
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
  const found = /* @__PURE__ */ new Map(), outlines = /* @__PURE__ */ new Map();
  return {
    list: () => [...found.values()],
    add(reason, doc, pos, blocks) {
      const $pos = doc.resolve(Math.min(pos, doc.content.size));
      let blockId = null;
      for (let depth = $pos.depth; depth > 0 && blockId === null; depth--) if (isBlock($pos.node(depth))) blockId = String($pos.node(depth).attrs.id);
      const text = textOf(blocks), content = blocks.map((block) => block.toJSON());
      const known = blockId === null ? void 0 : found.get(`${reason}/${blockId}`);
      if (known) {
        known.text = [known.text, text].filter(Boolean).join("\n");
        known.content.push(...content);
        return;
      }
      let outline = outlines.get(doc);
      if (!outline) {
        const all = [];
        doc.descendants((node, at) => {
          if (isBlock(node)) all.push({ id: String(node.attrs.id), pos: at });
          return !node.isTextblock;
        });
        outlines.set(doc, outline = all);
      }
      const before = outline.filter((block) => block.pos < pos).slice(-64).map((block) => block.id).reverse();
      const near = blockId === null ? before : [blockId, ...before.filter((id) => id !== blockId)];
      found.set(`${reason}/${blockId ?? `:${found.size}`}`, { id: `${prefix}:${found.size}`, reason, text, content, blockId, near });
    }
  };
}
function rebase(state, own, version, received, joined = /* @__PURE__ */ new Set()) {
  const { pending } = own, { tr } = state, local = state.doc;
  const places = new Mapping(), originals = [];
  let undone = 0;
  const undoIndex = [];
  for (let i = pending.length - 1; i >= 0; i--) {
    const entry = pending[i];
    if (joined.has(entry)) {
      tr.step(new ReplaceStep(entry.run.from, entry.run.from + entry.run.size, Slice.empty));
      for (let extra = 1; extra < entry.count; extra++) tr.step(new ReplaceStep(0, 0, Slice.empty));
    } else for (let part = entry.parts; part; part = part.previous) tr.step(part.inverted);
    undone += entry.count;
    undoIndex[i] = undone - 1;
    places.appendMap(entry.step.getMap().invert());
    originals[i] = tr.doc;
  }
  let foreign = [];
  for (const step of received) {
    let failed;
    try {
      failed = tr.maybeStep(step).failed;
    } catch {
      failed = true;
    }
    if (failed) throw new NoteSyncError("invalid-batch", "A received edit does not fit this document. Load the note again from the server.");
    if (!pending.length) continue;
    const map = step.getMap();
    places.appendMap(map);
    foreign = mapRanges(foreign, map);
    map.forEach((_from, _to, from, to) => {
      if (to > from) foreign = joinRange(foreign, from, to);
    });
  }
  const base = tr.doc;
  if (!pending.length) {
    keepSelection(tr, state, tr.mapping);
    return { tr, base, pending: [], repairs: [], conflicts: [] };
  }
  const foreignIds = new Set(received.flatMap(sliceIds));
  let foreignAt = tr.steps.length;
  let foreignText;
  const textIsElsewhere = (id, node) => {
    foreignText ??= received.map((step) => {
      const { slice } = step;
      return slice ? slice.content.textBetween(0, slice.content.size, "\n") : "";
    }).join("\n");
    return [node, originals.length ? findBlock(originals[0], id)?.node : void 0].some((block) => block?.textContent && foreignText.includes(block.textContent));
  };
  const later = new Mapping(pending.map((entry) => entry.step.getMap()));
  const changedByDropped = (from, to, before) => dropped.some(({ index }) => {
    const rest = later.slice(index + 1, before);
    let inside = false;
    pending[index].step.getMap().forEach((_from, _to, start, end) => {
      inside ||= Math.max(rest.map(start, 1), from) <= Math.min(rest.map(end, -1), to);
    });
    return inside;
  });
  const kept = [], dropped = [];
  const swallowed = [], moved = /* @__PURE__ */ new Map(), notRemoved = /* @__PURE__ */ new Set();
  for (let i = 0; i < pending.length; i++) {
    const entry = pending[i], original = originals[i], now = tr.doc;
    const drop = (reason) => {
      dropped.push({ index: i, reason });
      entry.step.getMap().forEach((from, to) => {
        if (to > from) {
          for (const [id, { node }] of wholeBlocks(original, from, to)) if (reason === "step-failed" || textIsElsewhere(id, node)) notRemoved.add(id);
        }
      });
    };
    const step = entry.step.map(places.slice(pending.length - i)) ?? followMovedBlock(entry.step, original, now, foreignIds);
    if (!step) {
      drop("target-removed");
      continue;
    }
    const copies = foreignIds.size || dropped.length ? sliceIds(entry.step).some((id) => notRemoved.has(id) || (dropped.length || foreignIds.has(id)) && findBlock(now, id) && !findBlock(original, id)) : false;
    if (copies) {
      drop("step-failed");
      continue;
    }
    const taken = [], changed = [], elsewhere = [];
    if (!entry.run) {
      const before = [], after = [];
      entry.step.getMap().forEach((from, to) => {
        if (to > from) before.push([from, to]);
      });
      step.getMap().forEach((from, to) => {
        if (to > from) after.push([from, to]);
      });
      const known = new Map(before.flatMap(([from, to]) => [...wholeBlocks(original, from, to)]));
      const covered = new Set(after.flatMap(([from, to]) => [...wholeBlocks(now, from, to).keys()])), missing = [...known.keys()].filter((id) => !covered.has(id));
      if (missing.length) {
        if (blockPlaces(now, new Set(missing)).some((pos) => !after.some(([from, to]) => pos >= from && pos < to))) {
          drop("step-failed");
          continue;
        }
        for (const id of missing) if (textIsElsewhere(id, known.get(id).node)) elsewhere.push(id);
      }
      if (after.length) {
        for (; foreignAt < tr.steps.length; foreignAt++) foreign = mapRanges(foreign, tr.mapping.maps[foreignAt]);
        const back = places.slice(pending.length - i).invert();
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
            if (was && !was.node.eq(node) && !changedByDropped(was.pos, was.pos + was.node.nodeSize, i)) changed.push({ id, was: was.node, now: node });
            if (!was && foreignIds.has(id)) unseen = joinRange(unseen, pos, pos + node.nodeSize);
          }
        }
        for (const [from, to] of unseen) taken.push({ doc: now, from, to });
      }
    }
    const first = undoIndex[i], shift = entry.run ? StepMap.offset(step.from - entry.run.from) : null;
    let next;
    const single = entry.count === 1 || joined.has(entry);
    let refused;
    try {
      refused = (single ? tr.maybeStep(step) : step.apply(now)).failed;
    } catch {
      refused = true;
    }
    if (refused) {
      drop("step-failed");
      continue;
    }
    swallowed.push(...taken);
    for (const repair of changed) moved.set(repair.id, repair);
    for (const id of elsewhere) notRemoved.add(id);
    if (single) {
      mirror(tr, first);
      next = entryOf(step, step.invert(now), entry.seq);
    } else {
      const parts = [];
      for (let part = entry.parts; part; part = part.previous) parts.push(part);
      let previous = null;
      for (let j = parts.length - 1, index = first; j >= 0; j--, index--) {
        const part = parts[j].step.map(shift), at = tr.doc;
        let failed = !part;
        try {
          failed ||= tr.maybeStep(part).failed;
        } catch {
          failed = true;
        }
        if (failed) return rebase(state, own, version, received, new Set(pending.filter(({ run, count }) => run && count > 1)));
        mirror(tr, index);
        previous = { step: part, inverted: part.invert(at), previous };
      }
      next = { ...entry, step, run: { from: step.from, size: entry.run.size }, parts: previous, json: void 0 };
    }
    places.appendMap(step.getMap(), pending.length - 1 - i);
    kept.push(next);
  }
  const conflicts = conflictList(`${own.clientId}:${version}`);
  const lost = [];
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
    });
    if (!inserts || removes) conflicts.add(reason, local, rest.map(touched(step)?.[0] ?? 0), []);
  }
  lost.sort((a, b) => a.from - b.from);
  let reached = 0;
  for (const { from, to, reason } of lost) {
    if (to <= reached) continue;
    const blocks = blocksBetween(local, Math.max(from, reached), to);
    reached = to;
    const missing = blocks.filter((block) => !(dropped.length && foreignIds.has(String(block.attrs.id)) && findBlock(tr.doc, String(block.attrs.id))?.node.eq(block)));
    conflicts.add(reason, local, from, missing);
  }
  const repairs = [...moved.values()].filter(({ id, was }) => findBlock(tr.doc, id)?.node.eq(was)).sort((a, b) => b.was.nodeSize - a.was.nodeSize), repaired = new Set(repairs.map((repair) => repair.id));
  for (const { doc, from, to } of swallowed) {
    const blocks = blocksBetween(doc, from, to, repaired).filter(hasContent);
    if (blocks.length) conflicts.add("unseen-removed", doc, from, blocks);
  }
  keepSelection(tr, state, places);
  return { tr: tr.setMeta("rebased", undone), base, pending: kept, repairs, conflicts: conflicts.list() };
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
    const target = foreignIds.has(String(node.attrs.id)) ? findBlock(now, String(node.attrs.id)) : null;
    return target?.node.eq(node) ? step.map(StepMap.offset(target.pos - $from.before(depth))) : null;
  }
  return null;
}
function repairMovedBlocks(state, repairs) {
  const { tr } = state;
  for (const { id, was, now } of repairs) {
    const target = findBlock(tr.doc, id);
    if (!target?.node.eq(was)) continue;
    if (!was.sameMarkup(now)) {
      tr.replaceWith(target.pos, target.pos + target.node.nodeSize, now);
      continue;
    }
    const start = was.content.findDiffStart(now.content), end = was.content.findDiffEnd(now.content);
    if (start === null || !end) continue;
    const overlap = Math.max(0, start - Math.min(end.a, end.b)), at = target.pos + 1;
    tr.replace(at + start, at + end.a + overlap, now.slice(start, end.b + overlap));
  }
  return tr.docChanged ? tr.setMeta("addToHistory", false) : null;
}
function parseSteps(schema, steps) {
  try {
    return steps.map((step) => Step.fromJSON(schema, step));
  } catch {
    throw new NoteSyncError("invalid-batch", "An edit has a format that this editor cannot read. Update the editor, then load the note again.");
  }
}
function receiveNoteBatches(state, batches) {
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
  const { tr, base, pending, repairs, conflicts } = rebase(state, own, version, received, new Set(heavy));
  const next = { ...own, version, base, pending, bytes: pending.reduce((sum, entry) => sum + entry.bytes, 0) };
  return { transaction: tr.setMeta("addToHistory", false).setMeta(syncKey, { state: next, repairs }), conflicts };
}
function nextNoteBatch(state, limit = MAX_BATCH_STEPS) {
  const { clientId, version, seq, pending } = syncState(state);
  if (!pending.length) return null;
  if (pending[0].seq === null) for (const entry of pending.slice(0, Math.max(1, Math.min(limit, MAX_BATCH_STEPS)))) entry.seq = seq + 1;
  const sent = pending.filter((entry) => entry.seq === pending[0].seq);
  return { clientId, seq: pending[0].seq, version, steps: sent.map((entry) => entry.step.toJSON()) };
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
    async pull(since) {
      return { version: version(), batches: log.slice(Math.max(0, since - start)) };
    },
    async push(batch) {
      if (!batch || typeof batch !== "object" || typeof batch.clientId !== "string" || !batch.clientId || !isCount(batch.seq) || !isCount(batch.version) || !Array.isArray(batch.steps) || !batch.steps.length || batch.steps.length > MAX_BATCH_STEPS) {
        throw invalid(`A batch needs a client id, a sequence number, a version and 1 to ${MAX_BATCH_STEPS} steps.`);
      }
      const { clientId, seq } = batch, json = JSON.stringify(batch.steps);
      if (seq <= (clients.get(clientId) ?? -1)) {
        const stored = log.findLast((entry) => entry.clientId === clientId && entry.seq === seq);
        if (!stored || JSON.stringify(stored.steps) !== json) throw invalid("Two editors use one client id. Give each editor its own id.");
        return { status: "accepted", version: version() };
      }
      if (batch.version !== version()) return { status: "behind", version: version() };
      const copy = JSON.parse(json);
      let next = doc, changed = [];
      for (const step of parseSteps(doc.type.schema, copy)) {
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
      log.push({ clientId, seq, version: batch.version, steps: copy });
      clients.set(clientId, seq);
      return { status: "accepted", version: version() };
    }
  };
}
var damaged = () => new NoteSyncError("storage-failed", "The saved copy of this note is damaged. Load the note from the server. Nothing was deleted.");
function parseHead(text) {
  let head;
  try {
    head = JSON.parse(text);
  } catch {
    throw damaged();
  }
  if (head?.v !== 1 || typeof head.clientId !== "string" || ![head.version, head.base, head.pending, head.unsent, head.lastSeq].every(isCount) || !Array.isArray(head.conflicts) || !Array.isArray(head.trash)) throw damaged();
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
    const steps = pending.map(([seq, json]) => {
      const step = Step.fromJSON(schema, json);
      end = step.apply(end).doc;
      loadedSteps.set(step, { seq, session: head.session, lastSeq: head.lastSeq });
      return step;
    });
    end.check();
    return { clientId: steps.length ? head.clientId : randomId(), version: head.version, doc, pending: steps };
  } catch {
    throw damaged();
  }
}
function restoreConflict(state, conflict) {
  const ends = /* @__PURE__ */ new Map(), used = /* @__PURE__ */ new Set();
  state.doc.descendants((node, pos) => {
    if (isBlock(node)) ends.set(String(node.attrs.id), pos + node.nodeSize);
    return !node.isTextblock;
  });
  const fresh = (node) => {
    const content = [];
    node.forEach((child) => content.push(child.isText ? child : fresh(child)));
    const { id } = node.attrs, copy = isBlock(node) && (!id || ends.has(String(id)) || used.has(String(id)));
    if (id) used.add(String(id));
    const attrs = copy ? { ...node.attrs, id: randomId() } : node.attrs;
    return node.type.create(attrs, content, node.marks);
  };
  try {
    const blocks = conflict.content.map((json) => fresh(state.schema.nodeFromJSON(json)));
    if (!blocks.length) return null;
    for (const block of blocks) block.check();
    const near = conflict.near.find((id) => ends.has(id));
    return closeHistory(state.tr).insert(near === void 0 ? 1 : ends.get(near), blocks);
  } catch {
    return null;
  }
}
function createNoteSync(options) {
  const { view, transport, storage, key = "open-note-editor" } = options, limits = { ...DEFAULT_LIMITS, ...options.limits };
  const { session } = syncState(view.state), listeners = syncKey.get(view.state).spec.noteSyncListeners;
  let online = true, closed = false, ended = null;
  let conflicts = [];
  let stop = null, failure = null, storageError = null;
  let news = 1, pulled = 0, serverVersion = 0, attempts = 0, hurry = false, cut = false;
  let request = null, saveTimer;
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
    if (syncState(view.state).session !== session) throw stop = new NoteSyncError("version-gap", "The editor holds another note now. Close this sync, and mount one editor for each note.");
  };
  const full = ({ pending, bytes }) => pending.length >= limits.pendingSteps || bytes >= limits.pendingBytes;
  const crowded = () => conflicts.length >= limits.conflicts;
  const status = () => {
    const own = syncState(view.state), { version, pending } = own;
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
    trash = head?.trash ?? [];
    baseVersion = null;
  }
  async function write() {
    if (!storage || stop?.code === "storage-failed") return;
    try {
      checkNote();
      if (!opened) await open();
      const own = syncState(view.state), seq = own.pending[0]?.seq ?? null, lost = conflicts;
      if (saved?.pending === own.pending && saved.conflicts === lost && stored.version === own.version && stored.seq === seq) {
        storageError = null;
        return;
      }
      const number = (stored?.pending ?? 0) + 1, old = trash.slice(-1e3);
      let steps = since.filter((batch) => batch.version >= (baseVersion ?? Infinity) && batch.version < own.version), base = stored?.base ?? 0;
      const large = steps.reduce((sum, batch) => sum + batch.count + batch.steps.length / 5e3, 0) >= BASE_STEPS && Date.now() - baseTime >= BASE_INTERVAL_MS;
      const whole = baseVersion === null || steps.length !== own.version - baseVersion || large;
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
      const head = { v: 1, clientId: own.clientId, session: own.session, version: own.version, base, pending: number, unsent: count, seq, lastSeq: own.seq, conflicts: [...lost], trash: old };
      opened = false;
      await storage.set(`${key}/head`, JSON.stringify(head));
      opened = true;
      stored = head;
      saved = { pending: own.pending, conflicts: lost, complete: count === own.pending.length };
      if (whole) {
        baseVersion = own.version;
        baseTime = Date.now();
        since = since.filter((batch) => batch.version >= own.version);
      }
      storageError = null;
      trash = old;
      try {
        for (const name of old) await storage.delete(name);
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
    while (view.composing && !closed) await woken;
  };
  function receive(batches) {
    checkNote();
    const { version } = syncState(view.state), { transaction, conflicts: found } = receiveNoteBatches(view.state, batches);
    const added = batches.filter((batch) => batch.version >= version);
    if (!added.length) return;
    try {
      view.dispatch(transaction);
    } catch (error) {
      tell(() => {
        throw error;
      }, null);
    }
    if (syncState(view.state).version !== version + added.length) throw new NoteSyncError("invalid-batch", "The editor did not accept the received edits. Check the plugins that filter transactions.");
    if (since.length > 10 * BASE_STEPS) since = [];
    if (storage) for (const batch of added) since.push({ version: batch.version, steps: JSON.stringify(batch.steps), count: batch.steps.length });
    if (found.length) conflicts = [...conflicts, ...found];
    for (const conflict of found) tell(options.onConflict, conflict);
    saveSoon();
    report();
  }
  async function pull() {
    const seen = news, { version } = syncState(view.state);
    const answer = await call((signal) => transport.pull(version, signal));
    if (!isCount(answer?.version) || !Array.isArray(answer.batches) || !answer.batches.every((batch) => isCount(batch?.version) && Array.isArray(batch.steps))) {
      throw new NoteSyncError("transport-failed", "The server sent an answer that is not a list of batches. Check the transport.");
    }
    if (answer.version < Math.max(serverVersion, version)) throw new NoteSyncError("transport-failed", `The server answered with version ${answer.version}, which is older than this note. It will be asked again.`);
    serverVersion = answer.version;
    const batches = answer.batches.filter((batch) => batch.version >= version);
    if (!batches.length && answer.version > version) throw new NoteSyncError("version-gap", `The server no longer has the edits after version ${version}. Load the note again. Unsent edits stay in the storage.`);
    for (let i = 0; i < batches.length && !closed && !crowded(); ) {
      const start = i;
      for (let steps = 0; i < batches.length && (i === start || steps + batches[i].steps.length <= RECEIVE_STEPS); i++) steps += batches[i].steps.length;
      await composed();
      if (!closed) receive(batches.slice(start, i));
      if (i < batches.length) await new Promise((resolve) => setTimeout(resolve));
    }
    if (syncState(view.state).version >= answer.version) pulled = seen;
  }
  async function push() {
    const batch = nextNoteBatch(view.state, limits.batchSteps);
    if (storage) await save();
    if (!mayPush(batch)) throw stop ?? storageError;
    const answer = await call((signal) => transport.push(batch, signal));
    if (answer?.status !== "accepted" && answer?.status !== "behind" || !isCount(answer.version)) throw new NoteSyncError("transport-failed", "The server sent an answer that is not a push result. Check the transport.");
    serverVersion = Math.max(serverVersion, answer.version);
    if (answer.status === "accepted") {
      await composed();
      if (!closed) receive([batch]);
    } else if (answer.version <= batch.version) throw new NoteSyncError("transport-failed", `The server is at version ${answer.version} and refused an edit for version ${batch.version}. It will be asked again.`);
    if (serverVersion > syncState(view.state).version) news++;
  }
  const settle = () => {
    for (const resolve of waiting.splice(0)) resolve();
  };
  async function run() {
    await null;
    if (storage) await save();
    while (!closed) {
      if (!online || stop || crowded() || pulled === news && !syncState(view.state).pending.length) {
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
  const onEdit = () => {
    if (syncState(view.state).pending !== saved?.pending) saveSoon();
    report();
    poke();
  };
  const restart = () => {
    news++;
    hurry = true;
    stop = null;
    poke();
  };
  listeners.add(onEdit);
  const loop = run();
  return {
    status,
    conflicts: () => [...conflicts],
    resolve(id, action) {
      const conflict = conflicts.find((entry) => entry.id === id);
      if (!conflict || closed) return false;
      if (action === "restore") {
        const before = view.state, transaction = view.composing ? null : restoreConflict(before, conflict);
        if (!transaction) return false;
        view.dispatch(transaction);
        if (view.state.doc === before.doc) return false;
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
      if (!closed) restart();
    },
    close() {
      return ended ??= (async () => {
        closed = true;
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
  receiveNoteBatches
};
