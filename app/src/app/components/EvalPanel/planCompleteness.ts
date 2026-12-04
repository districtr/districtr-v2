import type {DocumentEvaluation} from '@utils/api/apiHandlers/getEvaluation';

/** Districts that hold at least one unit; null when no metric reports them. */
export const drawnDistrictCount = (evaluation: DocumentEvaluation): number | null =>
  evaluation.competitiveness?.n_districts ??
  (evaluation.contiguous ? Object.keys(evaluation.contiguous).length : null);

/**
 * A plan is complete when no population is unassigned and every one of the
 * plan's districts holds at least one unit. Unpopulated units (water, empty
 * blocks) may stay unassigned: enacted plans often leave them out. Contiguity
 * plays no part. Without the unassigned population, every unit (or every block
 * of a split unit) must be assigned; null when the unit counts are missing too.
 * A missing district count leaves the answer to the population.
 */
export const isPlanComplete = (
  evaluation: DocumentEvaluation,
  numDistricts: number | null | undefined
): boolean | null => {
  const unassignedPopulation = evaluation.unassigned_population?.unassigned_population;
  const assignedUnits = evaluation.assigned_units;
  let everyoneAssigned: boolean;
  if (unassignedPopulation != null) {
    everyoneAssigned = unassignedPopulation === 0;
  } else if (assignedUnits != null) {
    everyoneAssigned =
      assignedUnits.assigned_count + (assignedUnits.split_count ?? 0) ===
        assignedUnits.total_count && assignedUnits.partially_assigned_count === 0;
  } else {
    return null;
  }
  const drawn = drawnDistrictCount(evaluation);
  const everyDistrictDrawn = numDistricts == null || drawn === null || drawn >= numDistricts;
  return everyoneAssigned && everyDistrictDrawn;
};
