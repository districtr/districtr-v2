'use client';
import React, {useMemo, useState} from 'react';
import {Text as ThemeText} from '@radix-ui/themes';
import {AxisBottom, AxisLeft} from '@visx/axis';
import {Group} from '@visx/group';
import {scaleLinear} from '@visx/scale';

/**
 * One colour per preset, in the package's preset order: gerrytools'
 * `default_grey`, `citizen_blue` and `amber`.
 */
export const ENSEMBLE_SERIES_COLORS = ['#5c676f', '#4693b3', '#ffbf00'];
/** The reader's own plan: gerrytools' `crimson`. */
export const ENSEMBLE_MARKER_COLOR = '#dc143c';
/** A series that is not a preset: a sample set against its own run. */
export const ENSEMBLE_SAMPLE_COLOR = 'var(--gray-12)';

const MARGIN = {top: 8, right: 12, bottom: 24, left: 44};
const INK = 'var(--gray-12)';
const MUTED_INK = 'var(--gray-11)';
const AXIS_COLOR = 'var(--gray-a6)';
const GRID_COLOR = 'var(--gray-a3)';
const HOVER_FILL = 'var(--gray-a3)';
const LINE_WIDTH = 1.5;
/** Filled bars let the bars behind them show through. */
const FILL_OPACITY = 0.5;
const BAR_EDGE = 'var(--gray-12)';
const BAR_EDGE_WIDTH = 0.75;
const MARKER_WIDTH = 2.5;
/** Bins no series reaches this share in are left off both ends of the axis. */
const MIN_SHOWN_SHARE = 1e-4;
/** Horizontal room one axis label needs. */
const TICK_SPACING = 64;

export interface HistogramSeries {
  key: string;
  label: string;
  color: string;
  /** The share of the series' plans in each bin. */
  shares: number[];
  /** How this series is drawn, when not the way the chart draws the others. */
  variant?: HistogramVariant;
}

/**
 * `fill` draws every series as translucent bars, for telling different
 * distributions apart; `outline` draws each as a line, for seeing whether
 * series that should agree do.
 */
export type HistogramVariant = 'fill' | 'outline';

/** A series' legend mark, drawn the way the chart draws the series. */
export const SeriesSwatch: React.FC<{
  color: string;
  variant: HistogramVariant;
  lineWidth?: number;
}> = ({color, variant, lineWidth = 2}) => (
  <svg width={22} height={12} aria-hidden="true" style={{flexShrink: 0}}>
    {variant === 'fill' ? (
      <rect
        x={5}
        y={0.5}
        width={12}
        height={11}
        fill={color}
        fillOpacity={FILL_OPACITY}
        stroke={BAR_EDGE}
        strokeWidth={BAR_EDGE_WIDTH}
      />
    ) : (
      <line x1={1} y1={6} x2={21} y2={6} stroke={color} strokeWidth={lineWidth} />
    )}
  </svg>
);

export interface HistogramMarker {
  value: number;
  label: string;
}

export interface OverlaidHistogramProps {
  /** Bin `i` spans `edges[i]` to `edges[i + 1]`. */
  edges: number[];
  /** Lattice step of a metric whose values sit on a lattice, else null. */
  step: number | null;
  series: HistogramSeries[];
  variant?: HistogramVariant;
  /** A single plan's value, drawn as a vertical line. */
  marker?: HistogramMarker | null;
  formatValue: (value: number) => string;
  width: number;
  height?: number;
  ariaLabel: string;
}

/** Whole-number tick positions between `lo` and `hi`, at most `count` of them. */
const integerTicks = (lo: number, hi: number, count: number): number[] => {
  let interval = 1;
  for (const factor of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
    interval = factor;
    if ((hi - lo) / factor <= count) break;
  }
  const ticks = [];
  for (let tick = Math.ceil(lo / interval) * interval; tick <= hi; tick += interval) {
    ticks.push(tick);
  }
  return ticks;
};

/**
 * Histograms drawn over each other on shared bins, as translucent bars or as
 * outlines, so that every series stays visible where they overlap.
 */
export const OverlaidHistogram: React.FC<OverlaidHistogramProps> = ({
  edges,
  step,
  series,
  variant = 'outline',
  marker,
  formatValue,
  width,
  height = 200,
  ariaLabel,
}) => {
  const [hovered, setHovered] = useState<number | null>(null);
  const innerWidth = Math.max(0, width - MARGIN.left - MARGIN.right);
  const innerHeight = Math.max(0, height - MARGIN.top - MARGIN.bottom);
  const bins = edges.length - 1;

  const {first, last, yMax} = useMemo(() => {
    let lo = bins;
    let hi = -1;
    let top = 0;
    for (const {shares} of series) {
      shares.forEach((share, bin) => {
        if (share >= MIN_SHOWN_SHARE) {
          lo = Math.min(lo, bin);
          hi = Math.max(hi, bin);
        }
        top = Math.max(top, share);
      });
    }
    return hi < 0 ? {first: 0, last: bins - 1, yMax: 1} : {first: lo, last: hi, yMax: top};
  }, [series, bins]);

  if (bins < 1 || innerWidth < 40) return null;

  const markerValue = marker && Number.isFinite(marker.value) ? marker.value : null;
  let domainLo = edges[first];
  let domainHi = edges[last + 1];
  if (markerValue !== null) {
    // A marker outside the plans' range stays on the axis, clear of its end.
    const pad = 0.04 * (domainHi - domainLo);
    if (markerValue < domainLo) domainLo = markerValue - pad;
    if (markerValue > domainHi) domainHi = markerValue + pad;
  }
  const xScale = scaleLinear<number>({domain: [domainLo, domainHi], range: [0, innerWidth]});
  const yScale = scaleLinear<number>({domain: [0, yMax * 1.08], range: [innerHeight, 0]});

  const outline = (shares: number[]) => {
    const parts = [`M${xScale(edges[first])},${innerHeight}`];
    for (let bin = first; bin <= last; bin++) {
      parts.push(`V${yScale(shares[bin] ?? 0)}`, `H${xScale(edges[bin + 1])}`);
    }
    parts.push(`V${innerHeight}`);
    return parts.join('');
  };

  const tickCount = Math.max(2, Math.floor(innerWidth / TICK_SPACING));
  const tickValues = step === 1 ? integerTicks(domainLo, domainHi, tickCount) : undefined;
  const percentDigits = yMax * 1.08 < 0.05 ? 1 : 0;

  const binLabel = (bin: number): string => {
    const from = edges[bin];
    const to = edges[bin + 1];
    if (step === null) return `${formatValue(from)} to ${formatValue(to)}`;
    // On a lattice a bin's edges fall halfway between two values.
    const lowest = from + step / 2;
    const highest = to - step / 2;
    return highest - lowest < step / 2
      ? formatValue(lowest)
      : `${formatValue(lowest)} to ${formatValue(highest)}`;
  };

  const handleMove = (event: React.MouseEvent<SVGRectElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const value = xScale.invert(event.clientX - box.left);
    let bin: number | null = null;
    for (let candidate = first; candidate <= last; candidate++) {
      if (value >= edges[candidate] && value <= edges[candidate + 1]) {
        bin = candidate;
        break;
      }
    }
    setHovered(bin);
  };

  const bars = (color: string, shares: number[]) => {
    const rects = [];
    for (let bin = first; bin <= last; bin++) {
      const share = shares[bin] ?? 0;
      if (share <= 0) continue;
      const left = xScale(edges[bin]);
      rects.push(
        <rect
          key={bin}
          x={left}
          y={yScale(share)}
          width={xScale(edges[bin + 1]) - left}
          height={innerHeight - yScale(share)}
          fill={color}
          fillOpacity={FILL_OPACITY}
          stroke={BAR_EDGE}
          strokeWidth={BAR_EDGE_WIDTH}
        />
      );
    }
    return rects;
  };
  // Outlines lie over every filled series.
  const drawn = series.map(one => ({...one, variant: one.variant ?? variant}));
  const hoveredOnRight = hovered !== null && xScale(edges[hovered]) > innerWidth / 2;

  return (
    <div style={{position: 'relative', width}}>
      <svg width={width} height={height} role="img" aria-label={ariaLabel}>
        <Group left={MARGIN.left} top={MARGIN.top}>
          {yScale.ticks(4).map(tick => (
            <line
              key={tick}
              x1={0}
              x2={innerWidth}
              y1={yScale(tick)}
              y2={yScale(tick)}
              stroke={GRID_COLOR}
            />
          ))}
          {hovered !== null && (
            <rect
              x={xScale(edges[hovered])}
              y={0}
              width={xScale(edges[hovered + 1]) - xScale(edges[hovered])}
              height={innerHeight}
              fill={HOVER_FILL}
            />
          )}
          {drawn
            .filter(one => one.variant === 'fill')
            .map(({key, color, shares}) => (
              <g key={key}>{bars(color, shares)}</g>
            ))}
          {drawn
            .filter(one => one.variant === 'outline')
            .map(({key, color, shares}) => (
              <path
                key={key}
                d={outline(shares)}
                fill="none"
                stroke={color}
                strokeWidth={LINE_WIDTH}
                strokeLinejoin="round"
              />
            ))}
          {markerValue !== null && (
            <line
              x1={xScale(markerValue)}
              x2={xScale(markerValue)}
              y1={0}
              y2={innerHeight}
              stroke={ENSEMBLE_MARKER_COLOR}
              strokeWidth={MARKER_WIDTH}
            />
          )}
          <AxisLeft
            scale={yScale}
            numTicks={4}
            hideAxisLine
            hideTicks
            tickFormat={value => `${(Number(value) * 100).toFixed(percentDigits)}%`}
            tickLabelProps={{fill: MUTED_INK, fontSize: 11, textAnchor: 'end', dx: -2, dy: 4}}
          />
          <AxisBottom
            top={innerHeight}
            scale={xScale}
            numTicks={tickValues ? undefined : tickCount}
            tickValues={tickValues}
            stroke={AXIS_COLOR}
            tickStroke={AXIS_COLOR}
            tickFormat={value => formatValue(Number(value))}
            tickLabelProps={{fill: MUTED_INK, fontSize: 11, textAnchor: 'middle', dy: 2}}
          />
          <rect
            x={0}
            y={0}
            width={innerWidth}
            height={innerHeight}
            fill="transparent"
            onMouseMove={handleMove}
            onMouseLeave={() => setHovered(null)}
          />
        </Group>
      </svg>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          columnGap: 14,
          rowGap: 2,
          alignItems: 'center',
          paddingLeft: MARGIN.left,
        }}
      >
        {drawn.map(({key, label, color, variant: drawnAs}) => (
          <span key={key} style={{display: 'inline-flex', alignItems: 'center', gap: 6}}>
            <SeriesSwatch color={color} variant={drawnAs} />
            <ThemeText size="1" style={{color: INK}}>
              {label}
            </ThemeText>
          </span>
        ))}
        {marker && markerValue !== null && (
          <span style={{display: 'inline-flex', alignItems: 'center', gap: 6}}>
            <SeriesSwatch
              color={ENSEMBLE_MARKER_COLOR}
              variant="outline"
              lineWidth={MARKER_WIDTH}
            />
            <ThemeText size="1" style={{color: INK}}>
              {marker.label}: {formatValue(markerValue)}
            </ThemeText>
          </span>
        )}
      </div>
      {hovered !== null && (
        <div
          style={{
            position: 'absolute',
            top: MARGIN.top,
            ...(hoveredOnRight ? {left: MARGIN.left + 4} : {right: MARGIN.right + 4}),
            background: 'var(--color-panel-solid)',
            border: '1px solid var(--gray-a6)',
            borderRadius: 4,
            padding: '4px 8px',
            pointerEvents: 'none',
          }}
        >
          <ThemeText size="1" weight="bold" as="div" style={{color: INK}}>
            {binLabel(hovered)}
          </ThemeText>
          {drawn.map(({key, label, color, shares, variant: drawnAs}) => (
            <div key={key} style={{display: 'flex', alignItems: 'center', gap: 6}}>
              <SeriesSwatch color={color} variant={drawnAs} />
              <ThemeText size="1" style={{color: INK}}>
                {label}: {((shares[hovered] ?? 0) * 100).toFixed(1)}%
              </ThemeText>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
