import {expect, test} from 'bun:test';
import {changedZones, pieceLabel} from './DistrictContiguity';

test('piece labels name the largest piece and add sizes once known', () => {
  expect(pieceLabel(0)).toBe('Largest piece');
  expect(pieceLabel(0, 312)).toBe('Largest piece · 312 units');
  expect(pieceLabel(1, 1)).toBe('Piece 2 · 1 unit');
});

test('only districts that gained, lost, or swapped units count as changed', () => {
  const saved = new Map<string, number | null>([
    ['a', 1],
    ['b', 1],
    ['c', 2],
    ['d', 3],
    ['e', null],
  ]);
  expect(changedZones(saved, saved).size).toBe(0);
  // Same contents, new Map (as after an undo back to the save): nothing changed.
  expect(changedZones(saved, new Map(saved)).size).toBe(0);
  // b moves 1 -> 4, d is deleted, e is painted 2, f arrives unassigned.
  const now = new Map(saved).set('b', 4).set('e', 2).set('f', null);
  now.delete('d');
  expect([...changedZones(saved, now)].sort()).toEqual([1, 2, 3, 4]);
});
