import {afterEach, describe, expect, test} from 'bun:test';
import {useOverlayStore} from './overlayStore';
import {useMapStore} from './mapStore';
import {COUNTY_SOURCE_ID} from '@constants/map/layerIds';

const feature = {id: '1714000', geometry: {type: 'Polygon', coordinates: []}};
const initialMapState = useMapStore.getState();

// bun shares module state across test files; don't leak the fake map or mask.
afterEach(() => {
  useMapStore.setState(initialMapState);
  useOverlayStore.getState().reset();
});

const setOverlayMap = (
  sourceLayer: string | null,
  querySourceFeatures: (source: string, opts?: {sourceLayer?: string}) => unknown[]
) =>
  useMapStore.setState({
    getMapRef: () => ({querySourceFeatures}),
    mapDocument: {overlays: [{overlay_id: 'overlay', source_layer: sourceLayer}]},
  } as any);

test('turning an overlay off releases a paint mask picked on it', () => {
  // Same-named layers toggle together; the mask keeps the picked layer's id.
  useMapStore.setState({
    mapDocument: {
      overlays: [
        {overlay_id: 'senate-lines', name: 'State Senate'},
        {overlay_id: 'senate-labels', name: 'State Senate'},
        {overlay_id: 'house-lines', name: 'State House'},
      ],
    } as any,
  });
  const mask = {overlayId: 'senate-labels', featureId: '1', features: []};
  useOverlayStore.setState({
    enabledOverlayIds: new Set(['State Senate', 'State House']),
    paintConstraint: mask,
  });

  useOverlayStore.getState().toggleOverlay('State House');
  expect(useOverlayStore.getState().paintConstraint).toBe(mask);

  useOverlayStore.getState().toggleOverlay('State Senate');
  expect(useOverlayStore.getState().paintConstraint).toBeNull();
  expect([...useOverlayStore.getState().enabledOverlayIds]).toEqual([]);
});

describe('setPaintConstraint', () => {
  test('passes source_layer when querying a pmtiles overlay', () => {
    // Mimics MapLibre: vector sources return nothing without sourceLayer.
    setOverlayMap('places', (_source, opts) => (opts?.sourceLayer === 'places' ? [feature] : []));

    useOverlayStore.getState().setPaintConstraint('overlay', '1714000');

    expect(useOverlayStore.getState().paintConstraint?.features).toHaveLength(1);
  });

  test('queries a geojson overlay without sourceLayer', () => {
    let receivedOpts: unknown = 'not called';
    setOverlayMap(null, (_source, opts) => {
      receivedOpts = opts;
      return [feature];
    });

    useOverlayStore.getState().setPaintConstraint('overlay', '1714000');

    expect(receivedOpts).toBeUndefined();
    expect(useOverlayStore.getState().paintConstraint?.features).toHaveLength(1);
  });

  test('clears the mask when no feature matches', () => {
    setOverlayMap(null, () => [{...feature, id: 'other'}]);

    useOverlayStore.getState().setPaintConstraint('overlay', '1714000');

    expect(useOverlayStore.getState().paintConstraint).toBeNull();
  });

  describe('county mask on a county plan', () => {
    const setCountyPlanMap = (ids: string[]) =>
      useMapStore.setState({
        getMapRef: () => ({
          querySourceFeatures: () => ids.concat('47001', '09110').map(id => ({...feature, id})),
        }),
        mapDocument: {overlays: [], extent_filter: {layer: 'county', ids}},
      } as any);

    test('ignores a county outside the plan and keeps selection open', () => {
      setCountyPlanMap(['47037']);
      useOverlayStore.getState().selectOverlayFeature(COUNTY_SOURCE_ID);

      useOverlayStore.getState().setPaintConstraint(COUNTY_SOURCE_ID, '47001');

      expect(useOverlayStore.getState().paintConstraint).toBeNull();
      expect(useOverlayStore.getState().selectingLayerId).toBe(COUNTY_SOURCE_ID);
    });

    test('accepts a county inside the plan', () => {
      setCountyPlanMap(['47037']);

      useOverlayStore.getState().setPaintConstraint(COUNTY_SOURCE_ID, '47037');

      expect(useOverlayStore.getState().paintConstraint?.featureId).toBe('47037');
    });

    test('accepts a Connecticut planning region', () => {
      setCountyPlanMap(['09001']);

      useOverlayStore.getState().setPaintConstraint(COUNTY_SOURCE_ID, '09110');

      expect(useOverlayStore.getState().paintConstraint?.featureId).toBe('09110');
    });
  });
});
