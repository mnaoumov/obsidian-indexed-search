import {
  describe,
  expect,
  it
} from 'vitest';

import {
  growTypedArray,
  releaseTypedArray
} from './typed-array-growth.ts';

describe('growTypedArray', () => {
  it('moves the store of an array that owns it, keeping its elements and zeroing the rest', () => {
    const array = Uint32Array.of(1, 2, 3);
    const grown = growTypedArray(array, 5);
    expect(grown).toBeInstanceOf(Uint32Array);
    expect([...grown]).toEqual([1, 2, 3, 0, 0]);
    // The old store was handed over.
    expect(array.length).toBe(0);
  });

  it('copies a view, leaving the store it shares untouched', () => {
    const store = Float64Array.of(1, 2, 3, 4);
    const grown = growTypedArray(store.subarray(1, 3), 3);
    expect([...grown]).toEqual([2, 3, 0]);
    expect([...store]).toEqual([1, 2, 3, 4]);
  });

  it('frees the store of an array that owns it, and leaves a view alone', () => {
    const array = Float64Array.of(1, 2);
    releaseTypedArray(array);
    expect(array.length).toBe(0);
    const store = Uint8Array.of(1, 2, 3);
    releaseTypedArray(store.subarray(1));
    expect([...store]).toEqual([1, 2, 3]);
  });

  it('copies where ArrayBuffer has no transfer', () => {
    const prototype = ArrayBuffer.prototype as Partial<Record<'transfer', unknown>>;
    const descriptor = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'transfer');
    delete prototype.transfer;
    try {
      const array = Int32Array.of(-1, 7);
      const grown = growTypedArray(array, 3);
      expect([...grown]).toEqual([-1, 7, 0]);
      expect([...array]).toEqual([-1, 7]);
      releaseTypedArray(array);
      expect([...array]).toEqual([-1, 7]);
    } finally {
      if (descriptor) {
        Reflect.defineProperty(ArrayBuffer.prototype, 'transfer', descriptor);
      }
    }
  });
});
