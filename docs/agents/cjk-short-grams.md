# CJK short grams

## CJK short grams

Built 2026-11-30, an idea port from `Radar Search` and `CJK Search` (both MIT; no code taken). A term of one or two code units has no trigram, and a Chinese or Japanese word is mostly one or two characters, so `会议` used to fall back to core's full scan. `src/trigram-index/short-grams.ts` adds two more key kinds:

- **A unigram per CJK code unit and a bigram per pair of adjacent CJK code units**, both after the same fold. CJK means the BMP blocks listed in `SHORT_GRAM_RANGES`: Hangul Jamo and syllables, CJK radicals, Hiragana, Katakana, Bopomofo, CJK Unified Ideographs and Extension A, compatibility ideographs, halfwidth Katakana and Hangul, and `々〆〇`. Surrogates are left out, because emoji share them, so a supplementary ideograph narrows only through trigrams. Other scripts keep no short grams: their one- and two-letter lists would be in nearly every note.
- **The keys share the trigram key space**, above every trigram key (`< 2^48`): a bigram is `2^48 + a * 2^16 + b`, a unigram `2^48 + 2^32 + a`. So the postings, the per-segment lists, the common-gram rule, the posting cache and the store treat them as trigrams, with no new record kind. `SegmentPostings.addText` adds them as it walks the text.
- **The query side is one function:** a folded literal of one or two code units asks for its bigram when both units are CJK, else the unigram of each CJK unit, else nothing. It feeds literals, quoted text and every regex exact set, prefix, suffix and boundary, so `/会(议|话)/` narrows too. Each is a substring every match must contain, so the superset guarantee holds. The text and path checkers find short grams as well, so a note whose name holds the term stays in.
- **Schema version 2.** An index built before has no short grams, so its metadata no longer parses and the index is rebuilt once, rather than read as ruling every CJK note out. (Version 3 moved the short posting lists inline; see "The index as built" in [trigram-index.md](trigram-index.md).)
- **Cost:** none on a corpus with no CJK text. On CJK text each character adds at most two keys beside its trigram. "Measured with a CJK share" below has the numbers.

## Measured with a CJK share (2026-12-05)

Since 2026-12-05 the performance corpus gives 10% of its filler notes CJK prose (`PERFORMANCE_CJK_SHARE`, the generator's `cjkShare` from `@mnaoumov/obsidian-dev-toolkit` 14.0.0): 3,400 notes, cycling through Chinese (2,000 characters, no spaces between words), Japanese kana and Korean Hangul (1,596 syllables). The byte total, the 25% Cyrillic share and the Latin planted terms are unchanged. The generator also plants one- and two-character CJK terms from Extension A (`㐀` in 340 CJK notes, `㐁㐂` in 34), and the narrowing benchmark queries both. Measured in the bulk runner's idle window on Obsidian 1.16.0: one full `npm run test:integration:desktop:performance`, then the budget suite alone again:

1. **Queries narrow as intended.** `㐀`: 59 ms narrowed against 496 ms in core alone. `㐁㐂`: 39 ms against 382 ms. Results were identical to core's, and the five Latin queries kept their speedup: 40 to 64 ms against 500 to 569 ms. The phrase `"zq10x zq100x"` now matches 317 notes, not 340, in core too, because a CJK note writes the planted words with no word boundary around them.
2. **Disk, restart and query stay well inside budget.** The build took 26 to 28 s. On disk it took 33 to 43 MB. A restart took 0.44 s with no note read.
3. **The build's peak is far over budget:** a JS heap peak of +856 and +977 MiB, and a peak RSS rise of +840 and +943 MiB, against 256 MiB. Main-thread stalls reached 1.7 s, against 200 ms.
4. **Steady RSS reads over budget, but the plugin does not hold it.** It was +299 and +367 MiB against 64 MiB, while the steady heap was +4 MiB. Disabling the plugin left +217 and +288 MiB of it resident: pages the renderer kept after the build's peak.
5. **The prototype trigram engine no longer builds.** The engine benchmark's prototype build passed the 600 s CDP timeout, where it took about 45 s before. The brute-scan prototype was unaffected.

All five are fixed since the same day; "The build on the CJK segment" below has how and the numbers.

**Why, counted offline** with `SegmentPostings` over the same corpus, 8,192 files per segment:

- The CJK notes all fall in one segment. That segment has 2,146,895 distinct keys over 13.8 million pairs, against 61,000 to 69,000 keys in each other segment.
- Only 444,091 of those keys are short grams. The other 1.7 million are trigrams of CJK text, because CJK text has thousands of characters where Latin text has 26 letters.
- So the short grams add about a quarter to a cost that CJK trigrams already carry.
- Past 524,288 distinct keys, a segment's pairs move to a `Float64Array`. Every key also takes an entry in the segment's `denseIds` `Map` and `trigramKeys` array, and in the build's document-frequency `Map`. A key above `2^31` is no small integer to V8, so each of those entries also holds a boxed number. That is the JS heap peak.

## The build on the CJK segment (2026-12-05)

The build's memory no longer grows with a segment's distinct keys, and its peak is back inside the budget on the corpus with a CJK share. What changed:

1. **`SegmentPostings` keeps every per-key structure in typed arrays.** An open-addressing table (`Float64Array` keys, `Int32Array` dense ids, at most half full) replaces the `Map`, and a `Float64Array` replaces the `number[]` of keys, so no key is boxed. Its runs come out in ascending key order, so they merge into a sorted list in one pass.
2. **The build collects at most 262,144 distinct keys or 4,194,304 pairs at a time** (`flushKeys`, `flushPairs`), checked after every batch of 64 files read (`readBatchSize`). At the bound it merges what it collected into the segment's pending lists, in memory, and starts over. Every id of a batch is above every id of the batches before it, so a merge only ever appends.
3. **The pending lists are one `PendingPostings`** (`pending-postings.ts`): typed arrays of trigrams, end offsets, last ids and delta-varint bytes. A merge works in place, from the back, the way two sorted arrays merge into the larger one. A list in both keeps its bytes, and the new ids follow with only their first delta re-encoded from its last id.
4. **Each record is written once, at the segment's end.** The commit merges the stored inline lists in, compacts the lists in place, and copies the long ones out as records. Its exact-size copy becomes the stored trigram list. The document-frequency map of the build keeps only keys that can still turn common: `f >= n - (1 - s) * total`, and at least half the share of the files read so far.
5. **No buffer waits for a full collection.** A typed array grows through `ArrayBuffer.prototype.transfer` (`growTypedArray`, `typed-array-growth.ts`), which frees the old store at once. The pending lists and, after the last read, the collection's buffers are freed with a transfer to length 0 (`releaseTypedArray`) before the commit's put. A transfer to a smaller length does not free the store: V8 keeps the whole allocation behind the shorter buffer, so the stored lists are copies.

What each step bought, in the budget suite's own instance, at a peak RSS rise against 256 MiB. One run each, so a few tens of MiB is noise:

1. The typed table and a merge per bound that wrote its records at once: +648 MiB, then +1,119 MiB. Each merge rewrote every long list of the CJK segment, and every put leaves about 1.1 KiB outside the JS heap until a full collection.
2. Merging in memory and writing once at the segment's end: +336 MiB, with the build back to 24 s.
3. Growing by transfer and keeping the merge's scratch arrays: +271 to +282 MiB. A 64-byte inline bound changed nothing (+282 MiB), and halved flush bounds made it worse (+311 MiB).
4. A forced full collection every second during the build still read +243 MiB. So the peak was live memory, not garbage: two copies of the pending lists, the commit's output and its exact-size copy.
5. In-place pending lists: +263 MiB. The same build with no posting put at all: +191 MiB.
6. Freeing the buffers with a transfer to length 0 before the commit: +128 MiB, then +146 MiB in the full run below.

Measured in the bulk runner's idle window on Obsidian 1.16.0, one full `npm run test:integration:desktop:performance`:

1. **The budget suite passes.** The peak RSS rise was +146 MiB and the heap peak +51 MiB, against 256 MiB. Steady RSS read below the baseline. The build took 19.2 s, 26 to 28 s before. Its longest main-thread task was 124 ms, against 200 ms. A restart took 0.39 s with no note read. On disk it took 32 MB.
2. **Narrowing still pays.** Narrowed against core alone, as medians: `zq100x` 51 against 585 ms, `"zq10x zq100x"` 65 against 618 ms, `q1000` 44 against 487 ms, `/zq100?0x/` 78 against 451 ms, `ZQ100X` 44 against 419 ms, `㐀` 40 against 500 ms, and `㐁㐂` 40 against 350 ms.
3. **The prototype engine builds again, in 200 s.** It committed every record of a segment in one transaction, about 2 million on the CJK segment, and now commits every 1,024 puts. The benchmark runs its build as a job in the renderer, polled from Node for up to 30 minutes (`pollInObsidian`), because one call may last 600 s at most. Its peak RSS rise was +1.4 GiB, which only says the prototype keeps every key of the build in a `Map`.

## A rebuild of the CJK segment (2026-12-06)

A rebuild of one segment (`maintain`, for a damaged segment or one with 25% dead ids) reads the segment's live files in batches of `readBatchSize` and merges at the build's `flushKeys` and `flushPairs` bounds, as the build does. The live ids ascend, so each merge only appends. It still writes nothing until every batch is in, because the old trigram list keeps serving queries until the new one is written.

The budget suite measures it in a second case: it deletes the trigram record of the segment with the most trigrams (`t:3`, 1,523,641 trigrams: the CJK notes), restarts the plugin so its load marks the segment damaged and `maintain` rebuilds it, and asserts the build's peak and stall budgets and that the CJK term `㐀` narrows to exactly its 340 notes again. The stall measurement is `withMainThreadStalls` in the benchmark bundle, shared by both cases. Measured in the bulk runner's idle window on Obsidian 1.16.0:

| Rebuild of `t:3` | Time | Peak RSS rise | Heap peak | Longest task |
| --- | ---: | ---: | ---: | ---: |
| Collected whole (before) | 7.7 s | +431 MiB | +38 MiB | 166 ms |
| In batches, two runs | 6.7 and 7.0 s | +175 and +180 MiB | +40 and +35 MiB | 148 and 118 ms |

The same runs measured the build at +120 and +149 MiB.
