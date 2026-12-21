import {describe, expect, test} from 'bun:test';
import {checkIfSameZone} from './checkIfSameZone';

const zones = new Map<string, number | null>([
  ['a', 1],
  ['b', 1],
  ['c', 2],
  ['u', null],
]);

describe('checkIfSameZone', () => {
  test('blocks in one district heal into it', () => {
    expect(checkIfSameZone(['a', 'b'], zones)).toEqual({shouldHeal: true, zone: 1});
  });

  test('blocks in different districts do not heal', () => {
    expect(checkIfSameZone(['a', 'c'], zones).shouldHeal).toBe(false);
    expect(checkIfSameZone(['u', 'a'], zones).shouldHeal).toBe(false);
  });

  test('a block with no entry is unassigned, wherever it comes in the list', () => {
    expect(checkIfSameZone(['missing', 'a'], zones).shouldHeal).toBe(false);
    expect(checkIfSameZone(['a', 'missing'], zones).shouldHeal).toBe(false);
    expect(checkIfSameZone(['missing', 'u'], zones)).toEqual({shouldHeal: true, zone: null});
  });
});
