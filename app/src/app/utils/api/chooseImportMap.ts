import {DistrictrMap} from '@/app/utils/api/apiHandlers/types';
import {FIPS_TO_ABBR} from '@constants/meta/usStates';

// Without a prefix list to go by, a CSV imports into the state's custom
// (modifiable-district) map by naming convention: every deployed environment
// must have a visible custom module for the importer to work. There is no
// fallback to fixed-district maps — their locked num_districts silently clamps
// uploaded plans. The v1 slug is accepted while environments that predate the
// v2 catalog remain in service.
const slugsFor = (fips: string): string[] => {
  const abbr = FIPS_TO_ABBR[fips];
  if (!abbr) return [];
  const lower = abbr.toLowerCase();
  return [`${lower}_custom_districts_v2`, `${lower}_custom_districts`];
};

const slugRank = (slug: string, slugs: string[]): number => {
  const i = slugs.indexOf(slug);
  return i === -1 ? slugs.length : i;
};

const shortestPrefix = (prefixes: string[]): number =>
  Math.min(...prefixes.map(p => p.length));

const fits = (blockIds: string[], prefixes: string[]): boolean =>
  blockIds.every(id => prefixes.some(p => id.startsWith(p)));

/**
 * Pick the module a block-assignment file imports into.
 *
 * A module with a non-empty `extent_geoid_prefixes` list can hold the file when
 * every block ID starts with one of its prefixes. Among the modules that can,
 * the one whose shortest prefix is longest wins (a county over its state); a
 * tie goes to the state's custom-districts slug (v2, then v1). When no module
 * with a list can hold the file, the slug rule alone decides.
 */
export const chooseImportMap = ({
  blockIds,
  stateFips,
  availableMaps,
}: {
  blockIds: string[];
  stateFips: string;
  availableMaps: DistrictrMap[];
}): DistrictrMap | null => {
  const slugs = slugsFor(stateFips);

  const candidates = availableMaps
    .filter(m => m.extent_geoid_prefixes?.length && fits(blockIds, m.extent_geoid_prefixes))
    .map(m => ({
      map: m,
      specificity: shortestPrefix(m.extent_geoid_prefixes!),
      rank: slugRank(m.districtr_map_slug, slugs),
    }))
    .sort((a, b) => b.specificity - a.specificity || a.rank - b.rank);
  if (candidates.length > 0) return candidates[0].map;

  for (const slug of slugs) {
    const found = availableMaps.find(m => m.districtr_map_slug === slug);
    if (found) return found;
  }
  return null;
};
