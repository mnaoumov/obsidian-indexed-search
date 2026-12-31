# Releases

## Releasing

- **Cut a release on CI: `gh workflow run release.yml -f bump=<major|minor|patch>`.** The release script here is `npm run release` (not `npm run version`). Run locally, it tags and publishes by itself, and `.github/workflows/attest-release-assets.yml` attests the assets on `release: published` (dispatch it with `-f tag=<x.y.z>` for a release whose attest run never happened). `release.yml` has no tag-push trigger since 2026-12-22: in tag mode it failed red with `The release '<x.y.z>' is already published` (1.3.1, 2026-12-18). The dispatch publishes once, from CI, and was green for 1.3.0.
- **`sass-embedded` is held at `~1.109.0`** (`pinned-versions.json`), because `vite` peer-accepts only 1.x and `npm install` ends in `ERESOLVE` with 2.x in the tree. `npm ls --all --package-lock-only` must exit 0. Never use `--legacy-peer-deps`: it prunes the peer-installed packages (`vite`, `svelte`, `@codemirror/*`) from the lock.

## The listing

**Released and listed:** 1.0.0 (commit `1ab4e6c`) is live in the community directory at <https://community.obsidian.md/plugins/indexed-search>. Its automated review (read 2026-11-06) is Satisfactory with 7 issues and no manifest or README finding: Medium `fs` and Electron IPC, from the demo-vault opener `@mnaoumov/obsidian-lib` bundles; Info for the demo-vault zip as an extra release file, vault enumeration (inherent to the index), one network call, and the malware and network scans being unavailable. None needs a change.
