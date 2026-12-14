'use client';
import React, {useEffect, useMemo, useState} from 'react';
import {Button, Callout, Flex, Slider, Spinner, Text} from '@radix-ui/themes';
import {InfoCircledIcon, ShuffleIcon} from '@radix-ui/react-icons';
import {ParentSize} from '@visx/responsive';
import type {DocumentEvaluation} from '@utils/api/apiHandlers/getEvaluation';
import {ENSEMBLE_METRIC_ORDER, ENSEMBLE_METRICS} from './ensembleMetrics';
import {ENSEMBLE_MODAL_TEXT, fillEnsembleText} from './ensembleModalText';
import {binShares, countShares, decodeAssignment, drawSample} from './ensembleSample';
import {ENSEMBLE_SAMPLE_COLOR, OverlaidHistogram} from './OverlaidHistogram';
import {PlanThumbnail} from './PlanThumbnail';
import type {EnsembleGeometry, EnsembleHistograms, EnsembleSample} from './ensembleTypes';

/** Plans drawn from the stored sample at a time. */
const DRAW_SIZE = 100;
const CHART_HEIGHT = 170;

export interface SampleSectionProps {
  presetKey: string;
  presetLabel: string;
  /** The preset's colour in the panel's charts; its whole run keeps it here. */
  presetColor: string;
  planCountText: string;
  sample?: EnsembleSample;
  sampleLoading: boolean;
  sampleFailed: boolean;
  geometry?: EnsembleGeometry | null;
  histograms?: EnsembleHistograms | null;
  /** The reader's own plan, marked on every chart. */
  evaluation?: DocumentEvaluation;
}

/**
 * A hundred of the chain's stored random plans: each one's map, and for every
 * charted metric the histogram of the hundred over the histogram of the whole
 * run, on the same bins.
 */
export const SampleSection: React.FC<SampleSectionProps> = ({
  presetKey,
  presetLabel,
  presetColor,
  planCountText,
  sample,
  sampleLoading,
  sampleFailed,
  geometry,
  histograms,
  evaluation,
}) => {
  const stored = sample?.plans.length ?? 0;
  const [picked, setPicked] = useState<number[]>([]);
  const [planIndex, setPlanIndex] = useState(0);
  // Each preset, and each opening, starts on a draw of its own.
  useEffect(() => {
    setPicked(stored ? drawSample(stored, DRAW_SIZE) : []);
    setPlanIndex(0);
  }, [stored, presetKey]);

  const count = picked.length;
  const index = Math.min(planIndex, Math.max(0, count - 1));
  const selected = count > 0 ? picked[index] : undefined;
  const assignment = useMemo(
    () =>
      sample && selected !== undefined ? decodeAssignment(sample.assignments[selected]) : null,
    [sample, selected]
  );

  const charts = useMemo(() => {
    if (!sample || !histograms || count === 0) return [];
    return ENSEMBLE_METRIC_ORDER.flatMap(id => {
      const histogram = histograms.metrics[id];
      const run = histogram?.counts[presetKey];
      const values = sample.values[id];
      if (!histogram || !run || !values) return [];
      return [
        {
          metric: ENSEMBLE_METRICS[id],
          histogram,
          runShares: countShares(run),
          sampleShares: binShares(
            picked.map(plan => values[plan]),
            histogram.edges
          ),
        },
      ];
    });
  }, [sample, histograms, presetKey, picked, count]);

  return (
    <Flex direction="column" gap="3" pb="2">
      <Text size="2" as="p">
        {fillEnsembleText(ENSEMBLE_MODAL_TEXT.plansIntro, {
          plans: planCountText,
          stored: stored ? stored.toLocaleString() : '',
          count: DRAW_SIZE,
          preset: presetLabel,
        })}
      </Text>
      {stored > DRAW_SIZE && (
        <Button
          size="1"
          variant="soft"
          className="cursor-pointer"
          style={{alignSelf: 'flex-start'}}
          onClick={() => {
            setPlanIndex(0);
            setPicked(drawSample(stored, DRAW_SIZE));
          }}
        >
          <ShuffleIcon />
          {ENSEMBLE_MODAL_TEXT.plansAnotherSample}
        </Button>
      )}
      {sampleLoading && (
        <Flex align="center" gap="2" py="3">
          <Spinner />
          <Text size="2">{ENSEMBLE_MODAL_TEXT.plansLoading}</Text>
        </Flex>
      )}
      {sampleFailed && (
        <Callout.Root color="amber" size="1" my="2">
          <Callout.Icon>
            <InfoCircledIcon />
          </Callout.Icon>
          <Callout.Text>{ENSEMBLE_MODAL_TEXT.plansFailed}</Callout.Text>
        </Callout.Root>
      )}
      {sample && selected !== undefined && (
        <Flex gap="4" align="start" wrap="wrap">
          <div style={{flex: '0 0 26%', minWidth: 200}}>
            <Flex direction="column" gap="2">
              {assignment && geometry && (
                <PlanThumbnail
                  geometry={geometry}
                  assignment={assignment}
                  alt={ENSEMBLE_MODAL_TEXT.planThumbnailAlt}
                />
              )}
              <Text size="2" weight="bold">
                {fillEnsembleText(ENSEMBLE_MODAL_TEXT.plansSampleCaption, {n: index + 1, count})}
              </Text>
              {count > 1 && (
                <Slider
                  value={[index]}
                  min={0}
                  max={count - 1}
                  step={1}
                  size="1"
                  aria-label={ENSEMBLE_MODAL_TEXT.plansSliderLabel}
                  onValueChange={value => setPlanIndex(value[0])}
                />
              )}
              <Text size="1" color="gray">
                {fillEnsembleText(ENSEMBLE_MODAL_TEXT.plansSampleNote, {
                  step: sample.plans[selected].toLocaleString(),
                })}
              </Text>
            </Flex>
          </div>
          <div
            style={{
              flex: '1 1 0',
              minWidth: 300,
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
              gap: 16,
            }}
          >
            {charts.map(({metric, histogram, runShares, sampleShares}) => {
              const planValue = evaluation ? metric.planValue(evaluation, histogram) : undefined;
              return (
                <div key={metric.id} style={{minWidth: 0}}>
                  <Text size="2" weight="bold" as="p" mb="1">
                    {metric.label}
                  </Text>
                  <ParentSize>
                    {({width}) => (
                      <OverlaidHistogram
                        edges={histogram.edges}
                        step={histogram.step}
                        series={[
                          {
                            key: 'run',
                            label: fillEnsembleText(ENSEMBLE_MODAL_TEXT.runSeries, {
                              plans: planCountText,
                            }),
                            color: presetColor,
                            shares: runShares,
                            variant: 'fill',
                          },
                          {
                            key: 'sample',
                            label: fillEnsembleText(ENSEMBLE_MODAL_TEXT.sampleSeries, {count}),
                            color: ENSEMBLE_SAMPLE_COLOR,
                            shares: sampleShares,
                          },
                        ]}
                        marker={
                          planValue === undefined
                            ? null
                            : {value: planValue, label: ENSEMBLE_MODAL_TEXT.thisPlanMarker}
                        }
                        formatValue={metric.formatValue}
                        width={width}
                        height={CHART_HEIGHT}
                        ariaLabel={`${metric.label}: the sampled plans and the whole run`}
                      />
                    )}
                  </ParentSize>
                </div>
              );
            })}
          </div>
        </Flex>
      )}
    </Flex>
  );
};
