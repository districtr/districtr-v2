import {expect, test} from 'bun:test';
import {
  districtShortLabel,
  formatDeviationShare,
  formatTopToBottom,
  idealSizeExpression,
  planKindFromSlug,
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

test('the plan-type sentence names the state and the seats where known', () => {
  expect(planStructureSentence(8, 'Colorado', 'congressional')).toBe(
    'The plan has 8 districts in Colorado, matching the current structure for U.S. House (Congressional) seats.'
  );
  expect(planStructureSentence(65, 'Colorado', 'state_house')).toBe(
    'The plan has 65 districts in Colorado, matching the current structure for State House seats.'
  );
  expect(planStructureSentence(35, 'Colorado', 'state_senate')).toBe(
    'The plan has 35 districts in Colorado, matching the current structure for State Senate seats.'
  );
  expect(planStructureSentence(8, 'Colorado', 'other')).toBe(
    'The plan has 8 districts in Colorado.'
  );
  expect(planStructureSentence(8, null, 'congressional')).toBe('The plan has 8 districts.');
  expect(planStructureSentence(1, null, 'other')).toBe('The plan has 1 district.');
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

test('a district reads as its label, or D and its number', () => {
  expect(districtShortLabel(8, null)).toBe('D8');
  expect(districtShortLabel(8, {'8': 'North'})).toBe('North');
});
