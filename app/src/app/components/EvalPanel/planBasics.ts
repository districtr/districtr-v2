import {FIPS_TO_NAME} from '@constants/meta/usStates';

/** The seats a map's districts stand for; 'other' for custom maps. */
export type PlanKind = 'congressional' | 'state_house' | 'state_senate' | 'other';

/** A legislative body with a fixed number of seats in a state. */
export type Chamber = Exclude<PlanKind, 'other'>;

/** The seats of each chamber, as the plan-type sentence names them, in the order it lists them. */
const CHAMBER_SEATS: Record<Chamber, string> = {
  congressional: 'U.S. House (Congressional)',
  state_senate: 'State Senate',
  state_house: 'State House',
};

const BOUNDARY_TYPE_KINDS: Record<string, PlanKind> = {
  congressional: 'congressional',
  'state senate': 'state_senate',
  'state house': 'state_house',
  custom: 'other',
};

/**
 * The plan kind a map slug names, e.g. `co_congressional_districts_v2` or
 * `fl_cong2026_hybrid` (congressional), `co_state_house_districts_v2`,
 * `co_state_senate_districts_v2`; any other slug is 'other'.
 */
export const planKindFromSlug = (slug: string | null | undefined): PlanKind => {
  if (!slug) return 'other';
  const name = slug.toLowerCase();
  if (/(^|_)(congressional|cong\d)/.test(name)) return 'congressional';
  if (/(^|_)state_house(_|$)/.test(name)) return 'state_house';
  if (/(^|_)state_senate(_|$)/.test(name)) return 'state_senate';
  return 'other';
};

/** A map as the chamber lookup reads it. */
export interface ChamberMap {
  districtr_map_slug: string;
  num_districts: number | null;
  statefps?: string[] | null;
  boundary_type?: string | null;
}

/** A map's kind: its boundary type where the map states one, else what its slug names. */
export const planKindOfMap = (map: ChamberMap): PlanKind =>
  BOUNDARY_TYPE_KINDS[map.boundary_type?.trim().toLowerCase() ?? ''] ??
  planKindFromSlug(map.districtr_map_slug);

/**
 * The chambers of the plan's state that have exactly as many seats as the plan has
 * districts, read from the state's own chamber maps. Empty for a plan outside a single
 * state.
 */
export const chambersWithSeatCount = (
  numDistricts: number,
  statefps: string[] | null | undefined,
  maps: ChamberMap[]
): Chamber[] => {
  if (statefps?.length !== 1) return [];
  const matched = new Set(
    maps
      .filter(
        map =>
          map.statefps?.length === 1 &&
          map.statefps[0] === statefps[0] &&
          map.num_districts === numDistricts
      )
      .map(planKindOfMap)
  );
  return (Object.keys(CHAMBER_SEATS) as Chamber[]).filter(chamber => matched.has(chamber));
};

/** A plan as the chamber match reads it. */
export interface ChamberPlan {
  districtr_map_slug?: string | null;
  num_districts?: number | null;
  statefps?: string[] | null;
  extent_filter?: {ids: string[]} | null;
}

/**
 * The chambers whose seat count the plan matches; without the state's map list, the
 * chamber the plan's own map is drawn for. A county plan (one with an extent filter)
 * covers part of its state, so it matches no chamber.
 */
export const planChambers = (plan: ChamberPlan, stateMaps: ChamberMap[] | undefined): Chamber[] => {
  const numDistricts = plan.num_districts ?? null;
  if (numDistricts === null || plan.extent_filter?.ids.length) return [];
  if (stateMaps) return chambersWithSeatCount(numDistricts, plan.statefps, stateMaps);
  const ownKind = planKindFromSlug(plan.districtr_map_slug);
  return ownKind === 'other' ? [] : [ownKind];
};

/** The state's name when the plan lies in exactly one known state, else null. */
export const planStateName = (statefps: string[] | null | undefined): string | null =>
  statefps?.length === 1 ? (FIPS_TO_NAME[statefps[0]] ?? null) : null;

/** Up to this many areas of an extent filter are named one by one. */
const MAX_NAMED_AREAS = 3;

/** What several areas of an extent filter's layer are called. */
const LAYER_AREAS: Record<string, string> = {county: 'counties'};

/** "A", "A and B", "A, B and C". */
const listInWords = (items: string[]): string =>
  items.length === 1 ? items[0] : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/**
 * Where the plan lies. A plan with an extent filter names its areas inside the state —
 * "Denver County, Colorado", or "7 counties of Colorado" past three areas; any other plan
 * names the state. Null when neither is known.
 */
export const planPlaceName = (
  stateName: string | null,
  areaNames?: string[] | null,
  layer?: string | null
): string | null => {
  if (!areaNames?.length) return stateName;
  if (areaNames.length <= MAX_NAMED_AREAS) {
    const areas = listInWords(areaNames);
    return stateName === null ? areas : `${areas}, ${stateName}`;
  }
  const areas = `${areaNames.length} ${LAYER_AREAS[layer ?? ''] ?? 'areas'}`;
  return stateName === null ? areas : `${areas} of ${stateName}`;
};

/**
 * "This plan aims to draw 8 districts in Colorado, matching the current structure for U.S.
 * House (Congressional) seats." The place is named where known (see planPlaceName), and
 * the seats for each chamber whose seat count the plan matches.
 */
export const planStructureSentence = (
  numDistricts: number,
  placeName: string | null,
  chambers: Chamber[]
): string => {
  const districts = `${numDistricts.toLocaleString('en-US')} district${numDistricts === 1 ? '' : 's'}`;
  if (placeName === null) return `This plan aims to draw ${districts}.`;
  const located = `This plan aims to draw ${districts} in ${placeName}`;
  if (chambers.length === 0) return `${located}.`;
  const listed = listInWords(chambers.map(chamber => CHAMBER_SEATS[chamber]));
  return `${located}, matching the current structure for ${listed} seats.`;
};

/**
 * The division that gives ideal district size, e.g. "5,773,714/8 = 721,714.25 people
 * (rounded to 721,714)"; the rounding is named only when the division leaves a remainder.
 */
export const idealSizeExpression = (totalPopulation: number, numDistricts: number): string => {
  const ideal = totalPopulation / numDistricts;
  const quotient = ideal.toLocaleString('en-US', {maximumFractionDigits: 2});
  const division = `${totalPopulation.toLocaleString('en-US')}/${numDistricts} = ${quotient} people`;
  if (totalPopulation % numDistricts === 0) return division;
  return `${division} (rounded to ${Math.round(ideal).toLocaleString('en-US')})`;
};

/**
 * The people between the most and the least populous district. The evaluation reports
 * that difference over the ideal size it was computed with.
 */
export const topToBottomPeople = (topToBottomDeviation: number, idealPopulation: number): number =>
  Math.round(topToBottomDeviation * idealPopulation);

/** A share as a percentage with two decimals, e.g. "0.29%"; "under 0.01%" for a sliver. */
export const formatDeviationShare = (share: number): string => {
  if (share === 0) return '0%';
  const formatted = (share * 100).toFixed(2);
  return formatted === '0.00' ? 'under 0.01%' : `${formatted}%`;
};

/**
 * The top-to-bottom difference, e.g. "2,083 (0.29%)"; only the percentage when the
 * ideal size is unknown.
 */
export const formatTopToBottom = (
  topToBottomDeviation: number,
  idealPopulation: number | null | undefined
): string => {
  const share = formatDeviationShare(topToBottomDeviation);
  if (idealPopulation == null) return share;
  const people = topToBottomPeople(topToBottomDeviation, idealPopulation);
  return `${people.toLocaleString('en-US')} (${share})`;
};

/** People from ideal size with their sign, e.g. "+83", "−2,000" (U+2212) or "0". */
export const formatSignedPeople = (people: number): string => {
  const magnitude = Math.abs(people).toLocaleString('en-US');
  if (people === 0) return magnitude;
  return `${people > 0 ? '+' : '−'}${magnitude}`;
};
