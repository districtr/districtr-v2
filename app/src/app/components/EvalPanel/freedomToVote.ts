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
export type FtvMeasure = 'simplified_efficiency_gap' | 'disproportionality';

/** The choices of the Target selector, in the order it lists them. */
export const FTV_MEASURE_LABELS: Record<FtvMeasure, string> = {
  disproportionality: 'Proportionality',
  simplified_efficiency_gap: 'Efficiency gap',
};

export const FTV_DEFAULT_MEASURE: FtvMeasure = 'simplified_efficiency_gap';

/** The selectable thresholds, in percent of the seats. The bill's is 7. */
export const FTV_THRESHOLD_PERCENTS = [5, 6, 7, 8, 9, 10] as const;

/** The bill's threshold, in percent of the seats. */
export const FTV_BILL_THRESHOLD_PERCENT = 7;

export const FTV_DEFAULT_THRESHOLD_PERCENT = FTV_BILL_THRESHOLD_PERCENT;

/** Elections a plan must be close enough in to pass, out of the test's four. */
export const FTV_ELECTIONS_NEEDED = 3;

// Slack so an advantage sitting exactly on the threshold is not flipped by
// floating-point rounding.
const FLOAT_TOLERANCE = 1e-9;

/**
 * The target seat share a party's vote share calls for: the vote share itself under
 * proportionality, and 50% plus twice the vote share's distance from 50% under the
 * efficiency gap. The efficiency gap target stays between 0% and 100%, the range a seat
 * share can take, so a vote share below 25% calls for no seats and one above 75% for all.
 */
export const ftvBenchmarkSeatShare = (measure: FtvMeasure, voteShare: number): number =>
  measure === 'simplified_efficiency_gap'
    ? Math.min(1, Math.max(0, 0.5 + 2 * (voteShare - 0.5)))
    : voteShare;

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

/** 'pass' within the threshold; otherwise the party the election tilts towards. */
export type FtvVerdict = 'pass' | 'dem' | 'rep';

export interface FtvElectionResult {
  key: string;
  demSeatShare: number;
  /** The Democratic target seat share under the measure. */
  demTarget: number;
  /** The Democratic seat share minus its target: positive favors Democrats. */
  demAdvantage: number;
  verdict: FtvVerdict;
}

export interface FtvResult {
  /** The largest advantage an election may show, as a seat share. */
  threshold: number;
  /** One entry per test election, in the order given. */
  elections: FtvElectionResult[];
  passCount: number;
  passes: boolean;
}

/**
 * The test's outcome for a plan, or null where an election lacks a seat count or a vote
 * share: missing data means "not enough data", never a failed election.
 *
 * The inputs are seat counts and two-party vote shares. The evaluation's own
 * `efficiency_gap` is the wasted-votes measure, which differs from the bill's
 * simplified one for the same election, and has no part in this test.
 */
export const ftvResult = ({
  seats,
  voteShares,
  elections,
  numDistricts,
  measure,
  thresholdPercent,
}: {
  seats: Record<string, {dem: number; total: number}> | undefined;
  voteShares: Record<string, {dem: number}> | undefined;
  elections: string[];
  numDistricts: number;
  measure: FtvMeasure;
  thresholdPercent: number;
}): FtvResult | null => {
  if (elections.length === 0) return null;
  const threshold = ftvThresholdShare(thresholdPercent, numDistricts);
  const results: FtvElectionResult[] = [];
  for (const key of elections) {
    const electionSeats = seats?.[key];
    const demVoteShare = voteShares?.[key]?.dem;
    if (!electionSeats || !electionSeats.total || demVoteShare === undefined) return null;
    const demSeatShare = electionSeats.dem / electionSeats.total;
    const demAdvantage = ftvAdvantage(measure, demSeatShare, demVoteShare);
    results.push({
      key,
      demSeatShare,
      demTarget: ftvBenchmarkSeatShare(measure, demVoteShare),
      demAdvantage,
      verdict:
        Math.abs(demAdvantage) <= threshold + FLOAT_TOLERANCE
          ? 'pass'
          : demAdvantage > 0
            ? 'dem'
            : 'rep',
    });
  }
  const passCount = results.filter(result => result.verdict === 'pass').length;
  return {threshold, elections: results, passCount, passes: passCount >= FTV_ELECTIONS_NEEDED};
};
