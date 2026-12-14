/**
 * Shapes of the static ensemble package the frontend reads (`<module_slug>/…`
 * under `ENSEMBLE_URL`, written by `pipelines/ensembles`; the contract is
 * `pipelines/README.md` § Ensembles).
 *
 * Every number in the package is precomputed. Nothing here is derived from map
 * geometry or adjacency in the browser.
 */
export type {
  EnsembleAnalysis,
  EnsembleDistribution,
  EnsembleHistogram,
  EnsembleHistogramMetric,
  EnsembleHistograms,
  EnsembleIndex,
  EnsemblePreset,
  EnsembleSummary,
} from '@utils/api/apiHandlers/getEnsemble';

/** `segment.json`: plans the chain produced one after another. */
export interface EnsembleSegment {
  /** Number of the first plan within the chain. */
  start: number;
  steps: {plan: number}[];
}

/**
 * `sample.json`: plans the chain stored at random. Entry `i` of every list
 * belongs to the same plan.
 */
export interface EnsembleSample {
  /** Each plan's number within the chain, increasing. */
  plans: number[];
  /** Each plan's value of every charted metric, keyed like `histograms.json`. */
  values: Record<string, number[]>;
  /** Each plan's districts, one character per unit in `geometry.json` order
   * (`decodeAssignment`). */
  assignments: string[];
}

/**
 * `geometry.json`: every unit's outline as SVG path data inside a
 * `width` × `height` viewBox, in the order assignments list units, so the
 * browser draws any plan by filling each path with its zone's colour.
 */
export interface EnsembleGeometry {
  width: number;
  height: number;
  paths: string[];
}
