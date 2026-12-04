import {expect, test} from 'bun:test';
import {ftvAdvantage, ftvBenchmarkSeatShare, ftvThresholdShare} from './freedomToVote';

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
