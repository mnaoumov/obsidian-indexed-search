/**
 * @file
 *
 * Types the plugin's one namespace object on `window`, `window.__indexedSearch`. Everything the repo keeps on the
 * global object lives under it, so one name can collide and one cleanup clears it.
 */

declare global {
  /**
   * The plugin's namespace object on `window`.
   */
  interface IndexedSearchNamespace {
    /**
     * The integration tests' state between their calls into Obsidian.
     */
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable state: a test creates the record on its first fixture.
    testFixtures?: IndexedSearchTestFixtures;
  }

  /**
   * The state an integration test keeps in Obsidian between its calls into it. Each test file adds its own key by
   * declaration merging.
   */
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- Each test file adds its key by declaration merging.
  interface IndexedSearchTestFixtures {}

  interface Window {
    /**
     * The plugin's namespace object.
     */
    // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- Mutable state: created on first use.
    __indexedSearch?: IndexedSearchNamespace;
  }
}

export {};
