/**
 * @file
 *
 * The plugin's own index, built from scratch on the 37,000-note, 110 MB corpus, stays inside the memory and disk
 * budget `AGENTS.md` sets, and its candidates keep every note a plain term matches. A rebuild of the segment that
 * holds the CJK notes, by far the one with the most distinct keys, stays inside the same peak and stall budgets.
 *
 * Each figure is what the index ADDS over the same moment with the plugin disabled: the JS heap and the process's
 * resident set (which also holds every `ArrayBuffer` and worker), at rest after a forced garbage collection and at
 * the peak of the build, and the origin's storage usage.
 */

import type { TFile } from 'obsidian';

import { PERFORMANCE_VAULT_PLANTED_CJK_TERMS } from '@mnaoumov/obsidian-dev-toolkit/test-runners/performance-vault';
import { waitForPerformanceVaultScan } from '@mnaoumov/obsidian-dev-toolkit/test-runners/performance-vault-scan';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import { evalInObsidian } from 'obsidian-integration-testing';
import { getTemporaryVault } from 'obsidian-integration-testing/vitest-global-setup-plugin';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { TrigramIndexComponent } from './trigram-index-component.ts';

import {
  PERFORMANCE_FILE_COUNT,
  PERFORMANCE_NOTE_COUNT
} from '../../scripts/helpers/performance-vault-shape.ts';
import { loadRendererBundle } from '../../scripts/helpers/renderer-bundle.ts';
import { literalQuery } from './trigram-query.ts';

interface IndexPlugin {
  readonly trigramIndexComponent: TrigramIndexComponent;
}

/**
 * The parts of a stored segment trigram record that count its trigrams.
 */
interface StoredTrigramCounts {
  /**
   * The trigrams whose lists are inline.
   */
  readonly inline: Float64Array;
  /**
   * The trigrams whose lists are records of their own.
   */
  readonly records: Float64Array;
}

const BYTES_PER_MEGABYTE = 1024 * 1024;
// The one-character term the generator plants in 340 of the CJK notes: only the CJK segment's short grams narrow it.
const CJK_TERM = ensureNonNullable(PERFORMANCE_VAULT_PLANTED_CJK_TERMS[0]).term;
const PEAK_BUDGET_IN_BYTES = 256 * BYTES_PER_MEGABYTE;
const DISK_BUDGET_IN_BYTES = 220 * BYTES_PER_MEGABYTE;
const MILLISECONDS_PER_SECOND = 1000;
const PLUGIN_ID = 'indexed-search';
// Measured at 0.66 s on a loaded machine with the file records packed per segment, against 3.7 to 22 s with one
// record per path; the bound sits between the two, so a regression to per-path reads fails it.
const RESTART_BUDGET_IN_MILLISECONDS = 2000;
const SCAN_TIMEOUT_IN_MILLISECONDS = 900_000;
// The longest the build may hold the main thread at once. With the reads and the grouping in one piece per segment,
// it held it for 1.3 to 2.9 s five times per build; given turns every 16 ms, its longest task measured 77 and 128 ms
// in two runs on a loaded machine.
const STALL_BUDGET_IN_MILLISECONDS = 200;
const STEADY_BUDGET_IN_BYTES = 64 * BYTES_PER_MEGABYTE;
const POSTINGS_STORE_ID = 'trigram-postings-v1';
const STORE_IDS = ['trigram-files-v1', POSTINGS_STORE_ID];

describe('the trigram index on the 37,000-note corpus', () => {
  let vaultPath = '';

  beforeAll(async () => {
    vaultPath = getTemporaryVault().path;
    await waitForPerformanceVaultScan({
      cachePath: 'links/link-0.md',
      expectedFileCount: PERFORMANCE_FILE_COUNT,
      timeoutInMilliseconds: SCAN_TIMEOUT_IN_MILLISECONDS,
      vaultPath
    });
    await loadRendererBundle({
      entryUrl: new URL('../prototypes/benchmark-entry.ts', import.meta.url),
      globalName: 'indexedSearchBenchmark',
      vaultPath
    });
  }, SCAN_TIMEOUT_IN_MILLISECONDS);

  afterAll(() => {
    console.warn(`Trigram index budget results:\n${JSON.stringify(results, null, 2)}`);
  });

  const results: Record<string, unknown> = {};

  it('builds within the peak, steady and disk budgets, and restarts quickly without rereading', async () => {
    const measured = await evalInObsidian({
      async callback({ app, bytesPerMegabyte, millisecondsPerSecond, pluginId, query, storeIds, term }) {
        const api = window.indexedSearchBenchmark?.benchmarkApi;
        if (!api) {
          throw new Error('The benchmark bundle is not loaded');
        }
        function getComponent(): TrigramIndexComponent {
          const plugin = app.plugins.getPlugin(pluginId) as IndexPlugin | null;
          if (!plugin) {
            throw new Error('Plugin not loaded');
          }
          return plugin.trigramIndexComponent;
        }

        await app.plugins.disablePlugin(pluginId);
        for (const storeId of storeIds) {
          await new Promise<void>((resolve, reject) => {
            const request = indexedDB.deleteDatabase(`obsidian-lib:${JSON.stringify([app.appId, pluginId, storeId])}`);
            request.addEventListener('success', () => {
              resolve();
            });
            request.addEventListener('error', () => {
              reject(new Error('Could not delete the plugin stores'));
            });
          });
        }
        const before = await api.settleMemory();
        const privateBytesBefore = await api.measurePrivateBytes();
        const storageBefore = await navigator.storage.estimate();

        // Core's `cachedRead` answers from its per-file cache and calls `read` only on a miss, so this counts the notes
        // The build read from disk: 0 on 2026-12-04, as every note was cached by the vault scan.
        const originalRead = app.vault.read.bind(app.vault);
        let buildReads = 0;
        Object.assign(app.vault, {
          async read(file: TFile): Promise<string> {
            buildReads++;
            return originalRead(file);
          }
        });
        const { durationInMilliseconds: buildInMilliseconds, result: { peak }, stalls } = await api.withMainThreadStalls(async () =>
          api.withPeakMemory(async () => {
            await app.plugins.enablePlugin(pluginId);
            await getComponent().whenIdle();
          })
        ).finally(() => {
          delete (app.vault as Partial<Record<'read', unknown>>).read;
        });
        const indexedFileCount = getComponent().getIndexedFileCount();

        const after = await api.settleMemory();
        const storageAfter = await navigator.storage.estimate();

        const files = app.vault.getMarkdownFiles();
        const queryStart = performance.now();
        const candidateFiles = await getComponent().selectCandidates(files, query);
        const candidates = new Set(candidateFiles.map((file) => file.path));
        const queryInMilliseconds = performance.now() - queryStart;
        const missing: string[] = [];
        for (const file of files) {
          if (candidates.has(file.path)) {
            continue;
          }
          const text = await app.vault.cachedRead(file);
          if (text.toLowerCase().includes(term)) {
            missing.push(file.path);
          }
        }

        const originalCachedRead = app.vault.cachedRead.bind(app.vault);
        let restartReads = 0;
        Object.assign(app.vault, {
          async cachedRead(file: TFile): Promise<string> {
            restartReads++;
            return originalCachedRead(file);
          }
        });
        let restartInMilliseconds: number;
        try {
          await app.plugins.disablePlugin(pluginId);
          const restartStart = performance.now();
          await app.plugins.enablePlugin(pluginId);
          await getComponent().whenIdle();
          restartInMilliseconds = performance.now() - restartStart;
        } finally {
          Object.assign(app.vault, { cachedRead: originalCachedRead });
        }
        // What the renderer holds with the plugin gone, so memory the plugin keeps shows apart from memory the process
        // Kept from earlier work.
        await app.plugins.disablePlugin(pluginId);
        const afterDisable = await api.settleMemory();
        await app.plugins.enablePlugin(pluginId);

        function toMegabytes(bytes: number): number {
          return Math.round(bytes / bytesPerMegabyte);
        }
        return {
          after,
          afterDisable,
          before,
          buildInMilliseconds,
          buildReads,
          // What the build added at each moment, in MiB, so a climb across segments shows apart from one spike.
          buildTimeline: peak.timeline.map((bucket) => ({
            heapUsed: toMegabytes(bucket.heapUsed - before.heapUsed),
            privateBytes: toMegabytes(bucket.privateBytes - privateBytesBefore),
            rss: toMegabytes(bucket.rss - before.rss),
            second: bucket.startInMilliseconds / millisecondsPerSecond
          })),
          candidateCount: candidates.size,
          indexedFileCount,
          missing,
          peak: { ...peak, timeline: undefined },
          peakPrivateBytesDelta: peak.peakPrivateBytes - privateBytesBefore,
          queryInMilliseconds,
          restartInMilliseconds,
          restartReads,
          stalls,
          storageUsageDelta: (storageAfter.usage ?? 0) - (storageBefore.usage ?? 0)
        };
      },
      // The generator plants `zq100x` in one filler note in 100.
      input: {
        bytesPerMegabyte: BYTES_PER_MEGABYTE,
        millisecondsPerSecond: MILLISECONDS_PER_SECOND,
        pluginId: PLUGIN_ID,
        query: literalQuery('zq100x'),
        storeIds: STORE_IDS,
        term: 'zq100x'
      },
      vaultPath
    });
    Object.assign(results, measured);

    expect(measured.indexedFileCount).toBe(PERFORMANCE_NOTE_COUNT);
    expect(measured.missing).toEqual([]);
    expect(measured.candidateCount).toBeLessThan(PERFORMANCE_NOTE_COUNT / 10);
    expect(measured.restartReads).toBe(0);
    expect(measured.restartInMilliseconds).toBeLessThanOrEqual(RESTART_BUDGET_IN_MILLISECONDS);
    expect(measured.after.heapUsed - measured.before.heapUsed).toBeLessThanOrEqual(STEADY_BUDGET_IN_BYTES);
    expect(measured.after.rss - measured.before.rss).toBeLessThanOrEqual(STEADY_BUDGET_IN_BYTES);
    expect(measured.peak.peakHeapUsed - measured.before.heapUsed).toBeLessThanOrEqual(PEAK_BUDGET_IN_BYTES);
    // The baseline can still hold memory the process gives back during the build, so the delta over it can read
    // low; the largest rise over a low the build itself reached cannot.
    expect(Math.max(measured.peak.peakRss - measured.before.rss, measured.peak.peakRssRise)).toBeLessThanOrEqual(PEAK_BUDGET_IN_BYTES);
    expect(measured.storageUsageDelta).toBeLessThanOrEqual(DISK_BUDGET_IN_BYTES);
    expect(measured.stalls.longest).toBeLessThanOrEqual(STALL_BUDGET_IN_MILLISECONDS);
  }, SCAN_TIMEOUT_IN_MILLISECONDS);

  it('rebuilds the CJK segment within the peak and stall budgets, and narrows exactly again', async () => {
    const measured = await evalInObsidian({
      async callback({ app, bytesPerMegabyte, millisecondsPerSecond, pluginId, postingsStoreId, query, term }) {
        const api = window.indexedSearchBenchmark?.benchmarkApi;
        if (!api) {
          throw new Error('The benchmark bundle is not loaded');
        }
        function getComponent(): TrigramIndexComponent {
          const plugin = app.plugins.getPlugin(pluginId) as IndexPlugin | null;
          if (!plugin) {
            throw new Error('Plugin not loaded');
          }
          return plugin.trigramIndexComponent;
        }
        async function settle<T>(request: IDBRequest<T>): Promise<T> {
          return new Promise<T>((resolve, reject) => {
            request.addEventListener('success', () => {
              resolve(request.result);
            });
            request.addEventListener('error', () => {
              reject(request.error ?? new Error('IndexedDB request failed'));
            });
          });
        }

        // The segment with the most trigrams is the one holding the CJK notes: 2.1 million keys against 61,000 to
        // 69,000 in each other segment. Deleting its trigram record marks it damaged at the next load, and the load's
        // `maintain` rebuilds it from its files.
        await app.plugins.disablePlugin(pluginId);
        const database = await settle(indexedDB.open(`obsidian-lib:${JSON.stringify([app.appId, pluginId, postingsStoreId])}`));
        let rebuiltKey = '';
        let rebuiltTrigramCount = 0;
        try {
          const lastCodeUnit = '\u{FFFF}';
          const range = IDBKeyRange.bound('t:', `t:${lastCodeUnit}`);
          const readStore = database.transaction('records', 'readonly').objectStore('records');
          const keys = await settle(readStore.getAllKeys(range)) as string[];
          const values = await settle(readStore.getAll(range)) as (StoredTrigramCounts | undefined)[];
          for (const [index, key] of keys.entries()) {
            const value = values[index];
            const trigramCount = (value?.inline.length ?? 0) + (value?.records.length ?? 0);
            if (trigramCount <= rebuiltTrigramCount) {
              continue;
            }
            rebuiltKey = key;
            rebuiltTrigramCount = trigramCount;
          }
          await settle(database.transaction('records', 'readwrite').objectStore('records').delete(rebuiltKey));
        } finally {
          database.close();
        }

        const before = await api.settleMemory();
        const privateBytesBefore = await api.measurePrivateBytes();
        const { durationInMilliseconds: rebuildInMilliseconds, result: { peak }, stalls } = await api.withMainThreadStalls(async () =>
          api.withPeakMemory(async () => {
            await app.plugins.enablePlugin(pluginId);
            await getComponent().whenIdle();
          })
        );
        const after = await api.settleMemory();

        // A segment left damaged keeps every one of its notes a candidate; rebuilt, it narrows to the notes that hold
        // the term again.
        const files = app.vault.getMarkdownFiles();
        const candidateFiles = await getComponent().selectCandidates(files, query);
        const candidates = new Set(candidateFiles.map((file) => file.path));
        const missing: string[] = [];
        let matchingCount = 0;
        for (const file of files) {
          const text = await app.vault.cachedRead(file);
          if (!text.includes(term)) {
            continue;
          }
          matchingCount++;
          if (!candidates.has(file.path)) {
            missing.push(file.path);
          }
        }

        function toMegabytes(bytes: number): number {
          return Math.round(bytes / bytesPerMegabyte);
        }
        return {
          after,
          before,
          candidateCount: candidates.size,
          matchingCount,
          missing,
          peak: { ...peak, timeline: undefined },
          peakPrivateBytesDelta: peak.peakPrivateBytes - privateBytesBefore,
          rebuildInMilliseconds,
          rebuildTimeline: peak.timeline.map((bucket) => ({
            heapUsed: toMegabytes(bucket.heapUsed - before.heapUsed),
            privateBytes: toMegabytes(bucket.privateBytes - privateBytesBefore),
            rss: toMegabytes(bucket.rss - before.rss),
            second: bucket.startInMilliseconds / millisecondsPerSecond
          })),
          rebuiltKey,
          rebuiltTrigramCount,
          stalls
        };
      },
      // While the CJK segment is damaged, every one of its notes is a candidate for the CJK term.
      input: {
        bytesPerMegabyte: BYTES_PER_MEGABYTE,
        millisecondsPerSecond: MILLISECONDS_PER_SECOND,
        pluginId: PLUGIN_ID,
        postingsStoreId: POSTINGS_STORE_ID,
        query: literalQuery(CJK_TERM),
        term: CJK_TERM
      },
      vaultPath
    });
    Object.assign(results, { rebuild: measured });

    expect(measured.rebuiltTrigramCount).toBeGreaterThan(0);
    expect(measured.missing).toEqual([]);
    expect(measured.matchingCount).toBeGreaterThan(0);
    expect(measured.candidateCount).toBeLessThan(PERFORMANCE_NOTE_COUNT / 10);
    expect(Math.max(measured.peak.peakRss - measured.before.rss, measured.peak.peakRssRise)).toBeLessThanOrEqual(PEAK_BUDGET_IN_BYTES);
    expect(measured.peak.peakHeapUsed - measured.before.heapUsed).toBeLessThanOrEqual(PEAK_BUDGET_IN_BYTES);
    expect(measured.stalls.longest).toBeLessThanOrEqual(STALL_BUDGET_IN_MILLISECONDS);
  }, SCAN_TIMEOUT_IN_MILLISECONDS);
});
