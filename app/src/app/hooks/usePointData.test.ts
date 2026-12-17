import {expect, mock, test} from 'bun:test';
import {EMPTY_FT_COLLECTION} from '../constants/map/layerStyle';
import {updateData} from './usePointData';

const blockPoints = {
  type: 'FeatureCollection',
  features: [{type: 'Feature', geometry: {type: 'Point', coordinates: [0, 0]}, properties: {}}],
} as GeoJSON.FeatureCollection<GeoJSON.Point>;
// mock.module patches the already-imported binding in place.
mock.module('../utils/api/apiHandlers/getPointSelectionData', () => ({
  getPointSelectionData: async () => blockPoints,
}));

test('a block-point fetch that lands after the broken set changed is dropped', async () => {
  const data = {current: EMPTY_FT_COLLECTION as GeoJSON.FeatureCollection<GeoJSON.Point>};
  let stale = false;
  const pending = updateData('blocks', true, new Set(['b1']), data, () => stale);
  // The unit heals while the fetch is in flight.
  stale = true;
  expect(await pending).toBeNull();
  expect(data.current).toBe(EMPTY_FT_COLLECTION);

  expect(await updateData('blocks', true, new Set(['b1']), data)).toBeString();
  expect(data.current).toBe(blockPoints);
});
