# CHANGELOG

## 1.4.0

This release has 2 new features, 2 fixes and 6 documentation changes. 11 maintenance commits (tests, build, CI, refactoring, dependencies) are not listed.

### New

- **notice:** say that the index waits for Obsidian indexing to finish
- **commands:** add `Request a feature` and `Start a discussion`

### Fixed

- **settings:** never save the defaults over settings that could not be read
- **manifest:** give manifest.json and the README one description

### Documentation

- add .env.example with every key of .env
- **demo-vault:** open the documentation site on what the plugin does
- **agents:** drop the lifted `dprint` hold
- **changelog:** link issue references
- say how to float one package while the `obsidian-lib` peer conflict stands
- say how to cut a release and why `obsidian-lib` is held at 13

## 1.3.1

This release has 1 fix and 1 documentation change. 4 maintenance commits (tests, build, CI, refactoring, dependencies) are not listed.

### Fixed

- Doesn't kick in on fresh start on already entered searches ([#3](https://github.com/mnaoumov/obsidian-indexed-search/issues/3))

### Documentation

- say properties, not frontmatter, in the settings guide

## 1.3.0

This release has 1 new feature, 4 improvements and 2 documentation changes. 10 maintenance commits (tests, build, CI, refactoring, dependencies) are not listed.

### New

- **settings:** link the update notice straight to the repository changelog

### Improved

- wait for the metadata cache before the startup index recheck
- **index:** rebuild a trigram segment in bounded batches, like the build
- **index:** keep the trigram build inside its memory budget on CJK text
- **index:** keep the trigram build's peak memory inside its budget

### Documentation

- **readme:** move to the four-audience shape with the search-narrowed film as hero
- build the documentation site from the demo vault

## 1.2.0

This release has 1 new feature, 1 fix, 2 improvements and 7 documentation changes. 7 maintenance commits (tests, build, CI, refactoring, dependencies) are not listed.

### New

- **search:** narrow one- and two-character CJK terms

### Fixed

- **search:** wait for a deferred Search leaf to load before patching it

### Improved

- **index:** keep the index build from blocking the main thread
- **search:** narrow bare terms by file name and keep core's typing shortcut

### Documentation

- sign the license as Michael Naumov
- **demo-vault:** open the Garden sketch drawing note with its H1
- **readme:** add the missing comma to the Debugging section
- write command names as one code span
- **demo-vault:** try the drawing data setting on an `Excalidraw` note ([#2](https://github.com/mnaoumov/obsidian-indexed-search/issues/2))
- **readme:** refresh the See also section
- say the Open demo vault command is desktop-only

## 1.1.1

This release has 1 fix, 1 improvement and 1 documentation change. 3 maintenance commits (tests, build, CI, refactoring, dependencies) are not listed.

### Fixed

- Query is only filtered on ENTER ([#2](https://github.com/mnaoumov/obsidian-indexed-search/issues/2))

### Improved

- **search:** narrow attachments, cache postings and check paths by folder

### Documentation

- **readme:** use the plugin badge line with Obsidian downloads, minimum version, CI and coverage

## 1.1.0

This release has 1 new feature, 1 fix and 3 documentation changes. 3 maintenance commits (tests, build, CI, refactoring, dependencies) are not listed.

### New

- Filter out data from excalidraw compressed section ([#1](https://github.com/mnaoumov/obsidian-indexed-search/issues/1))

### Fixed

- load again after an update or Hot Reload instead of failing on an already published API

### Documentation

- **readme:** show the Buy Me a Coffee button in the Support section
- point the installation section at the community directory listing
- link the changelog from the README

## 1.0.0

This release has 6 new features, 2 fixes, 3 improvements and 5 documentation changes. 10 maintenance commits (tests, build, CI, refactoring, dependencies) are not listed.

### New

- add the Narrow core Search setting, the demo vault, README and screenshots
- **search:** narrow core Search to the trigram index's candidates
- add a search(query) API that answers with core Search's own results
- add a Report a bug command
- **trigram-index:** persistent trigram index with batched builds and crash-safe recheck
- scaffold `Indexed Search`

### Fixed

- **deps:** clear the glob cancellation advisory with a glob 14 override
- **deps:** clear development dependency audit findings

### Improved

- **trigram-index:** bound the build's peak memory and measure it honestly
- **trigram-index:** restart the index from packed per-segment file records
- pick the trigram index engine on a 37,000-note benchmark

### Documentation

- make issue attachments optional and strongly encouraged
- link to the Obsidian resources page
- add issue-filing instructions and the Report a bug command
- document core Search candidate hook and typing gaps
- record the design in AGENTS.md
