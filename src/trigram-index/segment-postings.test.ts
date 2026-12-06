import { noopAsync } from '@mnaoumov/typescript-lib/function';
import {
  describe,
  expect,
  it
} from 'vitest';

import { SegmentPostings } from './segment-postings.ts';
import { literalQuery } from './trigram-query.ts';

function runsByTrigram(postings: SegmentPostings): Map<number, number[]> {
  return new Map([...postings.runs()].map((run) => [run.trigram, [...run.ids]]));
}

function trigramOf(text: string): number {
  const query = literalQuery(text);
  if (query.kind !== 'trigram') {
    throw new Error('Expected a single trigram');
  }
  return query.trigram;
}

describe('SegmentPostings', () => {
  it('groups file ids by folded trigram, each file once per trigram', () => {
    const postings = new SegmentPostings({ segmentBase: 8, segmentSize: 8 });
    postings.addText('abc abc', 8);
    postings.addText('ABC', 10);
    postings.addText('xy', 11);
    const runs = runsByTrigram(postings);
    expect(runs.get(trigramOf('abc'))).toEqual([8, 10]);
    expect(runs.get(trigramOf('c a'))).toEqual([8]);
    expect(postings.getDocumentFrequencies().get(trigramOf('abc'))).toBe(2);
  });

  it('starts the next segment empty after a reset', () => {
    const postings = new SegmentPostings({ segmentBase: 0, segmentSize: 8 });
    postings.addText('abc', 0);
    postings.addText('abd', 1);
    expect(runsByTrigram(postings).get(trigramOf('abc'))).toEqual([0]);
    postings.reset(8);
    postings.addText('xbd', 9);
    postings.addText('abd', 8);
    const runs = runsByTrigram(postings);
    expect([...runs.keys()].sort((left, right) => left - right)).toEqual([trigramOf('abd'), trigramOf('xbd')].sort((left, right) => left - right));
    expect(runs.get(trigramOf('abd'))).toEqual([8]);
    expect(runs.get(trigramOf('xbd'))).toEqual([9]);
    expect(postings.getDocumentFrequencies().get(trigramOf('abc'))).toBeUndefined();
    expect(postings.getDocumentFrequencies().get(trigramOf('abd'))).toBe(1);
  });

  it('frees its buffers and collects again after a release', () => {
    const postings = new SegmentPostings({ segmentBase: 0, segmentSize: 8 });
    postings.addText('abcdef', 0);
    postings.release(8);
    expect(postings.keyCount).toBe(0);
    postings.addText('abc', 9);
    expect(runsByTrigram(postings)).toEqual(new Map([[trigramOf('abc'), [9]]]));
  });

  it('adds the unigrams and CJK bigrams of a text, even one shorter than a trigram', () => {
    const postings = new SegmentPostings({ segmentBase: 0, segmentSize: 8 });
    postings.addText('会', 0);
    postings.addText('a会议', 1);
    postings.addText('会 议', 2);
    const runs = runsByTrigram(postings);
    expect(runs.get(trigramOf('会'))).toEqual([0, 1, 2]);
    expect(runs.get(trigramOf('议'))).toEqual([1, 2]);
    expect(runs.get(trigramOf('会议'))).toEqual([1]);
    expect(runs.get(trigramOf('a会议'))).toEqual([1]);
    expect(runs.size).toBe(5);
  });

  it('yields every run with its ids ascending when files arrive out of order', () => {
    const segmentBase = 64;
    const postings = new SegmentPostings({ segmentBase, segmentSize: 64 });
    const texts = Array.from({ length: 64 }, (_, index) => `w${String(index % 7)}x ${String(index * 37 % 101)} tail${String(index % 3)}`);
    const expected = new Map<number, number[]>();
    // A fixed shuffle of the local ids, so the pairs of each trigram are scattered across the buffer.
    for (let step = 0; step < texts.length; step++) {
      const localId = step * 29 % texts.length;
      const text = texts[localId] ?? '';
      postings.addText(text, segmentBase + localId);
      for (let index = 0; index + 3 <= text.length; index++) {
        const trigram = trigramOf(text.slice(index, index + 3));
        const ids = expected.get(trigram) ?? [];
        if (!ids.includes(segmentBase + localId)) {
          ids.push(segmentBase + localId);
        }
        expected.set(trigram, ids);
      }
    }
    const runs = [...postings.runs()];
    expect(new Map(runs.map((run) => [run.trigram, [...run.ids]]))).toEqual(new Map([...expected].map(([trigram, ids]) => [trigram, ids.sort((left, right) => left - right)])));
  });

  it('groups in steps that wait for the caller, and yields the same runs as grouping at once', async () => {
    const text = Array.from({ length: 2000 }, (_, index) => String.fromCodePoint(0x4E_00 + index)).join('');
    const grouped = new SegmentPostings({ segmentBase: 0, segmentSize: 64 });
    const direct = new SegmentPostings({ segmentBase: 0, segmentSize: 64 });
    for (let id = 63; id >= 0; id -= 3) {
      grouped.addText(text.slice(id * 7), id);
      direct.addText(text.slice(id * 7), id);
    }
    let pauses = 0;
    await grouped.group(async () => {
      pauses++;
      await noopAsync();
    });
    expect(pauses).toBeGreaterThan(0);
    expect(runsByTrigram(grouped)).toEqual(runsByTrigram(direct));
  });

  it('refuses an id outside its segment', () => {
    const postings = new SegmentPostings({ segmentBase: 8, segmentSize: 8 });
    expect(() => {
      postings.addText('abc', 16);
    }).toThrow(RangeError);
  });

  it('keeps every pair exact once there are too many trigrams for 32-bit packing', () => {
    const postings = new SegmentPostings({ segmentBase: 0, segmentSize: 0x40_00_00_00 });
    postings.addText('abcdefgh', 0);
    postings.addText('fgh', 0x3F_FF_FF_FF);
    const runs = runsByTrigram(postings);
    expect(runs.get(trigramOf('fgh'))).toEqual([0, 0x3F_FF_FF_FF]);
    expect(runs.get(trigramOf('abc'))).toEqual([0]);
  });

  it.each([
    { name: 'transferring its buffer', shouldHideTransfer: false },
    { name: 'copying its buffer, where ArrayBuffer has no transfer', shouldHideTransfer: true }
  ])('grows past its initial capacity, $name', ({ shouldHideTransfer }) => {
    const prototype = ArrayBuffer.prototype as Partial<Record<'transfer', unknown>>;
    const descriptor = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'transfer');
    if (shouldHideTransfer) {
      delete prototype.transfer;
    }
    try {
      const postings = new SegmentPostings({ segmentBase: 0, segmentSize: 8192 });
      const text = Array.from({ length: 5000 }, (_, index) => String.fromCodePoint(0x4E_00 + index)).join('');
      for (let id = 0; id < 20; id++) {
        postings.addText(text, id);
      }
      const runs = [...postings.runs()];
      // 4,998 trigrams, and the text is CJK, so 5,000 unigrams and 4,999 bigrams too.
      expect(runs).toHaveLength(14_997);
      expect(runs.every((run) => run.ids.length === 20)).toBe(true);
    } finally {
      if (descriptor) {
        Reflect.defineProperty(ArrayBuffer.prototype, 'transfer', descriptor);
      }
    }
  });
});
