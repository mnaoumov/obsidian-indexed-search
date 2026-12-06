/**
 * @file
 *
 * The posting lists a build has collected for one segment and not written yet, kept in one set of typed arrays that
 * every merge and the final compaction work on in place.
 *
 * A segment of CJK notes has millions of lists, tens of MiB of them. Merging each flush into a second copy of the
 * lists and then copying the result out held two or three copies at once, and that alone took the build over its peak
 * memory budget (2026-12-05). In place, the lists cost one copy, and their arrays become the stored trigram record
 * with no copy at all.
 */

import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';

import { encodePostingsInScratch } from './postings.ts';
import {
  growTypedArray,
  releaseTypedArray
} from './typed-array-growth.ts';

/**
 * The lists, as arrays of exactly their size.
 */
export interface PendingPostingLists {
  /**
   * The lists, concatenated in trigram order.
   */
  readonly bytes: Uint8Array;
  /**
   * Where each list ends in {@link bytes}; it starts where the previous one ends.
   */
  readonly ends: Uint32Array;
  /**
   * The trigrams, ascending.
   */
  readonly trigrams: Float64Array;
}

/**
 * The lists, with the last id of each.
 */
export interface PendingPostingListsWithLastIds extends PendingPostingLists {
  /**
   * The last id of each list.
   */
  readonly lastIds: Uint32Array;
}

/**
 * A varint read from the front of a list.
 */
interface Varint {
  /**
   * Its bytes.
   */
  readonly length: number;
  /**
   * Its value.
   */
  readonly value: number;
}

const GROWTH_FACTOR = 2;
const MIN_BYTE_CAPACITY = 1024;
const STEPS_PER_PAUSE = 4096;
const VARINT_CONTINUATION = 0x80;

/**
 * Posting lists in ascending trigram order, each encoded as delta varints from the segment's first id, with the last
 * id of each kept so a list is extended without decoding it.
 */
export class PendingPostings {
  /**
   * The number of lists.
   *
   * @returns The count.
   */
  public get count(): number {
    return this._count;
  }

  private _count = 0;
  private byteLength = 0;
  private bytes = new Uint8Array(MIN_BYTE_CAPACITY);
  private ends = new Uint32Array(0);
  private lastIds = new Uint32Array(0);
  private trigrams = new Float64Array(0);

  /**
   * Adds a list, its trigram above every one added before.
   *
   * @param trigram - The trigram.
   * @param ids - Its ids, ascending and non-empty, none below `base`.
   * @param base - The segment's first id.
   */
  public append(trigram: number, ids: Uint32Array, base: number): void {
    this.appendEncoded(trigram, encodePostingsInScratch(ids, base), ensureNonNullable(ids.at(-1)));
  }

  /**
   * Adds an encoded list, its trigram above every one added before.
   *
   * @param trigram - The trigram.
   * @param bytes - Its ids, encoded from the segment's first id.
   * @param lastId - Its last id.
   */
  public appendEncoded(trigram: number, bytes: Uint8Array, lastId: number): void {
    this.reserve(this._count + 1, this.byteLength + bytes.length);
    this.bytes.set(bytes, this.byteLength);
    this.byteLength += bytes.length;
    this.ends[this._count] = this.byteLength;
    this.lastIds[this._count] = lastId;
    this.trigrams[this._count++] = trigram;
  }

  /**
   * Empties the lists, keeping their buffers.
   */
  public clear(): void {
    this._count = 0;
    this.byteLength = 0;
  }

  /**
   * Keeps the lists `shouldKeep` accepts, in order, moving them down in place. `shouldKeep` sees each list's bytes as a view that
   * is valid only during its call, and copies them if it needs them later.
   *
   * @param shouldKeep - Whether to keep a list.
   * @param shouldPause - Asked after each list whether to yield before the next, besides every few thousand lists.
   * @yields Whenever `shouldPause` asks, and every few thousand lists, so the caller can act in between.
   */
  public *compact(shouldKeep: (trigram: number, bytes: Uint8Array) => boolean, shouldPause: () => boolean): Generator<void> {
    let writeIndex = 0;
    let writeByte = 0;
    let start = 0;
    for (let readIndex = 0; readIndex < this._count; readIndex++) {
      if (readIndex > 0 && (readIndex % STEPS_PER_PAUSE === 0 || shouldPause())) {
        yield;
      }
      // Read before any write: the write index never passes the read index, so this slot is still the original.
      const end = ensureNonNullable(this.ends[readIndex]);
      const trigram = ensureNonNullable(this.trigrams[readIndex]);
      if (shouldKeep(trigram, this.bytes.subarray(start, end))) {
        this.bytes.copyWithin(writeByte, start, end);
        writeByte += end - start;
        this.ends[writeIndex] = writeByte;
        this.trigrams[writeIndex] = trigram;
        this.lastIds[writeIndex] = ensureNonNullable(this.lastIds[readIndex]);
        writeIndex++;
      }
      start = end;
    }
    this._count = writeIndex;
    this.byteLength = writeByte;
  }

  /**
   * Returns one list's bytes, as a view valid until the lists next change.
   *
   * @param index - The list's position.
   * @returns Its encoded ids.
   */
  public getBytes(index: number): Uint8Array {
    return this.bytes.subarray(this.startOf(index), this.ends[index]);
  }

  /**
   * Returns one list's last id.
   *
   * @param index - The list's position.
   * @returns The id.
   */
  public getLastId(index: number): number {
    return ensureNonNullable(this.lastIds[index]);
  }

  /**
   * Returns one list's trigram.
   *
   * @param index - The list's position.
   * @returns The trigram.
   */
  public getTrigram(index: number): number {
    return ensureNonNullable(this.trigrams[index]);
  }

  /**
   * Merges other lists into these, in place, from the back: every id of `added` is above every id here, so a trigram
   * in both gets `added`'s ids after its own. The merged lists never take more room than the two together, and a
   * write never overtakes the read it depends on.
   *
   * @param added - The lists to merge in, encoded from the same `base`.
   * @param base - The segment's first id.
   * @yields Every few thousand lists, so the caller can give the event loop a turn.
   */
  public *mergeFrom(added: PendingPostings, base: number): Generator<void> {
    const totalCount = this._count + added._count;
    const totalBytes = this.byteLength + added.byteLength;
    this.reserve(totalCount, totalBytes);
    let index = this._count - 1;
    let addedIndex = added._count - 1;
    let writeIndex = totalCount - 1;
    let writeByte = totalBytes;
    let steps = 0;
    while (index >= 0 || addedIndex >= 0) {
      if (++steps % STEPS_PER_PAUSE === 0) {
        yield;
      }
      const trigram = index >= 0 ? ensureNonNullable(this.trigrams[index]) : -1;
      const addedTrigram = addedIndex >= 0 ? added.getTrigram(addedIndex) : -1;
      const start = index >= 0 ? this.startOf(index) : 0;
      const end = index >= 0 ? ensureNonNullable(this.ends[index]) : 0;
      if (addedTrigram > trigram) {
        const addedBytes = added.getBytes(addedIndex);
        writeByte -= addedBytes.length;
        this.bytes.set(addedBytes, writeByte);
        this.setEntry(writeIndex, addedTrigram, writeByte + addedBytes.length, added.getLastId(addedIndex));
        addedIndex--;
      } else if (trigram > addedTrigram) {
        writeByte -= end - start;
        this.bytes.copyWithin(writeByte, start, end);
        this.setEntry(writeIndex, trigram, writeByte + end - start, ensureNonNullable(this.lastIds[index]));
        index--;
      } else {
        // The added ids continue this list: only their first delta changes, to count from this list's last id.
        const addedBytes = added.getBytes(addedIndex);
        const firstDelta = readVarint(addedBytes);
        const head = base + firstDelta.value - ensureNonNullable(this.lastIds[index]);
        const tailLength = addedBytes.length - firstDelta.length;
        const length = end - start + varintLength(head) + tailLength;
        writeByte -= length;
        // The new bytes land past the old list's end, so they are written first and the old list moved after.
        this.bytes.set(addedBytes.subarray(firstDelta.length), writeByte + length - tailLength);
        writeVarint(this.bytes, writeByte + end - start, head);
        this.bytes.copyWithin(writeByte, start, end);
        this.setEntry(writeIndex, trigram, writeByte + length, added.getLastId(addedIndex));
        index--;
        addedIndex--;
      }
      writeIndex--;
    }
    // A trigram in both left a gap at the front: move everything down over it.
    const shift = writeIndex + 1;
    this._count = totalCount - shift;
    this.byteLength = totalBytes - writeByte;
    this.trigrams.copyWithin(0, shift, totalCount);
    this.lastIds.copyWithin(0, shift, totalCount);
    for (let position = 0; position < this._count; position++) {
      this.ends[position] = ensureNonNullable(this.ends[position + shift]) - writeByte;
    }
    this.bytes.copyWithin(0, writeByte, totalBytes);
  }

  /**
   * Empties the collection and frees its buffers at once: a segment of CJK notes grows them to tens of MiB, and the
   * next segment regrows them as it needs.
   */
  public release(): void {
    releaseTypedArray(this.bytes);
    releaseTypedArray(this.ends);
    releaseTypedArray(this.lastIds);
    releaseTypedArray(this.trigrams);
    this.bytes = new Uint8Array(MIN_BYTE_CAPACITY);
    this.ends = new Uint32Array(0);
    this.lastIds = new Uint32Array(0);
    this.trigrams = new Float64Array(0);
    this.clear();
  }

  /**
   * Copies the lists out as arrays of exactly their size, and empties the collection, keeping its buffers for the next
   * segment. A copy, not a shrinking `transfer`: V8 keeps the whole allocation behind a transferred buffer, so every
   * stored trigram list held its build buffer's full capacity at rest (2026-12-05).
   *
   * @returns The lists.
   */
  public take(): PendingPostingLists {
    const lists: PendingPostingLists = {
      bytes: this.bytes.slice(0, this.byteLength),
      ends: this.ends.slice(0, this._count),
      trigrams: this.trigrams.slice(0, this._count)
    };
    this.clear();
    return lists;
  }

  /**
   * Returns the lists as views, valid until they next change.
   *
   * @returns The lists, with the last id of each.
   */
  public view(): PendingPostingListsWithLastIds {
    return {
      bytes: this.bytes.subarray(0, this.byteLength),
      ends: this.ends.subarray(0, this._count),
      lastIds: this.lastIds.subarray(0, this._count),
      trigrams: this.trigrams.subarray(0, this._count)
    };
  }

  private reserve(count: number, byteLength: number): void {
    if (count > this.trigrams.length) {
      const capacity = Math.max(count, this.trigrams.length * GROWTH_FACTOR);
      this.trigrams = growTypedArray(this.trigrams, capacity);
      this.ends = growTypedArray(this.ends, capacity);
      this.lastIds = growTypedArray(this.lastIds, capacity);
    }
    if (byteLength > this.bytes.length) {
      this.bytes = growTypedArray(this.bytes, Math.max(byteLength, this.bytes.length * GROWTH_FACTOR));
    }
  }

  private setEntry(index: number, trigram: number, end: number, lastId: number): void {
    this.trigrams[index] = trigram;
    this.ends[index] = end;
    this.lastIds[index] = lastId;
  }

  private startOf(index: number): number {
    return index === 0 ? 0 : ensureNonNullable(this.ends[index - 1]);
  }
}

function readVarint(bytes: Uint8Array): Varint {
  let value = 0;
  let multiplier = 1;
  let length = 0;
  let byte: number;
  do {
    byte = ensureNonNullable(bytes[length++]);
    value += (byte % VARINT_CONTINUATION) * multiplier;
    multiplier *= VARINT_CONTINUATION;
  } while (byte >= VARINT_CONTINUATION);
  return { length, value };
}

function varintLength(value: number): number {
  let length = 1;
  for (let rest = value; rest >= VARINT_CONTINUATION; rest = Math.floor(rest / VARINT_CONTINUATION)) {
    length++;
  }
  return length;
}

function writeVarint(target: Uint8Array, offset: number, value: number): void {
  let position = offset;
  let rest = value;
  while (rest >= VARINT_CONTINUATION) {
    target[position++] = (rest % VARINT_CONTINUATION) + VARINT_CONTINUATION;
    rest = Math.floor(rest / VARINT_CONTINUATION);
  }
  target[position] = rest;
}
