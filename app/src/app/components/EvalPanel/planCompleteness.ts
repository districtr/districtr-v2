import type {DocumentEvaluation} from '@utils/api/apiHandlers/getEvaluation';

/** Districts that hold at least one unit; null when no metric reports them. */
export const drawnDistrictCount = (evaluation: DocumentEvaluation): number | null =>
  evaluation.competitiveness?.n_districts ??
  (evaluation.contiguous ? Object.keys(evaluation.contiguous).length : null);

/**
 * Whether every person is assigned to a district: the unassigned population is 0,
 * or every unit (or every block of a split unit) is assigned. The unit rule also
 * decides when the population figure is missing, and it overrides a positive
 * figure, because the backend derives that figure from two layers whose totals can
 * differ. Unpopulated units (water, empty blocks) may stay unassigned: enacted plans
 * often leave them out. null when the population and the unit counts are both missing.
 */
export const isEveryoneAssigned = (evaluation: DocumentEvaluation): boolean | null => {
  const unassignedPopulation = evaluation.unassigned_population?.unassigned_population;
  const assignedUnits = evaluation.assigned_units;
  if (unassignedPopulation == null && assignedUnits == null) return null;
  const everyUnitAssigned =
    assignedUnits != null &&
    assignedUnits.assigned_count + (assignedUnits.split_count ?? 0) === assignedUnits.total_count &&
    assignedUnits.partially_assigned_count === 0;
  return unassignedPopulation === 0 || everyUnitAssigned;
};

/**
 * A plan is complete when every person is assigned and every one of the plan's
 * districts holds at least one unit. Contiguity plays no part. A missing district
 * count, drawn or planned, leaves the answer to the assignment; null when the
 * assignment is unknown.
 */
export const isPlanComplete = (
  evaluation: DocumentEvaluation,
  numDistricts: number | null | undefined
): boolean | null => {
  const everyoneAssigned = isEveryoneAssigned(evaluation);
  if (everyoneAssigned === null) return null;
  const drawn = drawnDistrictCount(evaluation);
  const everyDistrictDrawn = numDistricts == null || drawn === null || drawn >= numDistricts;
  return everyoneAssigned && everyDistrictDrawn;
};
