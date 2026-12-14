import {describe, expect, test} from 'bun:test';
import {binShares, countShares, decodeAssignment, drawSample} from './ensembleSample';

/** A repeatable stand-in for Math.random. */
const sequence = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

describe('drawSample', () => {
  test('draws distinct indices in increasing order', () => {
    const drawn = drawSample(1000, 100, sequence(7));
    expect(drawn).toHaveLength(100);
    expect(new Set(drawn).size).toBe(100);
    expect(drawn.every(index => index >= 0 && index < 1000)).toBe(true);
    expect([...drawn].sort((a, b) => a - b)).toEqual(drawn);
  });

  test('two draws differ', () => {
    const random = sequence(7);
    expect(drawSample(1000, 100, random)).not.toEqual(drawSample(1000, 100, random));
  });

  test('a pool smaller than the sample is returned whole', () => {
    expect(drawSample(3, 100, sequence(1))).toEqual([0, 1, 2]);
  });
});

describe('decodeAssignment', () => {
  test('reads one zone per character', () => {
    expect(decodeAssignment('1238')).toEqual([1, 2, 3, 8]);
  });

  test('reads zones past 9', () => {
    expect(decodeAssignment(String.fromCharCode(48 + 52))).toEqual([52]);
  });
});

describe('binShares', () => {
  const edges = [0, 1, 2, 3];

  test('bins are half-open and the last includes its upper edge', () => {
    expect(binShares([0, 0.5, 1, 2.5, 3], edges)).toEqual([0.4, 0.2, 0.4]);
  });

  test('a value outside every bin counts in none', () => {
    expect(binShares([-1, 0.5, 4, 2], edges)).toEqual([0.25, 0, 0.25]);
  });

  test('lattice values land in the bin centred on them', () => {
    const lattice = [3.5, 4.5, 5.5, 6.5];
    expect(binShares([4, 5, 5, 6], lattice)).toEqual([0.25, 0.5, 0.25]);
  });

  test('no values gives empty bins', () => {
    expect(binShares([], edges)).toEqual([0, 0, 0]);
  });
});

describe('countShares', () => {
  test('divides by the total', () => {
    expect(countShares([1, 3, 0])).toEqual([0.25, 0.75, 0]);
  });

  test('an empty histogram stays at zero', () => {
    expect(countShares([0, 0])).toEqual([0, 0]);
  });
});
