import type { ObsidianPluginVitestConfigContext } from '@mnaoumov/obsidian-dev-toolkit/test-runners/vitest-config';
import type { TestProjectConfiguration } from 'vitest/config';

import { defineObsidianPluginVitestConfig } from '@mnaoumov/obsidian-dev-toolkit/test-runners/vitest-config';
import { fileURLToPath } from 'node:url';
import { configDefaults } from 'vitest/config';

/**
 * The demo-vault button suite. It drives a real desktop Obsidian like the desktop project, but opens a
 * copy of the in-repo `demo-vault/` rather than an empty vault — hence its own `globalSetup` — and needs
 * its own file suffix so the desktop project does not also collect it and open it against a vault with no
 * notes in it.
 */
const DEMO_VAULT_TEST_FILES = 'src/**/*.demo-vault.integration.test.ts';

/**
 * The demo vault's global setup, which the button suite and the capture suites share.
 */
const DEMO_VAULT_GLOBAL_SETUP_FILE = './scripts/demo-vault-global-setup.ts';

/**
 * The plain integration-test setup, for the projects whose vault does not seed the integration-test harness plugin:
 * the desktop project's harness endpoint fails when the harness library is not on `window`.
 */
const PLAIN_SETUP_FILE = 'obsidian-integration-testing/vitest-setup';

/**
 * The screenshot-capture suites that write `images/screenshots/screenshot-*.png`.
 *
 * Named `*.desktop-capture.` / `*.android-capture.` rather than `*.desktop.` / `*.android.` so they match NONE of
 * the standard project globs. That keeps them out of `npm run test:integration` entirely: capturing is an
 * explicit operation (`npm run capture:screenshots`), and folding it into the standard projects would rewrite
 * the PNGs on every run.
 */
const DESKTOP_CAPTURE_TEST_FILES = 'src/screenshots.desktop-capture.integration.test.ts';
const ANDROID_CAPTURE_TEST_FILES = 'src/**/*.android-capture.integration.test.ts';

/**
 * The README's demo films, which write PNG frames into `demo-films/` for `encode-demo-films`
 * (`npm run capture:films`).
 *
 * They share the `*.desktop-capture.` suffix with the desktop store shots, so each of the two desktop
 * capture projects names its files: refreshing the screenshots must not re-record the film, and the other
 * way round.
 */
const FILMS_CAPTURE_DESKTOP_TEST_FILES = 'src/captures/*.desktop-capture.integration.test.ts';

/**
 * A film stages several frames and settles between them, well past the desktop project's 30s default.
 */
const CAPTURE_TIMEOUT_IN_MILLISECONDS = 600_000;

/**
 * The closures both capture suites stage their frames with.
 */
const SCREENSHOT_STAGES_FILE = 'src/test-helpers/screenshot-stages.test.helper.ts';

/**
 * The AVD the mobile shots are taken on: 900x1600 at density 320, exactly the size the community directory asks
 * for, so the capture needs no crop, no rescale and no letterbox. The shared `obsidian_test` AVD cannot produce
 * it, and resizing that one at runtime recreates the activity and with it the WebView the Appium session is
 * attached to.
 */
const SCREENSHOT_AVD_NAME = 'obsidian_screenshots';

/**
 * The trigram index's memory budget suite, which runs as its own project, `integration-tests:desktop-performance-budget`,
 * in its own Obsidian instance, before the other performance suites. Run after the engine benchmark in one shared
 * renderer, it measured what the prototypes left behind rather than the plugin: the renderer kept the pages of the
 * prototype build's +919 MiB peak, so the plugin's build read +452 to +526 MiB at its peak and +129 to +139 MiB at rest,
 * of which disabling the plugin gave back 26 MiB. Run alone on the same idle machine, its steady reading was 42 to 74 MiB below its baseline
 * (2026-12-04). Its hyphenated name keeps it out of the `integration-tests:desktop-performance:*` glob, so the two
 * projects never start an instance each at once.
 */
const PERFORMANCE_BUDGET_TEST_FILES = 'src/trigram-index/trigram-index-budget.desktop-performance.integration.test.ts';

const APPIUM_URL = 'http://localhost:4723';

/**
 * This AVD is cold-booted and rarely used, so Obsidian's first layout on it is far slower than on the shared one,
 * and the 90s default expires while it is still starting up.
 */
const LAYOUT_READY_TIMEOUT_IN_MILLISECONDS = 240_000;

/**
 * One `it` per note runs every button in that note, and each button re-opens the note, walks the preview
 * to find itself and then waits for a result. A note with several buttons blows past the desktop
 * project's 30s default — which fails the whole note with a bare vitest timeout instead of naming the
 * button that actually misbehaved.
 */
const DEMO_VAULT_TIMEOUT_IN_MILLISECONDS = 600_000;

/**
 * Where every `.svelte` / `.vue` import in a unit test's module graph is sent. Compiling a single-file
 * component is the bundler's job, and the plugin that does it is a dependency only of the bundler that
 * was chosen — so a unit test that imports the plugin's own code would otherwise fail on a file vitest
 * cannot transform. Absolute, because a vite alias replacement is resolved from the project root rather
 * than from this file.
 */
const FRAMEWORK_COMPONENT_STUB_PATH = fileURLToPath(new URL('framework-component-stub.ts', import.meta.url));

/**
 * Where every `.wasm` import in a unit test's module graph is sent, for the same reason as the component
 * stub above. Vitest resolves a `.wasm` through vite's own WebAssembly helper, which fetches it from a
 * URL that exists only under a dev server — so a unit test that imports the plugin's own code fails on
 * `Failed to parse URL` before it runs a single assertion.
 */
const WASM_MODULE_STUB_PATH = fileURLToPath(new URL('wasm-module-stub.ts', import.meta.url));

/**
 * Where every stylesheet import in a unit test's module graph is sent. `src/main.ts` imports one for its
 * side effect, and on the `tailwind` styling the file it names is generated by the first build — so a
 * unit test run on a fresh clone would otherwise fail to resolve it.
 */
const STYLESHEET_STUB_PATH = fileURLToPath(new URL('stylesheet-stub.ts', import.meta.url));

export const config = defineObsidianPluginVitestConfig({
  customProjects(context: ObsidianPluginVitestConfigContext): TestProjectConfiguration[] {
    return [
      {
        test: {
          ...context.desktopPerformance,
          // The shared performance project excludes this suite; this project is the one that runs it.
          exclude: [...configDefaults.exclude],
          include: [PERFORMANCE_BUDGET_TEST_FILES],
          name: 'integration-tests:desktop-performance-budget'
        }
      },
      {
        test: {
          ...context.desktop,
          globalSetup: [DEMO_VAULT_GLOBAL_SETUP_FILE],
          include: [DEMO_VAULT_TEST_FILES],
          name: 'integration-tests:demo-vault',
          setupFiles: [PLAIN_SETUP_FILE],
          testTimeout: DEMO_VAULT_TIMEOUT_IN_MILLISECONDS
        }
      },
      // The capture projects photograph the demo vault's own `Materials/`, so a re-capture shows what a reader who
      // Opens `demo-vault/` sees.
      {
        test: {
          ...context.desktop,
          globalSetup: [DEMO_VAULT_GLOBAL_SETUP_FILE],
          include: [DESKTOP_CAPTURE_TEST_FILES],
          name: 'capture-screenshots:desktop',
          setupFiles: [PLAIN_SETUP_FILE]
        }
      },
      {
        test: {
          ...context.desktop,
          globalSetup: [DEMO_VAULT_GLOBAL_SETUP_FILE],
          hookTimeout: CAPTURE_TIMEOUT_IN_MILLISECONDS,
          include: [FILMS_CAPTURE_DESKTOP_TEST_FILES],
          name: 'capture-films:desktop',
          setupFiles: [PLAIN_SETUP_FILE],
          testTimeout: CAPTURE_TIMEOUT_IN_MILLISECONDS
        }
      },
      {
        test: {
          ...context.android,
          environmentOptions: {
            obsidianTransport: {
              appiumUrl: APPIUM_URL,
              avdName: SCREENSHOT_AVD_NAME,
              layoutReadyTimeoutInMilliseconds: LAYOUT_READY_TIMEOUT_IN_MILLISECONDS,
              type: 'obsidian-android-appium'
            }
          },
          globalSetup: [DEMO_VAULT_GLOBAL_SETUP_FILE],
          include: [ANDROID_CAPTURE_TEST_FILES],
          name: 'capture-screenshots:android'
        }
      }
    ];
  },
  // `^.+` is load-bearing, not decoration: a vite alias built from a RegExp replaces only the part the
  // Pattern MATCHED, so `/\.svelte$/` rewrites the extension and leaves the rest of the specifier glued
  // To the front of the stub path. The pattern has to cover the whole id.
  editContext(context: ObsidianPluginVitestConfigContext): void {
    // The capture suites' staging closures run inside Obsidian, so no unit test reaches them.
    context.coverageExclude.push(SCREENSHOT_STAGES_FILE);
    // The desktop vault seeds the integration-test harness plugin, and the per-worker endpoint is what merges its
    // Library into every closure's `lib`, so the API suite can reach the plugin registry. The Android project has no
    // Suite yet; give it the same two lines when it gets one that needs `lib`.
    context.desktop.globalSetup = ['./scripts/vitest-global-setup.ts'];
    context.desktop.setupFiles = [
      'obsidian-integration-testing/vitest-setup',
      '@mnaoumov/obsidian-dev-toolkit/integration-test-setup'
    ];
    // The engine benchmark needs its corpus written before Obsidian opens the vault.
    context.desktopPerformance.globalSetup = ['./scripts/vitest-global-setup-performance.ts'];
    context.desktopPerformance.exclude = [...configDefaults.exclude, PERFORMANCE_BUDGET_TEST_FILES];
    context.unitTests.alias = [
      { find: /^.+\.(?:svelte|vue)$/u, replacement: FRAMEWORK_COMPONENT_STUB_PATH },
      { find: /^.+\.(?:css|scss)$/u, replacement: STYLESHEET_STUB_PATH },
      // Two patterns because two bundlers do not write the import plainly: vite asks for the asset's URL
      // (`./module.wasm?url`) and parcel uses a scheme (`data-url:./module.wasm`).
      { find: /^.+\.wasm(?:\?.*)?$/u, replacement: WASM_MODULE_STUB_PATH },
      { find: /^data-url:.+$/u, replacement: WASM_MODULE_STUB_PATH }
    ];
  }
});
