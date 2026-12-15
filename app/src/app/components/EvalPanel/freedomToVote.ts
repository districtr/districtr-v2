/**
 * The partisan fairness test of the Freedom to Vote Act (first introduced as S.2747,
 * 117th Congress; S.2344 and H.R.11, 118th Congress, §5003(c)(3)): in each test
 * election, a party's seat share is compared with a target seat share computed from
 * its statewide vote share.
 */

/**
 * How the target seat share follows from the vote share. The bill names the simplified
 * efficiency gap and excludes strict proportionality; the panel offers both.
 */
export type FtvMeasure = 'efficiency_gap' | 'disproportionality';

/** The choices of the Target selector, in the order it lists them. */
export const FTV_MEASURE_LABELS: Record<FtvMeasure, string> = {
  disproportionality: 'Proportionality',
  efficiency_gap: 'Efficiency gap',
};

export const FTV_DEFAULT_MEASURE: FtvMeasure = 'efficiency_gap';

/** The selectable thresholds, in percent of the seats. The bill's is 7. */
export const FTV_THRESHOLD_PERCENTS = [5, 6, 7, 8, 9, 10] as const;

/** The bill's threshold, in percent of the seats. */
export const FTV_BILL_THRESHOLD_PERCENT = 7;

export const FTV_DEFAULT_THRESHOLD_PERCENT = FTV_BILL_THRESHOLD_PERCENT;

/**
 * The target seat share a party's vote share calls for: the vote share itself under
 * proportionality, and 50% plus twice the vote share's distance from 50% under the
 * efficiency gap.
 */
export const ftvBenchmarkSeatShare = (measure: FtvMeasure, voteShare: number): number =>
  measure === 'efficiency_gap' ? 0.5 + 2 * (voteShare - 0.5) : voteShare;

/** A party's seat share minus its target: positive when the plan favors the party. */
export const ftvAdvantage = (measure: FtvMeasure, seatShare: number, voteShare: number): number =>
  seatShare - ftvBenchmarkSeatShare(measure, voteShare);

/**
 * The largest advantage an election may show, as a seat share: the selected percentage
 * of the seats or one district, whichever is greater.
 */
export const ftvThresholdShare = (thresholdPercent: number, numDistricts: number): number =>
  Math.max(thresholdPercent / 100, 1 / numDistricts);

/**
 * Whether a threshold is worth selecting: one seat's share binds in its place when it is
 * smaller, so only the bill's own 7% stays selectable below one seat.
 */
export const ftvThresholdSelectable = (thresholdPercent: number, numDistricts: number): boolean =>
  thresholdPercent === FTV_BILL_THRESHOLD_PERCENT || thresholdPercent * numDistricts >= 100;

/** A threshold share as a percentage with no trailing ".0", e.g. "7%" or "12.5%". */
export const formatFtvThreshold = (share: number): string => `${Number((share * 100).toFixed(1))}%`;
