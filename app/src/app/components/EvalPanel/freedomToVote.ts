/**
 * The partisan fairness test of the Freedom to Vote Act (S.2344 and H.R.11, 118th
 * Congress, §5003(c)(3)): in each test election, a party's seat share is compared
 * with a benchmark seat share computed from its statewide vote share.
 */

/**
 * How the benchmark seat share follows from the vote share. The bill names the
 * simplified efficiency gap and excludes strict proportionality; the panel offers both.
 */
export type FtvMeasure = 'efficiency_gap' | 'disproportionality';

export const FTV_MEASURE_LABELS: Record<FtvMeasure, string> = {
  efficiency_gap: 'Simplified efficiency gap',
  disproportionality: 'Disproportionality',
};

export const FTV_DEFAULT_MEASURE: FtvMeasure = 'efficiency_gap';

/** The selectable thresholds, in percent of the seats. The bill's is 7. */
export const FTV_THRESHOLD_PERCENTS = [5, 6, 7, 8, 9, 10] as const;

export const FTV_DEFAULT_THRESHOLD_PERCENT = 7;

/**
 * The seat share a party's vote share calls for: the vote share itself under
 * disproportionality, and 50% plus twice the vote share's distance from 50% under the
 * simplified efficiency gap.
 */
export const ftvBenchmarkSeatShare = (measure: FtvMeasure, voteShare: number): number =>
  measure === 'efficiency_gap' ? 0.5 + 2 * (voteShare - 0.5) : voteShare;

/** A party's seat share minus its benchmark: positive when the plan favors the party. */
export const ftvAdvantage = (measure: FtvMeasure, seatShare: number, voteShare: number): number =>
  seatShare - ftvBenchmarkSeatShare(measure, voteShare);

/**
 * The largest advantage an election may show, as a seat share: the selected percentage
 * of the seats or one district, whichever is greater.
 */
export const ftvThresholdShare = (thresholdPercent: number, numDistricts: number): number =>
  Math.max(thresholdPercent / 100, 1 / numDistricts);
