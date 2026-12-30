// src/engine/digest.ts
import { isPlainObject, NoteOperationError } from "./errors.js";
var K = [
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
];
var rotate = (x, n) => x >>> n | x << 32 - n;
function sha256(text) {
  const hash = new Uint32Array([1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225]);
  const input = new TextEncoder().encode(text);
  const bytes = new Uint8Array(Math.ceil((input.length + 9) / 64) * 64);
  bytes.set(input);
  bytes[input.length] = 128;
  const view = new DataView(bytes.buffer);
  view.setBigUint64(bytes.length - 8, BigInt(input.length * 8));
  const w = new Uint32Array(64);
  for (let at = 0; at < bytes.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      const s0 = rotate(x, 7) ^ rotate(x, 18) ^ x >>> 3;
      const s1 = rotate(y, 17) ^ rotate(y, 19) ^ y >>> 10;
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const t1 = h + sum1 + (e & f ^ ~e & g) + K[i] + w[i];
      const t2 = sum0 + (a & b ^ a & c ^ b & c);
      h = g;
      g = f;
      f = e;
      e = d + t1 | 0;
      d = c;
      c = b;
      b = a;
      a = t1 + t2 | 0;
    }
    for (const [i, word] of [a, b, c, d, e, f, g, h].entries()) hash[i] += word;
  }
  return hash;
}
function invalidData() {
  throw new NoteOperationError("invalid-operation", "Strict operations must be plain JSON data.");
}
function canonicalize(value, seen) {
  if (value === null) return { json: "null", data: null };
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return { json: JSON.stringify(value), data: value };
  if (kind === "number") return Number.isFinite(value) ? { json: String(value), data: value } : { json: "null", data: null };
  if (kind !== "object") invalidData();
  const obj = value;
  if (seen.has(obj) || Object.getOwnPropertySymbols(obj).length > 0) invalidData();
  if (obj instanceof Date) {
    if (Object.getPrototypeOf(obj) !== Date.prototype || Object.getOwnPropertyNames(obj).length > 0) invalidData();
    const iso = Date.prototype.toJSON.call(obj);
    return iso === null ? { json: "null", data: null } : { json: JSON.stringify(iso), data: iso };
  }
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      if (Object.getPrototypeOf(obj) !== Array.prototype) invalidData();
      const descs2 = Object.getOwnPropertyDescriptors(obj);
      for (const key of Object.keys(descs2)) {
        if (key === "length") continue;
        const idx = Number(key);
        const d = descs2[key];
        if (!Number.isInteger(idx) || idx < 0 || idx >= obj.length || String(idx) !== key || !d.enumerable || d.get || d.set) {
          invalidData();
        }
      }
      const parts2 = new Array(obj.length);
      const data2 = new Array(obj.length);
      for (let i = 0; i < obj.length; i++) {
        const d = descs2[String(i)];
        if (!d || d.value === void 0) {
          parts2[i] = "null";
          data2[i] = null;
        } else {
          const item = canonicalize(d.value, seen);
          parts2[i] = item.json;
          data2[i] = item.data;
        }
      }
      return { json: `[${parts2.join(",")}]`, data: data2 };
    }
    if (!isPlainObject(obj)) invalidData();
    const descs = Object.getOwnPropertyDescriptors(obj);
    const parts = /* @__PURE__ */ Object.create(null);
    const data = {};
    for (const key of Object.keys(descs)) {
      const d = descs[key];
      if (!d.enumerable || d.get || d.set) invalidData();
      if (d.value === void 0) continue;
      const entry = canonicalize(d.value, seen);
      parts[key] = `${JSON.stringify(key)}:${entry.json}`;
      Object.defineProperty(data, key, { value: entry.data, enumerable: true, writable: true, configurable: true });
    }
    return { json: `{${Object.keys(parts).sort().map((key) => parts[key]).join(",")}}`, data };
  } finally {
    seen.delete(obj);
  }
}
function canonicalOperations(operations) {
  let result;
  try {
    result = canonicalize(operations, /* @__PURE__ */ new Set());
  } catch (err) {
    if (err instanceof NoteOperationError) throw err;
    invalidData();
  }
  const digest = Array.from(sha256(result.json).subarray(0, 4), (word) => word.toString(16).padStart(8, "0")).join("");
  return { digest, operations: result.data };
}
function operationsDigest(operations) {
  return canonicalOperations(operations).digest;
}
var FILTER_BYTES = 32768;
function evictionBits(id) {
  return Array.from(sha256(id).subarray(0, 4), (word) => word % (FILTER_BYTES * 8));
}
export {
  FILTER_BYTES,
  canonicalOperations,
  evictionBits,
  operationsDigest,
  sha256
};
