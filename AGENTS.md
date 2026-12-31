# AGENTS.md

This file provides guidance to AI coding agents working with code in this repository.

## Filing an issue (for AI agents and humans)

Open issues through the [issue forms](https://github.com/mnaoumov/obsidian-indexed-search/issues/new/choose), not as blank issues.

Filing from the CLI or the API (`gh issue create --body`, or an AI agent filing for you) skips the form, and `gh issue create --template` cannot load an issue form. In that case, open the matching form in [`.github/ISSUE_TEMPLATE/`](https://github.com/mnaoumov/obsidian-indexed-search/tree/HEAD/.github/ISSUE_TEMPLATE), copy every field as a `### <label>` heading in the form's order, and fill in each one. Always state the plugin version, the Obsidian version and your operating system.

## Topic Files: Read One Before the Work It Names

This file holds only what every edit here needs. The rest is in `docs/agents/`, which the documentation site does not include. When a line below matches your work, read its file before you start:

1. **`src/search/`, or a search that is slow, never finishes or gives another result than core**: [narrowing.md](docs/agents/narrowing.md)
2. **The translation of a query, a patch of core Search, or a new Obsidian version**: [core-search.md](docs/agents/core-search.md)
3. **How text or a path is folded, or which files can be candidates**: [case-folding.md](docs/agents/case-folding.md)
4. **`src/trigram-index/`: the stored records and their schema version, the build, the restart, live changes or damaged records**: [trigram-index.md](docs/agents/trigram-index.md)
5. **`src/trigram-index/short-grams.ts`, or the build of a segment with Chinese, Japanese or Korean text**: [cjk-short-grams.md](docs/agents/cjk-short-grams.md)
6. **`src/search/excalidraw-drawing.ts`, or the `shouldIgnoreExcalidrawDrawings` setting**: [excalidraw.md](docs/agents/excalidraw.md)
7. **`src/api/`, `api.d.ts` or `api-contract.ts`**: [search-api.md](docs/agents/search-api.md)
8. **A `desktop-performance` suite, a figure over its budget, or a claim about speed or memory**: [performance-suite.md](docs/agents/performance-suite.md)
9. **`src/prototypes/`, or a proposal to change the engine**: [engine-decision.md](docs/agents/engine-decision.md)
10. **A demo vault note, the documentation site, a screenshot or the README film**: [docs-site-and-captures.md](docs/agents/docs-site-and-captures.md)
11. **A release, the pinned `sass-embedded`, or a finding of the community directory**: [releases.md](docs/agents/releases.md)

**New text goes into a topic file, never here.** A new topic gets a line above in the same commit. AI coding tools load this whole file into every session, so it stays under 40000 characters.

## Overview

`Indexed Search` makes Obsidian's core Search fast on large vaults, with exactly the results core gives. Core keeps its UI, its query syntax and its own matcher. The plugin only hands core the **candidate files** a query can possibly match, so core checks those instead of reading every file in the vault.

The candidates come from a **trigram index**, the technique of Google Code Search (Russ Cox, *Regular Expression Matching with a Trigram Index*, 2012). The index lives in IndexedDB, outside the JS heap, and survives restarts, crashes and forced quits without a full rebuild.

What already exists, so the plugin does not rebuild it:

- **`Omnisearch`** (`omnisearch`) keeps a persistent full-text index too, but behind its own fuzzy, ranked search box on MiniSearch, an in-memory inverted index. It does not change what core Search does, and its results are not core's.
- **`CFR Find`** (`cfr-find`), **`Power Explorer`** (`powerexplorer`), **`Lean Search`** (`lean-search`), **`VaultDex`** (`vaultdex`), **`Vault Finder`** (`vault-finder`), **`Fast Find 10K`** (`fast-find`), **`Jet Search`** (`jet-search`) and **`Radar Search`** (`primecore-search`) are other separate search UIs with their own index or ranking.
- **`RGA Search`** (`rga-search`) searches inside PDFs, EPUBs and Office files through the external `ripgrep-all`, which core Search does not read at all.
- **`Native Search`** (`native-search`) answers from the operating system's own index (macOS Spotlight) in a separate UI.
- **`Core Search Assistant`** (`obsidian-core-search-assistant-plugin`), **`Better Search Views`** (`better-search-views`), **`Advanced search`** (`advanced-search`), **`Native Search Replace`** (`native-search-replace`), **`Better Search Result Views`** (`better-search-result-views`), **`CJK Search`** (`cjk-search-probe`), **`Title First Search`** (`title-first-search`), **`Floating Search`** (`float-search`) and **`Float Search Window`** (`float-search-window`) extend core Search's interface or matching, but none makes it faster.

None of them speeds up core Search itself while keeping its results. That is this plugin's whole scope.

## Current state

The repo was generated on 2026-10-26 with `create-obsidian-plugin` (preset `all-in-one`, CSS, desktop and mobile, the unofficial API subset, no editor extensions). Its answers are in `.create-obsidian-plugin.json`, so re-running the generator in this folder updates every file not edited by hand. The scaffold's sample commands and sample setting are gone; the settings are `shouldNarrowSearch` (default on), which `SearchNarrowingComponent` reads on every search, so off, core Search and the API scan every file while the index stays current, and `shouldIgnoreExcalidrawDrawings` (default off; see "`Excalidraw` drawing data" in [excalidraw.md](docs/agents/excalidraw.md)). `src/prototypes/` holds the two measured engine prototypes and their benchmark; the engine is chosen, and the numbers are in "Engine decision" in [engine-decision.md](docs/agents/engine-decision.md).

**Built:** the persistent trigram index, in `src/trigram-index/` (see "The index as built" in [trigram-index.md](docs/agents/trigram-index.md)), which the plugin opens once Obsidian's metadata cache has finished indexing and keeps current; the core-Search hook with its query translation, in `src/search/` (see "The narrowing as built" in [narrowing.md](docs/agents/narrowing.md)), so core Search reads only the candidates; and the public API, in `src/api/` (see "The search API" in [search-api.md](docs/agents/search-api.md)).

**Unit coverage is gated at 100%.** `npm run test:coverage` (`scripts/test-coverage.ts`, `minCoverageInPercents: 100`) fails below 100% of lines, branches, functions and statements of `src`. A typed-array or map read whose index is in range by construction goes through `ensureNonNullable`, not a `?? 0` fallback no test can reach. The only exclusions are the benchmark prototypes in `src/prototypes/` that run only inside Obsidian under the desktop performance suite, each with an inline `/* v8 ignore file -- ... */` stating why; `byte-search.ts` and `brute-scan-protocol.ts` are unit tested like the rest.

## Design

### Identical results, by construction

**The index only ever narrows; core always decides.** For each query the plugin computes a set of candidate files that is a SUPERSET of the files that match, and core's own matcher runs on those. A file the index wrongly includes costs time and nothing else. A file it wrongly excludes is a wrong result, so every rule below errs towards including.

- Find core Search's scan in `app.js` first (`obsidian-typings` may already declare it), and patch the step that lists the files to check. Do not reimplement the matcher, the query parser or the result rendering.
- Parse the query the way core does, from the same source text and flags. Any query part the plugin does not fully understand is "every file". That includes `line:`, `block:` and `section:` until each is shown to be safe to narrow, and anything new in a later Obsidian version.
- `file:`, `path:` and `tag:` narrow through the caches Obsidian already keeps, with no index of their own.
- An operator combines candidate sets the way the query combines matches: `AND` intersects, `OR` unites, and a negated term narrows nothing.

### Memory is a hard budget

The target is a vault of 37,000 notes and 110 MB of text, and a search plugin that runs out of memory on it has failed. So:

- **Postings are compact:** files as integer ids, sorted and delta-encoded in typed arrays. No token positions, because core's matcher re-reads the candidates anyway. No copies of note text, no stored excerpts, no JS array of strings or `Map` per trigram.
- **The index is kept in IndexedDB, not in the heap:** one record per trigram and segment of files, so a query reads only the records its own trigrams need, one per segment whose trigram record names it. A list of at most 32 bytes is the exception: it sits inline in its segment's trigram record, which is in memory anyway (see "The performance suite on 1.15.1 with the attachments" in [performance-suite.md](docs/agents/performance-suite.md)).
- **Building never holds every file's text at once:** files are read, indexed and released in batches.
- **A budget is set up front** for peak and steady heap, and the performance tests fail when it is exceeded. Set on 2026-10-28, before the first measurement, for the 37,000-note, 110 MB target vault. Each figure is what the engine ADDS to Obsidian's renderer over the same moment without it:
  - **Steady (at rest, after a forced GC): at most 64 MB**, counting the main isolate's JS heap, its `ArrayBuffer`s and every worker it keeps (process RSS). That is under 60% of the text size, so an engine that keeps the corpus resident cannot meet it.
  - **Peak (during a full build): at most 256 MB** over the pre-build reading, on the same three counters. A baseline the process is still giving memory back from reads high, so the test also takes the build's largest rise over its own lowest reading, and asserts on the larger of the two.
  - **On disk: at most 220 MB**, twice the text.

### Crash-safe persistence

The index must survive a crash or a forced quit with no full rebuild:

- Writes go in small transactions, so a kill loses at most the last batch.
- Each file's indexed `mtime` and `size` are stored with it. At startup only files whose `mtime` or `size` changed, or which are new or gone, are re-indexed.
- A damaged record is detected and only its part is rebuilt, with a log line.
- Until the index has caught up, a query falls back to core's full scan for the files not yet indexed, so results are never missing.

### Shared code

Obsidian's word class and the performance-vault generator come from `@mnaoumov/obsidian-lib` and `@mnaoumov/obsidian-dev-toolkit`, never copied; the device-local store is `obsidian-lib`'s `LocalDataStore`. The brute-scan prototype's workers are an `obsidian-lib` `WorkerPoolComponent`, each worker loaded with its own share by index, and its worker entry exposes its handlers with `exposeWorkerApi`. A renderer bundle (`scripts/helpers/renderer-bundle.ts`) reads `obsidian` from the module the harness hands `evalInObsidian` callbacks, because a script's own `require` does not know it. The file-change pipeline and the case folding are this plugin's own, for the reasons in "The index as built" in [trigram-index.md](docs/agents/trigram-index.md).

## Rules that hold in every edit

The reasons and the measurements are in the topic file each rule links.

1. A posting record is written before the record that names it, and the file records last, so a kill at any write loses no result ([trigram-index.md](docs/agents/trigram-index.md)).
2. A change of what a stored record means raises the schema version, so an older index is rebuilt once instead of read wrongly ([trigram-index.md](docs/agents/trigram-index.md); versions 2 and 3 are in [cjk-short-grams.md](docs/agents/cjk-short-grams.md) and [performance-suite.md](docs/agents/performance-suite.md)).
3. The build and the rebuild of a segment give the main thread back: no task over 200 ms ([trigram-index.md](docs/agents/trigram-index.md)).
4. A note whose stats changed, or a note or canvas the index does not vouch for, is always a candidate ([narrowing.md](docs/agents/narrowing.md)).
5. No patch of core Search is held across an `await` ([core-search.md](docs/agents/core-search.md)).
6. Speed is compared with core on the same query after a reset query, because core answers a repeated one from its last matches ([performance-suite.md](docs/agents/performance-suite.md)).
