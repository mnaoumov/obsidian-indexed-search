/**
 * @file
 *
 * Short grams: the one- and two-code-unit keys that let a short CJK term narrow.
 *
 * A term of one or two code units has no trigram, so it narrows nothing. Chinese, Japanese and Korean words are
 * mostly one or two characters, so for those scripts the index also keeps a posting list per code unit (a unigram)
 * and per pair of adjacent code units (a bigram). Only code units in a CJK block take part: elsewhere a one- or
 * two-unit list would be in nearly every file and cost space for nothing.
 *
 * The keys live in the same number space as trigrams, above every trigram key (each `< 2^48`), and stay exact in a
 * double, so the postings, the per-segment lists, the common-gram rule and the store treat them as trigrams.
 *
 * - A bigram of `a` and `b` is `2^48 + a * 2^16 + b`.
 * - A unigram of `a` is `2^48 + 2^32 + a`.
 *
 * Supplementary characters (CJK Extension B and later) are surrogate pairs. Surrogates are left out, because emoji
 * share them; a term made of them narrows only through its trigrams, as before.
 */

const CODE_UNIT_COUNT = 0x1_00_00;
const CODE_UNIT_RADIX = 0x1_00_00;
const SHORT_GRAM_BASE = 0x1_00_00_00_00_00_00;
const UNIGRAM_BASE = SHORT_GRAM_BASE + CODE_UNIT_RADIX * CODE_UNIT_RADIX;

/**
 * The BMP blocks whose code units take part in short grams, as inclusive `[first, last]` ranges.
 */
/* eslint-disable no-magic-numbers -- Unicode block boundaries: the numbers are the data. */
const SHORT_GRAM_RANGES: readonly (readonly [number, number])[] = [
  // Hangul Jamo.
  [0x11_00, 0x11_FF],
  // CJK Radicals Supplement, Kangxi Radicals.
  [0x2E_80, 0x2F_DF],
  // Ideographic iteration mark, closing mark, number zero: 々 〆 〇.
  [0x30_05, 0x30_07],
  // Hiragana, Katakana, Bopomofo, Hangul Compatibility Jamo, Kanbun, Bopomofo Extended, CJK Strokes, Katakana
  // Phonetic Extensions.
  [0x30_41, 0x31_FF],
  // CJK Unified Ideographs Extension A.
  [0x34_00, 0x4D_BF],
  // CJK Unified Ideographs.
  [0x4E_00, 0x9F_FF],
  // Hangul Jamo Extended-A.
  [0xA9_60, 0xA9_7F],
  // Hangul Syllables, Hangul Jamo Extended-B.
  [0xAC_00, 0xD7_FF],
  // CJK Compatibility Ideographs.
  [0xF9_00, 0xFA_FF],
  // Halfwidth Katakana and Hangul.
  [0xFF_66, 0xFF_DC]
];
/* eslint-enable no-magic-numbers -- End of the Unicode block table. */

const SHORT_GRAM_TABLE = buildShortGramTable();

/**
 * Returns the table of code units that take part in short grams.
 *
 * @returns A table indexed by folded code unit, `1` where the unit takes part.
 */
export function getShortGramTable(): Uint8Array {
  return SHORT_GRAM_TABLE;
}

/**
 * Tells whether a key is a short gram rather than a trigram.
 *
 * @param key - The key.
 * @returns Whether it is a unigram or a bigram.
 */
export function isShortGram(key: number): boolean {
  return key >= SHORT_GRAM_BASE;
}

/**
 * Tells whether a folded code unit takes part in short grams.
 *
 * @param codeUnit - The folded code unit.
 * @returns Whether it is in a CJK block.
 */
export function isShortGramCodeUnit(codeUnit: number): boolean {
  return SHORT_GRAM_TABLE[codeUnit] === 1;
}

/**
 * Packs two folded code units into a bigram key.
 *
 * @param first - The first code unit.
 * @param second - The second code unit.
 * @returns The bigram key.
 */
export function packBigram(first: number, second: number): number {
  return SHORT_GRAM_BASE + first * CODE_UNIT_RADIX + second;
}

/**
 * Packs one folded code unit into a unigram key.
 *
 * @param codeUnit - The code unit.
 * @returns The unigram key.
 */
export function packUnigram(codeUnit: number): number {
  return UNIGRAM_BASE + codeUnit;
}

/**
 * Unpacks a short-gram key into its code units.
 *
 * @param key - A unigram or bigram key.
 * @returns A one- or two-character string.
 */
export function unpackShortGram(key: number): string {
  /* eslint-disable unicorn/prefer-code-point -- Short grams are UTF-16 code units, as core's regexes see them. */
  if (key >= UNIGRAM_BASE) {
    return String.fromCharCode(key - UNIGRAM_BASE);
  }
  const pair = key - SHORT_GRAM_BASE;
  const second = pair % CODE_UNIT_RADIX;
  return String.fromCharCode((pair - second) / CODE_UNIT_RADIX, second);
  /* eslint-enable unicorn/prefer-code-point -- End of the UTF-16 code unit section. */
}

function buildShortGramTable(): Uint8Array {
  const table = new Uint8Array(CODE_UNIT_COUNT);
  for (const [first, last] of SHORT_GRAM_RANGES) {
    table.fill(1, first, last + 1);
  }
  return table;
}
