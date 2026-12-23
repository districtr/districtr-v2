'use client';
import {create} from 'zustand';
import {subscribeWithSelector} from 'zustand/middleware';
import {Overlay} from '@utils/api/apiHandlers/types';
import {useMapStore} from './mapStore';
import {dissolve} from '@turf/turf';
import {Feature, GeoJSONSource, MapGeoJSONFeature, Map as MaplibreMap} from 'maplibre-gl';
import {COUNTY_SOURCE_ID} from '@constants/map/layerIds';
import {CONNECTICUT_STATE_FIPS} from '@constants/meta/usStates';
import GeometryWorker from '@utils/GeometryWorker';

const COUNTY_SOURCE_LAYER = 'tl_2023_us_county';

/**
 * True when the document is a county plan (it has an extent filter) whose
 * counties leave out `fips`. Connecticut's county layer holds planning
 * regions, whose codes never match a plan's county codes (see PaintByCounty),
 * so a Connecticut pick always passes.
 */
const isCountyOutsidePlan = (fips: string): boolean => {
  const ids = useMapStore.getState().mapDocument?.extent_filter?.ids;
  if (!ids?.length || fips.startsWith(CONNECTICUT_STATE_FIPS)) return false;
  return !ids.includes(fips);
};

export interface OverlayPaintConstraint {
  overlayId: string;
  featureId: string;
  features: MapGeoJSONFeature[];
  featureName?: string;
  /**
   * Units whose points fall inside the mask, for the county brush; filled in
   * shortly after an overlay mask is picked. County masks match by FIPS instead.
   * ponytail: blocks of a unit broken after the pick aren't in it; re-pick the
   * mask, or recompute on break if that turns out to matter.
   */
  unitIds?: Set<string>;
}

type MaskGeometry = GeoJSON.Polygon | GeoJSON.MultiPolygon;

/**
 * The picked pieces cover only the tiles loaded at pick time; a GeoJSON
 * source has the whole shape.
 * ponytail: PMTiles overlays (none today) keep the loaded pieces, so units
 * beyond them count as outside; fetch the feature if those become masks.
 */
const wholeMaskGeometries = async (
  map: MaplibreMap,
  overlay: Overlay | undefined,
  featureId: string,
  pieces: MapGeoJSONFeature[]
): Promise<MaskGeometry[]> => {
  const source = overlay && map.getSource(`overlay-source-${overlay.overlay_id}`);
  if (overlay && source?.type === 'geojson') {
    const data = await (source as GeoJSONSource).getData();
    const idProperty = overlay.id_property || 'id';
    const whole =
      data.type === 'FeatureCollection'
        ? data.features.filter(f => String(f.properties?.[idProperty]) === String(featureId))
        : [];
    if (whole.length) return whole.map(f => f.geometry as MaskGeometry);
  }
  return pieces.map(f => f.geometry as MaskGeometry);
};

export interface OverlayStore {
  _idCache: Map<string, boolean>;
  enabledOverlayIds: Set<string>;
  paintConstraint: OverlayPaintConstraint | null;
  selectingLayerId: string | null;
  /** Overlays are enabled by name: same-named layers toggle together. */
  toggleOverlay: (name: string) => void;
  setPaintConstraint: (overlayId: string, featureId: string) => void;
  selectOverlayFeature: (overlayId: string) => void;
  clearPaintConstraint: () => void;
  reset: () => void;
}

export const useOverlayStore = create(
  subscribeWithSelector<OverlayStore>((set, get) => ({
    _idCache: new Map<string, boolean>(),
    enabledOverlayIds: new Set<string>(),
    paintConstraint: null,
    selectingLayerId: null,

    toggleOverlay: (name: string) => {
      const {enabledOverlayIds, paintConstraint, clearPaintConstraint} = get();
      const newEnabledIds = new Set(enabledOverlayIds);
      if (newEnabledIds.delete(name)) {
        // Release a mask picked on this overlay. Overlays toggle by name, but
        // the mask keeps the overlay_id of the layer it was picked on.
        const maskOverlay = useMapStore
          .getState()
          .mapDocument?.overlays?.find(o => o.overlay_id === paintConstraint?.overlayId);
        if (maskOverlay?.name === name) clearPaintConstraint();
      } else {
        newEnabledIds.add(name);
      }
      set({enabledOverlayIds: newEnabledIds});
    },

    setPaintConstraint: (overlayId: string, featureId: string) => {
      const clearPaintConstraint = get().clearPaintConstraint;
      if (!overlayId || !featureId) {
        clearPaintConstraint();
        return;
      }
      // A county mask replaces the plan's own dimming, so a county outside the
      // plan would dim the plan itself: the pick is ignored and selection stays open.
      if (overlayId === COUNTY_SOURCE_ID && isCountyOutsidePlan(featureId)) return;
      const mapRef = useMapStore.getState().getMapRef();
      if (!mapRef) {
        clearPaintConstraint();
        return;
      }
      // query source layer for feature id; the built-in county layer is a
      // pseudo-overlay with its own source and source-layer. Vector (pmtiles)
      // sources return nothing unless sourceLayer is passed.
      const overlay = useMapStore
        .getState()
        .mapDocument?.overlays?.find(o => o.overlay_id === overlayId);
      const sourceLayer = overlay?.source_layer;
      const sourceFeatures =
        overlayId === COUNTY_SOURCE_ID
          ? mapRef?.querySourceFeatures(COUNTY_SOURCE_ID, {
              sourceLayer: COUNTY_SOURCE_LAYER,
              filter: ['==', ['get', 'GEOID'], featureId],
            })
          : mapRef?.querySourceFeatures(
              `overlay-source-${overlayId}`,
              sourceLayer ? {sourceLayer} : undefined
            );
      const matchingFeatures = sourceFeatures?.filter((feature: any) => feature.id === featureId);
      if (matchingFeatures && matchingFeatures.length > 0) {
        const paintConstraint: OverlayPaintConstraint = {
          overlayId: overlayId,
          featureId: featureId,
          // Reference needs to be made into a new object since
          // this comes from a worker
          features: matchingFeatures.map(f => ({
            ...f,
            geometry: f.geometry,
          })) as MapGeoJSONFeature[],
        };
        set({paintConstraint, _idCache: new Map<string, boolean>(), selectingLayerId: null});
        // Work out the county brush's units once, so hovering a big county
        // doesn't test each unit's shape against the mask.
        if (overlayId !== COUNTY_SOURCE_ID && GeometryWorker) {
          const worker = GeometryWorker;
          wholeMaskGeometries(mapRef, overlay, featureId, paintConstraint.features)
            .then(geometries => worker.getIdsInPolygons(geometries))
            .then(ids => {
              if (get().paintConstraint !== paintConstraint) return;
              set({paintConstraint: {...paintConstraint, unitIds: new Set(ids)}});
            })
            .catch(console.error);
        }
        return;
      } else {
        clearPaintConstraint();
      }
    },

    clearPaintConstraint: () => {
      set({
        paintConstraint: null,
        _idCache: new Map<string, boolean>(),
        selectingLayerId: null,
      });
    },

    selectOverlayFeature: overlayId => {
      set({selectingLayerId: overlayId});
    },

    reset: () => {
      set({
        _idCache: new Map<string, boolean>(),
        enabledOverlayIds: new Set<string>(),
        paintConstraint: null,
        selectingLayerId: null,
      });
    },
  }))
);
