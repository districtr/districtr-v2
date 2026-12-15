import {expect, test} from 'bun:test';
import {
  FTV_MEASURE_LABELS,
  FTV_THRESHOLD_PERCENTS,
  formatFtvThreshold,
  ftvAdvantage,
  ftvBenchmarkSeatShare,
  ftvThresholdSelectable,
  ftvThresholdShare,
} from './freedomToVote';

test('the efficiency gap benchmark moves twice as fast as the vote share', () => {
  expect(ftvBenchmarkSeatShare('efficiency_gap', 0.5)).toBeCloseTo(0.5);
  expect(ftvBenchmarkSeatShare('efficiency_gap', 0.55)).toBeCloseTo(0.6);
  expect(ftvBenchmarkSeatShare('efficiency_gap', 0.45)).toBeCloseTo(0.4);
});

test('the disproportionality benchmark is the vote share', () => {
  expect(ftvBenchmarkSeatShare('disproportionality', 0.55)).toBe(0.55);
});

test('7 of 10 seats on 55% of the vote is 1 seat over under the efficiency gap and 1.5 under disproportionality', () => {
  expect(ftvAdvantage('efficiency_gap', 0.7, 0.55)).toBeCloseTo(0.1);
  expect(ftvAdvantage('disproportionality', 0.7, 0.55)).toBeCloseTo(0.15);
});

test("one party's advantage is the other party's disadvantage", () => {
  for (const measure of ['efficiency_gap', 'disproportionality'] as const) {
    expect(ftvAdvantage(measure, 0.3, 0.45)).toBeCloseTo(-ftvAdvantage(measure, 0.7, 0.55));
  }
});

test('the threshold is the selected percentage in a state with many districts', () => {
  expect(ftvThresholdShare(7, 52)).toBe(0.07);
  expect(ftvThresholdShare(10, 52)).toBe(0.1);
});

test('the threshold is one district where that exceeds the selected percentage', () => {
  expect(ftvThresholdShare(7, 8)).toBe(1 / 8);
  expect(ftvThresholdShare(10, 8)).toBe(1 / 8);
  expect(ftvThresholdShare(5, 15)).toBe(1 / 15);
});

test("thresholds below one seat are not selectable, except the bill's 7%", () => {
  const selectable = (numDistricts: number) =>
    FTV_THRESHOLD_PERCENTS.filter(percent => ftvThresholdSelectable(percent, numDistricts));
  // One seat is 6.67% of 15 seats.
  expect(selectable(15)).toEqual([7, 8, 9, 10]);
  // One seat is 12.5% of 8 seats.
  expect(selectable(8)).toEqual([7]);
  // One seat is exactly 10% of 10 seats.
  expect(selectable(10)).toEqual([7, 10]);
  expect(selectable(52)).toEqual([5, 6, 7, 8, 9, 10]);
});

test('Target lists proportionality before the efficiency gap', () => {
  expect(Object.values(FTV_MEASURE_LABELS)).toEqual(['Proportionality', 'Efficiency gap']);
});

test('threshold shares drop a trailing .0', () => {
  expect(formatFtvThreshold(1 / 8)).toBe('12.5%');
  expect(formatFtvThreshold(0.07)).toBe('7%');
  expect(formatFtvThreshold(1 / 15)).toBe('6.7%');
});
