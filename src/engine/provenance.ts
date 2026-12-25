import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { isPlainObject, NoteOperationError, NoteProposalError } from "./errors.ts"
import { isValidId, MAX_OPERATION_CHARS, measureJsonChars, type NoteOperation, type NotePlace } from "./operations.ts"
import { acceptedNeedsForOperation, checkNoteProposal, extendNoteProposal, validateProposal, type NoteHunk, type NoteHunkConflict, type NoteProposal } from "./proposals.ts"

/** Where in a source document a hunk draws from. `quote` holds source text, so handle it like the source. */
export type NoteSourcePlace = {
  blockId?: string
  cell?: [number, number]
  from?: number
  to?: number
  quote?: string
}

/** One companion link between a proposal hunk and the source version behind it. */
export type NoteHunkSource = {
  hunkId: string
  sourceId: string
  sourceVersion: string
  place?: NoteSourcePlace
}

/** Companion per-hunk provenance kept beside a `NoteProposal` without changing the proposal JSON. */
export type NoteProvenance = {
  version: 1
  proposalId: string
  entries: NoteHunkSource[]
}

/** Current version of one source passed into `reviewNoteProposal`. */
export type NoteSourceVersion = {
  id: string
  version: string
}

/** Read-only review row for one hunk: source status, backing entries, dependency drivers, and document conflict. */
export type NoteHunkReview = {
  hunkId: string
  hunk: NoteHunk["status"]
  /** Precedence: `source-changed` > `unknown` > `dependency-affected` > `valid`. Never guesses missing proof. */
  source: "valid" | "source-changed" | "dependency-affected" | "unknown"
  changedSources: string[]
  missingSources: string[]
  /** Needed hunks, directly or transitively, whose own source changed or is unknown. */
  through: string[]
  /** Owned copies of the provenance entries linked to this hunk. */
  entries: NoteHunkSource[]
  conflict: NoteHunkConflict | null
}

/** Explicit place for `relocateNoteHunk`: a `NotePlace` for `insert`/`move`, or a text range for `replaceText`. */
export type NoteRelocationTarget =
  | NotePlace
  | { id: string; cell?: [number, number]; from: number; to: number }

/** Result of `relocateNoteHunk`. Refusals return a typed reason and leave the proposal unchanged. */
export type NoteRelocation =
  | { status: "relocated"; hunkId: string; proposal: NoteProposal; needs: string[] }
  | {
    status: "refused"
    hunkId: string
    reason: "proposal-open" | "hunk-closed" | "not-relocatable" | "block-missing" | "text-changed" | "invalid-place"
  }

const MAX_PROVENANCE_ENTRIES = 5_000
const PROVENANCE_KEYS = new Set(["version", "proposalId", "entries"])
const ENTRY_KEYS = new Set(["hunkId", "sourceId", "sourceVersion", "place"])
const PLACE_KEYS = new Set(["blockId", "cell", "from", "to", "quote"])
const SOURCE_VERSION_KEYS = new Set(["id", "version"])
const TEXT_RELOCATE_KEYS = new Set(["id", "cell", "from", "to"])
const NOTE_PLACE_KEYS = new Set(["before", "after", "inside", "at"])

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0

function isStrictPlainObject(value: unknown, allowed: ReadonlySet<string>): value is Record<string, unknown> {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) return false
  const descs = Object.getOwnPropertyDescriptors(value)
  for (const key of Object.keys(descs)) {
    const d = descs[key]
    if (!d.enumerable || d.get || d.set || !allowed.has(key)) return false
  }
  return true
}

function isStrictArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return false
  if (Object.getOwnPropertySymbols(value).length > 0) return false
  const descs = Object.getOwnPropertyDescriptors(value)
  for (const key of Object.keys(descs)) {
    if (key === "length") continue
    const idx = Number(key)
    const d = descs[key]
    if (!Number.isInteger(idx) || idx < 0 || idx >= value.length || String(idx) !== key || !d.enumerable || d.get || d.set) {
      return false
    }
  }
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(descs, String(i))) return false
  }
  return true
}

function validateUniqueProposal(proposal: unknown): NoteProposal {
  const { proposal: valid } = validateProposal(proposal)
  const seen = new Set<string>()
  for (const h of valid.hunks) {
    if (seen.has(h.id)) throw new NoteProposalError("invalid-proposal", "Hunk ids must be unique.")
    seen.add(h.id)
  }
  return valid
}

function readSourcePlace(place: unknown): NoteSourcePlace | null {
  if (!isStrictPlainObject(place, PLACE_KEYS)) return null
  const { blockId, cell, from, to, quote } = place
  if (blockId !== undefined && !isValidId(blockId)) return null
  let cleanCell: [number, number] | undefined
  if (cell !== undefined) {
    if (!Array.isArray(cell) || cell.length !== 2 || !isStrictArray(cell) || !isCount(cell[0]) || !isCount(cell[1])) return null
    cleanCell = [cell[0], cell[1]]
  }
  if ((from === undefined) !== (to === undefined)) return null
  if (from !== undefined && (!isCount(from) || !isCount(to) || from > to)) return null
  if (quote !== undefined && typeof quote !== "string") return null
  return {
    ...(blockId !== undefined ? { blockId } : {}),
    ...(cleanCell !== undefined ? { cell: cleanCell } : {}),
    ...(from !== undefined ? { from, to: to as number } : {}),
    ...(quote !== undefined ? { quote } : {}),
  }
}

function invalidProvenance(what: string): never {
  throw new NoteProposalError("invalid-proposal", `Invalid provenance: ${what}.`)
}

function readProvenanceForProposal(valid: NoteProposal, json: unknown): NoteProvenance {
  if (!isStrictPlainObject(json, PROVENANCE_KEYS) || json.version !== 1) {
    invalidProvenance("wrong form or unsupported version")
  }
  if (typeof json.proposalId !== "string" || json.proposalId !== valid.id) {
    invalidProvenance("proposalId does not match the proposal")
  }
  if (!Array.isArray(json.entries) || Object.getPrototypeOf(json.entries) !== Array.prototype) {
    invalidProvenance("entries must be an array")
  }
  if (json.entries.length > MAX_PROVENANCE_ENTRIES) {
    throw new NoteProposalError("too-large", `Provenance exceeds ${MAX_PROVENANCE_ENTRIES} entries.`)
  }
  if (!isStrictArray(json.entries)) invalidProvenance("entries must be a plain array")

  const hunks = new Set(valid.hunks.map(h => h.id))
  const sources = new Set(valid.sources.map(s => s.id))
  const versions = new Map<string, string>()
  const chars = { chars: 0 }
  measureJsonChars({ version: 1, proposalId: valid.id }, chars)

  const cleanEntries: NoteHunkSource[] = new Array(json.entries.length)
  for (let i = 0; i < json.entries.length; i++) {
    const raw = json.entries[i]
    if (!isStrictPlainObject(raw, ENTRY_KEYS)) invalidProvenance(`entry ${i}`)
    const { hunkId, sourceId, sourceVersion, place } = raw
    if (!isValidId(hunkId) || !isValidId(sourceId) || !isValidId(sourceVersion)) invalidProvenance(`entry ${i}`)
    if (!hunks.has(hunkId)) invalidProvenance(`entry ${i} names a hunk that is not in the proposal`)
    if (!sources.has(sourceId)) invalidProvenance(`entry ${i} names a source that is not in the proposal`)
    let cleanPlace: NoteSourcePlace | undefined
    if (place !== undefined) {
      const parsed = readSourcePlace(place)
      if (!parsed) invalidProvenance(`entry ${i} has an invalid place`)
      cleanPlace = parsed
    }
    const pair = JSON.stringify([hunkId, sourceId])
    const prevVersion = versions.get(pair)
    if (prevVersion !== undefined && prevVersion !== sourceVersion) {
      invalidProvenance(`entry ${i} has a conflicting version for a source`)
    }
    versions.set(pair, sourceVersion)

    const cleanEntry: NoteHunkSource = {
      hunkId,
      sourceId,
      sourceVersion,
      ...(cleanPlace !== undefined ? { place: cleanPlace } : {}),
    }
    measureJsonChars(cleanEntry, chars)
    if (chars.chars > MAX_OPERATION_CHARS) {
      throw new NoteProposalError("too-large", `Provenance exceeds character limit (${MAX_OPERATION_CHARS}).`)
    }
    cleanEntries[i] = cleanEntry
  }
  return { version: 1, proposalId: valid.id, entries: cleanEntries }
}

/** Validates stored provenance JSON against its proposal and returns an owned copy. Never puts quote text in errors. */
export function readNoteProvenance(proposal: NoteProposal, json: unknown): NoteProvenance {
  const valid = validateUniqueProposal(proposal)
  return readProvenanceForProposal(valid, json)
}

/** Binds proposal hunks to the source versions behind them in a companion JSON record. Hunks without entries stay `unknown`. */
export function bindNoteProvenance(proposal: NoteProposal, entries: readonly NoteHunkSource[]): NoteProvenance {
  const valid = validateUniqueProposal(proposal)
  return readProvenanceForProposal(valid, { version: 1, proposalId: valid.id, entries })
}

/**
 * Reviews every hunk against the current document and current source versions without mutating any input.
 * Missing provenance or missing sources stay `unknown`, never guessed.
 */
export function reviewNoteProposal(
  doc: ProseMirrorNode,
  proposal: NoteProposal,
  provenance: NoteProvenance | null,
  sources: readonly NoteSourceVersion[],
): NoteHunkReview[] {
  const valid = validateUniqueProposal(proposal)
  const entries = provenance === null ? [] : readProvenanceForProposal(valid, provenance).entries
  if (!Array.isArray(sources) || Object.getPrototypeOf(sources) !== Array.prototype) {
    throw new NoteProposalError("invalid-proposal", "Source versions must be an array.")
  }
  if (sources.length > MAX_PROVENANCE_ENTRIES) {
    throw new NoteProposalError("too-large", `Source version list exceeds ${MAX_PROVENANCE_ENTRIES} items.`)
  }
  if (!isStrictArray(sources)) {
    throw new NoteProposalError("invalid-proposal", "Source versions must be a plain array.")
  }

  const now = new Map<string, string>()
  for (let i = 0; i < sources.length; i++) {
    const item = sources[i]
    if (!isStrictPlainObject(item, SOURCE_VERSION_KEYS) || !isValidId(item.id) || !isValidId(item.version)) {
      throw new NoteProposalError("invalid-proposal", `Invalid source version at index ${i}.`)
    }
    const prev = now.get(item.id)
    if (prev !== undefined && prev !== item.version) {
      throw new NoteProposalError("invalid-proposal", `Conflicting versions for source at index ${i}.`)
    }
    now.set(item.id, item.version)
  }

  const conflicts = new Map(checkNoteProposal(doc, valid).map(c => [c.hunkId, c]))
  const entriesByHunk = new Map<string, NoteHunkSource[]>()
  for (const entry of entries) {
    let list = entriesByHunk.get(entry.hunkId)
    if (!list) {
      list = []
      entriesByHunk.set(entry.hunkId, list)
    }
    list.push(entry)
  }

  type OwnInfo = {
    needs: string[]
    source: "valid" | "source-changed" | "unknown"
    changedSources: string[]
    missingSources: string[]
    entries: NoteHunkSource[]
  }
  const own = new Map<string, OwnInfo>()
  for (const h of valid.hunks) {
    const mine = entriesByHunk.get(h.id) ?? []
    const changedSet = new Set<string>()
    const missingSet = new Set<string>()
    for (const e of mine) {
      if (!now.has(e.sourceId)) missingSet.add(e.sourceId)
      else if (now.get(e.sourceId) !== e.sourceVersion) changedSet.add(e.sourceId)
    }
    const changedSources = Array.from(changedSet)
    const missingSources = Array.from(missingSet)
    const source: OwnInfo["source"] = changedSources.length
      ? "source-changed"
      : missingSources.length || !mine.length
        ? "unknown"
        : "valid"
    own.set(h.id, { needs: h.needs, source, changedSources, missingSources, entries: mine })
  }

  return valid.hunks.map(({ id, status }) => {
    const info = own.get(id)!
    const reached = new Set<string>(info.needs)
    for (const need of reached) {
      for (const next of own.get(need)?.needs ?? []) reached.add(next)
    }
    reached.delete(id)
    const through: string[] = []
    let hasUnknownDep = false
    for (const need of reached) {
      const dep = own.get(need)
      if (!dep || dep.source === "unknown") {
        through.push(need)
        hasUnknownDep = true
      } else if (dep.source === "source-changed") {
        through.push(need)
      }
    }
    const source: NoteHunkReview["source"] = info.source === "source-changed"
      ? "source-changed"
      : info.source === "unknown" || hasUnknownDep
        ? "unknown"
        : through.length
          ? "dependency-affected"
          : "valid"
    return {
      hunkId: id,
      hunk: status,
      source,
      changedSources: info.changedSources,
      missingSources: info.missingSources,
      through,
      entries: info.entries,
      conflict: conflicts.get(id) ?? null,
    }
  })
}

function readReplaceTextPlace(
  place: unknown,
): { id: string; cell?: [number, number]; from: number; to: number } | null {
  if (!isStrictPlainObject(place, TEXT_RELOCATE_KEYS)) return null
  const { id, cell, from, to } = place
  if (!isValidId(id) || !isCount(from) || !isCount(to) || from > to) return null
  let cleanCell: [number, number] | undefined
  if (cell !== undefined) {
    if (!Array.isArray(cell) || cell.length !== 2 || !isStrictArray(cell) || !isCount(cell[0]) || !isCount(cell[1])) return null
    cleanCell = [cell[0], cell[1]]
  }
  return { id, ...(cleanCell !== undefined ? { cell: cleanCell } : {}), from, to }
}

function readBlockPlace(place: unknown): NotePlace | null {
  if (!isStrictPlainObject(place, NOTE_PLACE_KEYS)) return null
  const keys = Object.keys(place)
  if (keys.length !== 1) return null
  const k = keys[0]
  if (k === "at") return place.at === "start" || place.at === "end" ? { at: place.at } : null
  const target = place[k]
  if (!isValidId(target)) return null
  if (k === "before") return { before: target }
  if (k === "after") return { after: target }
  if (k === "inside") return { inside: target }
  return null
}

/**
 * Relocates one pending hunk of a ready proposal to an explicit place chosen by the caller.
 * Keeps the hunk id, list order, and derived block ids so downstream `needs` stay valid.
 * Refuses `replace`, `update`, and `remove` rather than overwriting user edits silently.
 */
export function relocateNoteHunk(
  doc: ProseMirrorNode,
  proposal: NoteProposal,
  hunkId: string,
  place: NoteRelocationTarget,
): NoteRelocation {
  const valid = validateUniqueProposal(proposal)
  if (typeof hunkId !== "string") throw new NoteProposalError("hunk-missing", "Hunk not found.")
  const at = valid.hunks.findIndex(h => h.id === hunkId)
  const hunk = valid.hunks[at]
  if (!hunk) throw new NoteProposalError("hunk-missing", `Hunk '${hunkId}' not found.`)
  const refused = (reason: Extract<NoteRelocation, { status: "refused" }>["reason"]): NoteRelocation => ({
    status: "refused",
    hunkId,
    reason,
  })
  if (valid.status === "cancelled") {
    throw new NoteProposalError("proposal-closed", `Proposal '${valid.id}' is cancelled.`)
  }
  if (valid.status !== "ready" || hunk.open) return refused("proposal-open")
  if (hunk.status !== "pending") return refused("hunk-closed")

  const { operation } = hunk
  let next: NoteOperation
  if (operation.type === "replaceText") {
    const target = readReplaceTextPlace(place)
    if (!target) return refused("invalid-place")
    next = {
      type: "replaceText",
      id: target.id,
      ...(target.cell !== undefined ? { cell: target.cell } : {}),
      from: target.from,
      to: target.to,
      expect: operation.expect,
      text: operation.text,
    }
  } else if (operation.type === "insert") {
    const target = readBlockPlace(place)
    if (!target) return refused("invalid-place")
    next = { type: "insert", place: target, blocks: operation.blocks }
  } else if (operation.type === "move") {
    const target = readBlockPlace(place)
    if (!target) return refused("invalid-place")
    next = { type: "move", ids: [...operation.ids], place: target }
  } else {
    return refused("not-relocatable")
  }

  try {
    const priorHunks = valid.hunks.slice(0, at)
    const earlier = extendNoteProposal({ ...valid, status: "streaming", hunks: priorHunks }, doc, [next])
    const relocatedHunk = earlier.hunks[at]
    const { base } = relocatedHunk
    // Moved blocks must keep their original fingerprints so user edits are never overwritten silently.
    if (operation.type === "move" && operation.ids.some(id => base[id] !== hunk.base[id])) {
      return refused("text-changed")
    }
    const storedOp = next.type === "insert" ? relocatedHunk.operation : next
    const needSet = new Set([...acceptedNeedsForOperation(doc, priorHunks, storedOp), ...relocatedHunk.needs])
    const needs = priorHunks.map(h => h.id).filter(id => needSet.has(id))
    const nextHunks = valid.hunks.with(at, { ...hunk, operation: storedOp, base, needs: [...needs] })
    return { status: "relocated", hunkId, needs: [...needs], proposal: { ...valid, hunks: nextHunks } }
  } catch (error) {
    if (error instanceof NoteOperationError) {
      return refused(
        error.code === "block-missing" ? "block-missing"
          : error.code === "text-changed" ? "text-changed"
            : "invalid-place",
      )
    }
    if (error instanceof NoteProposalError && error.code === "invalid-proposal") {
      return refused("invalid-place")
    }
    throw error
  }
}
