'use client';
import React from 'react';
import {Box, Text} from '@radix-ui/themes';
import {ParentSize} from '@visx/responsive';
import {
  countShares,
  ENSEMBLE_METRICS,
  ENSEMBLE_SERIES_COLORS,
  OverlaidHistogram,
  type EnsembleHistogramMetric,
} from '@components/EnsembleModal';
import type {EnsembleReference} from '@/app/hooks/useEnsembleReference';
import type {DocumentEvaluation} from '@utils/api/apiHandlers/getEvaluation';

const CHART_HEIGHT = 190;
const CHART_MAX_WIDTH = 560;

interface EnsembleChartProps {
  ensemble: EnsembleReference;
  evaluation: DocumentEvaluation;
  metric: EnsembleHistogramMetric;
  /** Text between the chart's title and the chart. */
  children?: React.ReactNode;
}

/**
 * One metric across the module's ensembles, with the plan's own value marked:
 * every preset's histogram drawn over the others on shared bins.
 *
 * Renders nothing whenever the comparison can't be made — no package for the
 * module, the plan incomplete, or the package carrying no such metric — so a
 * section can place it unconditionally.
 */
export const EnsembleChart: React.FC<EnsembleChartProps> = ({
  ensemble,
  evaluation,
  metric,
  children,
}) => {
  const histogram = ensemble.histograms?.metrics[metric];
  if (!ensemble.active || !ensemble.index || !histogram) return null;

  const definition = ENSEMBLE_METRICS[metric];
  const presets = ensemble.index.presets;
  const series = presets.flatMap((preset, position) => {
    const counts = histogram.counts[preset.key];
    if (!counts) return [];
    return [
      {
        key: preset.key,
        label: preset.label,
        color: ENSEMBLE_SERIES_COLORS[position % ENSEMBLE_SERIES_COLORS.length],
        shares: countShares(counts),
      },
    ];
  });
  if (!series.length) return null;
  const planValue = definition.planValue(evaluation, histogram);
  const planCounts = new Set(presets.map(preset => preset.n_plans));
  const collectionText =
    planCounts.size === 1
      ? `one collection of ${presets[0].n_plans.toLocaleString()} computer-drawn plans`
      : 'one collection of computer-drawn plans';

  return (
    <Box my="4" style={{maxWidth: CHART_MAX_WIDTH}}>
      <Text size="2" weight="bold" as="p" mb="1">
        {definition.label}: your plan among computer-drawn plans
      </Text>
      {children}
      <Text size="1" color="gray" as="p" mb="1">
        Each colour is the histogram of {collectionText}. The vertical axis is the percent of those
        plans.
      </Text>
      <ParentSize>
        {({width}) => (
          <OverlaidHistogram
            edges={histogram.edges}
            step={histogram.step}
            series={series}
            variant="fill"
            marker={planValue === undefined ? null : {value: planValue, label: 'Your plan'}}
            formatValue={definition.formatValue}
            width={width}
            height={CHART_HEIGHT}
            ariaLabel={`${definition.label} across the ensembles of computer-drawn plans`}
          />
        )}
      </ParentSize>
    </Box>
  );
};
