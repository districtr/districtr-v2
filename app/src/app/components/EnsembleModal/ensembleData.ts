'use client';
import {useQuery} from '@tanstack/react-query';
import {ENSEMBLE_URL} from '@utils/api/constants';
import {getEnsembleHistograms} from '@utils/api/apiHandlers/getEnsemble';
import type {
  EnsembleGeometry,
  EnsembleIndex,
  EnsembleSample,
  EnsembleSegment,
  EnsembleSummary,
} from './ensembleTypes';

/**
 * Reads of the static ensemble package.
 *
 * The package is not environment-scoped: one copy per map module serves every
 * deployment, so the paths below carry no environment segment. Every file is
 * immutable for a given generation run, so queries never go stale within a
 * session.
 *
 * Transfer sizes decide what is fetched when: the index, the selected preset's
 * summary and the shared histograms are small enough for the evaluation panel
 * to load them on open, while the segment and its thumbnails are loaded only
 * once the modal is open, and the sampled plans (a few megabytes before
 * compression, mostly assignments) and the unit geometry only once the sample
 * section asks for them.
 */
const ensembleBase = (moduleSlug: string) => `${ENSEMBLE_URL}/${moduleSlug}`;

export const ensembleIndexUrl = (moduleSlug: string) => `${ensembleBase(moduleSlug)}/index.json`;

export const ensembleSummaryUrl = (moduleSlug: string, preset: string) =>
  `${ensembleBase(moduleSlug)}/${preset}/summary.json`;

export const ensembleSegmentUrl = (moduleSlug: string, preset: string) =>
  `${ensembleBase(moduleSlug)}/${preset}/segment.json`;

/** `step` is the index within the segment (0…99), not the plan number. */
export const ensembleThumbUrl = (moduleSlug: string, preset: string, step: number) =>
  `${ensembleBase(moduleSlug)}/${preset}/thumbs/${String(step).padStart(3, '0')}.svg`;

const presetFileUrl = (moduleSlug: string, preset: string, path: string) =>
  `${ensembleBase(moduleSlug)}/${preset}/${path}`;

export const ensembleSampleUrl = (moduleSlug: string, preset: string) =>
  presetFileUrl(moduleSlug, preset, 'sample.json');

export const ensembleGeometryUrl = (moduleSlug: string, preset: string) =>
  presetFileUrl(moduleSlug, preset, 'geometry.json');

/** Shared by every reader of the package, so the panel and the modal fetch each
 * file once between them. */
export const ensembleQueryKeys = {
  index: (moduleSlug: string) => ['ensemble', 'index', moduleSlug] as const,
  summary: (moduleSlug: string, preset: string) =>
    ['ensemble', 'summary', moduleSlug, preset] as const,
  segment: (moduleSlug: string, preset: string) =>
    ['ensemble', 'segment', moduleSlug, preset] as const,
  histograms: (moduleSlug: string) => ['ensemble', 'histograms', moduleSlug] as const,
  sample: (moduleSlug: string, preset: string) =>
    ['ensemble', 'sample', moduleSlug, preset] as const,
  geometry: (moduleSlug: string, preset: string) =>
    ['ensemble', 'geometry', moduleSlug, preset] as const,
};

const fetchJson = async <T>(url: string): Promise<T> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return (await response.json()) as T;
};

/** An optional file of the package: absent (404, or 403 from the bucket) reads
 * as null, so the modal shows what it shows without it. */
const fetchOptionalJson = async <T>(url: string): Promise<T | null> => {
  const response = await fetch(url);
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return (await response.json()) as T;
};

/** A module without an ensemble has no package at all: its index 404s. */
export const fetchEnsembleIndex = (moduleSlug: string) =>
  fetchJson<EnsembleIndex>(ensembleIndexUrl(moduleSlug));

export const fetchEnsembleSummary = (moduleSlug: string, preset: string) =>
  fetchJson<EnsembleSummary>(ensembleSummaryUrl(moduleSlug, preset));

export const fetchEnsembleSegment = (moduleSlug: string, preset: string) =>
  fetchJson<EnsembleSegment>(ensembleSegmentUrl(moduleSlug, preset));

export const fetchEnsembleSample = (moduleSlug: string, preset: string) =>
  fetchJson<EnsembleSample>(ensembleSampleUrl(moduleSlug, preset));

export const fetchEnsembleGeometry = (moduleSlug: string, preset: string) =>
  fetchOptionalJson<EnsembleGeometry>(ensembleGeometryUrl(moduleSlug, preset));

const STATIC_QUERY_OPTIONS = {
  staleTime: Infinity,
  gcTime: Infinity,
  retry: 1,
  refetchOnWindowFocus: false,
} as const;

export const useEnsembleSummary = (moduleSlug?: string, preset?: string, enabled = true) =>
  useQuery({
    queryKey: ensembleQueryKeys.summary(moduleSlug ?? '', preset ?? ''),
    queryFn: () => fetchEnsembleSummary(moduleSlug!, preset!),
    enabled: enabled && !!moduleSlug && !!preset,
    ...STATIC_QUERY_OPTIONS,
  });

export const useEnsembleSegment = (moduleSlug?: string, preset?: string, enabled = true) =>
  useQuery({
    queryKey: ensembleQueryKeys.segment(moduleSlug ?? '', preset ?? ''),
    queryFn: () => fetchEnsembleSegment(moduleSlug!, preset!),
    enabled: enabled && !!moduleSlug && !!preset,
    ...STATIC_QUERY_OPTIONS,
  });

export const useEnsembleHistograms = (moduleSlug?: string, enabled = true) =>
  useQuery({
    queryKey: ensembleQueryKeys.histograms(moduleSlug ?? ''),
    queryFn: () => getEnsembleHistograms(moduleSlug!),
    enabled: enabled && !!moduleSlug,
    ...STATIC_QUERY_OPTIONS,
  });

export const useEnsembleSample = (moduleSlug?: string, preset?: string, enabled = true) =>
  useQuery({
    queryKey: ensembleQueryKeys.sample(moduleSlug ?? '', preset ?? ''),
    queryFn: () => fetchEnsembleSample(moduleSlug!, preset!),
    enabled: enabled && !!moduleSlug && !!preset,
    ...STATIC_QUERY_OPTIONS,
  });

/** An absent geometry file resolves to null; a failed read stays an error the
 * caller renders as nothing, and is retried once like the rest. */
export const useEnsembleGeometry = (moduleSlug?: string, preset?: string, enabled = true) =>
  useQuery({
    queryKey: ensembleQueryKeys.geometry(moduleSlug ?? '', preset ?? ''),
    queryFn: () => fetchEnsembleGeometry(moduleSlug!, preset!),
    enabled: enabled && !!moduleSlug && !!preset,
    ...STATIC_QUERY_OPTIONS,
  });
