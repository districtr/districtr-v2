import {expect, test} from 'bun:test';
import {countySplitStats} from './countySplits';

const county = (name: string, total_pop: number, pieces: number) => ({name, total_pop, pieces});

// Ideal district size 100.
const pieces = {
  '001': county('Adams', 50, 1), // small, whole
  '003': county('Boulder', 50, 2), // small, split: unforced
  '005': county('Custer', 250, 3), // large, three districts' worth in 3 pieces: forced
  '007': county('Denver', 150, 3), // large, two districts' worth in 3 pieces: unforced
  '009': county('Elbert', 0, 0), // reached by no district
};

test('county splits count split, small, and large counties', () => {
  const stats = countySplitStats(pieces, 100);
  expect(stats.counties.map(c => c.name)).toEqual([
    'Adams',
    'Boulder',
    'Custer',
    'Denver',
    'Elbert',
  ]);
  expect(stats.splitCount).toBe(3);
  expect([...stats.unforcedGeoids].sort()).toEqual(['003', '007']);
  expect(stats.smallSplitCount).toBe(1);
  expect(stats.largeUnforcedCount).toBe(1);
});

test('total county pieces add up the districts each county touches', () => {
  expect(countySplitStats(pieces, 100).totalPieces).toBe(1 + 2 + 3 + 3 + 0);
});

test('without an ideal size, unforced splits are unknown', () => {
  const stats = countySplitStats(pieces, null);
  expect(stats.unforcedGeoids.size).toBe(0);
  expect(stats.smallSplitCount).toBeNull();
  expect(stats.largeUnforcedCount).toBeNull();
  expect(stats.splitCount).toBe(3);
  expect(stats.totalPieces).toBe(9);
});
