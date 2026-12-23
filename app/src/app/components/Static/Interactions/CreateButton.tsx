'use client';
import {useMapStore} from '@/app/store/mapStore';
import {createMapDocument} from '@/app/utils/api/apiHandlers/createMapDocument';
import {DistrictrMap} from '@/app/utils/api/apiHandlers/types';
import {routeManager} from '@/app/utils/map/mapUrlRoute';
import {editPath} from '@/app/utils/map/editUrl';
import {MAP_TYPES} from '@constants/document/types';
import {MAP_ROUTES} from '@constants/document/routes';
import {Button} from '@radix-ui/themes';
import {PlusIcon} from '@radix-ui/react-icons';
import {useRouter} from 'next/navigation';
import {useEffect, useState} from 'react';
import {setDraftSubmission} from '@/app/utils/draftSubmissions';

/**
 * Creates a new map document from a DistrictrMap and routes to the editor.
 * Shared by CreateButton, PlaceMapGrid's cards, and CountyPlanMenu. The view
 * and optional county list are passed per call (CountyPlanMenu creates plans
 * for many counties from one hook instance).
 */
export const useCreateMapDocument = (
  isCommunity?: boolean,
  portalId?: string | null,
  collectionMode?: string | null
) => {
  const router = useRouter();
  const userID = useMapStore(stat => stat.userID);
  const setUserID = useMapStore(stat => stat.setUserID);
  const setNotification = useMapStore(stat => stat.setNotification);
  const [isCreating, setIsCreating] = useState(false);
  const shouldMakeCommunity = isCommunity ?? routeManager.mapUrlRoute === MAP_ROUTES.COI;

  useEffect(() => {
    !userID && setUserID();
  }, [userID, setUserID]);

  const createPlan = async (view: Partial<DistrictrMap>, countyIds?: string[]) => {
    if (!view.districtr_map_slug || isCreating) return;
    setIsCreating(true);
    const r = await createMapDocument({
      districtr_map_slug: view.districtr_map_slug,
      map_type: shouldMakeCommunity ? MAP_TYPES.COMMUNITY : view.map_type,
      extent_filter: countyIds?.length ? {layer: 'county', ids: countyIds} : undefined,
      portal_id: portalId ?? undefined,
    });
    if (r.ok) {
      if (portalId && r.response.submission_id) {
        // Remember the finalize capability so flipping the map to
        // ready-to-share can offer submitting it to the portal.
        setDraftSubmission(r.response.document_id, {
          submissionId: r.response.submission_id,
          portalId,
          collectionMode,
        });
      }
      router.push(
        editPath(
          shouldMakeCommunity ? MAP_ROUTES.COI : MAP_ROUTES.DISTRICTS,
          r.response.document_id,
          r.response.public_id
        )
      );
    } else {
      setIsCreating(false);
      setNotification({
        message: r.error.detail,
        importance: 2,
        type: 'error',
      });
    }
  };

  return {createPlan, isCreating};
};

export const CreateButton: React.FC<{
  view: Partial<DistrictrMap>;
  extraClasses?: string;
  isCommunity?: boolean;
  /** Portal slug: new maps get a draft submission for this portal. */
  portalId?: string | null;
  collectionMode?: string | null;
}> = ({view, extraClasses, isCommunity, portalId, collectionMode}) => {
  const {createPlan, isCreating} = useCreateMapDocument(isCommunity, portalId, collectionMode);

  return (
    <Button
      onClick={() => createPlan(view)}
      loading={isCreating}
      className={`w-fit h-auto px-2 py-1 ${extraClasses}`}
      aria-label={`Create ${view.name} map`}
    >
      <PlusIcon />
      {view.name}
    </Button>
  );
};
