'use client';
import {Spinner} from '@radix-ui/themes';
import {useMapStore} from '@/app/store/mapStore';
import {MapPill} from './MapPill';

/**
 * Tells the user, at the top of the map, that an export is being prepared: the
 * save, the server's build and the in-page download take seconds before the
 * browser shows the file.
 */
export const ExportProgressPill = () => {
  const exporting = useMapStore(state => state.exportInProgress);
  if (!exporting) return null;
  return (
    <MapPill placement="top" icon={<Spinner size="2" />} testId="export-progress-pill">
      Preparing your export…
    </MapPill>
  );
};
