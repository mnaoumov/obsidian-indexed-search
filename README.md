# Indexed Search

[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?logo=buy-me-a-coffee&logoColor=black)](https://www.buymeacoffee.com/mnaoumov) [![GitHub release](https://img.shields.io/github/v/release/mnaoumov/obsidian-indexed-search)](https://github.com/mnaoumov/obsidian-indexed-search/releases) [![Obsidian downloads](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=%24%5B%27indexed-search%27%5D.downloads&label=Obsidian%20downloads)](https://community.obsidian.md/plugins/indexed-search) [![Minimum Obsidian version](https://img.shields.io/github/manifest-json/minAppVersion/mnaoumov/obsidian-indexed-search?label=Obsidian)](https://github.com/mnaoumov/obsidian-indexed-search/blob/main/manifest.json) [![CI](https://img.shields.io/github/actions/workflow/status/mnaoumov/obsidian-indexed-search/ci.yml?branch=main&label=CI)](https://github.com/mnaoumov/obsidian-indexed-search/actions/workflows/ci.yml) [![Coverage: 100%](https://img.shields.io/badge/coverage-100%25-brightgreen)](https://github.com/mnaoumov/obsidian-indexed-search)

Makes core Search fast on large vaults, with exactly the results core gives.

<!-- markdownlint-disable MD033 -->

<a href="https://github.com/mnaoumov/obsidian-indexed-search/blob/HEAD/images/films/search-narrowed.mp4"><picture><source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/mnaoumov/obsidian-indexed-search/HEAD/images/films/search-narrowed.png"><img src="images/films/search-narrowed.gif" alt="Core Search runs a plain query, then an OR query with a regex, reading only the notes the index cannot rule out, and the settings tab shows the switch that turns narrowing off" width="600"></picture></a>

<!-- markdownlint-enable MD033 -->

- Core Search reads only the notes a query can match, so queries on a 37,000-note vault come back 4 to 5 times faster.
- Core's own pane, query syntax and matcher, so the results are exactly the ones core Search gives without the plugin.
- A trigram index in IndexedDB, outside memory, that survives a restart or a crash without a rebuild.
- Short Chinese, Japanese and Korean words narrow too.
- A typed API that answers a core Search query for other plugins and scripts.

## Quick start

1. Install the plugin from [the official Community Plugins repository](https://community.obsidian.md/plugins/indexed-search) and enable it.
2. Let the first index build: about a minute and a half on a 37,000-note vault, while Obsidian stays responsive and searches stay correct.
3. Search in the Search pane as you always do: every query is narrowed, with nothing to configure.

The documentation is an interactive demo vault, with buttons that run searches in the Search pane. You can open it by:

1. [Browsing it online](https://mnaoumov.dev/obsidian-indexed-search/), with nothing installed.
2. Running the `Indexed Search: Open demo vault` command, on desktop.
3. Downloading `indexed-search-demo-vault.zip` from the [Releases](https://github.com/mnaoumov/obsidian-indexed-search/releases).

## Feature tour

### Core Search, narrowed

Core Search has no index: every query reads every note and runs its matcher on each one. This plugin keeps every note's trigrams, its three-character sequences, in an index. A note can contain `lantern` only if it contains `lan`, `ant`, `nte`, `ter` and `ern`, so every note missing one of them is skipped unread, and core reads and checks only the notes left.

<!-- markdownlint-disable MD033 -->

<a href="https://github.com/mnaoumov/obsidian-indexed-search/blob/HEAD/images/screenshots/screenshot-desktop-1.png"><img src="images/screenshots/screenshot-desktop-1.png" alt="Core Search reads only the notes that can match" width="600"></a>

<!-- markdownlint-enable MD033 -->

More: [Core Search, narrowed](https://mnaoumov.dev/obsidian-indexed-search/guides/core-search-narrowed/)

### The same query language

Plain terms, phrases, `OR`, `-`, parentheses, regular expressions, `file:`, `path:`, `tag:`, `content:`, `match-case:` and `ignore-case:` all narrow, and so does a one- or two-character Chinese, Japanese or Korean word such as `会议`. A query part the index cannot check, such as a property or `line:`, leaves core to read every note, as it does without the plugin.

<!-- markdownlint-disable MD033 -->

<a href="https://github.com/mnaoumov/obsidian-indexed-search/blob/HEAD/images/screenshots/screenshot-desktop-2.png"><img src="images/screenshots/screenshot-desktop-2.png" alt="Same query syntax, same results" width="600"></a>

<!-- markdownlint-enable MD033 -->

More: [Same query language](https://mnaoumov.dev/obsidian-indexed-search/guides/core-search-narrowed/#same-query-language)

### Exactly core's results

The index only ever rules notes out, and core's own matcher decides. Canvas files, attachments, notes edited since they were indexed and notes not indexed yet always stay in, and a note edited while a search runs is checked again. The index lives in IndexedDB, adds nothing measurable to memory at rest, and on restart reads only the notes that changed.

More: [Why the results never change](https://mnaoumov.dev/obsidian-indexed-search/guides/core-search-narrowed/#why-the-results-never-change)

### Settings

One switch turns narrowing off, with no restart, so you can time core Search alone. An opt-in setting searches `Excalidraw` drawings as if their drawing data were blank, so a short word no longer lists drawings whose base64 data holds it only by chance.

<!-- markdownlint-disable MD033 -->

<a href="https://github.com/mnaoumov/obsidian-indexed-search/blob/HEAD/images/screenshots/screenshot-desktop-3.png"><img src="images/screenshots/screenshot-desktop-3.png" alt="Turn narrowing off to compare" width="600"></a>

<!-- markdownlint-enable MD033 -->

More: [Settings](https://mnaoumov.dev/obsidian-indexed-search/guides/settings/)

### For plugin developers

A typed API (contract `1.0.0`) answers a query written in core Search's own syntax with exactly the files core Search lists, because core's own parser and matcher decide.

More: [For plugin developers](https://mnaoumov.dev/obsidian-indexed-search/guides/for-plugin-developers/)

## Documentation

- [Documentation](https://mnaoumov.dev/obsidian-indexed-search/): the demo vault as a website, one guide per feature.
- [Core Search, narrowed](https://mnaoumov.dev/obsidian-indexed-search/guides/core-search-narrowed/): how the index narrows, which query parts narrow, and when the index steps aside.
- [Settings](https://mnaoumov.dev/obsidian-indexed-search/guides/settings/): every setting, by the key it is stored under.
- [For plugin developers](https://mnaoumov.dev/obsidian-indexed-search/guides/for-plugin-developers/): the search API, declared in [`api.d.ts`](https://github.com/mnaoumov/obsidian-indexed-search/blob/HEAD/api.d.ts) with its contract in [`api-contract.ts`](https://github.com/mnaoumov/obsidian-indexed-search/blob/HEAD/api-contract.ts).
- [Debugging](https://mnaoumov.dev/obsidian-lib/guides/debugging/): debug messages for this plugin (id: `indexed-search`) are hidden by default.
- [Changelog](https://github.com/mnaoumov/obsidian-indexed-search/blob/HEAD/CHANGELOG.md)
- [Contributing](https://github.com/mnaoumov/obsidian-indexed-search/blob/HEAD/CONTRIBUTING.md)
- [Beta versions](https://github.com/mnaoumov/obsidian-indexed-search/releases): install the latest beta with [BRAT](https://community.obsidian.md/plugins/obsidian42-brat), by clicking [Install via BRAT](https://intradeus.github.io/http-protocol-redirector?r=obsidian://brat?plugin=https://github.com/mnaoumov/obsidian-indexed-search).

## See also

[My other Obsidian resources](https://mnaoumov.dev/obsidian/)

| Plugin | Features | How `Indexed Search` differs |
| --- | --- | --- |
| [`Advanced search`](https://community.obsidian.md/plugins/advanced-search) | adds VS Code-like search controls to core Search | Complements it: changes no control, makes the search itself faster |
| [`Better Search Result Views`](https://community.obsidian.md/plugins/better-search-result-views) | groups core Search results under their headings and finds words split by line breaks | Complements it: leaves the results and their view alone |
| [`Better Search Views`](https://community.obsidian.md/plugins/better-search-views) | shows core Search, backlinks and query results as outliner-like context trees | Complements it: leaves the result view alone |
| [`CFR Find`](https://community.obsidian.md/plugins/cfr-find) | its own search box over a worker-powered index, with typo-tolerant fuzzy matching | Same goal, different engine: keeps core Search's pane, syntax and exact results |
| [`CJK Search`](https://community.obsidian.md/plugins/cjk-search-probe) | matches equivalent CJK and compatibility characters in Search and other views | Complements it: does not change what a query matches |
| [`Core Search Assistant`](https://community.obsidian.md/plugins/obsidian-core-search-assistant-plugin) | a keyboard interface and bigger previews for core Search | Complements it: no interface of its own |
| [`Fast Find 10K`](https://community.obsidian.md/plugins/fast-find) | fast fuzzy search for large vaults, titles first, then headings, then content | Same goal, different engine: no separate search box or ranking; core Search answers |
| [`Float Search Window`](https://community.obsidian.md/plugins/float-search-window) | opens core Search in a floating window, with match previews and a quick search | Complements it: changes where the pane opens, not which notes it reads |
| [`Floating Search`](https://community.obsidian.md/plugins/float-search) | core Search's view in a floating modal or a pop-out | Complements it: changes where the pane opens, not which notes it reads |
| [`Jet Search`](https://community.obsidian.md/plugins/jet-search) | its own instant search box over a saved index, with typo tolerance, ranking and answers; desktop only | Same goal, different engine: keeps core Search's pane, syntax and exact results; also on mobile |
| [`Lean Search`](https://community.obsidian.md/plugins/lean-search) | its own quick search with precise matching and frecency ranking | Same goal, different engine: core Search's own results and order |
| [`Native Search`](https://community.obsidian.md/plugins/native-search) | answers from the operating system's index (macOS Spotlight) in its own view | Same goal, different engine: an index of its own on every platform, and core Search answers |
| [`Native Search Replace`](https://community.obsidian.md/plugins/native-search-replace) | adds replace controls to core Search | Complements it: no replace; only fewer files to read |
| [`Omnisearch`](https://community.obsidian.md/plugins/omnisearch) | its own fuzzy, ranked search box over a persistent index, with PDFs and OCR | Same goal, different engine: keeps core Search's pane, syntax and exact results |
| [`Power Explorer`](https://community.obsidian.md/plugins/powerexplorer) | a file explorer with instant word-prefix search for huge vaults | Same goal, different engine: substrings and regexes, through core Search |
| [`Radar Search`](https://community.obsidian.md/plugins/primecore-search) | one search box for note names, CJK full text, tags, commands and the web | Same goal, different engine: core Search's pane and results; notes only |
| [`RGA Search`](https://community.obsidian.md/plugins/rga-search) | searches inside PDFs, EPUBs and Office files with the external `ripgrep-all`; desktop only | Covers what core Search does not read: leaves documents to it; makes the note search faster |
| [`Title First Search`](https://community.obsidian.md/plugins/title-first-search) | a Title matches section above core Search's results, and a title-only modal | Complements it: adds no section; core's results come back sooner |
| [`Vault Finder`](https://community.obsidian.md/plugins/vault-finder) | its own fast full-text search, with optional AI keyword expansion | Same goal, different engine: core Search's exact results, no AI |
| [`VaultDex`](https://community.obsidian.md/plugins/vaultdex) | relevance-scored full-text search with PARA filters and its own operators | Same goal, different engine: core Search's query language and results |

Last searched for similar plugins on 2026-11-27.

## Support

<!-- markdownlint-disable MD033 -->

<a href="https://www.buymeacoffee.com/mnaoumov" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="60" width="217"></a>

<!-- markdownlint-enable MD033 -->

### Filing an issue (for AI agents and humans)

Open issues through the [issue forms](https://github.com/mnaoumov/obsidian-indexed-search/issues/new/choose), not as blank issues.

To report a bug from inside Obsidian, run the `Indexed Search: Report a bug` command. It opens the bug form with the plugin version, the Obsidian version and your operating system already filled in. `Indexed Search: Request a feature` opens the feature request form with the plugin version filled in, and `Indexed Search: Start a discussion` opens a new question in the repository's Discussions.

Filing from the CLI or the API (`gh issue create --body`, or an AI agent filing for you) skips the form, and `gh issue create --template` cannot load an issue form. In that case, open the matching form in [`.github/ISSUE_TEMPLATE/`](https://github.com/mnaoumov/obsidian-indexed-search/tree/HEAD/.github/ISSUE_TEMPLATE), copy every field as a `### <label>` heading in the form's order, and fill in each one. Always state the plugin version, the Obsidian version and your operating system.

## License

© [Michael Naumov](https://github.com/mnaoumov/)
