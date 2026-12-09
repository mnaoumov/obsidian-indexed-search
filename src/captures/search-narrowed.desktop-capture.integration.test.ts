/**
 * @file
 *
 * Records the README's hero film: queries run in core Search's own pane, which reads only the notes the index
 * cannot rule out, and the setting that switches that off.
 *
 * It writes PNG frames and a manifest into `demo-films/search-narrowed/` through `startFilm()`, and
 * `npm run capture:films` then encodes them into `images/films/` with `encode-demo-films`. The frames are
 * ignored by git; the GIF, the MP4 and the poster are committed.
 *
 * The frames are staged by the closures the store screenshots use, from
 * `src/test-helpers/screenshot-stages.test.helper.ts`, on the demo vault's own `Materials/01 Core Search`. The
 * film ends on the frame it began with, the same query staged again, so the GIF does not jump when it repeats.
 *
 * Excluded from `npm run test:integration` by its file name, and routed by file to the `capture-films:desktop`
 * project in `scripts/vitest-config.ts`.
 */

import { startFilm } from '@mnaoumov/obsidian-dev-toolkit/demo-films/film-recorder';
import { join } from 'node:path';
import process from 'node:process';
// Renamed on purpose: a module-scope `sleep` would shadow the Obsidian runtime global the closures call.
import { setTimeout as sleepInNode } from 'node:timers/promises';
import {
  applyObsidianTheme,
  captureObsidianScreenshot,
  evalInObsidian,
  pollInObsidian,
  readPngDimensions
} from 'obsidian-integration-testing';
import { getTemporaryVault } from 'obsidian-integration-testing/vitest-global-setup-plugin';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { ScreenshotStage } from '../test-helpers/screenshot-stages.test.helper.ts';

import {
  isIndexReady,
  pollStage,
  reserveCaptionBand,
  startStage
} from '../test-helpers/screenshot-stages.test.helper.ts';

/**
 * The README film shape: 1200x720 CSS pixels, shown at width 600.
 */
const WIDTH_IN_PIXELS = 1200;
const HEIGHT_IN_PIXELS = 720;

/**
 * The encoder draws each caption over the bottom of the frame; the app is laid out above it, so the status bar
 * stays visible.
 */
const CAPTION_BAND_IN_PIXELS = 48;

const FILMS_DIRECTORY = join(process.cwd(), 'demo-films');
const FILM_NAME = 'search-narrowed';

const WAIT_TIMEOUT_IN_MILLISECONDS = 60_000;
const TEST_TIMEOUT_IN_MILLISECONDS = 600_000;
const POLL_INTERVAL_IN_MILLISECONDS = 250;

/**
 * A render settle: a poll can say the state behind a frame has arrived, never that its pixels have.
 */
const SETTLE_DELAY_IN_MILLISECONDS = 1500;

/**
 * The part of Electron's `BrowserWindow` the film sizes the window with.
 */
interface ElectronBrowserWindow {
  readonly setContentSize: (width: number, height: number) => void;
}

/**
 * Electron's remote module, which reaches the main-process window from the renderer.
 */
interface ElectronRemote {
  readonly getCurrentWindow: () => ElectronBrowserWindow;
}

/**
 * The desktop renderer's window, which can load Electron's remote module.
 */
interface ElectronWindow extends Window {
  readonly require: (id: '@electron/remote') => ElectronRemote;
}

beforeAll(async () => {
  await applyObsidianTheme({ theme: 'dark', vaultPath: vaultPath() });
  await evalInObsidian({
    async callback({ app, heightInPixels, lib, widthInPixels }): Promise<void> {
      const RESIZE_SETTLE_DELAY_IN_MILLISECONDS = 500;
      const browserWindow = (activeWindow as ElectronWindow).require('@electron/remote').getCurrentWindow();

      // The window's viewport and its content size differ by a border, which the second call takes off.
      browserWindow.setContentSize(widthInPixels, heightInPixels);
      await sleep(RESIZE_SETTLE_DELAY_IN_MILLISECONDS);
      browserWindow.setContentSize(
        2 * widthInPixels - activeWindow.innerWidth,
        2 * heightInPixels - activeWindow.innerHeight
      );
      await lib.waitUntil({
        message: 'the window to take the frame size',
        predicate: () => activeWindow.innerWidth === widthInPixels && activeWindow.innerHeight === heightInPixels
      });

      // Each note opens with its own `# H1`, so the inline title would print every name twice.
      await lib.useVaultConfig({ values: { showInlineTitle: false } });
      app.updateInlineTitleDisplay();
      // No frame is about the right sidebar.
      app.workspace.rightSplit.collapse();
      // The vault switcher would show the harness's generated `temp-vault-XXXXXX` name.
      const style = createEl('style');
      style.textContent = '.workspace-drawer-vault-switcher, .workspace-sidedock-vault-profile { visibility: hidden; }';
      document.head.append(style);
    },
    input: { heightInPixels: HEIGHT_IN_PIXELS, widthInPixels: WIDTH_IN_PIXELS },
    vaultPath: vaultPath()
  });
  await evalInObsidian({
    callback: reserveCaptionBand,
    input: { bandHeightInPixels: CAPTION_BAND_IN_PIXELS },
    vaultPath: vaultPath()
  });
  await pollInObsidian({
    intervalInMilliseconds: POLL_INTERVAL_IN_MILLISECONDS,
    poll: isIndexReady,
    timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS,
    timeoutMessage: 'the trigram index never caught up with every note',
    until: (isResolved: boolean): boolean => isResolved,
    vaultPath: vaultPath()
  });
}, TEST_TIMEOUT_IN_MILLISECONDS);

afterAll(async () => {
  await evalInObsidian({
    async callback({ lib }): Promise<void> {
      await lib.getVaultConfigOverride()?.restore();
    },
    vaultPath: vaultPath()
  });
});

describe('desktop demo film', () => {
  it('search-narrowed - core Search reads only the notes that can match', async () => {
    const film = await startFilm({ filmsFolder: FILMS_DIRECTORY, name: FILM_NAME, theme: 'dark' });

    expect(await stage('search')).toBe('search');
    await film.shot(await shoot(), { caption: 'Core Search, narrowed: only notes that can match are read', hold: 3 });

    expect(await stage('operators')).toBe('operators');
    await film.shot(await shoot(), { caption: 'Same query syntax, same results: OR and a regex', hold: 3 });

    expect(await stage('settings')).toBe('settings');
    await film.shot(await shoot(), { caption: 'One switch turns narrowing off to compare', hold: 2.5 });

    expect(await stage('search')).toBe('search');
    await film.shot(await shoot(), { caption: 'Core Search, narrowed: only notes that can match are read', hold: 0.5 });

    const manifest = await film.finish();
    expect(manifest.frames).toHaveLength(4);
  }, TEST_TIMEOUT_IN_MILLISECONDS);
});

async function shoot(): Promise<Uint8Array> {
  const bytes = await captureObsidianScreenshot({
    heightInPixels: HEIGHT_IN_PIXELS,
    vaultPath: vaultPath(),
    widthInPixels: WIDTH_IN_PIXELS
  });

  expect(readPngDimensions(bytes)).toStrictEqual({
    heightInPixels: HEIGHT_IN_PIXELS,
    widthInPixels: WIDTH_IN_PIXELS
  });

  return bytes;
}

/**
 * Stages a frame and waits in Node until it shows what it is about.
 *
 * @param screenshotStage - The frame to stage.
 * @returns What the frame shows.
 */
async function stage(screenshotStage: ScreenshotStage): Promise<string> {
  const shown = await pollInObsidian({
    input: { stage: screenshotStage },
    intervalInMilliseconds: POLL_INTERVAL_IN_MILLISECONDS,
    poll: pollStage,
    start: startStage,
    timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS,
    timeoutMessage: `the ${screenshotStage} frame never became ready`,
    until: (result: string): boolean => result === screenshotStage,
    vaultPath: vaultPath()
  });
  await sleepInNode(SETTLE_DELAY_IN_MILLISECONDS);
  return shown;
}

function vaultPath(): string {
  return getTemporaryVault().path;
}
