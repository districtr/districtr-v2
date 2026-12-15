import {expect, test} from 'bun:test';
import {
  FTV_MEASURE_LABELS,
  FTV_THRESHOLD_PERCENTS,
  formatFtvThreshold,
  ftvAdvantage,
  ftvBenchmarkSeatShare,
  ftvResult,
  ftvThresholdSelectable,
  ftvThresholdShare,
} from './freedomToVote';

test('the efficiency gap benchmark moves twice as fast as the vote share', () => {
  expect(ftvBenchmarkSeatShare('simplified_efficiency_gap', 0.5)).toBeCloseTo(0.5, 10);
  expect(ftvBenchmarkSeatShare('simplified_efficiency_gap', 0.55)).toBeCloseTo(0.6, 10);
  expect(ftvBenchmarkSeatShare('simplified_efficiency_gap', 0.45)).toBeCloseTo(0.4, 10);
});

test('the disproportionality benchmark is the vote share', () => {
  expect(ftvBenchmarkSeatShare('disproportionality', 0.55)).toBe(0.55);
});

test('7 of 10 seats on 55% of the vote is 1 seat over under the efficiency gap and 1.5 under disproportionality', () => {
  expect(ftvAdvantage('simplified_efficiency_gap', 0.7, 0.55)).toBeCloseTo(0.1, 10);
  expect(ftvAdvantage('disproportionality', 0.7, 0.55)).toBeCloseTo(0.15, 10);
});

test("one party's advantage is the other party's disadvantage", () => {
  for (const measure of ['simplified_efficiency_gap', 'disproportionality'] as const) {
    expect(ftvAdvantage(measure, 0.3, 0.45)).toBeCloseTo(-ftvAdvantage(measure, 0.7, 0.55), 10);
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

test('the efficiency gap target stays between 0% and 100%', () => {
  expect(ftvBenchmarkSeatShare('simplified_efficiency_gap', 0.2)).toBe(0);
  expect(ftvBenchmarkSeatShare('simplified_efficiency_gap', 0.25)).toBe(0);
  expect(ftvBenchmarkSeatShare('simplified_efficiency_gap', 0.75)).toBe(1);
  expect(ftvBenchmarkSeatShare('simplified_efficiency_gap', 0.9)).toBe(1);
});

// Ten districts and four elections; each election is [Democratic seats, Democratic vote share].
const tenDistrictResult = (
  measure: 'simplified_efficiency_gap' | 'disproportionality',
  contests: [number, number][],
  thresholdPercent = 7
) => {
  const elections = contests.map((_, index) => `election_${index}`);
  return ftvResult({
    seats: Object.fromEntries(contests.map(([dem], index) => [elections[index], {dem, total: 10}])),
    voteShares: Object.fromEntries(contests.map(([, dem], index) => [elections[index], {dem}])),
    elections,
    numDistricts: 10,
    measure,
    thresholdPercent,
  });
};

test('the same seats and votes pass under the efficiency gap and fail under proportionality', () => {
  // 7 of 10 seats on 55% of the vote: one seat over the efficiency gap target, 1.5 over the vote share.
  const contests: [number, number][] = [
    [7, 0.55],
    [7, 0.55],
    [7, 0.55],
    [7, 0.55],
  ];
  expect(tenDistrictResult('simplified_efficiency_gap', contests)?.passes).toBe(true);
  const proportional = tenDistrictResult('disproportionality', contests);
  expect(proportional?.passes).toBe(false);
  expect(proportional?.elections.map(election => election.verdict)).toEqual([
    'dem',
    'dem',
    'dem',
    'dem',
  ]);
});

test('an advantage exactly at the threshold passes', () => {
  // 0.8 - 0.7 is 0.10000000000000009 in floating point; the threshold is one seat, 0.1.
  const result = tenDistrictResult('disproportionality', [[8, 0.7]]);
  expect(result?.threshold).toBe(0.1);
  expect(result?.elections[0].verdict).toBe('pass');
});

test('an election that tilts Republican gets the verdict rep', () => {
  const result = tenDistrictResult('disproportionality', [[3, 0.5]]);
  expect(result?.elections[0].demAdvantage).toBeCloseTo(-0.2, 10);
  expect(result?.elections[0].verdict).toBe('rep');
});

test('a plan passes with three elections close enough and fails with two', () => {
  const close: [number, number] = [5, 0.5];
  const far: [number, number] = [8, 0.5];
  const three = tenDistrictResult('disproportionality', [close, close, close, far]);
  expect(three?.passCount).toBe(3);
  expect(three?.passes).toBe(true);
  const two = tenDistrictResult('disproportionality', [close, close, far, far]);
  expect(two?.passCount).toBe(2);
  expect(two?.passes).toBe(false);
});

test('an election without a vote share leaves the test without a result', () => {
  expect(
    ftvResult({
      seats: {a: {dem: 5, total: 10}, b: {dem: 5, total: 10}},
      voteShares: {a: {dem: 0.5}},
      elections: ['a', 'b'],
      numDistricts: 10,
      measure: 'simplified_efficiency_gap',
      thresholdPercent: 7,
    })
  ).toBeNull();
});

test('a party that wins no seats on a small vote share is on target under the efficiency gap', () => {
  // Democrats win 0 of 10 seats on 20% of the vote: the target is 0 seats.
  const result = tenDistrictResult('simplified_efficiency_gap', [[0, 0.2]]);
  expect(result?.elections[0].demTarget).toBe(0);
  expect(result?.elections[0].verdict).toBe('pass');
});
