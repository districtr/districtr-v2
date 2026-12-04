import {MutableRefObject, useEffect, useRef, useState} from 'react';
import {useMapStore} from '../store/mapStore';
import {useAssignmentsStore} from '../store/assignmentsStore';
import {useCoiAssignmentsStore} from '../store/coiAssignmentsStore';
import {useMapControlsStore} from '../store/mapControlsStore';
import {MAP_MODES} from '@constants/map/mode';
import {getPointSelectionData} from '../utils/api/apiHandlers/getPointSelectionData';
import {EMPTY_FT_COLLECTION} from '../constants/map/layerStyle';
import {BLOCK_SOURCE_ID} from '../constants/map/layerIds';
import {useQuery} from '@tanstack/react-query';
import GeometryWorker from '../utils/GeometryWorker';

export const updateData = async (
  layer: string,
  isChild: boolean,
  exposedChildIds: Set<string>,
  data: MutableRefObject<GeoJSON.FeatureCollection<GeoJSON.Point>>,
  isStale: () => boolean = () => false
) => {
  if (!layer) {
    data.current = EMPTY_FT_COLLECTION;
    return new Date().toISOString();
  }
  const childWithNoneBroken = isChild && !exposedChildIds.size;
  // @ts-expect-error
  const parentWithSameLayer = !isChild && data.current?.metadata?.layer === layer;
  if (childWithNoneBroken) {
    data.current = EMPTY_FT_COLLECTION;
    if (GeometryWorker) GeometryWorker.setChildPointData(EMPTY_FT_COLLECTION);
    return new Date().toISOString();
  } else if (parentWithSameLayer) {
    // Do nothing
    return new Date().toISOString();
  }

  const result = await getPointSelectionData({
    layer,
    columns: ['path', 'x', 'y', 'total_pop_20'],
    filterIds: isChild ? exposedChildIds : undefined,
    source: BLOCK_SOURCE_ID,
  });
  // The broken set changed while this was in flight (e.g. the unit healed): a later
  // call already set the data, so a late result would draw stale block points.
  if (isStale()) return null;
  data.current = result;

  if (GeometryWorker) {
    if (isChild) {
      GeometryWorker.setChildPointData(data.current);
    } else {
      GeometryWorker.setPointData(data.current);
    }
  }

  return new Date().toISOString();
};

export const usePointData = (isChild?: boolean) => {
  const data = useRef<GeoJSON.FeatureCollection<GeoJSON.Point>>(EMPTY_FT_COLLECTION);
  const [dataHash, setDataHash] = useState<string>('');
  const mapDocument = useMapStore(state => state.mapDocument);
  const mapMode = useMapControlsStore(state => state.mapMode);
  const districtChildIds = useAssignmentsStore(state => state.shatterIds.children);
  const coiChildIds = useCoiAssignmentsStore(state => state.shatterIds.children);
  // COI maps track shattering in their own store; mirror useLayerFilter
  const exposedChildIds = mapMode === MAP_MODES.COI ? coiChildIds : districtChildIds;
  const layer = isChild ? mapDocument?.child_layer : mapDocument?.parent_layer;
  useEffect(() => {
    if (!layer) return;
    let stale = false;
    updateData(layer, Boolean(isChild), exposedChildIds, data, () => stale).then(hash => {
      if (hash) setDataHash(hash);
    });
    return () => {
      stale = true;
    };
  }, [layer, isChild, isChild ? JSON.stringify(Array.from(exposedChildIds)) : undefined]);
  return data;
};
