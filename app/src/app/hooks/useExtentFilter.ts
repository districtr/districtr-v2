import {useMemo} from 'react';
import {ExpressionSpecification} from 'maplibre-gl';
import {useMapStore} from '../store/mapStore';

/**
 * County FIPS of a block feature: the 5 chars after any `<type>:` prefix of
 * its `path` (e.g. `vtd:48001000001` and `480010000011000` both → `48001`).
 * Same rule as countyFipsOfPath (utils/map/countyFips.ts).
 */
const PATH_COUNTY_FIPS: ExpressionSpecification = [
  'let',
  'sep',
  ['index-of', ':', ['get', 'path']],
  [
    'case',
    ['>=', ['var', 'sep'], 0],
    ['slice', ['get', 'path'], ['+', ['var', 'sep'], 1], ['+', ['var', 'sep'], 6]],
    ['slice', ['get', 'path'], 0, 5],
  ],
];

/**
 * MapLibre filter matching block-source features inside the document's extent
 * filter (`mapDocument.extent_filter`), or null when no filter is set.
 */
export const useExtentLayerFilter = (): ExpressionSpecification | null => {
  const extentFilter = useMapStore(state => state.mapDocument?.extent_filter);
  return useMemo(() => {
    if (!extentFilter?.ids.length) return null;
    return ['match', PATH_COUNTY_FIPS, extentFilter.ids, true, false] as ExpressionSpecification;
  }, [extentFilter]);
};
