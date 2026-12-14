import {LngLatBoundsLike, MapGeoJSONFeature} from 'maplibre-gl';

export type CentroidReturn = {
  dissolved: GeoJSON.FeatureCollection;
  centroids: GeoJSON.FeatureCollection<GeoJSON.Point>;
  /** Units (assigned or not) whose points fall in the view. */
  inView?: number;
};
export type MinGeoJSONFeature = Pick<
  MapGeoJSONFeature,
  'type' | 'geometry' | 'properties' | 'sourceLayer'
> & {
  zoom?: number;
};
/**
 * Represents a class that handles geometry operations.
 */
export type GeometryWorkerClass = {
  /**
   * A collection of geometries indexed by their IDs.
   * Stored as JSON records to make updating zones faster.
   */
  geometries: {[id: string]: MinGeoJSONFeature};
  activeGeometries: {[id: string]: MinGeoJSONFeature};
  shatterIds: {
    parents: string[];
    children: string[];
  };
  /**
   * The maximum zoom level of the parent layer.
   */
  maxParentZoom: number;
  setMaxParentZoom: (zoom: number) => void;
  zoneAssignments: Record<string, number>;
  previousCentroids: Record<number, GeoJSON.Feature<GeoJSON.Point>>;
  /**
   * Flat typed-array copy of pointData + childPointData, rebuilt when either is
   * replaced; `zones` is refreshed when zoneAssignments is replaced.
   */
  pointIndex?: {
    parent: GeoJSON.FeatureCollection<GeoJSON.Point>;
    child: GeoJSON.FeatureCollection<GeoJSON.Point>;
    ids: string[];
    x: Float64Array;
    y: Float64Array;
    pop: Float64Array;
    /** Zone per point, -1 when unassigned. */
    zones: Int32Array;
    zoneSource?: Record<string, number>;
  };
  getPointIndex: () => NonNullable<GeometryWorkerClass['pointIndex']>;
  /**
   * Bbox [minLon, minLat, maxLon, maxLat] of a zone's unit centroids (blocks of
   * broken units included), from the current client-side assignments; null when
   * the zone has no units. `geoIds` is set only for a single-unit zone.
   */
  getZoneBounds: (
    zone: number
  ) => {bbox: [number, number, number, number]; geoIds?: string[]} | null;
  /**
   * Point data for center of mass calculations.
   */
  pointData: GeoJSON.FeatureCollection<GeoJSON.Point>;
  /**
   * Sets the point data for center of mass calculations.
   * @param pointData - The point data to store.
   */
  setPointData: (pointData: GeoJSON.FeatureCollection<GeoJSON.Point>) => void;
  /**
   * Gets the point data for center of mass calculations.
   * @returns The stored point data.
   */
  getPointData: () => GeoJSON.FeatureCollection<GeoJSON.Point>;
  /**
   * Centroids for shattered child geo_ids. Maintained separately from pointData
   * (which holds parent-layer centroids) so unassigned-area lookups can resolve
   * children that don't exist in the parent point set.
   */
  childPointData: GeoJSON.FeatureCollection<GeoJSON.Point>;
  setChildPointData: (pointData: GeoJSON.FeatureCollection<GeoJSON.Point>) => void;
  /**
   * Updates the zone assignments of the geometries.
   * @param entries - An array of [id, zone] pairs to update.
   */
  updateZones: (entries: Array<[string, unknown]>) => void;
  handleShatterHeal: (data: {parents: string[]; children: string[]}) => void;
  /**
   * Removes geometries from the collection.
   * @param ids - The IDs of the geometries to remove.
   */
  removeGeometries: (ids: string[]) => void;
  /**
   * Clears the collection of geometries.
   */
  clear: () => void;
  resetZones: () => void;
  /**
   * Convenience method for DRY of getCentroidsFromView
   * @param bounds number[] the view bounds
   * @returns CentroidReturn
   * @see getCentroidsFromView
   */
  getCentroidBoilerplate: (bounds: [number, number, number, number]) => {
    centroids: GeoJSON.FeatureCollection<GeoJSON.Point>;
    dissolved: GeoJSON.FeatureCollection;
    visitedZones: Set<number>;
    bboxGeom: GeoJSON.Polygon;
  };
  /**
   * Finds the median point for each zone.
   * @param bounds - The view bounds [minLon, minLat, maxLon, maxLat]
   * @param activeZones - List of current drawn zones
   * @returns CentroidReturn
   * @see getCentroidsFromView
   */
  getMedianPoint: (
    bounds: [number, number, number, number],
    activeZones: number[]
  ) => Promise<CentroidReturn>;
  /**
   * Parses point data within a specified view and returns their centroids.
   * Uses point data stored in the worker (set via setPointData).
   * @param bounds - The view bounds [minLon, minLat, maxLon, maxLat]
   * @param activeZones - List of current drawn zones
   * @param strategy - Strategy to use for centroid calculation
   * @returns The centroids and dissolved outlines of the parsed features within the view.
   */
  getCentroidsFromView: (props: {
    bounds: [number, number, number, number];
    activeZones: number[];
    strategy: 'median-point';
  }) => Promise<CentroidReturn>;
  /**
   * Retrieves the centroids of the geometries with the given IDs.
   * @param ids - The IDs of the geometries to retrieve.
   * @returns The centroids of the geometries.
   */
  getCentroidsByIds: (ids: string[]) => GeoJSON.FeatureCollection<GeoJSON.Point>;
  /**
   * The cached centroids of the geometries.
   */
  cachedCentroids: Record<string, GeoJSON.Feature<GeoJSON.Point>>;
  /**
   * Retrieves a collection of geometries without a zone assignment.
   * @returns The collection of unassigned geometries.
   */
  getUnassignedGeometries: (
    documentId?: string,
    exclude_ids?: string[]
  ) => Promise<{
    dissolved: GeoJSON.FeatureCollection;
    overall: LngLatBoundsLike | null;
  }>;
  /**
   * Retrieves the collection of geometries.
   * @returns The collection of geometries.
   */
  getGeos: () => GeoJSON.FeatureCollection;
  getPropsById: (ids: string[]) => Array<MinGeoJSONFeature>;
  /**
   * Takes public district polygon features, computes their center of mass,
   * and loads the resulting points as pointData with zone assignments.
   * @param features - GeoJSON polygon/multipolygon features with zone and path properties.
   */
  setPublicFeatures: (features: GeoJSON.Feature[]) => void;
  /**
   * Fetches a polygon GeoJSON overlay and returns one label point per distinct
   * `labelProperty` value (at the largest part's visual center), with a
   * `label_rank` property: 0 for the largest area.
   */
  getOverlayLabelPoints: (
    url: string,
    labelProperty: string
  ) => Promise<GeoJSON.FeatureCollection<GeoJSON.Point>>;
};
