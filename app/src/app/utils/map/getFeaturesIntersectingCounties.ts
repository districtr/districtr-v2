import {
  MapLayerMouseEvent,
  MapLayerTouchEvent,
  MapGeoJSONFeature,
  Map as MaplibreMap,
} from 'maplibre-gl';
import {BLOCK_HOVER_LAYER_ID} from '@/app/constants/map/layerIds';
import {boxAroundPoint} from '@utils/map/bboxAroundPoint';
import {filterFeatures} from '@utils/map/filterFeatures';
import {fastUniqBy} from '@utils/arrays';
import {demographyService} from '../demography/demographyService';

/**
 * getFeaturesIntersectingCounties
 * Get the features intersecting the counties under the brush footprint,
 * so a brush that straddles a county line paints both counties' blocks
 * instead of only the county under the cursor point.
 * @param map - MaplibreMap | null, the maplibre map instance
 * @param e - MapLayerMouseEvent | MapLayerTouchEvent, the event object
 * @param brushSize - number, the size of the brush
 * @returns MapGeoJSONFeature[] | undefined - An array of map features or undefined
 */
export const getFeaturesIntersectingCounties = (
  map: MaplibreMap | null,
  e: MapLayerMouseEvent | MapLayerTouchEvent,
  brushSize: number,
  _layers: string[] = [BLOCK_HOVER_LAYER_ID],
  filterLocked: boolean = true
): MapGeoJSONFeature[] | undefined => {
  if (!map) return;

  const bbox = boxAroundPoint(e, brushSize);
  const countyFeatures = map.queryRenderedFeatures(bbox, {
    layers: ['counties_fill'],
  });

  if (!countyFeatures?.length) return;

  const distinctCounties = fastUniqBy(
    countyFeatures.map(feature => ({
      fips: `${feature.properties.STATEFP}${feature.properties.COUNTYFP}`,
    })),
    'fips'
  );

  // getFiltered caches each county's units. The filter runs on every call: it
  // reads the locks, selected district and assignments, which change between
  // clicks in the same county (#872).
  return filterFeatures({
    _features: distinctCounties.flatMap(({fips}) => demographyService.getFiltered(fips)),
    filterLocked,
  });
};
