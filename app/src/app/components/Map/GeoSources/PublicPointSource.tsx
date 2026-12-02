'use client';
import {Source} from 'react-map-gl/maplibre';
import {useQuery} from '@tanstack/react-query';
import {EMPTY_FT_COLLECTION} from '@/app/constants/map/layerStyle';
import {
  BLOCK_SOURCE_ID,
  SELECTION_POINTS_SOURCE_ID,
  SELECTION_POINTS_SOURCE_ID_CHILD,
} from '@/app/constants/map/layerIds';
import {useMapStore} from '@/app/store/mapStore';
import {getPointSelectionData} from '@/app/utils/api/apiHandlers/getPointSelectionData';

/**
 * Unit centroids with populations for View mode's "Population numbers", mounted
 * only while that option is on, so a default View load downloads nothing extra.
 *
 * Unlike PointSource, it leaves GeometryWorker's point data alone: in View that
 * holds one point per district (setPublicFeatures), which places the district
 * number labels. View has no broken precincts, so the child source stays empty.
 */
export const PublicPointSource: React.FC = () => {
  const layer = useMapStore(state => state.mapDocument?.parent_layer);
  const {data} = useQuery({
    queryKey: ['public-point-data', layer],
    queryFn: () =>
      getPointSelectionData({
        layer: layer as string,
        columns: ['path', 'x', 'y', 'total_pop_20'],
        source: BLOCK_SOURCE_ID,
      }),
    enabled: !!layer,
    staleTime: Infinity,
    retry: 0,
  });

  return (
    <>
      <Source
        id={SELECTION_POINTS_SOURCE_ID}
        type="geojson"
        promoteId="path"
        data={data ?? EMPTY_FT_COLLECTION}
      />
      <Source
        id={SELECTION_POINTS_SOURCE_ID_CHILD}
        type="geojson"
        promoteId="path"
        data={EMPTY_FT_COLLECTION}
      />
    </>
  );
};
