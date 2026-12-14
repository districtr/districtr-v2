import {useEffect} from 'react';
import {create} from 'zustand';
import {useMapStore} from '@store/mapStore';
import {useMapControlsStore} from '@store/mapControlsStore';
import {useToolbarStore} from '@store/toolbarStore';
import {useChartStore} from '@store/chartStore';
import {resolveFlag, useFeatureFlag, useFeatureFlagStore} from '@store/featureFlagStore';
import {getSiteSettings} from '@utils/api/siteSettings';
import {MAP_TYPES} from '@constants/document/types';
import {MAP_MODES} from '@constants/map/mode';
import type {MapType} from '@constants/document/types';
import type {MapMode} from '@constants/map/mode';

/** Which contiguity displays are on screen: the population meters (their tuning
 * view) and the Stats tab's contiguity check. Sidebar tabs and collapsed panels
 * unmount their content, so each display holds its key while it's mounted. */
type OnScreen = {meters: boolean; check: boolean};
export const useContiguityOnScreenStore = create<OnScreen>(() => ({meters: false, check: false}));

export const useContiguityOnScreen = (key: keyof OnScreen, shown = true) =>
  useEffect(() => {
    if (!shown) return;
    useContiguityOnScreenStore.setState({[key]: true});
    return () => useContiguityOnScreenStore.setState({[key]: false});
  }, [key, shown]);

/**
 * Whether contiguity is live on a district map: under the tuningView flag,
 * either Super Draw's tuning view is open (Super Draw, the meters' toggle, the
 * meters on screen) or the Stats tab's contiguity check is. While it is, saves
 * bring back contiguity and autosave runs sooner. useLiveContiguity re-renders
 * on a change; isLiveContiguityOn reads it once, for code outside React.
 */
const liveContiguity = (
  flag: boolean,
  superDraw: boolean,
  popTuningView: boolean,
  onScreen: OnScreen,
  mapType: MapType | undefined,
  mapMode: MapMode
) =>
  flag &&
  mapType !== MAP_TYPES.COMMUNITY &&
  mapMode !== MAP_MODES.COI &&
  ((superDraw && popTuningView && onScreen.meters) || onScreen.check);

export const useLiveContiguity = () => {
  const flag = useFeatureFlag('tuningView');
  const superDraw = useToolbarStore(state => state.superDraw);
  const popTuningView = useChartStore(state => state.chartOptions.popTuningView);
  const onScreen = useContiguityOnScreenStore();
  const mapType = useMapStore(state => state.mapDocument?.map_type);
  const mapMode = useMapControlsStore(state => state.mapMode);
  return liveContiguity(flag, superDraw, popTuningView, onScreen, mapType, mapMode);
};

export const isLiveContiguityOn = () =>
  liveContiguity(
    resolveFlag(
      'tuningView',
      useFeatureFlagStore.getState().overrides.tuningView,
      getSiteSettings()?.feature_flags
    ),
    useToolbarStore.getState().superDraw,
    useChartStore.getState().chartOptions.popTuningView,
    useContiguityOnScreenStore.getState(),
    useMapStore.getState().mapDocument?.map_type,
    useMapControlsStore.getState().mapMode
  );
