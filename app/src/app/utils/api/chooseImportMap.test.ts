import {describe, expect, test} from 'bun:test';
import {chooseImportMap} from './chooseImportMap';
import type {DistrictrMap} from './apiHandlers/types';

const map = (slug: string, prefixes?: string[] | null): DistrictrMap => ({
  name: slug,
  districtr_map_slug: slug,
  gerrydb_table_name: slug,
  parent_layer: slug,
  child_layer: null,
  tiles_s3_path: null,
  num_districts: null,
  map_type: 'default',
  extent_geoid_prefixes: prefixes,
});

const stateV2 = map('tn_custom_districts_v2', ['47']);
const stateV1 = map('tn_custom_districts', ['47']);
const county = map('tn_davidson_workshop', ['47037']);

const choose = (blockIds: string[], availableMaps: DistrictrMap[]) =>
  chooseImportMap({blockIds, stateFips: '47', availableMaps})?.districtr_map_slug;

describe('chooseImportMap', () => {
  test('a file inside one county goes to that county module', () => {
    const ids = ['470370001001001', '470370002002002'];
    expect(choose(ids, [stateV2, county])).toBe('tn_davidson_workshop');
    expect(choose(ids, [county, stateV2])).toBe('tn_davidson_workshop');
  });

  test('a statewide file goes to the state module', () => {
    const ids = ['470370001001001', '470010001001001'];
    expect(choose(ids, [stateV2, county])).toBe('tn_custom_districts_v2');
  });

  test('with no lists the slug rule decides', () => {
    const ids = ['470370001001001'];
    const other = map('tn_other_workshop');
    expect(
      choose(ids, [other, map('tn_custom_districts'), map('tn_custom_districts_v2', [])])
    ).toBe('tn_custom_districts_v2');
    expect(choose(ids, [other, map('tn_custom_districts', null)])).toBe('tn_custom_districts');
    expect(choose(ids, [other])).toBeUndefined();
  });

  test('equal specificity falls to the slug preference', () => {
    const ids = ['470370001001001'];
    expect(choose(ids, [stateV1, stateV2])).toBe('tn_custom_districts_v2');
    expect(choose(ids, [map('tn_other', ['47']), stateV1])).toBe('tn_custom_districts');
  });

  test('lists that do not fit fall back to the slug rule', () => {
    const ids = ['470010001001001'];
    expect(choose(ids, [county, map('tn_custom_districts_v2')])).toBe('tn_custom_districts_v2');
  });

  test('a module is ranked by its shortest prefix', () => {
    const multi = map('tn_multi', ['47037', '4703']);
    const ids = ['470370001001001'];
    expect(choose(ids, [multi, county])).toBe('tn_davidson_workshop');
  });
});
