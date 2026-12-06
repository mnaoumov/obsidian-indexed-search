import {
  describe,
  expect,
  it
} from 'vitest';

import { PendingPostings } from './pending-postings.ts';
import { decodePostings } from './postings.ts';

const BASE = 1000;

function drain(steps: Generator<void>): number {
  let pauses = 0;
  while (!steps.next().done) {
    pauses++;
  }
  return pauses;
}

function lists(pending: PendingPostings): Map<number, number[]> {
  const result = new Map<number, number[]>();
  for (let index = 0; index < pending.count; index++) {
    const bytes = pending.getBytes(index);
    const target = new Uint32Array(bytes.length);
    const count = decodePostings({ base: BASE, bytes, offset: 0, target });
    const ids = [...target.subarray(0, count)];
    expect(pending.getLastId(index)).toBe(ids.at(-1));
    result.set(pending.getTrigram(index), ids);
  }
  return result;
}

function make(entries: readonly (readonly [number, readonly number[]])[]): PendingPostings {
  const pending = new PendingPostings();
  for (const [trigram, ids] of entries) {
    pending.append(trigram, Uint32Array.from(ids), BASE);
  }
  return pending;
}

describe('PendingPostings', () => {
  it('merges other lists in place, extending a trigram in both with the later ids', () => {
    const pending = make([[2, [1000, 1001]], [5, [1002]], [9, [1003, 1200]]]);
    const added = make([[1, [1300]], [5, [1301, 1302]], [7, [1400]], [9, [1500]], [12, [1600]]]);
    drain(pending.mergeFrom(added, BASE));

    expect(lists(pending)).toEqual(
      new Map([
        [1, [1300]],
        [12, [1600]],
        [2, [1000, 1001]],
        [5, [1002, 1301, 1302]],
        [7, [1400]],
        [9, [1003, 1200, 1500]]
      ])
    );
  });

  it('merges into empty lists and from empty lists', () => {
    const pending = new PendingPostings();
    drain(pending.mergeFrom(make([[3, [1000]]]), BASE));
    drain(pending.mergeFrom(new PendingPostings(), BASE));
    expect(lists(pending)).toEqual(new Map([[3, [1000]]]));
  });

  it('keeps every list exact over many merges of overlapping trigrams, pausing on long merges', () => {
    const pending = new PendingPostings();
    const expected = new Map<number, number[]>();
    let pauses = 0;
    for (let round = 0; round < 6; round++) {
      const entries: [number, number[]][] = [];
      for (let trigram = round; trigram < 6000; trigram += 1 + (round % 3)) {
        // Ids far apart, so some deltas take several varint bytes.
        const ids = [BASE + round * 100_000 + trigram, BASE + round * 100_000 + trigram + 70_000];
        entries.push([trigram, ids]);
        expected.set(trigram, [...(expected.get(trigram) ?? []), ...ids]);
      }
      pauses += drain(pending.mergeFrom(make(entries), BASE));
    }
    expect(pauses).toBeGreaterThan(0);
    expect(lists(pending)).toEqual(new Map([...expected].sort(([left], [right]) => left - right)));
  });

  it('compacts in place, keeping what the callback keeps and pausing when asked', () => {
    const pending = make(Array.from({ length: 5000 }, (_, trigram) => [trigram, [BASE + trigram]] as const));
    const seen: number[] = [];
    let shouldPause = false;
    const pauses = drain(pending.compact((trigram, bytes) => {
      seen.push(bytes.length);
      shouldPause = trigram === 10;
      return trigram % 2 === 0;
    }, () => shouldPause));
    expect(seen).toHaveLength(5000);
    // Once when asked after trigram 10, and once at 4,096 lists.
    expect(pauses).toBe(2);
    expect(pending.count).toBe(2500);
    expect(lists(pending).get(4998)).toEqual([BASE + 4998]);
    expect(lists(pending).has(1)).toBe(false);
  });

  it('hands its lists over at their exact size and starts empty after', () => {
    const pending = make([[4, [1000, 1005]], [8, [1010]]]);
    const view = pending.view();
    expect(view.lastIds).toEqual(Uint32Array.of(1005, 1010));
    const taken = pending.take();
    expect([...taken.trigrams]).toEqual([4, 8]);
    expect(taken.ends).toHaveLength(2);
    expect(taken.bytes).toHaveLength(ensureEnd(taken.ends));
    expect(pending.count).toBe(0);
    pending.append(1, Uint32Array.of(1001), BASE);
    expect(lists(pending)).toEqual(new Map([[1, [1001]]]));
    pending.release();
    expect(pending.count).toBe(0);
    pending.append(2, Uint32Array.of(1002), BASE);
    expect(lists(pending)).toEqual(new Map([[2, [1002]]]));
  });
});

function ensureEnd(ends: Uint32Array): number {
  return ends.at(-1) ?? 0;
}
