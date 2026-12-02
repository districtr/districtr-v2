import {LngLatLike} from 'maplibre-gl';
import type {MapOptions} from 'maplibre-gl';
import {BASEMAP_IDS, type BasemapId} from '@constants/map/layerStyle';
import {GEODATA_URL, TILES_WORKER_URL} from '@utils/api/constants';

export const MAP_CENTER: LngLatLike = [-98.5556199, 39.8097343]; // kansas
// With the tile Worker on, styles come from R2 and point at the Worker's basemap; without
// it, the CDN copies point at the CDN's (tiles-worker/README.md).
const MAPSTYLE_ROOT_URL =
  process.env.NODE_ENV === 'development' ? '' : `${TILES_WORKER_URL || GEODATA_URL}/basemaps`;
const MAPSTYLE_SUFFIX = process.env.NODE_ENV === 'development' ? '' : '';
export const MINIMAL_BASEMAP_STYLE_URL = `${MAPSTYLE_ROOT_URL}/minimal-basemap-style.json${MAPSTYLE_SUFFIX}`;
export const STREETS_BASEMAP_STYLE_URL = `${MAPSTYLE_ROOT_URL}/streets-basemap-style.json${MAPSTYLE_SUFFIX}`;
export const SATELLITE_BASEMAP_STYLE_URL = `${MAPSTYLE_ROOT_URL}/satellite-basemap-style.json${MAPSTYLE_SUFFIX}`;

/**
 * Returns the URL to the basemap style JSON for the given basemap.
 */
export const getMapStyleForBasemap = (basemap: BasemapId): string => {
  switch (basemap) {
    case BASEMAP_IDS.MINIMAL:
      return MINIMAL_BASEMAP_STYLE_URL;
    case BASEMAP_IDS.STREETS:
      return STREETS_BASEMAP_STYLE_URL;
    case BASEMAP_IDS.SATELLITE:
      return SATELLITE_BASEMAP_STYLE_URL;
    default:
      return MINIMAL_BASEMAP_STYLE_URL;
  }
};

export const MAP_OPTIONS: MapOptions = {
  zoom: 3.75,
  center: MAP_CENTER,
  maxZoom: 22,
  minZoom: 3,
  bearing: 0,
  pitch: 0,
  container: '',
};
