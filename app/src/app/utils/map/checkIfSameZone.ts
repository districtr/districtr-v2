import {type NullableZone} from '@constants/map/zone';
import {sameZone} from './planState';
/**
 * checkIfSameZone
 * Checks if all provided IDs belong to the same zone based on the zone assignments.
 * The check is `sameZone` in planState.ts, which LemmaScript verifies. It takes a
 * Set only, because LemmaScript cannot loop over a value that is a Set or an array.
 *
 * @param {Set<string> | string[]} idsToCheck - A set or array of IDs to check against the zone assignments.
 * @param {Map<string, NullableZone>} zoneAssignments - A map of zone assignments where the key is the ID and the value is the assigned zone.
 * @returns {{ shouldHeal: boolean, zone: NullableZone | undefined }} - An object containing:
 *   - shouldHeal: A boolean indicating whether all IDs belong to the same zone.
 *   - zone: The zone that all IDs belong to, or undefined if no zone is assigned.
 */
export const checkIfSameZone = (
  idsToCheck: Set<string> | string[],
  zoneAssignments: Map<string, NullableZone>
) => sameZone(idsToCheck instanceof Set ? idsToCheck : new Set(idsToCheck), zoneAssignments);
