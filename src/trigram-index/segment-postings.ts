/**
 * @file
 *
 * The postings of one segment of file ids, collected in memory before they are written.
 *
 * Each `(trigram, file)` pair is packed into one number, `denseTrigramId * segmentSize + localId`, so sorting the
 * pairs groups them by trigram with the file ids ascending inside each group. The pairs live in a `Uint32Array`
 * while every packed pair fits 32 bits, and move to a `Float64Array` only when a segment has so many distinct
 * trigrams that they no longer do.
 *
 * One collection serves every segment of a build, through {@link SegmentPostings.reset}: its buffers keep the size
 * they grew to, so a build allocates them once instead of once per segment. Freed per segment, they waited for a
 * major garbage collection that a build with little JS heap growth rarely triggers, and the renderer's resident set
 * climbed by a segment's buffers at every segment.
 *
 * Every per-key structure is a typed array: an open-addressing table maps a key to its dense id, and the keys,
 * document frequencies and last-seen ids are indexed by it. Keys of CJK text pass `2^31`, so a `Map` or a JS array
 * held each one as a boxed number; a segment of CJK notes has millions of distinct keys, and those boxes were most
 * of the build's JS heap peak.
 */

/* eslint-disable unicorn/prefer-code-point -- Core's regexes have no `u` flag, so trigrams are UTF-16 code units. */
/* eslint-disable no-bitwise -- An open-addressing hash table: its sizes, masks and hash are bit operations. */

import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';

import { getFoldTable } from './case-folding.ts';
import {
  getShortGramTable,
  packBigram,
  packUnigram
} from './short-grams.ts';
import { packTrigram } from './trigram-query.ts';
import {
  growTypedArray,
  releaseTypedArray
} from './typed-array-growth.ts';

/**
 * One trigram's file ids in a segment.
 */
export interface SegmentPostingRun {
  /**
   * The file ids, ascending. A view over the collection's own buffer, valid until its next
   * {@link SegmentPostings.reset}.
   */
  readonly ids: Uint32Array;
  /**
   * The packed trigram.
   */
  readonly trigram: number;
}

/**
 * Where a segment's postings start and how many ids it holds.
 */
export interface SegmentPostingsConstructorParams {
  /**
   * The first id of the segment.
   */
  readonly segmentBase: number;
  /**
   * The number of ids in a segment.
   */
  readonly segmentSize: number;
}

const EMPTY_KEY = -1;
const GOLDEN_RATIO_32 = 0x9E_37_79_B1;
const GROUP_STEPS_PER_PAUSE = 4096;
const GROWTH_FACTOR = 2;
const HIGH_MIX_32 = 0x85_EB_CA_6B;
const INITIAL_DENSE_CAPACITY = 4096;
const INITIAL_PAIR_CAPACITY = 65_536;
const INITIAL_TABLE_BITS = 13;
const INT32_BITS = 32;
const TRIGRAM_LENGTH = 3;
const UINT32_LIMIT = 0x1_00_00_00_00;

/**
 * Collects the trigrams of the files of one segment.
 */
export class SegmentPostings {
  /**
   * The number of distinct keys collected since the last reset.
   *
   * @returns The key count.
   */
  public get keyCount(): number {
    return this._keyCount;
  }

  /**
   * The number of `(key, file)` pairs collected since the last reset.
   *
   * @returns The pair count.
   */
  public get pairCount(): number {
    return this._pairCount;
  }

  private _keyCount = 0;
  private _pairCount = 0;
  /**
   * Scratch, one slot per dense id: where each bucket starts, while grouping and while yielding the runs. Kept, like
   * every buffer here, so a flush allocates nothing.
   */
  private bucketStarts = new Uint32Array(INITIAL_DENSE_CAPACITY);
  private documentFrequencies = new Uint32Array(INITIAL_DENSE_CAPACITY);
  private readonly foldTable = getFoldTable();
  private isGrouped = false;
  private keys = new Float64Array(INITIAL_DENSE_CAPACITY);
  private lastSeen = new Int32Array(INITIAL_DENSE_CAPACITY).fill(-1);
  private pairs: Float64Array | Uint32Array = new Uint32Array(INITIAL_PAIR_CAPACITY);
  private segmentBase: number;
  private readonly segmentSize: number;
  private readonly shortGramTable = getShortGramTable();
  /**
   * Scratch, one slot per dense id: the keys in ascending order, while yielding the runs.
   */
  private sortedKeys = new Float64Array(INITIAL_DENSE_CAPACITY);
  private tableBits = INITIAL_TABLE_BITS;
  private tableDenseIds = new Int32Array(1 << INITIAL_TABLE_BITS);
  private tableKeys = new Float64Array(1 << INITIAL_TABLE_BITS).fill(EMPTY_KEY);

  /**
   * Creates an empty collection for one segment.
   *
   * @param params - The segment's position.
   */
  public constructor(params: SegmentPostingsConstructorParams) {
    this.segmentBase = params.segmentBase;
    this.segmentSize = params.segmentSize;
  }

  /**
   * Adds the trigrams and CJK short grams (see `short-grams.ts`) of one file's text, folded the way core Search
   * folds case.
   *
   * @param text - The file's text.
   * @param id - The file's id, inside this segment.
   */
  public addText(text: string, id: number): void {
    const localId = id - this.segmentBase;
    if (localId < 0 || localId >= this.segmentSize) {
      throw new RangeError(`File id ${String(id)} is outside its segment`);
    }
    let first = 0;
    let second = 0;
    for (let index = 0; index < text.length; index++) {
      const third = ensureNonNullable(this.foldTable[text.charCodeAt(index)]);
      if (index >= TRIGRAM_LENGTH - 1) {
        this.addPair(this.getDenseId(packTrigram(first, second, third)), localId);
      }
      // A CJK code unit also gets its unigram, and its bigram with a CJK predecessor (code unit 0 is not CJK).
      if (this.shortGramTable[third] === 1) {
        this.addPair(this.getDenseId(packUnigram(third)), localId);
        if (this.shortGramTable[second] === 1) {
          this.addPair(this.getDenseId(packBigram(second, third)), localId);
        }
      }
      first = second;
      second = third;
    }
  }

  /**
   * Calls back with how many files of this segment contain each trigram, with no collection built for them.
   *
   * @param callback - Called once per trigram seen.
   */
  public forEachDocumentFrequency(callback: (trigram: number, frequency: number) => void): void {
    for (let denseId = 0; denseId < this._keyCount; denseId++) {
      callback(ensureNonNullable(this.keys[denseId]), ensureNonNullable(this.documentFrequencies[denseId]));
    }
  }

  /**
   * Returns how many files of this segment contain each trigram.
   *
   * @returns The document frequency of every trigram seen.
   */
  public getDocumentFrequencies(): Map<number, number> {
    const frequencies = new Map<number, number>();
    this.forEachDocumentFrequency((trigram, frequency) => {
      frequencies.set(trigram, frequency);
    });
    return frequencies;
  }

  /**
   * Groups the pairs by trigram, giving the caller a turn every few thousand steps, so a segment's grouping never
   * holds the main thread in one piece. {@link runs} groups at once whatever this has not.
   *
   * @param pause - Called between steps; the grouping waits for it.
   * @returns A promise that resolves once the pairs are grouped.
   */
  public async group(pause: () => Promise<void>): Promise<void> {
    const steps = this.groupSteps();
    while (!steps.next().done) {
      await pause();
    }
  }

  /**
   * Empties the collection and frees its buffers at once, for a build that reads nothing more: they hold tens of MiB.
   * It can still be used after, and grows them again.
   *
   * @param segmentBase - The first id of the next segment, if any.
   */
  public release(segmentBase: number): void {
    for (const array of [this.bucketStarts, this.documentFrequencies, this.keys, this.lastSeen, this.pairs, this.sortedKeys, this.tableDenseIds, this.tableKeys]) {
      releaseTypedArray(array);
    }
    this.bucketStarts = new Uint32Array(INITIAL_DENSE_CAPACITY);
    this.documentFrequencies = new Uint32Array(INITIAL_DENSE_CAPACITY);
    this.keys = new Float64Array(INITIAL_DENSE_CAPACITY);
    this.lastSeen = new Int32Array(INITIAL_DENSE_CAPACITY).fill(-1);
    this.pairs = new Uint32Array(INITIAL_PAIR_CAPACITY);
    this.sortedKeys = new Float64Array(INITIAL_DENSE_CAPACITY);
    this.tableBits = INITIAL_TABLE_BITS;
    this.tableDenseIds = new Int32Array(1 << INITIAL_TABLE_BITS);
    this.tableKeys = new Float64Array(1 << INITIAL_TABLE_BITS).fill(EMPTY_KEY);
    this._keyCount = 0;
    this.reset(segmentBase);
  }

  /**
   * Empties the collection for another segment, keeping its buffers.
   *
   * @param segmentBase - The first id of the next segment.
   */
  public reset(segmentBase: number): void {
    this.segmentBase = segmentBase;
    this._pairCount = 0;
    this.isGrouped = false;
    this.tableKeys.fill(EMPTY_KEY);
    this.lastSeen.fill(-1, 0, this._keyCount);
    this.documentFrequencies.fill(0, 0, this._keyCount);
    this._keyCount = 0;
  }

  /**
   * Yields one run per trigram, in ascending trigram order, its file ids ascending. Call once per segment, after every
   * text is added. The order lets a caller merge the runs into a sorted list in one pass.
   *
   * @yields Each trigram with its file ids.
   */
  public *runs(): Generator<SegmentPostingRun> {
    const steps = this.groupSteps();
    while (!steps.next().done) {
      // Grouped in one piece: the caller did not group first.
    }
    const pairs = this.pairs;
    const keyCount = this._keyCount;
    // Where each dense id's bucket starts: the grouping laid the buckets out in dense id order.
    const starts = this.bucketStarts;
    let offset = 0;
    for (let denseId = 0; denseId < keyCount; denseId++) {
      starts[denseId] = offset;
      offset += ensureNonNullable(this.documentFrequencies[denseId]);
    }
    const sortedKeys = this.sortedKeys.subarray(0, keyCount);
    sortedKeys.set(this.keys.subarray(0, keyCount));
    sortedKeys.sort();
    for (const trigram of sortedKeys) {
      const denseId = this.findDenseId(trigram);
      const start = ensureNonNullable(starts[denseId]);
      const end = start + ensureNonNullable(this.documentFrequencies[denseId]);
      // Files are read concurrently, so a bucket's ids can arrive out of order; it is small, so sorting it is cheap.
      const run = pairs.subarray(start, end).sort();
      for (let index = 0; index < run.length; index++) {
        run[index] = this.segmentBase + (ensureNonNullable(run[index]) % this.segmentSize);
      }
      // Packed pairs in 32 bits turn into their file ids in place, so a run is a view and the ids cost no copy.
      const ids = run instanceof Uint32Array ? run : Uint32Array.from(run);
      yield { ids, trigram };
    }
  }

  private addPair(denseId: number, localId: number): void {
    if (this.lastSeen[denseId] === localId) {
      return;
    }
    this.lastSeen[denseId] = localId;
    this.documentFrequencies[denseId] = ensureNonNullable(this.documentFrequencies[denseId]) + 1;
    if (this._pairCount === this.pairs.length) {
      this.pairs = this.copyPairs(this.pairs.length * GROWTH_FACTOR, this.pairs instanceof Float64Array);
    }
    this.pairs[this._pairCount++] = denseId * this.segmentSize + localId;
  }

  private copyPairs(capacity: number, isWide: boolean): Float64Array | Uint32Array {
    if (isWide === this.pairs instanceof Float64Array) {
      // The old store is freed at once, not left for a full collection: a segment's pairs grow to tens of MiB.
      return growTypedArray(this.pairs, capacity);
    }
    const copy = new Float64Array(capacity);
    copy.set(this.pairs.subarray(0, this._pairCount));
    return copy;
  }

  /**
   * Returns the dense id of a key already in the table.
   *
   * @param key - The key.
   * @returns Its dense id.
   */
  private findDenseId(key: number): number {
    const mask = (1 << this.tableBits) - 1;
    let slot = hashKey(key, this.tableBits);
    while (this.tableKeys[slot] !== key) {
      slot = (slot + 1) & mask;
    }
    return ensureNonNullable(this.tableDenseIds[slot]);
  }

  private getDenseId(trigram: number): number {
    const mask = (1 << this.tableBits) - 1;
    let slot = hashKey(trigram, this.tableBits);
    for (;;) {
      const key = this.tableKeys[slot];
      if (key === trigram) {
        return ensureNonNullable(this.tableDenseIds[slot]);
      }
      if (key === EMPTY_KEY) {
        break;
      }
      slot = (slot + 1) & mask;
    }
    const denseId = this._keyCount++;
    this.tableKeys[slot] = trigram;
    this.tableDenseIds[slot] = denseId;
    if (denseId >= this.keys.length) {
      this.growDenseArrays();
    }
    this.keys[denseId] = trigram;
    // Kept at most half full, so a probe stays short.
    if (this._keyCount * GROWTH_FACTOR > this.tableKeys.length) {
      this.growTable();
    }
    if (!(this.pairs instanceof Float64Array) && (denseId + 1) * this.segmentSize > UINT32_LIMIT) {
      this.pairs = this.copyPairs(this.pairs.length, true);
    }
    return denseId;
  }

  /**
   * Groups the pairs in place by their dense trigram id (an American flag sort, whose bucket sizes are the document
   * frequencies already counted), and yields every {@link GROUP_STEPS_PER_PAUSE} steps. One `sort()` of a segment's
   * pairs, about 12 million on a segment of 8,192 notes, held the main thread for about a second.
   *
   * @yields Between steps; nothing.
   */
  private *groupSteps(): Generator<void> {
    if (this.isGrouped) {
      return;
    }
    const pairs = this.pairs;
    const denseCount = this._keyCount;
    // The first slot of each bucket not yet holding one of its own pairs.
    const next = this.bucketStarts;
    let offset = 0;
    for (let denseId = 0; denseId < denseCount; denseId++) {
      next[denseId] = offset;
      offset += ensureNonNullable(this.documentFrequencies[denseId]);
    }
    let steps = 0;
    let end = 0;
    for (let denseId = 0; denseId < denseCount; denseId++) {
      end += ensureNonNullable(this.documentFrequencies[denseId]);
      // Every pair of an earlier bucket is already home, so a pair found here belongs here or to a later bucket.
      let position = ensureNonNullable(next[denseId]);
      while (position < end) {
        if (++steps % GROUP_STEPS_PER_PAUSE === 0) {
          yield;
        }
        const pair = ensureNonNullable(pairs[position]);
        const target = Math.floor(pair / this.segmentSize);
        if (target === denseId) {
          position++;
          continue;
        }
        const slot = ensureNonNullable(next[target]);
        next[target] = slot + 1;
        pairs[position] = ensureNonNullable(pairs[slot]);
        pairs[slot] = pair;
      }
    }
    this.isGrouped = true;
  }

  private growDenseArrays(): void {
    const oldCapacity = this.keys.length;
    const capacity = oldCapacity * GROWTH_FACTOR;
    this.keys = growTypedArray(this.keys, capacity);
    this.lastSeen = growTypedArray(this.lastSeen, capacity).fill(-1, oldCapacity);
    this.documentFrequencies = growTypedArray(this.documentFrequencies, capacity);
    this.bucketStarts = growTypedArray(this.bucketStarts, capacity);
    this.sortedKeys = growTypedArray(this.sortedKeys, capacity);
  }

  private growTable(): void {
    this.tableBits++;
    const mask = (1 << this.tableBits) - 1;
    this.tableKeys = new Float64Array(1 << this.tableBits).fill(EMPTY_KEY);
    this.tableDenseIds = new Int32Array(1 << this.tableBits);
    for (let denseId = 0; denseId < this._keyCount; denseId++) {
      const key = ensureNonNullable(this.keys[denseId]);
      let slot = hashKey(key, this.tableBits);
      while (this.tableKeys[slot] !== EMPTY_KEY) {
        slot = (slot + 1) & mask;
      }
      this.tableKeys[slot] = key;
      this.tableDenseIds[slot] = denseId;
    }
  }
}

/**
 * Hashes a key below `2^53` to a table slot: both 32-bit halves mixed by multiplication, the top bits kept.
 *
 * @param key - The key, a non-negative integer.
 * @param bits - The table's size in bits.
 * @returns The slot.
 */
function hashKey(key: number, bits: number): number {
  const low = key >>> 0;
  const high = Math.floor(key / UINT32_LIMIT);
  return Math.imul(low ^ Math.imul(high, HIGH_MIX_32), GOLDEN_RATIO_32) >>> (INT32_BITS - bits);
}

/* eslint-enable no-bitwise -- End of the hash table section. */
/* eslint-enable unicorn/prefer-code-point -- End of the file-wide UTF-16 code unit section. */
