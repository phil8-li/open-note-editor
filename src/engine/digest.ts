import { isPlainObject, NoteOperationError } from "./errors.ts"
import type { NoteOperation } from "./operations.ts"

// SHA-256 (FIPS 180-4, sections 4–6). Use the specified words, not floating point approximations.
// A transaction builder must finish synchronously, including in browsers where SubtleCrypto is async.
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

const rotate = (x: number, n: number) => (x >>> n) | (x << (32 - n))

export function sha256(text: string): Uint32Array {
  const hash = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const input = new TextEncoder().encode(text)
  const bytes = new Uint8Array(Math.ceil((input.length + 9) / 64) * 64)
  bytes.set(input)
  bytes[input.length] = 0x80
  const view = new DataView(bytes.buffer)
  view.setBigUint64(bytes.length - 8, BigInt(input.length * 8))
  const w = new Uint32Array(64)
  for (let at = 0; at < bytes.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4)
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2]
      const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)
      const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10)
      w[i] = w[i - 16] + s0 + w[i - 7] + s1
    }
    let [a, b, c, d, e, f, g, h] = hash
    for (let i = 0; i < 64; i++) {
      const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)
      const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)
      const t1 = h + sum1 + ((e & f) ^ (~e & g)) + K[i] + w[i]
      const t2 = sum0 + ((a & b) ^ (a & c) ^ (b & c))
      h = g; g = f; f = e; e = (d + t1) | 0
      d = c; c = b; b = a; a = (t1 + t2) | 0
    }
    for (const [i, word] of [a, b, c, d, e, f, g, h].entries()) hash[i] += word
  }
  return hash
}

function invalidData(): never {
  throw new NoteOperationError("invalid-operation", "Strict operations must be plain JSON data.")
}

function canonicalize(value: unknown, seen: Set<object>): { json: string; data: unknown } {
  if (value === null) return { json: "null", data: null }
  const kind = typeof value
  if (kind === "string" || kind === "boolean") return { json: JSON.stringify(value), data: value }
  if (kind === "number") return Number.isFinite(value) ? { json: String(value), data: value } : { json: "null", data: null }
  if (kind !== "object") invalidData()

  const obj = value as object
  if (seen.has(obj) || Object.getOwnPropertySymbols(obj).length > 0) invalidData()
  if (obj instanceof Date) {
    if (Object.getPrototypeOf(obj) !== Date.prototype || Object.getOwnPropertyNames(obj).length > 0) invalidData()
    const iso = Date.prototype.toJSON.call(obj)
    return iso === null ? { json: "null", data: null } : { json: JSON.stringify(iso), data: iso }
  }

  seen.add(obj)
  try {
    if (Array.isArray(obj)) {
      if (Object.getPrototypeOf(obj) !== Array.prototype) invalidData()
      const descs = Object.getOwnPropertyDescriptors(obj)
      for (const key of Object.keys(descs)) {
        if (key === "length") continue
        const idx = Number(key)
        const d = descs[key]
        if (!Number.isInteger(idx) || idx < 0 || idx >= obj.length || String(idx) !== key || !d.enumerable || d.get || d.set) {
          invalidData()
        }
      }
      const parts = new Array<string>(obj.length)
      const data = new Array<unknown>(obj.length)
      for (let i = 0; i < obj.length; i++) {
        const d = descs[String(i)]
        if (!d || d.value === undefined) {
          parts[i] = "null"
          data[i] = null
        } else {
          const item = canonicalize(d.value, seen)
          parts[i] = item.json
          data[i] = item.data
        }
      }
      return { json: `[${parts.join(",")}]`, data }
    }

    if (!isPlainObject(obj)) invalidData()
    const descs = Object.getOwnPropertyDescriptors(obj)
    // Sort only the digest. Saved hunks may fingerprint the preceding edit's original key order.
    const parts: Record<string, string> = Object.create(null)
    const data: Record<string, unknown> = {}
    for (const key of Object.keys(descs)) {
      const d = descs[key]
      if (!d.enumerable || d.get || d.set) invalidData()
      if (d.value === undefined) continue
      const entry = canonicalize(d.value, seen)
      parts[key] = `${JSON.stringify(key)}:${entry.json}`
      Object.defineProperty(data, key, { value: entry.data, enumerable: true, writable: true, configurable: true })
    }
    return { json: `{${Object.keys(parts).sort().map(key => parts[key]).join(",")}}`, data }
  } finally {
    seen.delete(obj)
  }
}

/** Canonicalizes submitted operations into plain JSON data and returns its 128-bit SHA-256 hex digest. */
export function canonicalOperations(operations: readonly NoteOperation[]): { digest: string; operations: NoteOperation[] } {
  let result: { json: string; data: unknown }
  try {
    result = canonicalize(operations, new Set())
  } catch (err) {
    if (err instanceof NoteOperationError) throw err
    invalidData()
  }
  const digest = Array.from(sha256(result.json).subarray(0, 4), word => word.toString(16).padStart(8, "0")).join("")
  return { digest, operations: result.data as NoteOperation[] }
}

/** Hash just the submitted operations, not execution options or ids generated during application. */
export function operationsDigest(operations: readonly NoteOperation[]): string {
  return canonicalOperations(operations).digest
}

export const FILTER_BYTES = 32_768

/** Four positions in a fixed Bloom filter. A hit says only that the id may have been evicted. */
export function evictionBits(id: string): number[] {
  return Array.from(sha256(id).subarray(0, 4), word => word % (FILTER_BYTES * 8))
}
