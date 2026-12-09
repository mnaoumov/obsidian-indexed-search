/**
 * @file
 *
 * Core Search returns the same results with the plugin on and off, in a real Obsidian, and reads fewer notes
 * with it on.
 *
 * Each query runs twice on one vault: once with the plugin disabled, so core scans every file, and once enabled
 * and caught up, so the index narrows core's queue. Before each run a query searches what `after` names, or a term
 * nothing holds: core re-scans only the previous search's matches when a query extends it, so the reset keeps that
 * shortcut out of every run but the typing ones, which ask for it. The notes plant terms in content, names, paths, tags and a
 * canvas, in both cases and in scripts whose case folding differs, so every branch of the translation is checked
 * against core's own matcher. Every read of a test note is slowed by a millisecond, so a full scan outlasts the
 * index's answer and the narrowing is visible in the read count.
 *
 * Search is driven through the view's own `startSearch`, which is what its input box calls; the result list is
 * read from the view's result lookup once its queue stops.
 *
 * Every phase that scans the vault runs as a job inside Obsidian: a short call starts it, and Node polls it until it
 * ends. A full scan of the vault outlasted the transport's 30 s per-call cap on a loaded machine, so no call here
 * waits on one. Each job times its steps, and a failure or a timeout names them, so a slow step says which it is.
 */

import type { SearchView } from '@obsidian-typings/obsidian-public-latest';
import type { TFile } from 'obsidian';

import {
  evalInObsidian,
  pollInObsidian
} from 'obsidian-integration-testing';
import { getTemporaryVault } from 'obsidian-integration-testing/vitest-global-setup-plugin';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { TrigramIndexComponent } from '../trigram-index/trigram-index-component.ts';

declare global {
  interface IndexedSearchTestFixtures {
    /**
     * The parity test's state between its calls into Obsidian.
     */
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable state: set before the suite, deleted after it.
    parityTest?: ParityState;
  }
}

interface IndexPlugin {
  readonly trigramIndexComponent: TrigramIndexComponent;
}

/**
 * A job's state as Node reads it: JSON-serializable, so `pollInObsidian` can carry it out of Obsidian.
 */
interface ParityJob {
  readonly error: null | string;
  readonly isDone: boolean;
  readonly result: ParityJobResult;
  readonly steps: readonly ParityStep[];
}

type ParityJobResult = boolean | null | SearchRun;

interface ParityQuery {
  /**
   * The query searched just before, as if typed on from it; when absent, a term nothing holds.
   */
  readonly after?: string;
  readonly isNarrowable: boolean;
  readonly query: string;
}

interface ParityState {
  /**
   * Starts a job in the background. Refuses while another job is still running, so two never overlap.
   */
  readonly begin: (work: (step: StepRunner) => Promise<ParityJobResult>) => void;
  readonly readJob: () => ParityJob;
  readonly restore: () => void;
  readonly runSearch: (query: string, duringScan?: () => Promise<void>) => Promise<SearchRun>;
}

interface ParityStep {
  readonly milliseconds: number;
  readonly name: string;
}

interface SearchRun {
  readonly paths: string[];
  readonly reads: number;
}

type StepRunner = <T>(name: string, run: () => Promise<T>) => Promise<T>;

const FOLDER = 'parity';
const NOTE_COUNT = 600;
const PLUGIN_ID = 'indexed-search';
const RESET_QUERY = 'zqxjresetzqxj';
const JOB_POLL_INTERVAL_IN_MILLISECONDS = 250;
/**
 * How long one job may take. A plain run is two full scans of the vault, about 2.2 s each when the suite runs at its
 * usual pace, and a loaded machine has made a whole run three times slower than that pace and more.
 */
const JOB_TIMEOUT_IN_MILLISECONDS = 150_000;
/**
 * A case runs two jobs and a setup runs one, each within the job timeout.
 */
const CASE_TIMEOUT_IN_MILLISECONDS = 2 * JOB_TIMEOUT_IN_MILLISECONDS + 30_000;

/**
 * The query corpus. `isNarrowable` marks the queries the index must narrow, so their narrowed run reads fewer notes.
 */
const QUERIES: readonly ParityQuery[] = [
  { isNarrowable: true, query: 'quillwort' },
  // Typing on: core re-scans only what `quill` did not rule out. With the plugin, that is only the notes the index
  // kept for `quill`, and so few that they go straight back with no wait for the index.
  { after: 'quill', isNarrowable: false, query: 'quillw' },
  { after: 'quillwort', isNarrowable: false, query: 'quillwort silver' },
  // A bare term matches a file name, never a folder name: `sub` matches `submarine.md`, and none of the notes under
  // `parity/sub`.
  { isNarrowable: true, query: 'sub' },
  { isNarrowable: true, query: 'QUILLWORT' },
  { isNarrowable: true, query: 'llwor' },
  { isNarrowable: true, query: '"silver harbour lantern"' },
  { isNarrowable: true, query: '/silver harbou?r lantern/' },
  { isNarrowable: true, query: 'ЖУРАВЛИНА' },
  { isNarrowable: true, query: 'σοφος' },
  // CJK words are one or two characters: they narrow by their short grams, and the file name counts too.
  { isNarrowable: true, query: '会议' },
  { isNarrowable: true, query: '会' },
  { isNarrowable: true, query: '/会(议|话)/' },
  { isNarrowable: true, query: 'quillwort lantern' },
  { isNarrowable: true, query: 'quillwort OR журавлина' },
  { isNarrowable: true, query: 'quillwort -lantern' },
  { isNarrowable: true, query: 'content:quillwort' },
  { isNarrowable: true, query: 'match-case:Quillwort' },
  // A name-only query reads no content, with or without the plugin.
  { isNarrowable: false, query: 'file:alpha' },
  { isNarrowable: true, query: 'path:parity/sub quillwort' },
  { isNarrowable: true, query: 'tag:#plant' },
  { isNarrowable: true, query: 'tag:plant/fern' },
  { isNarrowable: true, query: 'name-only-marker' },
  { isNarrowable: true, query: 'canvasterm' },
  { isNarrowable: true, query: '("harbour lantern" OR file:beta) quillwort' },
  { isNarrowable: false, query: '-quillwort' },
  { isNarrowable: false, query: '/[0-9]{5}/' },
  { isNarrowable: false, query: '[status]' },
  { isNarrowable: false, query: 'line:(quillwort lantern)' },
  { isNarrowable: false, query: 'task-todo:quillwort' },
  { isNarrowable: false, query: 'qu' }
];

describe('core Search parity with the plugin on and off', () => {
  let vaultPath = '';

  beforeAll(async () => {
    vaultPath = getTemporaryVault().path;
    await evalInObsidian({
      callback({ app, folder, noteCount }) {
        async function createNotes(): Promise<void> {
          await app.vault.createFolder(folder);
          await app.vault.createFolder(`${folder}/sub`);
          const words = ['meadow', 'river', 'stone', 'cloud', 'ember', 'willow', 'harbour', 'lantern'];
          for (let index = 0; index < noteCount; index++) {
            const lines: string[] = [];
            if (index % 19 === 0) {
              lines.push('---', 'tags: [plant]', `status: ${index % 2 === 0 ? 'open' : 'done'}`, '---');
            }
            lines.push(`Note ${String(index)} about the ${words[index % words.length] ?? ''} and the ${words[(index * 3) % words.length] ?? ''}.`);
            if (index % 10 === 0) {
              lines.push('A patch of Quillwort grows here.');
            }
            if (index % 25 === 0) {
              lines.push('QUILLWORT, shouted.');
            }
            if (index % 15 === 0) {
              lines.push('The silver harbour lantern.');
            }
            if (index % 20 === 0) {
              lines.push('The silver harbor lantern.');
            }
            if (index % 12 === 0) {
              lines.push('Кущ журавлина.');
            }
            if (index % 33 === 0) {
              lines.push('Ο ΣΟΦΟΣ.');
            }
            if (index % 14 === 0) {
              lines.push('今天的会议记录。');
            }
            if (index % 21 === 0) {
              lines.push('会话很短。');
            }
            if (index % 17 === 0) {
              lines.push('Filed under #plant/fern.');
            }
            if (index % 23 === 0) {
              lines.push('- [ ] water the quillwort lantern');
            }
            if (index % 9 === 0) {
              lines.push(`Code ${String(10_000 + index)}.`);
            }
            const name = index % 5 === 0 ? `alpha-${String(index)}` : (index % 7 === 0 ? `beta-${String(index)}` : `note-${String(index)}`);
            const parent = index % 4 === 0 ? `${folder}/sub` : folder;
            await app.vault.create(`${parent}/${name}.md`, lines.join('\n'));
          }
          await app.vault.create(`${folder}/name-only-marker.md`, 'Nothing to see in the body.');
          await app.vault.create(`${folder}/submarine.md`, 'Nothing here either.');
          await app.vault.create(`${folder}/会议纪要.md`, 'Only the name holds the term.');
          await app.vault.create(
            `${folder}/board.canvas`,
            JSON.stringify({ edges: [], nodes: [{ height: 60, id: 'n1', text: 'canvasterm quillwort', type: 'text', width: 200, x: 0, y: 0 }] })
          );
        }

        let reads = 0;
        const originalCachedRead = app.vault.cachedRead.bind(app.vault);
        app.vault.cachedRead = async (file: TFile): Promise<string> => {
          if (file.path.startsWith(`${folder}/`)) {
            reads++;
            await sleep(1);
          }
          return originalCachedRead(file);
        };

        async function runSearch(query: string, duringScan?: () => Promise<void>): Promise<SearchRun> {
          // `openGlobalSearch` does not wait for the leaf it opens, and its late `setQuery('')` cancelled the first
          // search on a loaded machine, which then read as a search with no result. `ensureSideLeaf` is awaited.
          const leaf = app.workspace.getLeavesOfType('search')[0] ?? await app.workspace.ensureSideLeaf('search', 'left', { reveal: true });
          await app.workspace.revealLeaf(leaf);
          const view = leaf.view as SearchView;
          const component = view.queue;
          const originalStart = component.start.bind(component);
          const stopped = new Promise<void>((resolve, reject) => {
            component.start = (options): ReturnType<typeof originalStart> => {
              let isCancelled = false;
              return originalStart({
                ...options,
                onCancel(): void {
                  isCancelled = true;
                  options?.onCancel?.();
                },
                onStop(): void {
                  options?.onStop?.();
                  // A cancel stops the queue first and reports the cancel right after, in the same call.
                  queueMicrotask(() => {
                    if (isCancelled) {
                      reject(new Error(`The search for ${query} was cancelled before it finished`));
                    } else {
                      resolve();
                    }
                  });
                }
              });
            };
          });
          reads = 0;
          try {
            view.searchComponent.setValue(query);
            view.startSearch();
            await duringScan?.();
            await stopped;
          } finally {
            Reflect.deleteProperty(component, 'start');
          }
          return {
            paths: Array.from(view.dom.resultDomLookup.keys(), (file) => file.path).filter((path) => path.startsWith(`${folder}/`)).sort(),
            reads
          };
        }

        let job: ParityJob = { error: null, isDone: true, result: null, steps: [] };

        function begin(work: (step: StepRunner) => Promise<ParityJobResult>): void {
          if (!job.isDone) {
            throw new Error(`A parity job is still running, at ${JSON.stringify(job.steps)}`);
          }
          const steps: ParityStep[] = [];
          job = { error: null, isDone: false, result: null, steps };
          async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
            const startedAt = performance.now();
            try {
              return await run();
            } finally {
              steps.push({ milliseconds: Math.round(performance.now() - startedAt), name });
            }
          }
          work(step)
            .then((result) => {
              job = { error: null, isDone: true, result, steps };
            })
            .catch((error: unknown) => {
              job = { error: error instanceof Error ? error.message : String(error), isDone: true, result: null, steps };
            });
        }

        const state: ParityState = {
          begin,
          readJob(): ParityJob {
            return { ...job, steps: [...job.steps] };
          },
          restore(): void {
            app.vault.cachedRead = originalCachedRead;
          },
          runSearch
        };
        window.__indexedSearch ??= {};
        window.__indexedSearch.testFixtures ??= {};
        window.__indexedSearch.testFixtures.parityTest = state;

        state.begin(async (step) => {
          await step('create notes', createNotes);
          return null;
        });
      },
      input: { folder: FOLDER, noteCount: NOTE_COUNT },
      vaultPath
    });
    await awaitJob();
    await pollInObsidian({
      intervalInMilliseconds: JOB_POLL_INTERVAL_IN_MILLISECONDS,
      poll: ({ app }) => app.vault.getMarkdownFiles().every((file) => app.metadataCache.getFileCache(file)),
      timeoutInMilliseconds: JOB_TIMEOUT_IN_MILLISECONDS,
      timeoutMessage: 'while waiting for the metadata cache of the parity notes',
      until: (isCached) => isCached,
      vaultPath
    });
    await evalInObsidian({
      callback({ app, pluginId }) {
        const state = window.__indexedSearch?.testFixtures?.parityTest;
        if (!state) {
          throw new Error('The parity test state is missing');
        }
        state.begin(async (step) => {
          const plugin = app.plugins.getPlugin(pluginId) as IndexPlugin | null;
          if (!plugin) {
            throw new Error('Plugin not loaded');
          }
          await step('index whenIdle', () => plugin.trigramIndexComponent.whenIdle());
          return null;
        });
      },
      input: { pluginId: PLUGIN_ID },
      vaultPath
    });
    await awaitJob();
  }, CASE_TIMEOUT_IN_MILLISECONDS);

  /**
   * Polls the running job from Node until it ends.
   *
   * @returns The job's result.
   */
  async function awaitJob(): Promise<ParityJobResult> {
    let job: ParityJob;
    try {
      job = await pollInObsidian({
        intervalInMilliseconds: JOB_POLL_INTERVAL_IN_MILLISECONDS,
        poll: () => window.__indexedSearch?.testFixtures?.parityTest?.readJob() ?? { error: 'The parity test state is missing', isDone: true, result: null, steps: [] },
        timeoutInMilliseconds: JOB_TIMEOUT_IN_MILLISECONDS,
        until: (polled) => polled.isDone,
        vaultPath
      });
    } catch (error) {
      const running = await evalInObsidian({
        callback: () => window.__indexedSearch?.testFixtures?.parityTest?.readJob().steps ?? [],
        vaultPath
      });
      throw new Error(`The parity job did not end; steps done so far: ${formatSteps(running)}`, { cause: error });
    }
    if (job.error !== null) {
      throw new Error(`${job.error}; steps: ${formatSteps(job.steps)}`);
    }
    return job.result;
  }

  /**
   * Polls a job that returns a search run.
   *
   * @returns The search run.
   */
  async function awaitSearchRun(): Promise<SearchRun> {
    const result = await awaitJob();
    if (result === null || typeof result === 'boolean') {
      throw new Error('The parity job returned no search run');
    }
    return result;
  }

  afterAll(async () => {
    await evalInObsidian({
      async callback({ app, folder, pluginId }) {
        window.__indexedSearch?.testFixtures?.parityTest?.restore();
        delete window.__indexedSearch?.testFixtures?.parityTest;
        // An empty query stops the search, so its queue no longer reads the notes the next test file writes.
        const view = app.workspace.getLeavesOfType('search')[0]?.view as SearchView | undefined;
        view?.setQuery('');
        if (!app.plugins.enabledPlugins.has(pluginId)) {
          await app.plugins.enablePlugin(pluginId);
        }
        const root = app.vault.getFolderByPath(folder);
        if (root) {
          await app.fileManager.trashFile(root);
        }
      },
      input: { folder: FOLDER, pluginId: PLUGIN_ID },
      vaultPath
    });
  });

  it.each(QUERIES)('returns core\'s own results for $query', async ({ after, isNarrowable, query }) => {
    const input = { pluginId: PLUGIN_ID, previousQuery: after ?? RESET_QUERY, query };
    await evalInObsidian({
      callback({ app, pluginId, previousQuery, query: searchQuery }) {
        const state = window.__indexedSearch?.testFixtures?.parityTest;
        if (!state) {
          throw new Error('The parity test state is missing');
        }
        state.begin(async (step) => {
          await step('disable', () => app.plugins.disablePlugin(pluginId));
          await step('plain previous search', () => state.runSearch(previousQuery));
          return step('plain search', () => state.runSearch(searchQuery));
        });
      },
      input,
      vaultPath
    });
    const plain = await awaitSearchRun();
    await evalInObsidian({
      callback({ app, pluginId, previousQuery, query: searchQuery }) {
        const state = window.__indexedSearch?.testFixtures?.parityTest;
        if (!state) {
          throw new Error('The parity test state is missing');
        }
        state.begin(async (step) => {
          await step('enable', () => app.plugins.enablePlugin(pluginId));
          const plugin = app.plugins.getPlugin(pluginId) as IndexPlugin | null;
          if (!plugin) {
            throw new Error('Plugin not loaded');
          }
          await step('index whenIdle', () => plugin.trigramIndexComponent.whenIdle());
          await step('narrowed previous search', () => state.runSearch(previousQuery));
          return step('narrowed search', () => state.runSearch(searchQuery));
        });
      },
      input,
      vaultPath
    });
    const narrowed = await awaitSearchRun();
    const result = { narrowed, plain };

    expect(result.plain.paths.length).toBeGreaterThan(0);
    expect(result.narrowed.paths).toEqual(result.plain.paths);
    if (!isNarrowable) {
      return;
    }

    expect(result.plain.reads).toBeGreaterThan(NOTE_COUNT);
    expect(result.narrowed.reads).toBeLessThan(result.plain.reads / 2);
  }, CASE_TIMEOUT_IN_MILLISECONDS);

  it('finds a note edited to match while the narrowed scan runs', async () => {
    await evalInObsidian({
      callback({ app, folder, lib: { waitUntil } }) {
        const state = window.__indexedSearch?.testFixtures?.parityTest;
        if (!state) {
          throw new Error('The parity test state is missing');
        }
        state.begin(async (step) => {
          const path = `${folder}/note-1.md`;
          const file = app.vault.getFileByPath(path);
          if (!file) {
            throw new Error('The edited note is missing');
          }
          const original = await app.vault.read(file);
          try {
            await step('search while editing', () =>
              state.runSearch('quillwort', async () => {
                await app.vault.modify(file, `${original}\nNow with quillwort.`);
              }));
            const view = app.workspace.getLeavesOfType('search')[0]?.view as SearchView | undefined;
            function isShown(): boolean {
              return Array.from(view?.dom.resultDomLookup.keys() ?? [], (resultFile) => resultFile.path).includes(path);
            }
            // Core queues the edited note again once its metadata is recomputed, which may be after the first pass.
            try {
              await step('wait for the edited note', () => waitUntil({ predicate: isShown, timeoutInMilliseconds: 5000 }));
            } catch {
              return false;
            }
            return isShown();
          } finally {
            await app.vault.modify(file, original);
          }
        });
      },
      input: { folder: FOLDER },
      vaultPath
    });
    const shown = await awaitJob();

    expect(shown).toBe(true);
  }, CASE_TIMEOUT_IN_MILLISECONDS);
});

/**
 * Formats a job's step timings for an error message.
 *
 * @param steps - The steps done.
 * @returns One line naming each step and its duration.
 */
function formatSteps(steps: readonly ParityStep[]): string {
  return steps.length === 0 ? 'none' : steps.map(({ milliseconds, name }) => `${name} ${String(milliseconds)} ms`).join(', ');
}
