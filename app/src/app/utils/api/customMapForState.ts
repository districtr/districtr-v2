import {DistrictrMap} from '@/app/utils/api/apiHandlers/types';
import {FIPS_TO_ABBR} from '@constants/meta/usStates';

/**
 * The state's custom (modifiable-district) map, found by naming convention.
 * CSV imports and county plans both target it: every deployed environment
 * must have a visible custom module for them to work. There is no fallback to
 * fixed-district maps — their locked num_districts silently clamps plans. The
 * v1 slug is accepted while environments that predate the v2 catalog remain
 * in service.
 */
export const customMapForState = <T extends Partial<DistrictrMap>>(
  fips: string,
  availableMaps: T[]
): T | null => {
  const abbr = FIPS_TO_ABBR[fips];
  if (!abbr) return null;
  const lower = abbr.toLowerCase();
  return (
    availableMaps.find(m => m.districtr_map_slug === `${lower}_custom_districts_v2`) ??
    availableMaps.find(m => m.districtr_map_slug === `${lower}_custom_districts`) ??
    null
  );
};
