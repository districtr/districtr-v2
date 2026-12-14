import type {DocumentEvaluation} from '@utils/api/apiHandlers/getEvaluation';
import type {EnsembleHistogram, EnsembleHistogramMetric} from './ensembleTypes';

/**
 * The metrics charted against the ensemble: how each is named and formatted,
 * and how the evaluated plan's own value is read off its evaluation, in the
 * package's orientation (Democratic point of view).
 */
export interface EnsembleMetricDef {
  id: EnsembleHistogramMetric;
  label: string;
  /** A value on the axis or in a hover line. */
  formatValue: (value: number) => string;
  /** The plan's value, undefined when the evaluation cannot be compared with
   * this histogram (a missing election, cut edges counted in another unit). */
  planValue: (evaluation: DocumentEvaluation, histogram: EnsembleHistogram) => number | undefined;
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** A seat share minus a vote share, as points towards one party. */
export const formatPartyLean = (value: number): string => {
  const points = Math.abs(value) * 100;
  if (points < 0.05) return '0';
  const digits = Number.isInteger(Math.round(points * 10) / 10) ? 0 : 1;
  return `${points.toFixed(digits)}% ${value > 0 ? 'D' : 'R'}`;
};

export const ENSEMBLE_METRICS: Record<EnsembleHistogramMetric, EnsembleMetricDef> = {
  mean_disproportionality: {
    id: 'mean_disproportionality',
    label: 'Disproportionality, averaged over elections',
    formatValue: formatPartyLean,
    planValue: (evaluation, histogram) => {
      const values = (histogram.elections ?? []).map(key => evaluation.disproportionality?.[key]);
      if (!values.length || values.some(value => value === undefined)) return undefined;
      return mean(values as number[]);
    },
  },
  county_splits: {
    id: 'county_splits',
    label: 'Counties split',
    formatValue: value => value.toLocaleString(),
    planValue: evaluation =>
      evaluation.county_pieces
        ? Object.values(evaluation.county_pieces).filter(county => county.pieces >= 2).length
        : undefined,
  },
  polsby_popper_mean: {
    id: 'polsby_popper_mean',
    label: 'Polsby-Popper, mean of the districts',
    formatValue: value => value.toFixed(2),
    planValue: evaluation => {
      const scores = Object.values(evaluation.polsby_popper ?? {}).filter(Number.isFinite);
      return scores.length ? mean(scores) : undefined;
    },
  },
  cut_edges: {
    id: 'cut_edges',
    label: 'Cut edges',
    formatValue: value => Math.round(value).toLocaleString(),
    planValue: (evaluation, histogram) =>
      evaluation.cut_edges && evaluation.cut_edges.unit_type === histogram.unit_type
        ? evaluation.cut_edges.cut_count
        : undefined,
  },
};

export const ENSEMBLE_METRIC_ORDER: EnsembleHistogramMetric[] = [
  'mean_disproportionality',
  'county_splits',
  'polsby_popper_mean',
  'cut_edges',
];
