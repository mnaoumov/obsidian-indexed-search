# Why the engine is a trigram index

## Measured, not assumed

Every claim of the design in `AGENTS.md` is measured on a generated vault of the target size (37,000 notes, 110 MB of text, a share of it Cyrillic):

- heap at peak and at rest, build time, database size on disk;
- cold start after a kill mid-build and after a kill mid-update;
- query latency against core Search without the plugin, for plain terms, phrases and regex.

**The alternative is measured beside it:** keep every note's text in memory as UTF-8 in one shared buffer (about 110 MB) and brute-scan it in workers per query, the way `Everything`'s `content:` search answers instantly. It is exact by construction and its memory is predictable, but it holds all the text in the heap and has to fold non-Latin case over UTF-8 bytes. If it wins on the numbers, the plugin is built on it instead.

## Engine decision: the trigram index (measured 2026-10-28)

**The plugin is built on the trigram index in IndexedDB, not the in-memory brute scan.** The brute scan's resident text is about twice the steady budget, and the index fits it with room to spare. They tie on query speed, and both beat core Search by 5 to 30 times.

`npm run test:integration:desktop:performance` re-measures both engines. It runs `src/prototypes/engine-benchmark.desktop-performance.integration.test.ts` in a real desktop Obsidian (1.14.5) against core Search with nothing patched. The prototypes live beside it in `src/prototypes/` and are loaded into the renderer as a bundled script, so the plugin build does not ship them. `INDEXED_SEARCH_TRIGRAM_SEGMENT_SIZE` overrides the trigram segment size, and `BULK_CORES` sets the brute scan's worker count (2 here).

**The corpus** is the shared generator's 37,000 notes and exactly 110,000,000 UTF-8 bytes, with a 25% Cyrillic share, generated with `prose: 'varied'` (`@mnaoumov/obsidian-dev-toolkit` 7.3.0 and later; `scripts/vitest-global-setup-performance.ts`). Its 34,000 filler notes draw seeded, Zipf-distributed words from a synthetic 20,000-word vocabulary per language, with a 2% tail of rare tokens (`rareTokenShare`: id-like tokens and frequency-weighted letter words), and filler note `i` holds the planted term `zq<n>x` for every power of ten `n` dividing `i`, as consecutive words of its first sentence. So every query's match count is known exactly: `zq100x`, the phrase `"zq10x zq100x"` and `/zq100?0x/` match 340 notes, and `q1000` matches 34. The planted terms are ASCII, so the other-case query is `ZQ100X`; Cyrillic case folding is covered by the unit tests, not the benchmark. The rare tokens carry digits, so `/[0-9]{5}/` matches 10,925 notes, a count the benchmark measures rather than predicts. The corpus holds 84,211 distinct trigrams. Without the rare-token tail (7.2.0, or `rareTokenShare: 0`) its consonant-vowel vocabulary gave only 6,959, so every trigram had long posting lists in every segment.

The engine decision below was measured on an earlier, local rewrite of the same corpus: random letters weighted by frequency, plus 2% id-like tokens, giving 90,136 distinct trigrams, with its own planted needles (`quillwort`, `silver harbour lantern`, `журавлина`). That rewrite was dropped once the shared generator had varied prose. "Re-measured on the shared varied prose" further down has the current numbers.

**What one query costs**, as medians: core Search over every file, against each engine's candidate computation plus core Search restricted to those candidates. Core's timings are from the 8,192-segment run, with the OS file cache warm and the result pane rendering.

| Query (core syntax) | Core matches | Core alone | Trigram, segment 8,192 | Trigram, segment 2,048 | Brute scan, 2 workers |
| --- | ---: | ---: | ---: | ---: | ---: |
| `quillwort` | 255 | 550 ms | 25 + 11 ms | 57 + 25 ms | 65 + 11 ms |
| `"silver harbour lantern"` | 85 | 730 ms | 28 + 6 ms | 100 + 6 ms | 52 + 6 ms |
| `llwor` (infix) | 255 | 584 ms | 24 + 10 ms | 63 + 10 ms | 83 + 27 ms |
| `/silver harbou?r lantern/` | 170 | 719 ms | 14 + 9 ms | 79 + 10 ms | 90 + 9 ms |
| `ЖУРАВЛИНА` (other case) | 85 | 416 ms | 25 + 5 ms | 61 + 7 ms | 47 + 6 ms |
| `/[0-9]{5}/` (no trigram) | 2,261 | 737 ms | falls back: 765 ms | falls back: 820 ms | 89 + 189 ms |

Every candidate set contained every file core matched, on every query and in every run.

**What each engine holds**, as deltas over the same moment without it. `process.memoryUsage().arrayBuffers` reads 0 in Obsidian's renderer, so typed arrays are visible only in RSS, which also includes the workers.

| | Trigram, segment 8,192 | Trigram, segment 2,048 | Brute scan | Budget |
| --- | ---: | ---: | ---: | ---: |
| Build time | 54 s | 201 s | 3.7 s, again on every start | |
| Peak during build: JS heap / RSS | +32 MB / +446 MB | +33 MB / +287 MB | +15 MB / +216 MB | 256 MB |
| At rest after GC: JS heap / RSS | ~0 / ~0 | ~0 / ~0 | ~0 / +126 to +166 MB | **64 MB** |
| On disk (`navigator.storage` usage delta) | 71 MB | 93 MB | none | 220 MB |
| IndexedDB records | 427,341 | 1,372,286 | | |
| Restart: open / first answer | 10 ms / 19 ms | 73 ms / 128 ms | full re-read of every note | |

The decision follows from those numbers:

1. **Steady memory rules out the brute scan.** Its corpus stays resident (+126 to +166 MB RSS), two to two-and-a-half times the 64 MB steady budget. The index adds nothing measurable at rest.
2. **Restart favours the index.** It is usable 19 ms after opening. The brute scan re-reads all 110 MB on every start: 3.7 s here with the OS cache warm. `Advanced Metadata Cache` measured 231 s for a first read after a copy, on a 78 MB vault.
3. **Query speed is a tie.** Both answer in 20 to 110 ms, end to end, where core takes 0.4 to 0.8 s.
4. **The index's weak spot is a regex with no required trigram.** It falls back to core's full scan (`/[0-9]{5}/`: about 0.77 s, the same as core). The brute scan answers that one in 278 ms. Such queries keep core's speed and lose nothing.

What the real index takes from these numbers:

1. **Use segments of 8,192 files.** Against 2,048, there are three times fewer records, the build is 3.7 times faster, the database is 24% smaller and candidates come back 2 to 5 times sooner.
2. **The build's peak RSS is over budget, and the JS heap is not the cause.** The heap rose by only 32 MB. The extra RSS follows the size of each segment's single write transaction: +287 MB at 2,048 files, +446 MB at 8,192. Writing each segment in bounded batches of puts, each awaited, is the first thing to measure. A larger segment must not buy speed back with peak memory.
3. **Delete common trigrams before they are written.** The prototype writes the posting lists and only then deletes the trigrams in 90% or more of the files. With document frequencies known only at the end, the real build needs a cheaper route: keep the counts, and drop or skip lists past the threshold as segments merge.

## Re-measured on the shared varied prose (2026-10-29)

The same benchmark, on the toolkit's `prose: 'varied'` corpus (7.3.0, with its rare-token tail). The trigram segment size is 8,192, the brute scan has 2 workers, and the machine had other bulk work running. The table gives the medians of two runs, with the candidate time first and the restricted core time second.

| Query (core syntax) | Core matches | Core alone | Trigram | Brute scan |
| --- | ---: | ---: | ---: | ---: |
| `zq100x` | 340 | 633 to 787 ms | 64 to 68 + 27 to 28 ms | 83 to 113 + 25 to 27 ms |
| `"zq10x zq100x"` | 340 | 647 to 653 ms | 56 to 95 + 23 to 27 ms | 51 to 58 + 26 to 30 ms |
| `q1000` (infix) | 34 | 556 to 564 ms | 62 to 106 + 5 to 6 ms | 87 to 136 + 4 ms |
| `/zq100?0x/` | 340 | 588 to 602 ms | 57 to 58 + 24 to 26 ms | 96 to 123 + 27 to 30 ms |
| `ZQ100X` (other case) | 340 | 530 to 854 ms | 63 to 68 + 21 to 28 ms | 79 to 96 + 24 to 27 ms |
| `/[0-9]{5}/` (no trigram) | 10,925 | 1.6 to 2.3 s | falls back: 1.7 to 2.6 s | 0.1 + 1.0 to 1.7 s |

Every candidate set again contained every file core matched. `q1000` gives the trigram index 46 candidates for 34 matches, because rare tokens hold its trigrams apart. The prototype's build took 56 to 63 s and wrote 289,740 records, 20 to 38 MiB on disk. Restart took 64 to 81 ms to open the index and 110 to 145 ms to the first answer. The brute scan built in 3.8 to 4.0 s, peaked at +212 to +225 MiB RSS and kept +120 to +123 MiB at rest. So the decision stands: the brute scan's resident text is still about twice the 64 MiB steady budget, and the two engines still tie on query speed.

**The real index's peak build RSS was unstable on this corpus.** `trigram-index-budget.desktop-performance.integration.test.ts` measured +300 MiB in one run, which failed the 256 MiB budget, and +86 MiB in the next, which passed every assertion. Its JS heap rose by 26 to 47 MiB, its build took 220 to 273 s, it used 47 to 49 MiB on disk, and its restart took 0.65 to 0.73 s with no note read. On 7.2.0's corpus, with no rare-token tail, the same test measured +311 and +254 MiB.

## Why the build's peak swung, and why it is slow (2026-10-29)

Profiled by running `TrigramIndex.sync` directly over the varied corpus in desktop Obsidian 1.14.5. RSS and heap were sampled every 20 ms into 2 s buckets, private bytes were read every 200 ms through Electron's `process.getProcessMemoryInfo()`, and every file read and store call was timed.

1. **The swing came from the build: every segment's buffers stayed resident.** Each segment allocated fresh postings buffers and grew them by doubling: the packed-pair array (tens of MiB per segment of 8,192 files), its frequency and last-seen arrays, plus one `Uint32Array` per trigram run. Garbage after the segment, they lived outside the JS heap, which grew only 30 to 90 MiB, so V8 rarely ran the major collection that frees them. RSS rose about 120 MiB per segment and fell back only at the end of the build. With the count fix below simulated, the peak reached +470 MiB RSS and +548 MiB private bytes. How much a run retained depended on when a collection happened to land. That is the +86 to +300 MiB swing.
2. **The fix: allocate the buffers once per build.** `SegmentPostings.reset` empties the collection for the next segment and keeps its buffers. `runs()` turns the sorted pairs into file ids in place and yields views, with no copy per run. `encodePostings` encodes into one shared scratch buffer and copies out only the bytes it wrote. On the same profile, the peak fell to +177 to +216 MiB RSS (+215 to +252 MiB private bytes) when commits are fast, and to +162 MiB on today's slow commits.
3. **The measurement also read low.** The test's baseline follows the vault scan and the plugin's own startup build. The process then gave memory back during the build: RSS ran 100 to 180 MiB below the baseline for most of it. So the peak minus the baseline read +7 to +57 MiB, while the build itself added about 100 MiB. Two changes make the reading honest. `withPeakMemory` now also reports the largest rise above the lowest reading taken before it (`peakRssRise`, `peakPrivateBytesRise`), and the test asserts on the larger of that and the baseline delta. `settleMemory` waits for RSS to stop falling before the baseline is taken. A 2 s timeline of the RSS, private-bytes and heap deltas goes into the test's results, so a climb across segments can be told from a single spike.
4. **With both fixes, two consecutive budget runs passed:** a peak rise of +79 and +102 MiB RSS (+96 and +104 MiB private bytes), a heap peak of +44 and +50 MiB, 43 MiB on disk, and a restart under 0.4 s with no note read.
5. **The build is slow because of `obsidian-lib`, not the index.** Reads cost nothing measurable, because `cachedRead` had every note in memory after the scan; read concurrency 64 changed nothing. Commits took 121 to 129 s of a 129 to 138 s build. `LocalDataStore.commit` ends every transaction with `store.count()` so that it has a request to resolve with, and Chromium counts a store with no key range by walking every record. So each of the build's 421 commits costs time in proportion to everything written so far. With a commit that issues no `count()`, the same build took 49 to 60 s, the prototype's 56 to 63 s. `obsidian-lib` 10.4.1 carries that fix; "The index as built" in [trigram-index.md](trigram-index.md) has the build time measured on it.
