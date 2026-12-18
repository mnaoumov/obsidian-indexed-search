import {
  describe,
  expect,
  it
} from 'vitest';

import {
  getShortGramTable,
  isShortGram,
  isShortGramCodeUnit,
  packBigram,
  packUnigram,
  unpackShortGram
} from './short-grams.ts';
import { packTrigram } from './trigram-query.ts';

/* eslint-disable unicorn/prefer-code-point -- Short grams are UTF-16 code units. */

describe('short grams', () => {
  it('packs keys above every trigram key and unpacks them', () => {
    const highestTrigram = packTrigram(0xFF_FF, 0xFF_FF, 0xFF_FF);
    const bigram = packBigram('会'.charCodeAt(0), '议'.charCodeAt(0));
    const unigram = packUnigram('会'.charCodeAt(0));
    expect(bigram).toBeGreaterThan(highestTrigram);
    expect(unigram).toBeGreaterThan(packBigram(0xFF_FF, 0xFF_FF));
    expect(Number.isSafeInteger(packUnigram(0xFF_FF))).toBe(true);
    expect(isShortGram(bigram)).toBe(true);
    expect(isShortGram(highestTrigram)).toBe(false);
    expect(unpackShortGram(bigram)).toBe('会议');
    expect(unpackShortGram(unigram)).toBe('会');
  });

  it('takes part only for CJK code units', () => {
    for (const character of ['会', 'ひ', 'カ', '한', 'ㄅ', '々', 'ｶ', '㐀', '豈']) {
      expect(isShortGramCodeUnit(character.charCodeAt(0)), character).toBe(true);
    }
    const highSurrogate = '\u{D840}';
    for (const character of ['a', 'Ж', '。', '、', highSurrogate, '1', ' ']) {
      expect(isShortGramCodeUnit(character.charCodeAt(0)), character).toBe(false);
    }
    expect(getShortGramTable()).toHaveLength(0x1_00_00);
  });
});

/* eslint-enable unicorn/prefer-code-point -- End of the UTF-16 code unit section. */
