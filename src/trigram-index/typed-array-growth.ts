/**
 * @file
 *
 * Grows a typed array without leaving its old store behind for a full garbage collection.
 *
 * A typed array's store lives outside the JS heap, and V8 frees an unreachable one only when a full collection runs.
 * A build whose JS heap barely grows rarely triggers one, so every store a growth by copy left behind stayed resident:
 * on a segment of CJK notes, whose lists run to tens of MiB, that took the build past its peak budget (2026-12-05).
 * ES2024's `ArrayBuffer.prototype.transfer` moves the bytes into a new store and frees the old one at once.
 */

/**
 * A typed array this module grows.
 */
export type GrowableTypedArray = Float64Array | Int32Array | Uint32Array | Uint8Array;

/**
 * An `ArrayBuffer` with ES2024's `transfer`, which a platform before it lacks.
 */
interface TransferableBuffer extends ArrayBuffer {
  readonly transfer?: (newByteLength: number) => ArrayBuffer;
}

/**
 * Returns a typed array of the same kind and a new length, holding the old one's elements (as many as fit) and
 * zeros after them. The old array must not be used again: where the platform can, its store moves to the new one.
 *
 * @param array - The array to grow, never used after this call.
 * @param length - The new length.
 * @returns The grown array.
 */
export function growTypedArray<TArray extends GrowableTypedArray>(array: TArray, length: number): TArray {
  const create = array.constructor as new (bufferOrLength: ArrayBuffer | number) => TArray;
  const buffer = array.buffer as TransferableBuffer;
  // Only an array that owns its whole store can hand it over: a view would take the bytes around it along.
  if (typeof buffer.transfer === 'function' && array.byteOffset === 0 && array.byteLength === buffer.byteLength) {
    return new create(buffer.transfer(length * array.BYTES_PER_ELEMENT));
  }
  const grown = new create(length);
  (grown as Float64Array).set((array as Float64Array).subarray(0, Math.min(array.length, length)));
  return grown;
}

/**
 * Frees a typed array's store at once where the platform can, instead of leaving it for a full collection: a transfer
 * to length 0 detaches it. A transfer to a smaller length does not free it, as V8 keeps the whole allocation behind
 * the shorter buffer. The array must not be used again.
 *
 * @param array - The array to free, never used after this call.
 */
export function releaseTypedArray(array: GrowableTypedArray): void {
  const buffer = array.buffer as TransferableBuffer;
  if (typeof buffer.transfer === 'function' && array.byteOffset === 0 && array.byteLength === buffer.byteLength) {
    buffer.transfer(0);
  }
}
