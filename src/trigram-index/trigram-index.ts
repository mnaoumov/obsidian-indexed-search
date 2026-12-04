/**
 * @file
 *
 * The persistent trigram index: which files can contain which trigrams, kept in IndexedDB outside the heap.
 *
 * Every file gets an integer id. Ids are handed out in ascending order and never reused, and they are grouped
 * into segments of `segmentSize`. The postings of one trigram in one segment are delta varints: a short list sits
 * inline in the segment's trigram record, which the index keeps in memory, and a longer one is a record of its own,
 * so a query reads at most one record per trigram per segment and never loads anything else.
 *
 * A changed file is indexed again under a NEW id at the end; its old id dies the moment the file's record names
 * the new one. A dead id maps to no path, so whatever postings still name it can only ever add nothing. That makes
 * every write crash-safe by ordering alone: ids are reserved in the metadata first, the posting records are written
 * next, then the segment's trigram record that names them and holds the inline lists, and the file records last. A
 * kill at any point leaves postings for ids nobody names, or records no trigram record names, never a file recorded
 * as indexed without its postings. A segment whose trigram record is missing or damaged counts every one of its
 * files as a candidate until it is rebuilt from its files.
 *
 * Every answer is a SUPERSET of the files that can match. An id the index wrongly includes costs a file read; one
 * it wrongly excluded would be a missing search result, so every uncertain case includes.
 */

import type { LocalDataStore } from '@mnaoumov/obsidian-lib/data-stores/local-data-store';

import { yieldToEventLoop } from '@mnaoumov/typescript-lib/event-loop-turn';
import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';

import type { SegmentPostingRun } from './segment-postings.ts';
import type { TrigramQuery } from './trigram-query.ts';

import { PostingCache } from './posting-cache.ts';
import {
  decodeCheckedPostings,
  decodePostings,
  encodePostings,
  evaluateQuery,
  isTypedArray,
  unite
} from './postings.ts';
import { SegmentPostings } from './segment-postings.ts';
import { collectTrigrams } from './trigram-query.ts';

/**
 * A file the index is asked about, with the stats observed before its text is read.
 */
export interface IndexedFileStat {
  /**
   * Last modification time, in milliseconds.
   */
  readonly mtime: number;
  /**
   * The vault-relative path.
   */
  readonly path: string;
  /**
   * Size in bytes.
   */
  readonly size: number;
}

/**
 * Reads one file's text, or returns `null` when the file is gone or unreadable.
 */
export type ReadIndexedFile = (file: IndexedFileStat) => Promise<null | string>;

/**
 * Looks up a file's current stats, or returns `null` when it is gone.
 */
export type StatIndexedFile = (path: string) => IndexedFileStat | null;

/**
 * Where the index keeps its records, and how it builds them.
 */
export interface TrigramIndexConstructorParams {
  /**
   * A trigram in at least this share of the files indexed in one pass is stored as "every file", with no list.
   *
   * @default 0.9
   */
  readonly commonShare?: number;
  /**
   * A segment is rebuilt when at least this share of its ids is dead.
   *
   * @default 0.25
   */
  readonly compactShare?: number;
  /**
   * The store of the metadata and the per-file records.
   */
  readonly filesStore: LocalDataStore;
  /**
   * A posting list of at most this many encoded bytes is kept inline in its segment's trigram record instead of a
   * record of its own.
   *
   * @default 32
   */
  readonly inlinePostingBytes?: number;
  /**
   * How many per-path file records may wait in the journal before they are folded into the packed record of
   * each segment. A restart reads every one of them, so the bound keeps it a handful of reads.
   *
   * @default 512
   */
  readonly journalLimit?: number;
  /**
   * Receives one line for each notable event: a full-scan fallback, a damaged record, a rebuild.
   */
  readonly log: (message: string) => void;
  /**
   * The fewest files a pass must have indexed before a trigram can be called common.
   *
   * @default 1024
   */
  readonly minCommonFiles?: number;
  /**
   * How many file ids the decoded posting lists kept in memory between searches hold at most; 4 bytes each.
   *
   * @default 2097152
   */
  readonly postingCacheIds?: number;
  /**
   * The store of the posting records and each segment's trigram list.
   */
  readonly postingsStore: LocalDataStore;
  /**
   * How many files are read at once.
   *
   * @default 4
   */
  readonly readConcurrency?: number;
  /**
   * Files per segment.
   *
   * @default 8192
   */
  readonly segmentSize?: number;
  /**
   * How long a build or rebuild works before it gives the event loop a turn, in milliseconds.
   *
   * Reads `cachedRead` answers from memory resolve at once, so without a turn the reads and the trigram collection of
   * a whole segment run as one chain of microtasks, and the window stops answering for that long.
   *
   * @default 16
   */
  readonly sliceMilliseconds?: number;
  /**
   * How many file ids, summed over its posting records, one transaction writes at most. Long lists make a
   * batch of {@link writeBatchSize} records large, so this bounds the bytes a write holds as well.
   *
   * @default 262144
   */
  readonly writeBatchIds?: number;
  /**
   * How many posting records are written per transaction. Bounding it bounds the memory a write holds.
   *
   * @default 1024
   */
  readonly writeBatchSize?: number;
}

/**
 * What the index knows about one indexed file.
 */
interface FileEntry {
  readonly id: number;
  readonly mtime: number;
  readonly size: number;
}

interface IndexedText {
  readonly entry: FileEntry;
  readonly path: string;
}

/**
 * One segment's trigrams, as its `t:<segment>` record holds them and as the index keeps them in memory. A short
 * posting list is stored inline here rather than as a record of its own: every record put leaves garbage outside
 * the JS heap that only a full collection frees, and most lists are a few bytes.
 */
interface SegmentTrigrams {
  /**
   * The trigrams whose posting list is inline, ascending.
   */
  readonly inline: Float64Array;
  /**
   * The inline posting lists, concatenated in the order of {@link inline}.
   */
  readonly inlineBytes: Uint8Array;
  /**
   * Where each inline list ends in {@link inlineBytes}; it starts where the previous one ends.
   */
  readonly inlineEnds: Uint32Array;
  /**
   * The trigrams whose posting list is a `p:` record of its own, ascending.
   */
  readonly records: Float64Array;
}

interface StoredMeta {
  readonly commonTrigrams: Float64Array;
  readonly nextId: number;
  readonly segmentSize: number;
  readonly version: number;
}

/**
 * The live files of one segment, packed into one record: four parallel lists in ascending id order.
 */
interface StoredSegmentFiles {
  readonly ids: Float64Array;
  readonly mtimes: Float64Array;
  readonly paths: readonly string[];
  readonly sizes: Float64Array;
}

const DEFAULT_COMMON_SHARE = 0.9;
const DEFAULT_COMPACT_SHARE = 0.25;
const DEFAULT_JOURNAL_LIMIT = 512;
const DEFAULT_MIN_COMMON_FILES = 1024;
// 8 MiB of ids: a query's lists are a few KiB to a few hundred KiB, so this keeps every list a typed query reads.
const DEFAULT_POSTING_CACHE_IDS = 2_097_152;
const DEFAULT_READ_CONCURRENCY = 4;
const DEFAULT_SEGMENT_SIZE = 8192;
// One frame at 60 Hz.
const DEFAULT_SLICE_MILLISECONDS = 16;
const DEFAULT_WRITE_BATCH_IDS = 262_144;
const DEFAULT_WRITE_BATCH_SIZE = 1024;
const FILE_KEY_PREFIX = 'f:';
const HALF_DIVISOR = 2;
const KEY_RADIX = 36;
const META_KEY = 'meta';
// A list of up to 32 bytes is 81% of the records on the 37,000-note corpus (2026-12-04).
const DEFAULT_INLINE_POSTING_BYTES = 32;
const EMPTY_SEGMENT_TRIGRAMS: SegmentTrigrams = {
  inline: new Float64Array(0),
  inlineBytes: new Uint8Array(0),
  inlineEnds: new Uint32Array(0),
  records: new Float64Array(0)
};
// Version 2 adds the CJK short grams (`short-grams.ts`): a version 1 index lacks them, so it must not be read.
// Version 3 keeps short posting lists inline in the segment's trigram record.
const SCHEMA_VERSION = 3;
const SEGMENT_FILES_KEY_PREFIX = 's:';

/**
 * The trigram index over a set of files.
 */
export class TrigramIndex {
  private readonly commonShare: number;
  private commonTrigrams = new Set<number>();
  private readonly compactedDeadCounts: number[] = [];
  private readonly compactShare: number;
  private readonly damagedSegments = new Set<number>();
  private readonly dirtySegments = new Set<number>();
  private readonly entries = new Map<string, FileEntry>();
  private readonly filesStore: LocalDataStore;
  private readonly inlinePostingBytes: number;
  private isClosed = false;
  private readonly journalLimit: number;
  private readonly journalPaths = new Set<string>();
  private readonly log: (message: string) => void;
  private readonly minCommonFiles: number;
  private nextId = 0;
  private readonly paths = new Map<number, string>();
  private readonly postingCache: PostingCache;
  private readonly postingsStore: LocalDataStore;
  /**
   * Bumped, with the posting cache cleared, after every write to the posting records.
   */
  private postingsVersion = 0;
  private readonly readConcurrency: number;
  private readonly segmentSize: number;
  private readonly segmentTrigrams: (null | SegmentTrigrams)[] = [];
  private readonly sliceMilliseconds: number;
  private sliceStart = 0;
  private tail: Promise<unknown> = noopAsync();
  private readonly writeBatchIds: number;
  private readonly writeBatchSize: number;
  /**
   * Creates an index over two stores; call {@link load} before anything else.
   *
   * @param params - The stores and the build settings.
   */
  public constructor(params: TrigramIndexConstructorParams) {
    this.commonShare = params.commonShare ?? DEFAULT_COMMON_SHARE;
    this.compactShare = params.compactShare ?? DEFAULT_COMPACT_SHARE;
    this.filesStore = params.filesStore;
    this.inlinePostingBytes = params.inlinePostingBytes ?? DEFAULT_INLINE_POSTING_BYTES;
    this.journalLimit = params.journalLimit ?? DEFAULT_JOURNAL_LIMIT;
    this.log = params.log;
    this.minCommonFiles = params.minCommonFiles ?? DEFAULT_MIN_COMMON_FILES;
    this.postingsStore = params.postingsStore;
    this.postingCache = new PostingCache({ maxIds: params.postingCacheIds ?? DEFAULT_POSTING_CACHE_IDS });
    this.readConcurrency = params.readConcurrency ?? DEFAULT_READ_CONCURRENCY;
    this.segmentSize = params.segmentSize ?? DEFAULT_SEGMENT_SIZE;
    this.sliceMilliseconds = params.sliceMilliseconds ?? DEFAULT_SLICE_MILLISECONDS;
    this.writeBatchIds = params.writeBatchIds ?? DEFAULT_WRITE_BATCH_IDS;
    this.writeBatchSize = params.writeBatchSize ?? DEFAULT_WRITE_BATCH_SIZE;
  }

  /**
   * Returns the paths of the indexed files a query may match.
   *
   * @param query - The trigram query.
   * @returns The paths, or `null` when the query narrows nothing and every file is a candidate.
   */
  public async candidates(query: TrigramQuery): Promise<null | Set<string>> {
    const trigrams = [...collectTrigrams(query)].filter((trigram) => !this.commonTrigrams.has(trigram));
    const segmentCount = this.getSegmentCount();
    const postings = new Map<number, null | Uint32Array>();
    const unknownSegments = new Set<number>();
    for (let segment = 0; segment < segmentCount; segment++) {
      if (this.segmentTrigrams[segment] === null) {
        unknownSegments.add(segment);
      }
    }
    for (const trigram of this.commonTrigrams) {
      postings.set(trigram, null);
    }
    await Promise.all(trigrams.map(async (trigram) => {
      const cached = this.postingCache.get(trigram);
      if (cached) {
        postings.set(trigram, cached);
        return;
      }
      const version = this.postingsVersion;
      const damagedSegments = new Set<number>();
      const lists = await Promise.all(
        Array.from({ length: segmentCount }, async (_, segment) => this.readPostings(trigram, segment, damagedSegments))
      );
      let ids: Uint32Array = new Uint32Array(0);
      for (const list of lists) {
        ids = unite(ids, list);
      }
      postings.set(trigram, ids);
      for (const segment of damagedSegments) {
        unknownSegments.add(segment);
      }
      // A write since the reads began may have changed the list, so only a list read wholly between writes is kept.
      if (damagedSegments.size === 0 && version === this.postingsVersion) {
        this.postingCache.set(trigram, ids);
      }
    }));
    let ids = evaluateQuery(query, postings);
    if (ids === null) {
      this.log('The query needs no trigram every match must contain, so core Search scans every file.');
      return null;
    }
    for (const segment of unknownSegments) {
      ids = unite(ids, this.getLiveIds(segment));
    }
    const paths = new Set<string>();
    for (const id of ids) {
      const path = this.paths.get(id);
      if (path !== undefined) {
        paths.add(path);
      }
    }
    return paths;
  }

  /**
   * Closes both stores. Writes still queued fail, and lose nothing a later {@link sync} does not redo.
   */
  public close(): void {
    this.isClosed = true;
    this.filesStore.close();
    this.postingsStore.close();
  }

  /**
   * Returns how many files are indexed.
   *
   * @returns The count of file records.
   */
  public getIndexedFileCount(): number {
    return this.entries.size;
  }

  /**
   * Waits for every queued write.
   *
   * @returns A promise that settles once the queue is empty.
   */
  public async idle(): Promise<void> {
    let tail: Promise<unknown>;
    do {
      tail = this.tail;
      // `enqueue` keeps the tail from ever rejecting.
      await tail;
    } while (tail !== this.tail);
  }

  /**
   * Tells whether a file's postings are current, so that the index may exclude it.
   *
   * @param file - The file with its current stats.
   * @returns Whether its record matches those stats.
   */
  public isIndexed(file: IndexedFileStat): boolean {
    const entry = this.entries.get(file.path);
    return entry?.mtime === file.mtime && entry.size === file.size;
  }

  /**
   * Reads the metadata, the file records and each segment's trigram list. Damaged parts are dropped or marked for
   * a rebuild; damaged metadata clears the whole index.
   *
   * @returns A promise that resolves once the index is usable.
   */
  public async load(): Promise<void> {
    await this.enqueue(async () => {
      this.entries.clear();
      this.paths.clear();
      this.damagedSegments.clear();
      this.dirtySegments.clear();
      this.journalPaths.clear();
      this.segmentTrigrams.length = 0;
      this.compactedDeadCounts.length = 0;
      this.invalidatePostings();
      // One read of the whole store: the metadata, one packed record per segment and the journal.
      const records = await this.filesStore.entries();
      const meta = parseMeta(records.find(([key]) => key === META_KEY)?.[1]);
      if (meta?.segmentSize !== this.segmentSize) {
        if (records.length > 0) {
          this.log('The trigram index metadata is missing, damaged or from another version; rebuilding the index.');
        }
        await this.clearStores();
        return;
      }
      this.nextId = meta.nextId;
      this.commonTrigrams = new Set(meta.commonTrigrams);
      await this.loadFileRecords(records);
      await this.loadSegmentTrigrams();
    });
  }

  /**
   * Rebuilds the segments that are damaged or mostly dead, from their files' current text.
   *
   * @param read - Reads one file's text.
   * @param stat - Looks up a file's current stats.
   * @returns A promise that resolves once every such segment is rebuilt.
   */
  public async maintain(read: ReadIndexedFile, stat: StatIndexedFile): Promise<void> {
    await this.enqueue(async () => {
      for (let segment = 0; segment < this.getSegmentCount(); segment++) {
        if (this.damagedSegments.has(segment) || this.isMostlyDead(segment)) {
          await this.rebuildSegment(segment, read, stat);
        }
      }
    });
  }

  /**
   * Forgets deleted files.
   *
   * @param paths - The deleted files' paths.
   * @returns A promise that resolves once the deletion commits.
   */
  public async remove(paths: readonly string[]): Promise<void> {
    await this.enqueue(async () => {
      await this.removeEntries(paths);
    });
  }

  /**
   * Moves a file's record to its new path; its text, and so its postings, did not change.
   *
   * @param oldPath - The path before the rename.
   * @param newPath - The path after it.
   * @returns A promise that resolves once the move commits.
   */
  public async rename(oldPath: string, newPath: string): Promise<void> {
    await this.enqueue(async () => {
      const entry = this.entries.get(oldPath);
      if (!entry) {
        return;
      }
      this.forget(oldPath);
      this.forget(newPath);
      this.remember(newPath, entry);
      await this.commitFileChanges([oldPath, newPath]);
    });
  }

  /**
   * Returns the files a query may match: every file the index cannot vouch for, and every indexed one whose
   * postings it does not rule out.
   *
   * @typeParam TFile - The caller's file type.
   * @param files - The files to choose from, with their current stats.
   * @param query - The trigram query.
   * @returns The candidates, in the order given.
   */
  public async selectCandidates<TFile extends IndexedFileStat>(files: readonly TFile[], query: TrigramQuery): Promise<TFile[]> {
    const paths = await this.candidates(query);
    return paths === null ? [...files] : files.filter((file) => !this.isIndexed(file) || paths.has(file.path));
  }

  /**
   * Brings the index in line with the files there are: forgets the ones that are gone, and indexes the new and
   * changed ones.
   *
   * @param files - Every file to index, with its current stats.
   * @param read - Reads one file's text.
   * @returns A promise that resolves once every file is indexed.
   */
  public async sync(files: readonly IndexedFileStat[], read: ReadIndexedFile): Promise<void> {
    await this.enqueue(async () => {
      const present = new Set(files.map((file) => file.path));
      await this.removeEntries([...this.entries.keys()].filter((path) => !present.has(path)));
      await this.indexFiles(files.filter((file) => !this.isIndexed(file)), read);
    });
  }

  /**
   * Indexes files that were created or changed.
   *
   * @param files - The files with their current stats.
   * @param read - Reads one file's text.
   * @returns A promise that resolves once they are indexed.
   */
  public async update(files: readonly IndexedFileStat[], read: ReadIndexedFile): Promise<void> {
    await this.enqueue(async () => {
      await this.indexFiles(files.filter((file) => !this.isIndexed(file)), read);
    });
  }

  /**
   * Adds a segment's new postings: a short list goes inline into the segment's trigram record, a long one into its
   * own record, read and extended when the trigram already has one. The trigram record is written after every
   * posting record and before the file records, so it names only records that are complete, and an inline list
   * never holds an id whose file is not recorded yet.
   *
   * @param segment - The segment.
   * @param postings - The segment's new postings.
   * @param isNewSegment - Whether the segment held nothing before.
   * @returns A promise that resolves once the postings and the trigram record are written.
   */
  private async appendPostings(segment: number, postings: SegmentPostings, isNewSegment: boolean): Promise<void> {
    const segmentBase = segment * this.segmentSize;
    const existing = isNewSegment ? EMPTY_SEGMENT_TRIGRAMS : this.segmentTrigrams[segment];
    if (!existing) {
      // An unknown list stays unknown: writing a partial one would claim the segment holds nothing else.
      this.segmentTrigrams[segment] = null;
      this.damagedSegments.add(segment);
      return;
    }
    const inline = toInlineMap(existing);
    const records = new Set(existing.records);
    let isChanged = isNewSegment;
    let batch: SegmentPostingRun[] = [];
    let batchIds = 0;
    const flush = async (runs: readonly SegmentPostingRun[]): Promise<void> => {
      const entries = await Promise.all(runs.map(async (run): Promise<[string, Uint8Array]> => {
        const key = toPostingKey(run.trigram, segment);
        if (!hasTrigram(existing.records, run.trigram)) {
          return [key, ensureNonNullable(inline.get(run.trigram))];
        }
        const stored = await this.postingsStore.get(key);
        if (stored === undefined) {
          return [key, encodePostings(run.ids, segmentBase)];
        }
        const storedIds = decodeCheckedPostings({ bytes: stored, maxExclusive: segmentBase + this.segmentSize, min: segmentBase });
        if (storedIds === null || !isTypedArray(stored, 'Uint8Array')) {
          await this.markDamaged(segment, `posting record ${key}`);
          return [key, encodePostings(run.ids, segmentBase)];
        }
        // Every new id is above every stored one, so the new deltas simply continue the stored list.
        return [key, concatBytes(stored, encodePostings(run.ids, storedIds.at(-1) ?? segmentBase))];
      }));
      for (const run of runs) {
        inline.delete(run.trigram);
      }
      await this.postingsStore.commit({ entries });
      this.invalidatePostings();
    };
    await postings.group(this.pause);
    for (const run of postings.runs()) {
      if (this.commonTrigrams.has(run.trigram)) {
        continue;
      }
      // Taking a run sorts its ids, and encoding it is work too.
      await this.yieldWhenBusy();
      if (!records.has(run.trigram)) {
        // Every new id is above every stored one, so the new deltas simply continue an inline list.
        const stored = inline.get(run.trigram);
        const bytes = stored ? concatBytes(stored, encodePostings(run.ids, lastPostingId(stored, segmentBase))) : encodePostings(run.ids, segmentBase);
        isChanged = true;
        inline.set(run.trigram, bytes);
        if (bytes.length <= this.inlinePostingBytes) {
          continue;
        }
        // Too long to stay inline: the whole list moves to a record of its own.
        records.add(run.trigram);
      }
      batch.push(run);
      batchIds += run.ids.length;
      if (batch.length < this.writeBatchSize && batchIds < this.writeBatchIds) {
        continue;
      }

      await flush(batch);
      batch = [];
      batchIds = 0;
    }
    if (batch.length > 0) {
      await flush(batch);
    }
    // A damaged posting record found on the way leaves the segment unknown, and its trigram record deleted.
    if (!isChanged || this.segmentTrigrams[segment] === null) {
      return;
    }
    const packed = packSegmentTrigrams(inline, records);
    await this.postingsStore.set(toSegmentKey(segment), packed);
    this.segmentTrigrams[segment] = packed;
    this.invalidatePostings();
  }

  /**
   * Applies the journal over the files loaded from the segment records: every journal record is newer.
   *
   * @param journal - The per-path records, a `null` value for a removed path.
   * @param damagedKeys - Receives the keys of the records that do not parse.
   */
  private applyJournal(journal: readonly (readonly [string, unknown])[], damagedKeys: string[]): void {
    const journalIds = new Set<number>();
    for (const [key, value] of journal) {
      const path = key.slice(FILE_KEY_PREFIX.length);
      this.forget(path);
      if (value === null) {
        this.journalPaths.add(path);
        continue;
      }
      const entry = parseFileEntry(value, this.nextId);
      if (!entry || journalIds.has(entry.id)) {
        damagedKeys.push(key);
        continue;
      }
      journalIds.add(entry.id);
      this.journalPaths.add(path);
      // A rename journals the new path under the old id while the segment record still names the old path.
      const holder = this.paths.get(entry.id);
      if (holder !== undefined) {
        this.forget(holder);
      }
      this.remember(path, entry);
    }
  }

  private async clearStores(): Promise<void> {
    await this.filesStore.clear();
    await this.postingsStore.clear();
    this.invalidatePostings();
    this.commonTrigrams = new Set();
    this.dirtySegments.clear();
    this.journalPaths.clear();
    this.nextId = 0;
    await this.saveMeta();
  }

  /**
   * Persists the in-memory records of some paths: as journal records while the journal has room, otherwise by
   * folding the whole journal into the packed segment records. Either way it is one transaction.
   *
   * @param paths - The paths whose records changed, removed ones included.
   * @returns A promise that resolves once the change commits.
   */
  private async commitFileChanges(paths: readonly string[]): Promise<void> {
    if (paths.length === 0) {
      return;
    }
    const addedCount = paths.filter((path) => !this.journalPaths.has(path)).length;
    if (this.journalPaths.size + addedCount > this.journalLimit) {
      await this.foldJournal([]);
      return;
    }
    // A removed path keeps a `null` record, which hides whatever entry a segment record still holds for it.
    await this.filesStore.commit({ entries: paths.map((path) => [toFileKey(path), this.entries.get(path) ?? null]) });
    for (const path of paths) {
      this.journalPaths.add(path);
    }
  }

  private async commitRemovals(store: LocalDataStore, keys: readonly string[]): Promise<void> {
    for (let start = 0; start < keys.length; start += this.writeBatchSize) {
      await store.commit({ entries: [], removedKeys: keys.slice(start, start + this.writeBatchSize) });
    }
    // Only the posting records need it, and clearing the cache after a files-store removal costs one re-read.
    this.invalidatePostings();
  }

  private async enqueue<T>(operation: () => Promise<T>): Promise<T> {
    // The tail never rejects, so an operation runs after the previous one whether that one failed or not.
    const run = this.tail.then(operation);
    this.tail = run.catch(() => undefined);
    return await run;
  }

  private async findCommonTrigrams(frequencies: Map<number, number>, processedCount: number, segment: number): Promise<void> {
    if (processedCount < this.minCommonFiles) {
      return;
    }
    const threshold = this.commonShare * processedCount;
    const found: number[] = [];
    for (const [trigram, frequency] of frequencies) {
      if (frequency >= threshold && !this.commonTrigrams.has(trigram)) {
        found.push(trigram);
      }
    }
    if (found.length === 0) {
      return;
    }
    for (const trigram of found) {
      this.commonTrigrams.add(trigram);
    }
    // The metadata goes first: once a trigram is common its records are never read, so deleting them after is safe.
    await this.saveMeta();
    const removedKeys: string[] = [];
    for (const trigram of found) {
      for (let earlierSegment = 0; earlierSegment < segment; earlierSegment++) {
        removedKeys.push(toPostingKey(trigram, earlierSegment));
      }
    }
    await this.commitRemovals(this.postingsStore, removedKeys);
  }

  /**
   * Writes the packed record of every segment whose files changed since the last fold, and deletes the whole
   * journal, in one transaction.
   *
   * @param removedKeys - Further keys to delete in the same transaction.
   * @returns A promise that resolves once the fold commits.
   */
  private async foldJournal(removedKeys: readonly string[]): Promise<void> {
    const segmentFiles = new Map<number, [number, string][]>();
    for (const segment of this.dirtySegments) {
      segmentFiles.set(segment, []);
    }
    for (const [id, path] of this.paths) {
      segmentFiles.get(this.getSegment(id))?.push([id, path]);
    }
    const entries: [string, StoredSegmentFiles][] = [];
    const keys = [...removedKeys, ...[...this.journalPaths].map((path) => toFileKey(path))];
    for (const [segment, files] of segmentFiles) {
      if (files.length === 0) {
        keys.push(toSegmentFilesKey(segment));
        continue;
      }
      files.sort(([left], [right]) => left - right);
      entries.push([toSegmentFilesKey(segment), {
        ids: Float64Array.from(files, ([id]) => id),
        mtimes: Float64Array.from(files, ([, path]) => ensureNonNullable(this.entries.get(path)).mtime),
        paths: files.map(([, path]) => path),
        sizes: Float64Array.from(files, ([, path]) => ensureNonNullable(this.entries.get(path)).size)
      }]);
    }
    await this.filesStore.commit({ entries, removedKeys: keys });
    this.dirtySegments.clear();
    this.journalPaths.clear();
  }

  private forget(path: string): void {
    const entry = this.entries.get(path);
    if (!entry) {
      return;
    }

    this.entries.delete(path);
    this.paths.delete(entry.id);
    this.dirtySegments.add(this.getSegment(entry.id));
  }

  private getDeadCount(segment: number): number {
    const segmentBase = segment * this.segmentSize;
    const allocated = Math.min(this.nextId, segmentBase + this.segmentSize) - segmentBase;
    return allocated - this.getLiveIds(segment).length;
  }

  private getLiveIds(segment: number): Uint32Array {
    const segmentBase = segment * this.segmentSize;
    const ids: number[] = [];
    for (const id of this.paths.keys()) {
      if (id >= segmentBase && id < segmentBase + this.segmentSize) {
        ids.push(id);
      }
    }
    return Uint32Array.from(ids).sort();
  }

  private getSegment(id: number): number {
    return Math.floor(id / this.segmentSize);
  }

  private getSegmentCount(): number {
    return Math.ceil(this.nextId / this.segmentSize);
  }

  private async indexFiles(files: readonly IndexedFileStat[], read: ReadIndexedFile): Promise<void> {
    const frequencies = new Map<number, number>();
    let processedCount = 0;
    let start = 0;
    let postings: null | SegmentPostings = null;
    while (start < files.length) {
      const firstId = this.nextId;
      const segment = Math.floor(firstId / this.segmentSize);
      const segmentBase = segment * this.segmentSize;
      const chunk = files.slice(start, start + segmentBase + this.segmentSize - firstId);
      start += chunk.length;
      this.nextId += chunk.length;
      await this.saveMeta();

      // One collection for every segment, so its buffers are allocated once per build.
      if (postings) {
        postings.reset(segmentBase);
      } else {
        postings = new SegmentPostings({ segmentBase, segmentSize: this.segmentSize });
      }
      const indexed = await this.readTexts(chunk, firstId, read, postings);
      processedCount += indexed.length;
      for (const [trigram, frequency] of postings.getDocumentFrequencies()) {
        frequencies.set(trigram, (frequencies.get(trigram) ?? 0) + frequency);
      }
      await this.findCommonTrigrams(frequencies, processedCount, segment);

      await this.appendPostings(segment, postings, firstId === segmentBase);
      await this.saveEntries(indexed);
    }
  }

  /**
   * Drops every cached posting list, and makes any read that began before this call skip the cache: called after
   * each write to the posting records, before the file records that rely on it are saved.
   */
  private invalidatePostings(): void {
    this.postingsVersion++;
    this.postingCache.clear();
  }

  private isMostlyDead(segment: number): boolean {
    const segmentBase = segment * this.segmentSize;
    const allocated = Math.min(this.nextId, segmentBase + this.segmentSize) - segmentBase;
    const deadSinceRebuild = this.getDeadCount(segment) - (this.compactedDeadCounts[segment] ?? 0);
    return deadSinceRebuild > 0 && deadSinceRebuild >= this.compactShare * allocated;
  }

  /**
   * Rebuilds the in-memory records from the packed segment records, then applies the journal over them, since
   * every journal record is newer than any segment record. A damaged record is dropped and its files indexed
   * again; any damage, or a journal past its bound, folds the journal at once so the next start reads clean records.
   *
   * @param records - Every record of the files store.
   * @returns A promise that resolves once the records are loaded.
   */
  private async loadFileRecords(records: readonly (readonly [string, unknown])[]): Promise<void> {
    const damagedKeys: string[] = [];
    const journal: (readonly [string, unknown])[] = [];
    const segmentRecords: (readonly [string, unknown])[] = [];
    for (const record of records) {
      const [key] = record;
      if (key.startsWith(FILE_KEY_PREFIX)) {
        journal.push(record);
      } else if (key !== META_KEY) {
        segmentRecords.push(record);
      }
    }
    const damagedSegments = this.loadSegmentFiles(segmentRecords, damagedKeys);
    this.dirtySegments.clear();
    for (const segment of damagedSegments) {
      this.dirtySegments.add(segment);
    }
    this.applyJournal(journal, damagedKeys);
    for (const key of damagedKeys) {
      this.log(`Dropping the damaged trigram index record ${key}; its files are indexed again.`);
    }
    if (damagedKeys.length > 0 || damagedSegments.size > 0 || this.journalPaths.size > this.journalLimit) {
      await this.foldJournal(damagedKeys);
    }
  }

  /**
   * Remembers every file of the packed segment records.
   *
   * @param records - The records that are not metadata or journal.
   * @param damagedKeys - Receives the keys of the records that do not parse.
   * @returns The segments whose records must be rewritten, since a path appears in more than one.
   */
  private loadSegmentFiles(records: readonly (readonly [string, unknown])[], damagedKeys: string[]): Set<number> {
    const damagedSegments = new Set<number>();
    for (const [key, value] of records) {
      const segment = key.startsWith(SEGMENT_FILES_KEY_PREFIX) ? parseSegmentNumber(key.slice(SEGMENT_FILES_KEY_PREFIX.length)) : null;
      const segmentBase = (segment ?? 0) * this.segmentSize;
      const files = segment === null ? null : parseSegmentFiles(value, segmentBase, Math.min(this.nextId, segmentBase + this.segmentSize));
      if (segment === null || files === null) {
        damagedKeys.push(key);
        continue;
      }
      for (const [index, path] of files.paths.entries()) {
        const entry: FileEntry = {
          id: ensureNonNullable(files.ids[index]),
          mtime: ensureNonNullable(files.mtimes[index]),
          size: ensureNonNullable(files.sizes[index])
        };
        const existing = this.entries.get(path);
        if (existing) {
          // A path in two segment records is damage; the newer id wins and both records are rewritten.
          damagedSegments.add(segment);
          damagedSegments.add(this.getSegment(existing.id));
          if (existing.id > entry.id) {
            continue;
          }
          this.forget(path);
        }
        this.remember(path, entry);
      }
    }
    return damagedSegments;
  }

  private async loadSegmentTrigrams(): Promise<void> {
    const segmentCount = this.getSegmentCount();
    const lists = await Promise.all(
      Array.from({ length: segmentCount }, async (_, segment) => this.postingsStore.get(toSegmentKey(segment)))
    );
    const compactedDeadCounts = await Promise.all(
      Array.from({ length: segmentCount }, async (_, segment) => this.postingsStore.get(toCompactedKey(segment)))
    );
    for (const [segment, count] of compactedDeadCounts.entries()) {
      this.compactedDeadCounts[segment] = isNonNegativeInteger(count) ? count : 0;
    }
    for (const [segment, list] of lists.entries()) {
      const trigrams = parseSegmentTrigrams(list);
      if (trigrams) {
        this.segmentTrigrams[segment] = trigrams;
      } else {
        this.segmentTrigrams[segment] = null;
        this.damagedSegments.add(segment);
        this.log(`The trigram list of segment ${String(segment)} is missing or damaged; its files stay candidates until it is rebuilt.`);
      }
    }
  }

  private async markDamaged(segment: number, what: string): Promise<void> {
    this.log(`The trigram index ${what} is damaged; the files of segment ${String(segment)} stay candidates until it is rebuilt.`);
    this.damagedSegments.add(segment);
    this.segmentTrigrams[segment] = null;
    // Deleting the list persists the mark: a restart sees a segment with no list and treats it the same way.
    await this.postingsStore.delete(toSegmentKey(segment));
    this.invalidatePostings();
  }

  /**
   * {@link yieldWhenBusy}, bound, for the steps of `SegmentPostings.group`.
   */
  private readonly pause = async (): Promise<void> => {
    await this.yieldWhenBusy();
  };

  private async readPostings(trigram: number, segment: number, unknownSegments: Set<number>): Promise<Uint32Array> {
    const trigrams = this.segmentTrigrams[segment];
    if (!trigrams) {
      return new Uint32Array(0);
    }
    const segmentBase = segment * this.segmentSize;
    const key = toPostingKey(trigram, segment);
    let stored: unknown;
    let what = `posting record ${key}`;
    const inlineIndex = findTrigram(trigrams.inline, trigram);
    if (inlineIndex >= 0) {
      stored = getInlineBytes(trigrams, inlineIndex);
      what = `inline posting list ${key}`;
    } else if (hasTrigram(trigrams.records, trigram)) {
      stored = await this.postingsStore.get(key);
    }
    if (stored === undefined) {
      return new Uint32Array(0);
    }
    const ids = decodeCheckedPostings({ bytes: stored, maxExclusive: segmentBase + this.segmentSize, min: segmentBase });
    if (ids === null) {
      unknownSegments.add(segment);
      await this.enqueue(async () => {
        if (this.segmentTrigrams[segment] !== null) {
          await this.markDamaged(segment, what);
        }
      });
      return new Uint32Array(0);
    }
    return ids;
  }

  private async readTexts(
    files: readonly IndexedFileStat[],
    firstId: number,
    read: ReadIndexedFile,
    postings: SegmentPostings
  ): Promise<IndexedText[]> {
    const indexed: IndexedText[] = [];
    await forEachConcurrently(files, this.readConcurrency, async (file, index) => {
      // A closed index reads nothing more: its writes would fail, and the next start rereads what it skipped.
      const text = this.isClosed ? null : await read(file);
      if (text === null) {
        return;
      }
      const id = firstId + index;
      postings.addText(text, id);
      indexed.push({ entry: { id, mtime: file.mtime, size: file.size }, path: file.path });
      await this.yieldWhenBusy();
    });
    return indexed;
  }

  private async rebuildSegment(segment: number, read: ReadIndexedFile, stat: StatIndexedFile): Promise<void> {
    const segmentBase = segment * this.segmentSize;
    const live = Array.from(this.getLiveIds(segment), (id) => {
      const path = ensureNonNullable(this.paths.get(id));
      return { entry: ensureNonNullable(this.entries.get(path)), path };
    });
    const postings = new SegmentPostings({ segmentBase, segmentSize: this.segmentSize });
    const stale: string[] = [];
    await forEachConcurrently(live, this.readConcurrency, async (item) => {
      const current = stat(item.path);
      const text = !this.isClosed && current?.mtime === item.entry.mtime && current.size === item.entry.size ? await read(current) : null;
      if (text === null) {
        stale.push(item.path);
      } else {
        postings.addText(text, item.entry.id);
      }
      await this.yieldWhenBusy();
    });
    // A file whose text could not be read as recorded loses its record before its postings are rewritten without it.
    await this.removeEntries(stale);

    const oldTrigrams = this.segmentTrigrams[segment];
    const inline = new Map<number, Uint8Array>();
    const records: number[] = [];
    let entries: [string, Uint8Array][] = [];
    await postings.group(this.pause);
    for (const run of postings.runs()) {
      await this.yieldWhenBusy();
      if (this.commonTrigrams.has(run.trigram)) {
        continue;
      }
      const bytes = encodePostings(run.ids, segmentBase);
      if (bytes.length <= this.inlinePostingBytes) {
        inline.set(run.trigram, bytes);
        continue;
      }
      records.push(run.trigram);
      entries.push([toPostingKey(run.trigram, segment), bytes]);
      if (entries.length !== this.writeBatchSize) {
        continue;
      }

      await this.postingsStore.commit({ entries });
      entries = [];
    }
    await this.postingsStore.commit({ entries });
    this.invalidatePostings();
    // The new trigram record goes first: until it is written, the old one may still name a record deleted below.
    const newTrigrams = packSegmentTrigrams(inline, records);
    await this.postingsStore.set(toSegmentKey(segment), newTrigrams);
    this.segmentTrigrams[segment] = newTrigrams;
    this.invalidatePostings();
    if (oldTrigrams) {
      const removedKeys = [...oldTrigrams.records].filter((trigram) => !hasTrigram(newTrigrams.records, trigram)).map((trigram) => toPostingKey(trigram, segment));
      await this.commitRemovals(this.postingsStore, removedKeys);
    }
    this.damagedSegments.delete(segment);
    const deadCount = this.getDeadCount(segment);
    await this.postingsStore.set(toCompactedKey(segment), deadCount);
    this.compactedDeadCounts[segment] = deadCount;
    this.log(`Rebuilt segment ${String(segment)} of the trigram index from ${String(live.length - stale.length)} files.`);

    const files = stale.flatMap((path) => {
      const current = stat(path);
      return current ? [current] : [];
    });
    await this.indexFiles(files, read);
  }

  private remember(path: string, entry: FileEntry): void {
    this.entries.set(path, entry);
    this.paths.set(entry.id, path);
    this.dirtySegments.add(this.getSegment(entry.id));
  }

  private async removeEntries(paths: readonly string[]): Promise<void> {
    const known = paths.filter((path) => this.entries.has(path));
    for (const path of known) {
      this.forget(path);
    }
    await this.commitFileChanges(known);
  }

  private async saveEntries(indexed: readonly IndexedText[]): Promise<void> {
    // The records are written after the postings they vouch for, so a file is never recorded without them.
    for (const { entry, path } of indexed) {
      this.forget(path);
      this.remember(path, entry);
    }
    await this.commitFileChanges(indexed.map(({ path }) => path));
  }

  private async saveMeta(): Promise<void> {
    const meta: StoredMeta = {
      commonTrigrams: Float64Array.from(this.commonTrigrams),
      nextId: this.nextId,
      segmentSize: this.segmentSize,
      version: SCHEMA_VERSION
    };
    await this.filesStore.set(META_KEY, meta);
  }

  /**
   * Gives the event loop a turn once this slice of work has run for {@link TrigramIndexConstructorParams.sliceMilliseconds}.
   *
   * @returns A promise that resolves at once, or on the next event loop turn.
   */
  private async yieldWhenBusy(): Promise<void> {
    if (performance.now() - this.sliceStart < this.sliceMilliseconds) {
      return;
    }
    await yieldToEventLoop();
    this.sliceStart = performance.now();
  }
}

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const merged = new Uint8Array(left.length + right.length);
  merged.set(left);
  merged.set(right, left.length);
  return merged;
}

/**
 * Finds a trigram in an ascending list.
 *
 * @param trigrams - The ascending trigrams.
 * @param trigram - The trigram to find.
 * @returns Its index, or `-1` when it is not there.
 */
function findTrigram(trigrams: Float64Array, trigram: number): number {
  let low = 0;
  let high = trigrams.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / HALF_DIVISOR);
    const value = ensureNonNullable(trigrams[middle]);
    if (value === trigram) {
      return middle;
    }
    if (value < trigram) {
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return -1;
}

/**
 * Runs a callback over items with at most `concurrency` of them in flight, so a build holds only that many texts.
 *
 * @param items - The items.
 * @param concurrency - The most callbacks in flight at once.
 * @param callback - Receives each item and its index.
 * @returns A promise that resolves once every callback has.
 */
async function forEachConcurrently<T>(
  items: readonly T[],
  concurrency: number,
  callback: (item: T, index: number) => Promise<void>
): Promise<void> {
  // One iterator shared by every worker hands each item to exactly one of them.
  const iterator = items.entries();
  async function work(): Promise<void> {
    for (const [index, item] of iterator) {
      await callback(item, index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, work));
}

function getInlineBytes(trigrams: SegmentTrigrams, index: number): Uint8Array {
  const start = index === 0 ? 0 : ensureNonNullable(trigrams.inlineEnds[index - 1]);
  return trigrams.inlineBytes.subarray(start, trigrams.inlineEnds[index]);
}

function hasTrigram(trigrams: Float64Array, trigram: number): boolean {
  return findTrigram(trigrams, trigram) >= 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSortedTrigramList(value: unknown): value is Float64Array {
  if (!isTypedArray(value, 'Float64Array')) {
    return false;
  }
  for (let index = 1; index < value.length; index++) {
    if (ensureNonNullable(value[index - 1]) >= ensureNonNullable(value[index])) {
      return false;
    }
  }
  return true;
}

/**
 * Returns the last id of an encoded posting list; its bytes come from the index itself, so they decode.
 *
 * @param bytes - The encoded list.
 * @param base - The id its first delta is relative to.
 * @returns The last id.
 */
function lastPostingId(bytes: Uint8Array, base: number): number {
  const ids = new Uint32Array(bytes.length);
  const count = decodePostings({ base, bytes, offset: 0, target: ids });
  return ensureNonNullable(ids[count - 1]);
}

function packSegmentTrigrams(inline: ReadonlyMap<number, Uint8Array>, records: Iterable<number>): SegmentTrigrams {
  const inlineTrigrams = Float64Array.from(inline.keys()).sort();
  const inlineEnds = new Uint32Array(inlineTrigrams.length);
  let length = 0;
  for (const [index, trigram] of inlineTrigrams.entries()) {
    length += ensureNonNullable(inline.get(trigram)).length;
    inlineEnds[index] = length;
  }
  const inlineBytes = new Uint8Array(length);
  for (const [index, trigram] of inlineTrigrams.entries()) {
    inlineBytes.set(ensureNonNullable(inline.get(trigram)), index === 0 ? 0 : ensureNonNullable(inlineEnds[index - 1]));
  }
  return { inline: inlineTrigrams, inlineBytes, inlineEnds, records: Float64Array.from(records).sort() };
}

function parseFileEntry(value: unknown, nextId: number): FileEntry | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { id, mtime, size } = value as Partial<Record<keyof FileEntry, unknown>>;
  return !isNonNegativeInteger(id) || id >= nextId || typeof mtime !== 'number' || !Number.isFinite(mtime) || !isNonNegativeInteger(size) ? null : { id, mtime, size };
}

function parseMeta(value: unknown): null | StoredMeta {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { commonTrigrams, nextId, segmentSize, version } = value as Partial<Record<keyof StoredMeta, unknown>>;
  return version === SCHEMA_VERSION && isNonNegativeInteger(nextId) && isNonNegativeInteger(segmentSize) && isTypedArray(commonTrigrams, 'Float64Array') ? { commonTrigrams, nextId, segmentSize, version } : null;
}

function parseSegmentFiles(value: unknown, min: number, maxExclusive: number): null | StoredSegmentFiles {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { ids, mtimes, paths, sizes } = value as Partial<Record<keyof StoredSegmentFiles, unknown>>;
  if (
    !isTypedArray(ids, 'Float64Array') || !isTypedArray(mtimes, 'Float64Array') || !isTypedArray(sizes, 'Float64Array')
    || !Array.isArray(paths)
  ) {
    return null;
  }
  const count = paths.length;
  if (ids.length !== count || mtimes.length !== count || sizes.length !== count) {
    return null;
  }
  let previousId = min - 1;
  for (let index = 0; index < count; index++) {
    const id = ensureNonNullable(ids[index]);
    if (
      !Number.isSafeInteger(id) || id <= previousId || id >= maxExclusive || typeof paths[index] !== 'string'
      || !Number.isFinite(mtimes[index]) || !isNonNegativeInteger(sizes[index])
    ) {
      return null;
    }
    previousId = id;
  }
  return { ids, mtimes, paths: paths as string[], sizes };
}

function parseSegmentNumber(text: string): null | number {
  const segment = Number(text);
  return isNonNegativeInteger(segment) && String(segment) === text ? segment : null;
}

/**
 * Reads a segment's trigram record: both lists ascending and disjoint, and every inline list a non-empty slice.
 * The lists' own bytes are checked when a query decodes them.
 *
 * @param value - The stored record.
 * @returns The trigrams, or `null` when the record is missing or damaged.
 */
function parseSegmentTrigrams(value: unknown): null | SegmentTrigrams {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { inline, inlineBytes, inlineEnds, records } = value as Partial<Record<keyof SegmentTrigrams, unknown>>;
  if (
    !isSortedTrigramList(inline) || !isSortedTrigramList(records) || !isTypedArray(inlineBytes, 'Uint8Array')
    || !isTypedArray(inlineEnds, 'Uint32Array') || inlineEnds.length !== inline.length
  ) {
    return null;
  }
  let previousEnd = 0;
  for (const end of inlineEnds) {
    if (end <= previousEnd) {
      return null;
    }
    previousEnd = end;
  }
  if (previousEnd !== inlineBytes.length) {
    return null;
  }
  for (const trigram of inline) {
    if (hasTrigram(records, trigram)) {
      return null;
    }
  }
  return { inline, inlineBytes, inlineEnds, records };
}

function toCompactedKey(segment: number): string {
  return `d:${String(segment)}`;
}

function toFileKey(path: string): string {
  return `${FILE_KEY_PREFIX}${path}`;
}

/**
 * Lists a segment's inline posting lists by trigram, as views into its record.
 *
 * @param trigrams - The segment's trigrams.
 * @returns The inline lists.
 */
function toInlineMap(trigrams: SegmentTrigrams): Map<number, Uint8Array> {
  const inline = new Map<number, Uint8Array>();
  for (const [index, trigram] of trigrams.inline.entries()) {
    inline.set(trigram, getInlineBytes(trigrams, index));
  }
  return inline;
}

function toPostingKey(trigram: number, segment: number): string {
  return `p:${trigram.toString(KEY_RADIX)}:${String(segment)}`;
}

function toSegmentFilesKey(segment: number): string {
  return `${SEGMENT_FILES_KEY_PREFIX}${String(segment)}`;
}

function toSegmentKey(segment: number): string {
  return `t:${String(segment)}`;
}
