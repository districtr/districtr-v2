import type {DocumentEvaluation} from '@utils/api/apiHandlers/getEvaluation';

export interface CountyEntry {
  geoid: string;
  name: string;
  pop: number;
  /** The districts the county touches; 0 for a county no district reaches. */
  pieces: number;
}

export interface CountySplitStats {
  /** Every county, by name. */
  counties: CountyEntry[];
  splitCount: number;
  /**
   * Counties in more pieces than their population calls for: more than the number of
   * ideal districts the county would fill. Empty when the ideal size is unknown.
   */
  unforcedGeoids: Set<string>;
  /** Small counties (under one ideal district) that are split, an unforced split each time. */
  smallSplitCount: number | null;
  /** Large counties (at least one ideal district) with unforced splits. */
  largeUnforcedCount: number | null;
  /** The sum over all counties of the districts each touches. */
  totalPieces: number;
}

export const countySplitStats = (
  countyPieces: NonNullable<DocumentEvaluation['county_pieces']>,
  idealPop: number | null
): CountySplitStats => {
  const counties = Object.entries(countyPieces)
    .map(([geoid, {total_pop: pop, pieces, name}]) => ({geoid, pop, pieces, name}))
    .sort((a, b) => a.name.localeCompare(b.name));
  const unforced =
    idealPop !== null ? counties.filter(c => c.pieces > Math.ceil(c.pop / idealPop)) : [];
  return {
    counties,
    splitCount: counties.filter(c => c.pieces >= 2).length,
    unforcedGeoids: new Set(unforced.map(c => c.geoid)),
    smallSplitCount: idealPop !== null ? unforced.filter(c => c.pop < idealPop).length : null,
    largeUnforcedCount: idealPop !== null ? unforced.filter(c => c.pop >= idealPop).length : null,
    totalPieces: counties.reduce((sum, c) => sum + c.pieces, 0),
  };
};
