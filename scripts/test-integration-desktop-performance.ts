import { wrapCliTask } from '@mnaoumov/typescript-dev-toolkit/cli-utils';
import { test } from '@mnaoumov/typescript-dev-toolkit/test-runners/vitest';

await wrapCliTask(async () => {
  // The memory budget suite first, in an Obsidian instance of its own, so nothing another suite left in the renderer
  // Counts against the plugin. The other suites run even when it fails.
  try {
    await test({
      projects: ['integration-tests:desktop-performance-budget']
    });
  } finally {
    await test({
      projects: ['integration-tests:desktop-performance']
    });
  }
});
