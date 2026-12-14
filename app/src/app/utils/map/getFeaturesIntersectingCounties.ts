import {
  MapLayerMouseEvent,
  MapLayerTouchEvent,
  MapGeoJSONFeature,
  Map as MaplibreMap,
} from 'maplibre-gl';
import {BLOCK_HOVER_LAYER_ID, BLOCK_SOURCE_ID} from '@/app/constants/map/layerIds';
import {useOverlayStore} from '@/app/store/overlayStore';
import {boxAroundPoint} from '@utils/map/bboxAroundPoint';
import {filterFeatures} from '@utils/map/filterFeatures';
import {fastUniqBy} from '@utils/arrays';
import {demographyService} from '../demography/demographyService';

type TileFeatures = Map<string, Pick<MapGeoJSONFeature, 'geometry'>>;
// Hover and drags call the brush on every mousemove, and units off screen
// stay untested, so reuse the last scan while the view and its tiles hold.
let lastScan: {key: string; features: TileFeatures} | null = null;

const scanBlockTiles = (map: MaplibreMap, sourceLayers: Set<string | undefined>) => {
  const key = [map.getCenter().toArray(), map.getZoom(), ...sourceLayers].join();
  if (lastScan?.key === key) return lastScan.features;
  const features: TileFeatures = new Map();
  sourceLayers.forEach(sourceLayer =>
    map.querySourceFeatures(BLOCK_SOURCE_ID, {sourceLayer}).forEach(f => {
      // A unit split across tiles comes back once per tile; keep the first,
      // as the regular brush does.
      if (f.id !== undefined && !features.has(String(f.id))) features.set(String(f.id), f);
    })
  );
  if (map.areTilesLoaded()) lastScan = {key, features};
  return features;
};

/**
 * County-brush units come from the demography table, which has no geometry,
 * and a paint mask clips by geometry. Borrow each untested unit's geometry
 * from the block tiles already loaded.
 * ponytail: units outside loaded tiles aren't painted under a mask; precompute
 * the mask's unit ids if masks reach far off screen.
 */
const withTileGeometry = (map: MaplibreMap, units: MapGeoJSONFeature[]) => {
  const {_idCache} = useOverlayStore.getState();
  const untested = units.filter(f => !_idCache.has(String(f.id)));
  if (!untested.length) return units;
  const tileFeatures = scanBlockTiles(map, new Set(untested.map(f => f.sourceLayer)));
  return units.map(f => {
    const tileFeature = !_idCache.has(String(f.id)) && tileFeatures.get(String(f.id));
    return tileFeature ? ({...f, geometry: tileFeature.geometry} as MapGeoJSONFeature) : f;
  });
};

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
  const units = distinctCounties.flatMap(({fips}) => demographyService.getFiltered(fips));
  return filterFeatures({
    _features: useOverlayStore.getState().paintConstraint ? withTileGeometry(map, units) : units,
    filterLocked,
  });
};
