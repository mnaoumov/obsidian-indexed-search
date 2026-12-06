/**
 * @file
 *
 * Posting lists: sorted file ids, stored as delta varints and combined as sorted `Uint32Array`s.
 */

import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';

import type { TrigramQuery } from './trigram-query.ts';

/**
 * The typed arrays {@link isTypedArray} tells apart, by their tag.
 */
interface TypedArrayKinds {
  readonly Float64Array: Float64Array;
  readonly Uint32Array: Uint32Array;
  readonly Uint8Array: Uint8Array;
}

/**
 * A varint byte carries seven payload bits; this bit set means another byte follows.
 */
const VARINT_CONTINUATION = 0x80;
const MAX_VARINT_BYTES = 5;

// The worst case is five bytes per id, so one shared buffer grown to the longest list spares a build a
// five-times-oversized scratch array for every list it encodes. Encoding is synchronous, so nothing shares it.
const encodeScratch = { bytes: new Uint8Array(0) };

/**
 * What {@link decodeCheckedPostings} decodes.
 */
export interface DecodeCheckedPostingsParams {
  /**
   * The encoded deltas, as read back from storage.
   */
  readonly bytes: unknown;
  /**
   * One past the largest id the list may hold.
   */
  readonly maxExclusive: number;
  /**
   * The smallest id the list may hold; the first delta is relative to it.
   */
  readonly min: number;
}

/**
 * What {@link decodePostings} decodes.
 */
export interface DecodePostingsParams {
  /**
   * The id the first delta is relative to.
   */
  readonly base: number;
  /**
   * The encoded deltas.
   */
  readonly bytes: Uint8Array;
  /**
   * Where in `target` to start writing.
   */
  readonly offset: number;
  /**
   * The array to write into, large enough for every id.
   */
  readonly target: Uint32Array;
}

/**
 * Decodes a stored posting list, rejecting anything a damaged record could hold instead.
 *
 * @param params - The record and the id range it must stay inside.
 * @returns The ids, ascending, or `null` when the record is not a well-formed list of ids in range.
 */
export function decodeCheckedPostings(params: DecodeCheckedPostingsParams): null | Uint32Array {
  const { bytes, maxExclusive, min } = params;
  if (!isTypedArray(bytes, 'Uint8Array')) {
    return null;
  }
  const target = new Uint32Array(bytes.length);
  let previous = min;
  let count = 0;
  let position = 0;
  while (position < bytes.length) {
    let delta = 0;
    let multiplier = 1;
    let byteCount = 0;
    let byte: number;
    do {
      if (position >= bytes.length || byteCount === MAX_VARINT_BYTES) {
        return null;
      }
      byte = ensureNonNullable(bytes[position++]);
      byteCount++;
      delta += (byte % VARINT_CONTINUATION) * multiplier;
      multiplier *= VARINT_CONTINUATION;
    } while (byte >= VARINT_CONTINUATION);
    if (count > 0 && delta === 0) {
      return null;
    }
    previous += delta;
    if (previous >= maxExclusive) {
      return null;
    }
    target[count++] = previous;
  }
  return target.slice(0, count);
}

/**
 * Decodes delta varints into ascending ids, appending them to `target`.
 *
 * @param params - What to decode and where.
 * @returns The number of ids written.
 */
export function decodePostings(params: DecodePostingsParams): number {
  const { base, bytes, offset, target } = params;
  let previous = base;
  let written = 0;
  let position = 0;
  while (position < bytes.length) {
    let delta = 0;
    let byte: number;
    let multiplier = 1;
    do {
      byte = ensureNonNullable(bytes[position++], 'The postings end inside a varint');
      delta += (byte % VARINT_CONTINUATION) * multiplier;
      multiplier *= VARINT_CONTINUATION;
    } while (byte >= VARINT_CONTINUATION);
    previous += delta;
    target[offset + written] = previous;
    written++;
  }
  return written;
}

/**
 * Encodes ascending ids as delta varints.
 *
 * @param ids - The ascending ids.
 * @param base - The id the first delta is relative to; no id may be below it.
 * @returns The encoded bytes.
 */
export function encodePostings(ids: readonly number[] | Uint32Array, base: number): Uint8Array {
  return encodePostingsInScratch(ids, base).slice();
}

/**
 * Encodes ascending ids as delta varints into a shared scratch buffer, copying nothing.
 *
 * @param ids - The ascending ids.
 * @param base - The id the first delta is relative to; no id may be below it.
 * @returns A view of the encoded bytes, valid until the next encode.
 */
export function encodePostingsInScratch(ids: readonly number[] | Uint32Array, base: number): Uint8Array {
  if (encodeScratch.bytes.length < ids.length * MAX_VARINT_BYTES) {
    encodeScratch.bytes = new Uint8Array(ids.length * MAX_VARINT_BYTES);
  }
  const buffer = encodeScratch.bytes;
  let position = 0;
  let previous = base;
  for (const id of ids) {
    let delta = id - previous;
    previous = id;
    while (delta >= VARINT_CONTINUATION) {
      buffer[position++] = (delta % VARINT_CONTINUATION) + VARINT_CONTINUATION;
      delta = Math.floor(delta / VARINT_CONTINUATION);
    }
    buffer[position++] = delta;
  }
  return buffer.subarray(0, position);
}

/**
 * Evaluates a trigram query over known posting lists.
 *
 * @param query - The query.
 * @param postings - The posting list of every trigram in the query; `null` means "every file".
 * @returns The matching ids, ascending, or `null` for every file.
 */
export function evaluateQuery(query: TrigramQuery, postings: ReadonlyMap<number, null | Uint32Array>): null | Uint32Array {
  switch (query.kind) {
    case 'all': {
      return null;
    }
    case 'and': {
      let result: null | Uint32Array = null;
      for (const child of query.children) {
        const childResult = evaluateQuery(child, postings);
        if (childResult === null) {
          continue;
        }
        result = result === null ? childResult : intersect(result, childResult);
        if (result.length === 0) {
          break;
        }
      }
      return result;
    }
    case 'none': {
      return new Uint32Array(0);
    }
    case 'or': {
      let result: Uint32Array = new Uint32Array(0);
      for (const child of query.children) {
        const childResult = evaluateQuery(child, postings);
        if (childResult === null) {
          return null;
        }
        result = unite(result, childResult);
      }
      return result;
    }
    case 'trigram': {
      const list = postings.get(query.trigram);
      return list === undefined ? new Uint32Array(0) : list;
    }
    default: {
      throw new Error('Unknown query kind');
    }
  }
}

/**
 * Intersects two ascending id lists.
 *
 * @param left - The first list.
 * @param right - The second list.
 * @returns The ids in both.
 */
export function intersect(left: Uint32Array, right: Uint32Array): Uint32Array {
  const result = new Uint32Array(Math.min(left.length, right.length));
  let leftIndex = 0;
  let rightIndex = 0;
  let count = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    const leftId = ensureNonNullable(left[leftIndex]);
    const rightId = ensureNonNullable(right[rightIndex]);
    if (leftId === rightId) {
      result[count++] = leftId;
      leftIndex++;
      rightIndex++;
    } else if (leftId < rightId) {
      leftIndex++;
    } else {
      rightIndex++;
    }
  }
  return result.slice(0, count);
}

/**
 * Tells whether a value is a typed array of one kind, from any realm. A value read back from IndexedDB is a
 * structured clone, which a test's IndexedDB can build from another realm's constructors, so `instanceof` would
 * call a well-formed record damaged.
 *
 * @param value - The value.
 * @param kind - The typed array's constructor name.
 * @returns Whether it is one.
 */
export function isTypedArray<TKind extends keyof TypedArrayKinds>(
  value: unknown,
  kind: TKind
): value is TypedArrayKinds[TKind] {
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === `[object ${kind}]`;
}

/**
 * Re-encodes a posting list relative to another base: only its first delta changes, the rest is copied.
 *
 * @param bytes - The encoded list, non-empty.
 * @param base - The id its first delta is relative to.
 * @param newBase - The id the first delta is to be relative to; not above the list's first id.
 * @returns The re-encoded list.
 */
export function rebasePostings(bytes: Uint8Array, base: number, newBase: number): Uint8Array {
  let position = 0;
  let delta = 0;
  let multiplier = 1;
  let byte: number;
  do {
    byte = ensureNonNullable(bytes[position++], 'The postings end inside a varint');
    delta += (byte % VARINT_CONTINUATION) * multiplier;
    multiplier *= VARINT_CONTINUATION;
  } while (byte >= VARINT_CONTINUATION);
  const head = encodePostingsInScratch([base + delta], newBase);
  const rebased = new Uint8Array(head.length + bytes.length - position);
  rebased.set(head);
  rebased.set(bytes.subarray(position), head.length);
  return rebased;
}

/**
 * Unites two ascending id lists.
 *
 * @param left - The first list.
 * @param right - The second list.
 * @returns The ids in either, ascending, without duplicates.
 */
export function unite(left: Uint32Array, right: Uint32Array): Uint32Array {
  const result = new Uint32Array(left.length + right.length);
  let leftIndex = 0;
  let rightIndex = 0;
  let count = 0;
  while (leftIndex < left.length || rightIndex < right.length) {
    const leftId = left[leftIndex] ?? Infinity;
    const rightId = right[rightIndex] ?? Infinity;
    if (leftId <= rightId) {
      result[count++] = leftId;
      leftIndex++;
      if (leftId === rightId) {
        rightIndex++;
      }
    } else {
      result[count++] = rightId;
      rightIndex++;
    }
  }
  return result.slice(0, count);
}
