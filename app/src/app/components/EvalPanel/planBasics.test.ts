import {expect, test} from 'bun:test';
import {
  chambersWithSeatCount,
  formatDeviationShare,
  formatSignedPeople,
  formatTopToBottom,
  idealSizeExpression,
  planChambers,
  planKindFromSlug,
  planKindOfMap,
  planPlaceName,
  planStateName,
  planStructureSentence,
  topToBottomPeople,
} from './planBasics';

test('map slugs name the plan kind', () => {
  expect(planKindFromSlug('co_congressional_districts_v2')).toBe('congressional');
  expect(planKindFromSlug('fl_cong2026_hybrid')).toBe('congressional');
  expect(planKindFromSlug('co_state_house_districts_v2')).toBe('state_house');
  expect(planKindFromSlug('co_state_senate_districts_v2')).toBe('state_senate');
  expect(planKindFromSlug('co_custom_districts_v2')).toBe('other');
  expect(planKindFromSlug('')).toBe('other');
  expect(planKindFromSlug(undefined)).toBe('other');
});

test('a plan in one known state names the state', () => {
  expect(planStateName(['08'])).toBe('Colorado');
  expect(planStateName(['99'])).toBeNull();
  expect(planStateName(['08', '49'])).toBeNull();
  expect(planStateName([])).toBeNull();
  expect(planStateName(undefined)).toBeNull();
});

const coloradoMaps = [
  {districtr_map_slug: 'co_congressional_districts_v2', num_districts: 8, statefps: ['08']},
  {districtr_map_slug: 'co_state_house_districts_v2', num_districts: 65, statefps: ['08']},
  {districtr_map_slug: 'co_state_senate_districts_v2', num_districts: 35, statefps: ['08']},
  {districtr_map_slug: 'co_custom_districts_v2', num_districts: 8, statefps: ['08']},
  {districtr_map_slug: 'ut_state_senate_districts_v2', num_districts: 29, statefps: ['49']},
];

test("a map's boundary type names its kind before its slug does", () => {
  const map = {districtr_map_slug: 'xx_plan_a', num_districts: 8};
  expect(planKindOfMap({...map, boundary_type: 'Congressional'})).toBe('congressional');
  expect(planKindOfMap({...map, boundary_type: 'State Senate'})).toBe('state_senate');
  expect(planKindOfMap({...map, boundary_type: 'State House'})).toBe('state_house');
  expect(planKindOfMap({...coloradoMaps[0], boundary_type: 'Custom'})).toBe('other');
  expect(planKindOfMap({...coloradoMaps[0], boundary_type: null})).toBe('congressional');
});

test('a plan matches the chambers of its state with the same number of seats', () => {
  expect(chambersWithSeatCount(8, ['08'], coloradoMaps)).toEqual(['congressional']);
  expect(chambersWithSeatCount(35, ['08'], coloradoMaps)).toEqual(['state_senate']);
  expect(chambersWithSeatCount(10, ['08'], coloradoMaps)).toEqual([]);
  expect(chambersWithSeatCount(29, ['08'], coloradoMaps)).toEqual([]);
  expect(chambersWithSeatCount(8, ['08', '49'], coloradoMaps)).toEqual([]);
  expect(chambersWithSeatCount(8, undefined, coloradoMaps)).toEqual([]);
  const sameCount = [...coloradoMaps, {...coloradoMaps[2], num_districts: 8}];
  expect(chambersWithSeatCount(8, ['08'], sameCount)).toEqual(['congressional', 'state_senate']);
});

test("a plan's chambers come from the state's maps, else from its own map", () => {
  const plan = {districtr_map_slug: 'co_custom_districts_v2', num_districts: 8, statefps: ['08']};
  expect(planChambers(plan, coloradoMaps)).toEqual(['congressional']);
  expect(planChambers(plan, undefined)).toEqual([]);
  const congressional = {...plan, districtr_map_slug: 'co_congressional_districts_v2'};
  expect(planChambers(congressional, undefined)).toEqual(['congressional']);
  expect(planChambers({...plan, num_districts: null}, coloradoMaps)).toEqual([]);
});

test('a county plan matches no chamber', () => {
  const countyPlan = {
    districtr_map_slug: 'co_congressional_districts_v2',
    num_districts: 8,
    statefps: ['08'],
    extent_filter: {ids: ['08031']},
  };
  expect(planChambers(countyPlan, coloradoMaps)).toEqual([]);
  expect(planChambers(countyPlan, undefined)).toEqual([]);
});

test('a plan with an extent filter is placed in its areas, inside the state', () => {
  expect(planPlaceName('Colorado')).toBe('Colorado');
  expect(planPlaceName('Colorado', [])).toBe('Colorado');
  expect(planPlaceName('Colorado', ['Denver County'], 'county')).toBe('Denver County, Colorado');
  expect(
    planPlaceName('Colorado', ['Adams County', 'Arapahoe County', 'Denver County'], 'county')
  ).toBe('Adams County, Arapahoe County and Denver County, Colorado');
  const four = ['Adams County', 'Arapahoe County', 'Denver County', 'Douglas County'];
  expect(planPlaceName('Colorado', four, 'county')).toBe('4 counties of Colorado');
  expect(planPlaceName('Colorado', four, 'some_layer')).toBe('4 areas of Colorado');
  expect(planPlaceName(null, ['Denver County'], 'county')).toBe('Denver County');
  expect(planPlaceName(null)).toBeNull();
  expect(planStructureSentence(4, planPlaceName('Colorado', ['Denver County'], 'county'), [])).toBe(
    'This plan aims to draw 4 districts in Denver County, Colorado.'
  );
});

test('the plan-type sentence names the state and the seats where known', () => {
  expect(planStructureSentence(8, 'Colorado', ['congressional'])).toBe(
    'This plan aims to draw 8 districts in Colorado, matching the current structure for U.S. House (Congressional) seats.'
  );
  expect(planStructureSentence(65, 'Colorado', ['state_house'])).toBe(
    'This plan aims to draw 65 districts in Colorado, matching the current structure for State House seats.'
  );
  expect(planStructureSentence(8, 'Colorado', ['congressional', 'state_senate'])).toBe(
    'This plan aims to draw 8 districts in Colorado, matching the current structure for U.S. House (Congressional) and State Senate seats.'
  );
  expect(planStructureSentence(10, 'Colorado', [])).toBe(
    'This plan aims to draw 10 districts in Colorado.'
  );
  expect(planStructureSentence(8, null, ['congressional'])).toBe(
    'This plan aims to draw 8 districts.'
  );
  expect(planStructureSentence(1, null, [])).toBe('This plan aims to draw 1 district.');
});

test('ideal size names its rounding only for an inexact division', () => {
  expect(idealSizeExpression(5773714, 8)).toBe(
    '5,773,714/8 = 721,714.25 people (rounded to 721,714)'
  );
  expect(idealSizeExpression(800, 8)).toBe('800/8 = 100 people');
  expect(idealSizeExpression(5773714, 7)).toBe(
    '5,773,714/7 = 824,816.29 people (rounded to 824,816)'
  );
  expect(idealSizeExpression(14, 4)).toBe('14/4 = 3.5 people (rounded to 4)');
});

test('the top-to-bottom difference in people undoes the share of ideal size', () => {
  expect(topToBottomPeople(2083 / 721714, 721714)).toBe(2083);
  expect(topToBottomPeople(0, 721714)).toBe(0);
});

test('deviation shares show two decimals, with a floor for a sliver', () => {
  expect(formatDeviationShare(2083 / 721714)).toBe('0.29%');
  expect(formatDeviationShare(1 / 721714)).toBe('under 0.01%');
  expect(formatDeviationShare(0)).toBe('0%');
  expect(formatDeviationShare(1.5)).toBe('150.00%');
});

test('the top-to-bottom cell gives people and percentage', () => {
  expect(formatTopToBottom(2083 / 721714, 721714)).toBe('2,083 (0.29%)');
  expect(formatTopToBottom(2083 / 721714, undefined)).toBe('0.29%');
});

test('a deviation from ideal size carries its sign', () => {
  expect(formatSignedPeople(83)).toBe('+83');
  expect(formatSignedPeople(-2000)).toBe('−2,000');
  expect(formatSignedPeople(0)).toBe('0');
});
