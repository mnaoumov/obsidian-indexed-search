# The desktop performance suite

## The performance suite on 1.15.1 with the attachments (2026-11-30)

On 2026-11-25 the desktop performance suite, run on an idle machine on Obsidian 1.15.1 with the 36,530 empty attachments beside the corpus, failed every narrowing query: each read as if the plugin were slower than core. It was not. The figures the failures printed were the narrowed median times `MIN_SPEEDUP` (3), and both sides took the same 5 to 11 ms (513 against 530 ms for the regex), with no batch released by the plugin at all. The benchmark harness, not the plugin, was at fault, twice over:

1. **`runCoreSearch` left an own `start` on the queue component.** It put the original back by assigning the bound method, so after the plain runs (plugin off) the instance shadowed its prototype, and the plugin's prototype patch never saw a narrowed run. It now deletes the property, as the parity test does.
2. **Every run repeated the query, which core 1.15.1 answers with its shortcut** (see "Typing on narrows like core does" in [narrowing.md](narrowing.md)): a 5 to 11 ms re-scan of the previous matches, on both sides. Each timed run now follows a search, not timed, for a term nothing holds.

A first re-run on a loaded machine (5 bulk items on 2 processors) gave narrowed against core alone, median of 5: `zq100x` 141 against 844 ms, `"zq10x zq100x"` 70 against 1,295 ms, `q1000` 172 against 1,060 ms, `/zq100?0x/` 145 against 1,777 ms, `ZQ100X` 294 against 744 ms, so `ZQ100X` missed the 3-times bar.

**The reference figures are the idle-machine runs of 2026-12-04**, during the bulk runner's idle window with no other item in flight, on Obsidian 1.16.0 (catalyst, which the harness now provisions). Narrowed against core alone, median of 5, in four full runs (the batch release time from two of them):

| Query | Core alone | Narrowed | Batch released at |
| --- | ---: | ---: | ---: |
| `zq100x` | 441 to 498 ms | 56 to 88 ms | 31 to 57 ms |
| `"zq10x zq100x"` | 493 to 569 ms | 39 to 53 ms | 28 to 39 ms |
| `q1000` | 423 to 490 ms | 31 to 38 ms | 29 to 30 ms |
| `/zq100?0x/` | 438 to 560 ms | 40 to 50 ms | 33 to 41 ms |
| `ZQ100X` | 413 to 513 ms | 42 to 106 ms | 31 to 54 ms |

So every query ran about 5 to 14 times faster than core in every run, all well over the 3-times bar.

**The trigram budget's steady figure failed only because the suite shared a renderer with the engine benchmark.** In the shared run the build's RSS rose to +400 MiB within 10 s and stayed there (peak rise +452 and +526 MiB, steady +129 and +139 MiB after a forced GC), with the heap at most +70 MiB. That was not the plugin: disabling it gave back only 26 MiB of the steady figure. The renderer was keeping the pages of the engine benchmark that ran first, whose prototype build peaked at a +861 to +919 MiB rise. Nor were the file reads: core 1.16.0's `cachedRead` answers from its per-file cache of notes up to 64 KB (`wm` in `app.js` line 68856), filled by the vault scan, and it called `read` 0 times during the build. Run alone on the same idle machine, the budget suite measured steady RSS 42 to 74 MiB **below** its baseline in every run, builds of 35 to 39 s, restarts of 0.12 to 0.28 s with no note read, and a longest main-thread task of at most 147 ms. So the suite now runs as its own project, `integration-tests:desktop-performance-budget`, in its own Obsidian instance, and `npm run test:integration:desktop:performance` runs it first, then the others; it also reports `buildReads` (core cache misses) and `afterDisable` (what is left with the plugin gone).

**The build's peak was over budget in some runs, and that one was the plugin's.** Alone, the peak RSS rise measured +101, +132, +176, +267 and +378 MiB in five idle runs, against the 256 MiB budget, with a heap peak of +60 to +109 MiB. The +378 MiB run climbed in a straight line, about 10 MiB/s for the whole 38 s build, while the heap stayed at or under +107 MiB: about 270 MiB outside the JS heap, given back only as the build ended.

**What it was (measured 2026-12-04, on the idle machine, Obsidian 1.16.0):** garbage that only a full collection frees, about 1.1 KiB of it for every IndexedDB `put` of a posting record. The budget suite, sampling every second, showed it:

1. **Normal build:** RSS rose to +270 MiB over about 298,000 puts while `heapTotal` and `external` stayed flat, so the memory was neither the V8 heap nor `ArrayBuffer`s V8 counts.
2. **The same build with every posting `put` dropped** (encoded, not committed): RSS stayed under +85 MiB.
3. **The same build with a forced full collection every second:** the peak rise was +53 MiB. So it is all collectable, and how high it got depended only on when V8 happened to run a full collection.
4. **The puts alone, in a small renderer** (300,000 puts of 50 to 250 bytes, 1,024 per transaction): +26 MiB, because a small heap is collected often. The garbage piles up only in a renderer whose heap is large, like Obsidian's with a big vault open, where V8 waits longer between full collections.

What the puts were: 27% of the records held 1 or 2 bytes, 42% at most 4, 71% at most 16 and 81% at most 32.

**The fix, in two parts:**

1. **Short lists inline (schema version 3).** A posting list of at most 32 encoded bytes (`inlinePostingBytes`) is no record of its own. It sits inline in its segment's trigram record (`t:<segment>`), which the index keeps in memory anyway. So a build makes about a fifth of the puts, and a query decodes those lists with no read. A list that was inline moves to a record of its own once it outgrows the bound. The trigram record is written after the posting records it names and before the file records, so a kill leaves at most records nobody names.
2. **The segment's pair buffer grows with `ArrayBuffer.prototype.transfer`**, where the platform has it, so each doubling frees the old buffer at once rather than leaving it for a full collection. Before, the first segment's doublings left tens of MiB behind them; with the first part alone, the third of three runs peaked at +262 MiB.

**Result, three budget runs in a row in their own instance, idle:** a peak RSS rise of +136, +137 and +122 MiB (+124 to +140 MiB private bytes), a heap peak of +106 to +109 MiB, steady RSS 35 to 60 MiB below the baseline, builds of 13.4 to 14.7 s (36 to 38 s before, since the puts were most of the build's time), restarts of 0.14 to 0.18 s with no note read, and no main-thread task over 59 ms. A full `npm run test:integration:desktop:performance` run after them passed every suite, with the budget build peaking at +114 MiB.
