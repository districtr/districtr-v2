import {describe, expect, test} from 'bun:test';
import {countyFipsOfPath} from './countyFips';

describe('countyFipsOfPath', () => {
  test.each([
    ['480010000011000', '48001'], // block
    ['480010001001', '48001'], // block group
    ['vtd:48001000001', '48001'], // prefixed VTD
    ['vtd:48005000008-datadem-1', '48005'], // split VTD part
  ])('%s → %s', (path, fips) => expect(countyFipsOfPath(path)).toBe(fips));
});
