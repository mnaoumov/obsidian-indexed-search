import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it
} from 'vitest';

import type { TrigramQuery } from './trigram-query.ts';

import {
  decodeCheckedPostings,
  decodePostings,
  encodePostings,
  evaluateQuery,
  intersect,
  isTypedArray,
  rebasePostings,
  unite
} from './postings.ts';
import { literalQuery } from './trigram-query.ts';

describe('posting codec', () => {
  it('round-trips ascending ids, large gaps included', () => {
    const ids = [0, 1, 2, 130, 20_000, 2_000_000_000];
    const bytes = encodePostings(ids, 0);
    const target = new Uint32Array(ids.length);
    expect(decodePostings({ base: 0, bytes, offset: 0, target })).toBe(ids.length);
    expect([...target]).toEqual(ids);
  });

  it('rebases a list onto another first id, changing only its first delta', () => {
    const ids = [300, 301, 5000];
    const rebased = rebasePostings(encodePostings(ids, 0), 0, 299);
    const target = new Uint32Array(ids.length);
    expect(decodePostings({ base: 299, bytes: rebased, offset: 0, target })).toBe(ids.length);
    expect([...target]).toEqual(ids);
    expect(rebased).toHaveLength(encodePostings(ids, 299).length);
  });

  it('spends one byte per small gap', () => {
    expect(encodePostings([5, 6, 7], 5)).toHaveLength(3);
  });

  it('refuses a list that ends inside a varint', () => {
    expect(() => decodePostings({ base: 0, bytes: new Uint8Array([0x81]), offset: 0, target: new Uint32Array(1) })).toThrow(
      'The postings end inside a varint'
    );
  });
});

describe('checked posting decoding', () => {
  const range = { maxExclusive: 200, min: 100 };

  it('decodes a well-formed list inside its range', () => {
    expect([...(decodeCheckedPostings({ ...range, bytes: encodePostings([100, 101, 199], 100) }) ?? [])]).toEqual([100, 101, 199]);
  });

  it.each([
    ['a value that is not bytes', [1, 2]],
    ['a truncated varint', new Uint8Array([0x81])],
    ['a varint longer than five bytes', new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x80, 0x01])],
    ['a repeated id', new Uint8Array([1, 0])],
    ['an id past the range', encodePostings([250], 100)]
  ])('rejects %s', (_, bytes) => {
    expect(decodeCheckedPostings({ ...range, bytes })).toBeNull();
  });

  it('recognizes typed arrays by kind', () => {
    expect(isTypedArray(new Uint8Array(1), 'Uint8Array')).toBe(true);
    expect(isTypedArray(new Float64Array(1), 'Uint8Array')).toBe(false);
    expect(isTypedArray('bytes', 'Float64Array')).toBe(false);
  });
});

describe('id list combination', () => {
  it('intersects and unites ascending lists', () => {
    const left = Uint32Array.from([1, 3, 5, 7]);
    const right = Uint32Array.from([3, 4, 7, 9]);
    expect([...intersect(left, right)]).toEqual([3, 7]);
    expect([...unite(left, right)]).toEqual([1, 3, 4, 5, 7, 9]);
  });
});

describe('evaluateQuery', () => {
  it('treats a common trigram as every file and a missing one as none', () => {
    const query = literalQuery('abcd');
    const [first = 0, second = 0] = [...collect(query)];
    const postings = new Map<number, null | Uint32Array>([[first, null], [second, Uint32Array.from([2, 4])]]);
    expect([...(evaluateQuery(query, postings) ?? [])]).toEqual([2, 4]);
    expect([...(evaluateQuery(query, new Map()) ?? [-1])]).toEqual([]);
  });

  it('returns every file for an all query', () => {
    expect(evaluateQuery(literalQuery('ab'), new Map())).toBeNull();
  });

  it('returns no file for a none query', () => {
    expect([...(evaluateQuery({ kind: 'none' }, new Map()) ?? [-1])]).toEqual([]);
  });

  it('unites OR children, and returns every file once a child does', () => {
    const postings = new Map<number, null | Uint32Array>([[1, Uint32Array.from([2, 4])], [2, Uint32Array.from([3, 4])], [3, null]]);
    const one: TrigramQuery = { kind: 'trigram', trigram: 1 };
    const two: TrigramQuery = { kind: 'trigram', trigram: 2 };
    const common: TrigramQuery = { kind: 'trigram', trigram: 3 };
    expect([...(evaluateQuery({ children: [one, two], kind: 'or' }, postings) ?? [])]).toEqual([2, 3, 4]);
    expect(evaluateQuery({ children: [one, common, two], kind: 'or' }, postings)).toBeNull();
  });

  it('rejects an unknown query kind', () => {
    expect(() => evaluateQuery(castTo<TrigramQuery>({ kind: 'unknown' }), new Map())).toThrow('Unknown query kind');
  });
});

function collect(query: ReturnType<typeof literalQuery>): Set<number> {
  const trigrams = new Set<number>();
  if (query.kind === 'and') {
    for (const child of query.children) {
      if (child.kind === 'trigram') {
        trigrams.add(child.trigram);
      }
    }
  }
  return trigrams;
}
