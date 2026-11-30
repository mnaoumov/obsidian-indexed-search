/**
 * @file
 *
 * With `shouldIgnoreExcalidrawDrawings` on, core Search in a real Obsidian no longer lists an `Excalidraw` note for a
 * term found only in its drawing data, still lists it for its text elements, and lists every other note as before.
 * Off, it lists exactly what core lists.
 *
 * Search is driven through the view's own `startSearch`, which is what pressing Enter in its input box calls, and by
 * typing the query with trusted key presses; the result list is read from the view's result lookup once its queue
 * stops.
 */

import type { SearchView } from '@obsidian-typings/obsidian-public-latest';

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { evalInObsidian } from 'obsidian-integration-testing';
import { getTemporaryVault } from 'obsidian-integration-testing/vitest-global-setup-plugin';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { PluginSettings } from '../plugin-settings.ts';
import type { TrigramIndexComponent } from '../trigram-index/trigram-index-component.ts';

interface SettingsEditor {
  readonly editAndSave: (editor: (settings: PluginSettings) => void) => Promise<void>;
}

interface SettingsPlugin {
  readonly pluginSettingsComponent: SettingsEditor;
  readonly trigramIndexComponent: TrigramIndexComponent;
}

const FOLDER = 'excalidraw';
const PLUGIN_ID = 'indexed-search';
const GARDEN_SKETCH_PATH = join('demo-vault', 'Materials', '02 Settings', 'Garden sketch.md');

describe('ignoring Excalidraw drawing data', () => {
  let vaultPath = '';

  beforeAll(async () => {
    vaultPath = getTemporaryVault().path;
    const gardenSketchText = await readFile(GARDEN_SKETCH_PATH, 'utf-8');
    await evalInObsidian({
      async callback({ app, folder, gardenSketch, lib: { waitUntil }, pluginId }) {
        await app.vault.createFolder(folder);
        const fence = '`'.repeat(3);
        await app.vault.create(
          `${folder}/sketch.excalidraw.md`,
          [
            '---',
            'excalidraw-plugin: parsed',
            '---',
            '# Excalidraw Data',
            '## Text Elements',
            'A kittenwort by the gate ^a1',
            '',
            '%%',
            '## Drawing',
            `${fence}compressed-json`,
            'N4KAkARALgngDgUwgLgAQQQDwMYEMA2AlgCYBOuA7hADTgQBuCpAzoQPYB2KqATLZMzYBXUtiRoIACyhQ4zZAHoFAc0JR',
            'JQgEYA6bGwC2zebrawortcalamintx',
            fence,
            '%%',
            ''
          ].join('\n')
        );
        await app.vault.create(`${folder}/plain.md`, 'A zebrawort in the meadow.');
        // The demo vault's drawing, whose compressed data holds `cab` by chance.
        await app.vault.create(`${folder}/garden.md`, gardenSketch);
        await app.vault.create(`${folder}/fake.md`, `## Drawing\n${fence}json\n{"text":"zebrawort"}\n${fence}\n`);
        await waitUntil({
          predicate: () => app.vault.getMarkdownFiles().every((file) => app.metadataCache.getFileCache(file)),
          timeoutInMilliseconds: 20_000
        });
        const plugin = app.plugins.getPlugin(pluginId) as null | SettingsPlugin;
        if (!plugin) {
          throw new Error('Plugin not loaded');
        }
        await plugin.trigramIndexComponent.whenIdle();
      },
      input: { folder: FOLDER, gardenSketch: gardenSketchText, pluginId: PLUGIN_ID },
      vaultPath
    });
  });

  afterAll(async () => {
    await evalInObsidian({
      async callback({ app, folder, pluginId }) {
        // An empty query stops the search, so its queue no longer reads the notes the next test file writes.
        const view = app.workspace.getLeavesOfType('search')[0]?.view as SearchView | undefined;
        view?.setQuery('');
        const plugin = app.plugins.getPlugin(pluginId) as null | SettingsPlugin;
        await plugin?.pluginSettingsComponent.editAndSave((settings) => {
          settings.shouldIgnoreExcalidrawDrawings = false;
        });
        const root = app.vault.getFolderByPath(folder);
        if (root) {
          await app.fileManager.trashFile(root);
        }
      },
      input: { folder: FOLDER, pluginId: PLUGIN_ID },
      vaultPath
    });
  });

  it('drops a drawing matched only in its data, keeps its text elements, and changes nothing when off', async () => {
    const result = await evalInObsidian({
      async callback({ app, folder, pluginId }) {
        const plugin = app.plugins.getPlugin(pluginId) as null | SettingsPlugin;
        if (!plugin) {
          throw new Error('Plugin not loaded');
        }

        async function runSearch(query: string): Promise<string[]> {
          // `openGlobalSearch` does not wait for the leaf it opens, and its late `setQuery('')` can cancel the first
          // search, which then reads as a search with no result. `ensureSideLeaf` is awaited.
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
          try {
            view.searchComponent.setValue(query);
            view.startSearch();
            await stopped;
          } finally {
            Reflect.deleteProperty(component, 'start');
          }
          return Array.from(view.dom.resultDomLookup.keys(), (file) => file.path).filter((path) => path.startsWith(`${folder}/`)).sort();
        }

        async function runAll(): Promise<Record<string, string[]>> {
          return {
            cab: await runSearch('cab'),
            calamint: await runSearch('calamint'),
            kittenwort: await runSearch('kittenwort'),
            shed: await runSearch('shed'),
            zebrawort: await runSearch('zebrawort')
          };
        }

        const off = await runAll();
        await plugin.pluginSettingsComponent.editAndSave((settings) => {
          settings.shouldIgnoreExcalidrawDrawings = true;
        });
        const on = await runAll();
        return { off, on };
      },
      input: { folder: FOLDER, pluginId: PLUGIN_ID },
      vaultPath
    });

    expect(result.off).toEqual({
      cab: [`${FOLDER}/garden.md`],
      calamint: [`${FOLDER}/sketch.excalidraw.md`],
      kittenwort: [`${FOLDER}/sketch.excalidraw.md`],
      shed: [`${FOLDER}/garden.md`],
      zebrawort: [`${FOLDER}/fake.md`, `${FOLDER}/plain.md`, `${FOLDER}/sketch.excalidraw.md`]
    });
    expect(result.on).toEqual({
      cab: [],
      calamint: [],
      kittenwort: [`${FOLDER}/sketch.excalidraw.md`],
      shed: [`${FOLDER}/garden.md`],
      zebrawort: [`${FOLDER}/fake.md`, `${FOLDER}/plain.md`]
    });
  });

  it('drops a drawing matched only in its data while the query is typed, before Enter', async () => {
    // Typing runs the debounced `startSearch` core bound when it built the view, not the method on the prototype.
    const result = await evalInObsidian({
      async callback({ app, folder, lib: { pressKey }, pluginId }) {
        const plugin = app.plugins.getPlugin(pluginId) as null | SettingsPlugin;
        if (!plugin) {
          throw new Error('Plugin not loaded');
        }
        await plugin.pluginSettingsComponent.editAndSave((settings) => {
          settings.shouldIgnoreExcalidrawDrawings = true;
        });

        async function typeSearch(query: string): Promise<string[]> {
          const leaf = app.workspace.getLeavesOfType('search')[0] ?? await app.workspace.ensureSideLeaf('search', 'left', { reveal: true });
          await app.workspace.revealLeaf(leaf);
          const view = leaf.view as SearchView;
          const component = view.queue;
          const originalStart = component.start.bind(component);
          const stopped = new Promise<void>((resolve) => {
            component.start = (options): ReturnType<typeof originalStart> =>
              originalStart({
                ...options,
                onStop(): void {
                  options?.onStop?.();
                  if (view.searchQuery?.query === query) {
                    resolve();
                  }
                }
              });
          });
          try {
            view.searchComponent.setValue('');
            view.searchComponent.inputEl.focus();
            for (const key of query) {
              await pressKey({ key });
            }
            await stopped;
          } finally {
            Reflect.deleteProperty(component, 'start');
          }
          return Array.from(view.dom.resultDomLookup.keys(), (file) => file.path).filter((path) => path.startsWith(`${folder}/`)).sort();
        }

        return {
          calamint: await typeSearch('calamint'),
          kittenwort: await typeSearch('kittenwort')
        };
      },
      input: { folder: FOLDER, pluginId: PLUGIN_ID },
      vaultPath
    });

    expect(result).toEqual({
      calamint: [],
      kittenwort: [`${FOLDER}/sketch.excalidraw.md`]
    });
  });
});
