import type { NoteOperation } from "./operations.ts";
export declare function sha256(text: string): Uint32Array;
/** Canonicalizes submitted operations into plain JSON data and returns its 128-bit SHA-256 hex digest. */
export declare function canonicalOperations(operations: readonly NoteOperation[]): {
    digest: string;
    operations: NoteOperation[];
};
/** Hash just the submitted operations, not execution options or ids generated during application. */
export declare function operationsDigest(operations: readonly NoteOperation[]): string;
export declare const FILTER_BYTES = 32768;
/** Four positions in a fixed Bloom filter. A hit says only that the id may have been evicted. */
export declare function evictionBits(id: string): number[];
