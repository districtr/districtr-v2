import {afterEach, beforeEach, describe, expect, mock, spyOn, test} from 'bun:test';
import type {MapGeoJSONFeature} from 'maplibre-gl';
import {getFeaturesIntersectingCounties} from './getFeaturesIntersectingCounties';
import {demographyService} from '../demography/demographyService';
import {useMapStore} from '@store/mapStore';
import {useMapControlsStore} from '@store/mapControlsStore';
import {useOverlayStore} from '@store/overlayStore';
import {useAssignmentsStore} from '@store/assignmentsStore';
import {useToolbarStore} from '@store/toolbarStore';
import {ACTIVE_TOOLS} from '@constants/map/tools';
import {MAP_MODES} from '@constants/map/mode';

// The brush is always over county 17031.
const map = {
  queryRenderedFeatures: () => [{properties: {STATEFP: '17', COUNTYFP: '031'}}],
} as any;
const brush = () => getFeaturesIntersectingCounties(map, {point: {x: 0, y: 0}} as any, 1);
const rows = (...ids: string[]) => ids.map(id => ({id}) as MapGeoJSONFeature);

// The brush's units pass through filterFeatures, which reads these stores;
// other suites leave locks, a broken unit or block view behind in them.
beforeEach(() => {
  useMapStore.setState({mapDocument: null, captiveIds: new Set()});
  useMapControlsStore.setState(state => ({
    mapMode: MAP_MODES.DISTRICTS,
    activeTool: ACTIVE_TOOLS.PAN,
    mapOptions: {...state.mapOptions, disallowPaintOver: false, lockPaintedAreas: []},
  }));
  useOverlayStore.setState({paintConstraint: null});
  useToolbarStore.setState({superDraw: false});
  useAssignmentsStore.setState({zoneAssignments: new Map()});
});

afterEach(() => {
  mock.restore();
  demographyService.hash = '';
});

describe('getFeaturesIntersectingCounties', () => {
  test("rereads the county's units once demography reloads after a heal", () => {
    // Broken: P's blocks are the county's units.
    demographyService.hash = 'broken';
    const getFiltered = spyOn(demographyService, 'getFiltered').mockImplementation(() =>
      rows('b1', 'b2')
    );
    expect(brush()?.map(f => f.id)).toEqual(['b1', 'b2']);

    // Healed: the reloaded table has P instead, and the next stroke must paint it.
    demographyService.hash = 'healed';
    getFiltered.mockImplementation(() => rows('P'));
    expect(brush()?.map(f => f.id)).toEqual(['P']);
  });

  test('under a paint mask, paints only the units inside it', () => {
    const square = (x: number) => ({
      type: 'Polygon',
      coordinates: [
        [
          [x, 0],
          [x + 1, 0],
          [x + 1, 1],
          [x, 1],
          [x, 0],
        ],
      ],
    });
    // The table rows carry no geometry; the loaded tiles have 'in' and 'out',
    // and 'offscreen' isn't in any loaded tile.
    spyOn(demographyService, 'getFiltered').mockImplementation(() =>
      ['in', 'out', 'offscreen'].map(id => ({id, sourceLayer: 'vtds'}) as MapGeoJSONFeature)
    );
    const maskedMap = {
      ...map,
      getCenter: () => ({toArray: () => [0, 0]}),
      getZoom: () => 10,
      areTilesLoaded: () => true,
      querySourceFeatures: () => [
        {id: 'in', geometry: square(0)},
        {id: 'out', geometry: square(5)},
      ],
    };
    useOverlayStore.setState({
      paintConstraint: {overlayId: 'o', featureId: 'f', features: [{geometry: square(0)} as any]},
      _idCache: new Map(),
    });
    const ids = getFeaturesIntersectingCounties(maskedMap, {point: {x: 0, y: 0}} as any, 1)?.map(
      f => f.id
    );
    expect(ids).toEqual(['in']);
    // 'offscreen' stays untested, so it's checked again once its tile loads.
    expect(useOverlayStore.getState()._idCache.has('offscreen')).toBe(false);
  });

  // #872: each click filters against the locks and assignments as they are now.
  describe('a second click in the same county', () => {
    const ids = () => brush()?.map(f => f.id);
    const setZone = (zone: number, lock: number[] = []) =>
      useMapControlsStore.setState(state => ({
        selectedZone: zone,
        mapOptions: {...state.mapOptions, lockPaintedAreas: lock},
      }));

    beforeEach(() => {
      spyOn(demographyService, 'getFiltered').mockImplementation(() => rows('a', 'b'));
      useToolbarStore.setState({superDraw: true});
      useMapControlsStore.setState({activeTool: ACTIVE_TOOLS.BRUSH});
    });

    test('skips a district locked since the first', () => {
      useAssignmentsStore.setState({zoneAssignments: new Map([['b', 2]])});
      setZone(1);
      expect(ids()).toEqual(['a', 'b']);
      setZone(1, [2]);
      expect(ids()).toEqual(['a']);
    });

    test('skips units the first painted, with Disallow paint over on', () => {
      useMapControlsStore.setState(state => ({
        mapOptions: {...state.mapOptions, disallowPaintOver: true},
      }));
      expect(ids()).toEqual(['a', 'b']);
      useAssignmentsStore.setState({
        zoneAssignments: new Map([
          ['a', 1],
          ['b', 1],
        ]),
      });
      setZone(2);
      expect(ids()).toEqual([]);
    });

    test('paints once the selected district is no longer locked', () => {
      setZone(1, [1]);
      expect(ids()).toEqual([]);
      setZone(2, [1]);
      expect(ids()).toEqual(['a', 'b']);
    });
  });
});
