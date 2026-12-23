import {
  EMPTY_FT_COLLECTION,
  HIGHLIGHT_DIMMED_LABEL_OPACITY,
  ZONE_LABEL_STYLE,
} from '@/app/constants/map/layerStyle';
import {
  CANONICAL_LAYER_IDS,
  SELECTION_POINTS_SOURCE_ID,
  SELECTION_POINTS_SOURCE_ID_CHILD,
  ZONE_LABEL_SOURCE_ID,
  ZONE_LABEL_LAYER_IDS,
  MAP_LAYER_ANCHOR_IDS,
} from '@/app/constants/map/layerIds';
import {useDemographyStore} from '@/app/store/demography/demographyStore';
import {useMapStore} from '@/app/store/mapStore';
import {useMapControlsStore} from '@/app/store/mapControlsStore';
import {useAssignmentsStore} from '@/app/store/assignmentsStore';
import {useToolbarStore} from '@/app/store/toolbarStore';
import {ACCESS_STATES} from '@constants/document/state';
import {demographyService} from '@/app/utils/demography/demographyService';
import GeometryWorker from '@/app/utils/GeometryWorker';
import React, {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {useEffect} from 'react';
import {Source, Layer} from 'react-map-gl/maplibre';
import {useColorScheme} from '@/app/hooks/useColorScheme';
import {throttle} from 'lodash';
import {fitsBadge, zoneLabel, type ZoneAliases} from '@/app/utils/zoneLabels';
import {ExpressionSpecification, FilterSpecification, type Map as MapLibreMap} from 'maplibre-gl';

// Basemap place-name source layers: protomaps (minimal/streets) and MapTiler (satellite).
const PLACE_LABEL_SOURCE_LAYERS = new Set([
  'places',
  'place_label',
  'town_label',
  'city_label',
  'state_label',
  'country_label',
  'country_disputed_label',
  'continent_label',
]);

/**
 * Population numbers yield to every 'never' label placed before them (that is how
 * they yield to district badges), and basemap place names are placed first. While
 * the numbers are on, tuning is fine-grained, so hide place names instead.
 * Re-applied on 'style.load', since a basemap switch brings them back.
 */
const useHidePlaceLabels = (hide: boolean) => {
  const getMapRef = useMapStore(state => state.getMapRef);
  useEffect(() => {
    const map = getMapRef();
    if (!map || !hide) return;
    let hidden: string[] = [];
    const apply = () => {
      // Skip layers the style itself hides, so restoring doesn't reveal them.
      hidden = (map.getStyle()?.layers ?? [])
        .filter(
          l =>
            l.type === 'symbol' &&
            PLACE_LABEL_SOURCE_LAYERS.has(l['source-layer'] ?? '') &&
            l.layout?.visibility !== 'none'
        )
        .map(l => l.id);
      hidden.forEach(id => map.setLayoutProperty(id, 'visibility', 'none'));
    };
    apply();
    map.on('style.load', apply);
    return () => {
      map.off('style.load', apply);
      hidden.forEach(id => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', 'visible'));
    };
  }, [hide, getMapRef]);
};

/**
 * A size that grows with zoom: `stops` are zoom/value pairs, each value multiplied
 * by `scale`. The scaling sits in the values because MapLibre takes `zoom` only at
 * the top of an expression.
 */
const zoomStops = (scale: number, ...stops: number[]) =>
  [
    'interpolate',
    ['linear'],
    ['zoom'],
    ...stops.map((stop, i) => (i % 2 ? stop * scale : stop)),
  ] as ExpressionSpecification;

interface MetaLayersProps {
  isDemographicMap?: boolean;
  /** Size of the district labels relative to the interactive map's. */
  zoneLabelScale?: number;
}

export const MetaLayers: React.FC<MetaLayersProps> = ({isDemographicMap, zoneLabelScale}) => {
  const showPopulationNumbers = useMapControlsStore(
    state => state.mapOptions.showPopulationNumbers
  );
  // Same condition under which PopulationTextLayer renders any numbers.
  useHidePlaceLabels(!!showPopulationNumbers);
  return (
    <>
      {!isDemographicMap && <ZoneNumbersLayer scale={zoneLabelScale} />}
      <PopulationTextLayer />
      <PopulationTextLayer child />
    </>
  );
};

const PopulationTextLayer: React.FC<{child?: boolean}> = ({child = false}) => {
  const shatterIds = useAssignmentsStore(state => state.shatterIds);
  const showPopulationNumbers = useMapControlsStore(
    state => state.mapOptions.showPopulationNumbers
  );

  // Blocks label wherever they're shown; whole units skip broken precincts,
  // whose blocks carry the labels instead.
  const populationFilter = useMemo<FilterSpecification>(() => {
    if (child || !shatterIds.parents.size) return ['literal', true] as FilterSpecification;
    return [
      '!',
      ['match', ['get', 'path'], Array.from(shatterIds.parents), true, false],
    ] as FilterSpecification;
  }, [child, !child && shatterIds]);

  if (!showPopulationNumbers) return null;

  return (
    <Layer
      id={`POPULATION_TEXT_${child ? 'CHILD' : 'PARENT'}`}
      type="symbol"
      source={child ? SELECTION_POINTS_SOURCE_ID_CHILD : SELECTION_POINTS_SOURCE_ID}
      beforeId={MAP_LAYER_ANCHOR_IDS.reference}
      filter={populationFilter}
      layout={{
        'text-field': ['get', 'total_pop_20'],
        // Lighter than the Barlow Bold district badges, so the numbers read as
        // secondary detail. Every basemap style already loads Barlow Medium glyphs.
        'text-font': ['Barlow Medium'],
        'text-size': [
          'interpolate',
          ['linear'],
          ['zoom'],
          0,
          0,
          10,
          10,
          13,
          13,
          16, // grows modestly at block-level zooms
          17,
        ],
        'text-anchor': 'center',
        'text-offset': [0, 0],
        // padding
        'text-padding': 0,
        // From z12 labels may overlap each other ('cooperative') but still yield to
        // 'never' symbols placed before them: the district badge collider (and basemap
        // place names, which useHidePlaceLabels hides while these numbers show).
        'text-overlap': ['step', ['zoom'], 'never', 12, 'cooperative'],
      }}
      paint={{
        'text-color': '#000',
        // Fade a little when zoomed out, where the numbers crowd together.
        'text-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.75, 13, 0.9],
        // A thin, soft, translucent halo: legible over district color without a
        // heavy white outline.
        'text-halo-color': 'rgba(255, 255, 255, 0.8)',
        'text-halo-width': ['interpolate', ['linear'], ['zoom'], 10, 1, 16, 1.5],
        'text-halo-blur': 0.5,
      }}
    />
  );
};

// Close-up: few enough units in view, or zoomed in far enough, that every
// population number matters, including the one under a district's badge.
const CLOSE_UP_MAX_UNITS = 50;
const CLOSE_UP_MIN_ZOOM = 14;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** A badge's point, moved off the unit it sits on so that unit's population
 * number shows: 18px at z5 to 34px at z15, clearing the badge's 10 to 16px
 * radius. The direction is fixed per district, so a badge stays put across pans;
 * golden-angle steps scatter it without consecutive districts pointing alike.
 * ponytail: shifted in map coordinates on each update, so mid-zoom the distance
 * scales with the zoom until moveend re-places it. */
const spreadPoint = (map: MapLibreMap, zone: number, lngLat: GeoJSON.Position) => {
  const distance = 18 + 16 * Math.min(1, Math.max(0, (map.getZoom() - 5) / 10));
  const angle = zone * GOLDEN_ANGLE;
  const {x, y} = map.project(lngLat as [number, number]);
  return map.unproject([x + distance * Math.cos(angle), y + distance * Math.sin(angle)]).toArray();
};

const labelProperties = (zone: number, aliases: ZoneAliases) => {
  const label = zoneLabel(zone, aliases);
  return {label, short: fitsBadge(label)};
};

const ZoneNumbersLayer: React.FC<{scale?: number}> = ({scale = 1}) => {
  const showZoneNumbers = useMapControlsStore(state => state.mapOptions.showZoneNumbers);
  const showPaintedDistricts = useMapControlsStore(state => state.mapOptions.showPaintedDistricts);
  const zoneAssignments = useAssignmentsStore(state => state.zoneAssignments);
  const colorScheme = useColorScheme();
  const mapDocumentId = useMapStore(state => state.mapDocument?.document_id);
  const getMapRef = useMapStore(state => state.getMapRef);
  // View, Evaluate, and plain Draw keep the locks for the trip back to Super Draw,
  // but don't apply them, so their labels show plain district numbers.
  const canEdit = useMapStore(state => state.mapDocument?.access === ACCESS_STATES.EDIT);
  const superDraw = useToolbarStore(state => state.superDraw);
  const editLocks = useMapControlsStore(state => state.mapOptions.lockPaintedAreas);
  const lockedAreas = canEdit && superDraw ? editLocks : [];
  const lockedFilter: ExpressionSpecification = ['in', ['get', 'zone'], ['literal', lockedAreas]];
  // While the evaluation panel highlights districts, the labels of the other districts
  // fade with their fills. A highlighted county keeps the labels of the districts that
  // hold part of it, wherever in the district a label stands.
  const hoveredZones = useMapStore(state => state.hoveredPublicZones);
  const countyHovered = useMapControlsStore(state => state.hoveredCountyGeoid !== null);
  const hoveredCountyZones = useMapControlsStore(state => state.hoveredCountyZones);
  const labelOpacity = (opacity: number): number | ExpressionSpecification => {
    if (!countyHovered && !hoveredZones.length) return opacity;
    const fullStrengthZones = countyHovered ? hoveredCountyZones : hoveredZones.map(Number);
    return [
      'case',
      ['in', ['get', 'zone'], ['literal', fullStrengthZones]],
      opacity,
      opacity * HIGHLIGHT_DIMMED_LABEL_OPACITY,
    ];
  };
  const [zoneNumberData, setZoneNumberData] =
    useState<GeoJSON.FeatureCollection>(EMPTY_FT_COLLECTION);
  const mapRenderingState = useMapStore(state => state.mapRenderingState);
  const appLoadingState = useMapStore(state => state.appLoadingState);
  const demogHash = useDemographyStore(state => state.dataHash);
  const zoneDescriptions = useMapStore(state => state.mapDocument?.document_comments);
  const zoneAliases = useMapStore(state => state.mapDocument?.map_metadata?.zone_aliases);
  const getZonesWithDescriptions = useMapStore(state => state.getZonesWithDescriptions);

  // Get zones that have descriptions
  const zonesWithDescriptions = useMemo(() => {
    return getZonesWithDescriptions();
  }, [getZonesWithDescriptions, zoneDescriptions]);
  const lastLabelData = useRef('');
  // In a close-up with population numbers on, badges move off their unit and
  // stop hiding the numbers.
  const [spread, setSpread] = useState(false);
  const showPopulationNumbers = useMapControlsStore(
    state => state.mapOptions.showPopulationNumbers
  );
  const addZoneMetaLayers = async () => {
    const showZoneNumbers = useMapControlsStore.getState().mapOptions.showZoneNumbers;
    const map = useMapStore.getState().getMapRef();
    // No label work mid-motion or mid-stroke (the camera is still while painting):
    // a re-place forces MapLibre to re-place every symbol. The 'moveend' after a
    // motion, or the assignment change / 'idle' after a stroke, picks it up.
    if (!map || map.isMoving() || useMapControlsStore.getState().isPainting) return;
    const currentView = map.getBounds();
    const bounds = [
      currentView.getWest(),
      currentView.getSouth(),
      currentView.getEast(),
      currentView.getNorth(),
    ] as [number, number, number, number];
    const activeZones = demographyService.populations
      .filter(p => p.total_pop_20 > 0)
      .map(p => p.zone);
    const mapState = useMapStore.getState();
    const zonesWithDescriptionSet = new Set(mapState.getZonesWithDescriptions());
    const aliases = mapState.mapDocument?.map_metadata?.zone_aliases ?? {};
    if (showZoneNumbers && GeometryWorker) {
      const geoms = await GeometryWorker.getCentroidsFromView({
        activeZones,
        bounds,
        strategy: 'median-point',
      });
      if (geoms) {
        const spread =
          !!useMapControlsStore.getState().mapOptions.showPopulationNumbers &&
          ((geoms.inView ?? Infinity) < CLOSE_UP_MAX_UNITS || map.getZoom() >= CLOSE_UP_MIN_ZOOM);
        setSpread(spread);
        // Add hasComments property to each feature (used by map layer filters)
        const enrichedFeatures = geoms.centroids.features.map(feature => ({
          ...feature,
          geometry: spread
            ? {
                ...feature.geometry,
                coordinates: spreadPoint(
                  map,
                  feature.properties?.zone,
                  feature.geometry.coordinates
                ),
              }
            : feature.geometry,
          properties: {
            ...feature.properties,
            hasComments: zonesWithDescriptionSet.has(feature.properties?.zone),
            ...labelProperties(feature.properties?.zone, aliases),
          },
        }));
        // Skip unchanged data: a fresh object re-renders the map, whose idle
        // event would schedule another identical update.
        const key = JSON.stringify(enrichedFeatures);
        if (key !== lastLabelData.current) {
          lastLabelData.current = key;
          setZoneNumberData({
            ...geoms.centroids,
            features: enrichedFeatures,
          });
        }
      }
    } else {
      lastLabelData.current = '';
      setZoneNumberData(EMPTY_FT_COLLECTION);
    }
  };

  const handleUpdate = useMemo(
    () => throttle(addZoneMetaLayers, 100, {leading: true, trailing: true}),
    [mapDocumentId]
  );

  useLayoutEffect(() => {
    handleUpdate();
  }, [
    showZoneNumbers,
    showPopulationNumbers,
    zoneAssignments,
    mapRenderingState,
    appLoadingState,
    demogHash,
    zonesWithDescriptions,
    zoneAliases,
  ]);

  useEffect(() => {
    const map = getMapRef();
    if (map && !map.hasImage('lock')) {
      map.loadImage('/lock.png').then(image => {
        // Re-check before adding: loadImage is async, so another run of this effect
        // (or another layer) may have added 'lock' before this resolves, which would
        // otherwise throw "An image named 'lock' already exists".
        if (image?.data && !map.hasImage('lock')) {
          map.addImage('lock', image.data);
        }
      });
    }
    // Not behind hasImage: when the document lands after the map (mapDocumentId
    // changes, so handleUpdate is rebuilt) the cleanup detaches these and 'lock'
    // already exists, which used to leave labels frozen until a refresh.
    if (map) {
      // 'moveend' covers pans, zooms and resizes without waiting on tiles; 'idle' is
      // a backstop (e.g. point data landing after load) and a no-op when unchanged.
      map.on('moveend', handleUpdate);
      map.on('idle', handleUpdate);
    }
    return () => {
      handleUpdate.cancel();
      if (map) {
        map.off('moveend', handleUpdate);
        map.off('idle', handleUpdate);
      }
    };
  }, [getMapRef, handleUpdate]);

  useEffect(() => {
    lastLabelData.current = '';
    setZoneNumberData(EMPTY_FT_COLLECTION);
  }, [mapDocumentId]);

  if (!showZoneNumbers || !showPaintedDistricts) {
    return null;
  }
  return (
    <Source id={ZONE_LABEL_SOURCE_ID} type="geojson" data={zoneNumberData}>
      {/* Invisible, badge-sized collision box. Rendered first so it exists when the
          badge layers below anchor to it (beforeId), keeping it topmost: MapLibre
          places it first with 'never', so population labels ('never' / 'cooperative')
          yield to it; the visible badge layers stay 'always' so crowded districts all
          keep a number. Off while spread, so numbers show under the badges. */}
      <Layer
        id={CANONICAL_LAYER_IDS.ZONE_LABELS.COLLIDER}
        type="symbol"
        source={ZONE_LABEL_SOURCE_ID}
        layout={{
          visibility: spread ? 'none' : 'visible',
          'text-field': ['get', 'label'],
          'text-font': ['Barlow Bold'],
          'text-size': zoomStops(scale, 5, 12, 10, 16, 15, 17),
          'text-padding': zoomStops(scale, 5, 5, 10, 8, 15, 10),
          'text-overlap': 'never',
        }}
        paint={{'text-opacity': 0}}
      />
      <Layer
        id={ZONE_LABEL_LAYER_IDS.BACKGROUND}
        beforeId={CANONICAL_LAYER_IDS.ZONE_LABELS.COLLIDER}
        type="circle"
        source={ZONE_LABEL_SOURCE_ID}
        layout={{
          visibility: 'visible',
        }}
        // A short label sits in the badge; a long one prints without it, except
        // that a locked district keeps the badge for its lock.
        filter={['any', ['get', 'short'], lockedFilter]}
        paint={{
          'circle-color': '#fff',
          'circle-radius': zoomStops(scale, 5, 10, 10, 15, 15, 16),
          'circle-opacity': labelOpacity(0.9),
          'circle-stroke-opacity': labelOpacity(1),
          'circle-stroke-color': ZONE_LABEL_STYLE(colorScheme) || '#000',
          'circle-stroke-width': zoomStops(scale, 5, 1.5, 15, 2.5),
        }}
      ></Layer>
      <Layer
        id={ZONE_LABEL_LAYER_IDS.TEXT}
        beforeId={CANONICAL_LAYER_IDS.ZONE_LABELS.COLLIDER}
        type="symbol"
        source={ZONE_LABEL_SOURCE_ID}
        layout={{
          visibility: 'visible',
          'text-field': ['get', 'label'],
          'text-font': ['Barlow Bold'],
          'text-size': zoomStops(scale, 5, 12, 10, 16, 15, 17),
          'text-anchor': 'center',
          'text-offset': [0, 0],
          'text-allow-overlap': true,
          'text-ignore-placement': spread,
        }}
        paint={{
          'text-color': '#000',
          'text-opacity': labelOpacity(1),
        }}
        // Short labels of unlocked districts, in the badge.
        filter={['all', ['get', 'short'], ['!', lockedFilter]]}
      ></Layer>
      <Layer
        id={ZONE_LABEL_LAYER_IDS.LOCK}
        beforeId={CANONICAL_LAYER_IDS.ZONE_LABELS.COLLIDER}
        type="symbol"
        source={ZONE_LABEL_SOURCE_ID}
        layout={{
          visibility: 'visible',
          'icon-image': 'lock',
          'icon-size': zoomStops(scale, 5, 0.8, 10, 1.0, 15, 1.05),
          'icon-allow-overlap': true,
          'icon-ignore-placement': spread,
        }}
        paint={{'icon-opacity': labelOpacity(1)}}
        filter={lockedFilter}
      ></Layer>
      <Layer
        id={ZONE_LABEL_LAYER_IDS.LONG_TEXT}
        beforeId={CANONICAL_LAYER_IDS.ZONE_LABELS.COLLIDER}
        type="symbol"
        source={ZONE_LABEL_SOURCE_ID}
        layout={{
          visibility: 'visible',
          'text-field': ['get', 'label'],
          'text-font': ['Barlow Bold'],
          'text-size': zoomStops(scale, 5, 11, 10, 14, 15, 15),
          // Centered on the district; under the lock badge when locked, whose
          // radius grows from 10 to 16px.
          'text-anchor': ['case', lockedFilter, 'top', 'center'],
          'text-offset': [
            'interpolate',
            ['linear'],
            ['zoom'],
            5,
            ['case', lockedFilter, ['literal', [0, 1.1]], ['literal', [0, 0]]],
            15,
            ['case', lockedFilter, ['literal', [0, 1.5]], ['literal', [0, 0]]],
          ],
          // Like the badges: always shown, never dropped for a basemap label.
          'text-allow-overlap': true,
          'text-ignore-placement': spread,
        }}
        paint={{
          'text-color': '#000',
          'text-opacity': labelOpacity(1),
          'text-halo-color': '#fff',
          'text-halo-width': 1.5,
        }}
        filter={['!', ['get', 'short']]}
      />
      {/* Simple circle indicator for zones with comments */}
      <Layer
        id={ZONE_LABEL_LAYER_IDS.COMMENT_INDICATOR}
        beforeId={CANONICAL_LAYER_IDS.ZONE_LABELS.COLLIDER}
        type="circle"
        source={ZONE_LABEL_SOURCE_ID}
        paint={{
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            5,
            (10 / 3) * scale, // matches general zone icon size at low zoom
            10,
            (10 / 3) * scale, // matches at medium zoom
            15,
            (15 / 3) * scale, // matches at high zoom
          ],
          'circle-color': ZONE_LABEL_STYLE(colorScheme) || '#000',
          'circle-stroke-width': 2,
          // offset
          'circle-stroke-color': '#fff', // white stroke for visibility
          'circle-opacity': labelOpacity(1),
          'circle-stroke-opacity': labelOpacity(1),
          'circle-translate': [
            'interpolate',
            ['linear'],
            ['zoom'],
            5,
            ['literal', [7 * scale, -7 * scale]],
            10,
            ['literal', [9 * scale, -9 * scale]],
            15,
            ['literal', [10 * scale, -10 * scale]],
          ],
        }}
        layout={{
          visibility: 'visible',
        }}
        filter={['==', ['get', 'hasComments'], true]}
      />
    </Source>
  );
};
