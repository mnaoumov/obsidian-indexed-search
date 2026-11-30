/**
 * @file
 *
 * The plugin loads cleanly while the only Search leaf is deferred, and patches its queue component once the leaf loads.
 *
 * Obsidian defers every leaf not shown when the layout loads: the leaf holds a placeholder view with no queue component
 * until it is shown. Patching that placeholder at layout ready threw `Cannot read properties of undefined (reading
 * 'start')` on a vault whose Search tab sat behind another sidebar tab at startup.
 */

import type { SearchView } from '@obsidian-typings/obsidian-public-latest';
import type {
  WorkspaceParent,
  WorkspaceSplit
} from 'obsidian';

import { evalInObsidian } from 'obsidian-integration-testing';
import { getTemporaryVault } from 'obsidian-integration-testing/vitest-global-setup-plugin';
import {
  afterAll,
  describe,
  expect,
  it
} from 'vitest';

const PLUGIN_ID = 'indexed-search';

describe('a deferred Search leaf at startup', () => {
  afterAll(async () => {
    // Leave the plugin enabled and no placeholder Search leaf behind for the next test file, even after a failure.
    await evalInObsidian({
      async callback({ app, pluginId }) {
        for (const searchLeaf of app.workspace.getLeavesOfType('search')) {
          if (searchLeaf.isDeferred) {
            searchLeaf.detach();
          }
        }
        if (!app.plugins.enabledPlugins.has(pluginId)) {
          await app.plugins.enablePlugin(pluginId);
        }
      },
      input: { pluginId: PLUGIN_ID },
      vaultPath: getTemporaryVault().path
    });
  });

  it('loads with no error, and patches the Search view once the leaf loads', async () => {
    const result = await evalInObsidian({
      async callback({ app, pluginId }) {
        await app.plugins.disablePlugin(pluginId);
        for (const searchLeaf of app.workspace.getLeavesOfType('search')) {
          searchLeaf.detach();
        }

        // A hidden leaf given a view state with an icon and a title gets a deferred placeholder view, as a leaf not
        // shown at startup does. The tab group hides an inactive tab's container; a leaf inserted with no tab selection
        // is still shown, so it is hidden here.
        const tabs: undefined | WorkspaceParent = app.workspace.getLeftLeaf(false)?.parent;
        if (!tabs) {
          throw new Error('No left sidebar tab group');
        }
        // `createLeafInParent` is declared for a split, and Obsidian itself calls it with a tab group too.
        const leaf = app.workspace.createLeafInParent(tabs as WorkspaceSplit, tabs.children.length);
        leaf.containerEl.hide();
        await leaf.setViewState({ icon: 'search', state: {}, title: 'Search', type: 'search' });
        const wasDeferred = leaf.isDeferred;
        // The placeholder loads itself once its element is inserted into the page, within a few hundred milliseconds
        // here (2026-11-30, Obsidian 1.15.1), while at startup it stays deferred until its tab is shown. So its own
        // load is held off until the plugin has reached layout ready.
        Reflect.set(leaf.view, 'rerender', async (): Promise<void> => {
          await sleep(0);
        });

        // The plugin reports an error of its layout-ready work through `console.error`.
        const errors: string[] = [];
        const originalConsoleError = console.error;
        function recordError(...errorArguments: unknown[]): void {
          errors.push(errorArguments.map((argument) => argument instanceof Error ? `${argument.message} ${String(argument.cause)}` : String(argument)).join(' '));
          originalConsoleError(...errorArguments);
        }
        function recordRejection($event: PromiseRejectionEvent): void {
          errors.push(String($event.reason));
        }
        console.error = recordError;
        window.addEventListener('unhandledrejection', recordRejection);
        let wasDeferredAtLayoutReady: boolean;
        try {
          await app.plugins.enablePlugin(pluginId);
          // The patch goes on at layout ready, which a plugin enabled after startup reaches on the next event-loop task; give
          // any failure of it time to surface.
          await sleep(500);
          wasDeferredAtLayoutReady = leaf.isDeferred;
        } finally {
          // eslint-disable-next-line require-atomic-updates -- restores the `console.error` this test replaced above.
          console.error = originalConsoleError;
          window.removeEventListener('unhandledrejection', recordRejection);
          Reflect.deleteProperty(leaf.view, 'rerender');
        }

        // Loading the view requests a `layout-change`, which Obsidian fires a moment later; the plugin patches on it.
        const layoutChanged = new Promise<void>((resolve) => {
          const eventRef = app.workspace.on('layout-change', () => {
            app.workspace.offref(eventRef);
            resolve();
          });
        });
        await leaf.loadIfDeferred();
        await Promise.race([layoutChanged, sleep(5000)]);
        const view = leaf.view as SearchView;
        const hasQueue = Boolean(view.queue);
        const prototype = hasQueue ? Object.getPrototypeOf(view.queue) as object : null;
        const patchedStart: unknown = prototype ? Reflect.get(prototype, 'start') : undefined;
        await app.plugins.disablePlugin(pluginId);
        const originalStart: unknown = prototype ? Reflect.get(prototype, 'start') : undefined;
        await app.plugins.enablePlugin(pluginId);
        leaf.detach();

        return {
          errors,
          hasQueue,
          isPatched: patchedStart !== undefined && patchedStart !== originalStart,
          wasDeferred,
          wasDeferredAtLayoutReady
        };
      },
      input: { pluginId: PLUGIN_ID },
      vaultPath: getTemporaryVault().path
    });

    expect(result.wasDeferred).toBe(true);
    expect(result.wasDeferredAtLayoutReady).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.hasQueue).toBe(true);
    expect(result.isPatched).toBe(true);
  });
});
