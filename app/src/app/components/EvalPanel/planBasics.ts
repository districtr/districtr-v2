import {FIPS_TO_NAME} from '@constants/meta/usStates';
import type {ZoneAliases} from '@/app/utils/zoneLabels';

/** The seats a plan's districts stand for, read from its map; 'other' for custom maps. */
export type PlanKind = 'congressional' | 'state_house' | 'state_senate' | 'other';

/** The seats each plan kind is drawn for, as the plan-type sentence names them. */
const PLAN_KIND_SEATS: Record<Exclude<PlanKind, 'other'>, string> = {
  congressional: 'U.S. House (Congressional)',
  state_house: 'State House',
  state_senate: 'State Senate',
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

/** The state's name when the plan lies in exactly one known state, else null. */
export const planStateName = (statefps: string[] | null | undefined): string | null =>
  statefps?.length === 1 ? (FIPS_TO_NAME[statefps[0]] ?? null) : null;

/**
 * "The plan has 8 districts in Colorado, matching the current structure for U.S. House
 * (Congressional) seats." The state and the seats are named only where known.
 */
export const planStructureSentence = (
  numDistricts: number,
  stateName: string | null,
  kind: PlanKind
): string => {
  const districts = `${numDistricts.toLocaleString('en-US')} district${numDistricts === 1 ? '' : 's'}`;
  if (stateName === null) return `The plan has ${districts}.`;
  const located = `The plan has ${districts} in ${stateName}`;
  if (kind === 'other') return `${located}.`;
  return `${located}, matching the current structure for ${PLAN_KIND_SEATS[kind]} seats.`;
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

/** A district in a compact cell: its stored label, or "D8" for a default one. */
export const districtShortLabel = (zone: number, aliases: ZoneAliases): string =>
  aliases?.[zone] ?? `D${zone}`;
