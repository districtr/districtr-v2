'use client';
import React, {useEffect, useState} from 'react';
import * as Accordion from '@radix-ui/react-accordion';
import {Callout, Dialog, Flex, Heading, Link, Select, Spinner, Text} from '@radix-ui/themes';
import {Cross2Icon, InfoCircledIcon, TriangleRightIcon} from '@radix-ui/react-icons';
import type {DocumentEvaluation} from '@utils/api/apiHandlers/getEvaluation';
import {
  useEnsembleGeometry,
  useEnsembleHistograms,
  useEnsembleSample,
  useEnsembleSegment,
} from './ensembleData';
import type {EnsembleAnalysis, EnsemblePreset} from './ensembleTypes';
import {ENSEMBLE_MODAL_TEXT, fillEnsembleText} from './ensembleModalText';
import {ENSEMBLE_SERIES_COLORS, SeriesSwatch} from './OverlaidHistogram';
import {SampleSection} from './SampleSection';
import {SegmentThumbnail} from './SegmentThumbnail';

/** The dialog takes three quarters of the viewport in both directions. */
const MODAL_SIZE = '75vw';
const MODAL_HEIGHT = '75vh';
/** Which of the collapsible sections are open, remembered per browser. */
const SECTIONS_KEY = 'districtr-ensemble-modal-sections';
const PLANS_SECTION = 'plans';
const DEFAULT_SECTIONS = ['demonstration', PLANS_SECTION];

const readStoredSections = (): string[] => {
  try {
    const stored = window.localStorage.getItem(SECTIONS_KEY);
    if (!stored) return DEFAULT_SECTIONS;
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return DEFAULT_SECTIONS;
    return parsed.filter((value): value is string => typeof value === 'string');
  } catch {
    return DEFAULT_SECTIONS;
  }
};

const CollapsibleSection: React.FC<{value: string; heading: string; children: React.ReactNode}> = ({
  value,
  heading,
  children,
}) => (
  <Accordion.Item value={value}>
    <Accordion.Trigger asChild>
      <Flex align="center" gap="1" className="cursor-pointer w-full group" py="2">
        <TriangleRightIcon
          width={16}
          height={16}
          className="transition-transform duration-200 group-data-[state=open]:rotate-90"
        />
        <Heading size="4">{heading}</Heading>
      </Flex>
    </Accordion.Trigger>
    <Accordion.Content>{children}</Accordion.Content>
  </Accordion.Item>
);

export interface EnsembleModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The map module whose package to read, e.g. `co_congressional_districts_v2`. */
  moduleSlug: string;
  /** The preset the evaluation panel is comparing against. */
  presetKey: string;
  presetLabel: string;
  /** The preset's colour in the panel's charts. */
  presetColor: string;
  /** Plan count of this preset, from the package index. */
  nPlans: number;
  /** Every preset of the package, for the reader to switch between. */
  presets?: EnsemblePreset[];
  onPresetChange?: (key: string) => void;
  /** The reader's own plan, marked on the sample's charts. */
  evaluation?: DocumentEvaluation;
  /** Optional files the preset's folder holds, from the package index. */
  analysis?: EnsembleAnalysis;
  /** What "county" means in this state, where the word needs explaining. */
  countyNote?: string;
}

/** A preset's surcharges, as the sentence that follows its description. */
const surchargeText = (preset: EnsemblePreset): string => {
  const {county = 0, cousub = 0} = preset.region_weights ?? {};
  return county || cousub
    ? fillEnsembleText(ENSEMBLE_MODAL_TEXT.surcharges, {county, cousub})
    : ENSEMBLE_MODAL_TEXT.noSurcharge;
};

/**
 * The explanation behind the ensemble comparison: how the plans are made, a
 * hundred consecutive plans to watch, and a hundred plans drawn at random
 * whose histograms are set against the whole run's.
 *
 * The segment, its thumbnails and the sampled plans are far larger than what
 * the panel loads, so they are fetched only once this is open. The sample is
 * read only when the index flags it, and an absent one leaves its section out.
 */
export const EnsembleModal: React.FC<EnsembleModalProps> = ({
  open,
  onOpenChange,
  moduleSlug,
  presetKey,
  presetLabel,
  presetColor,
  nPlans,
  presets = [],
  onPresetChange,
  evaluation,
  analysis,
  countyNote,
}) => {
  const [stepIndex, setStepIndex] = useState(0);
  const [animating, setAnimating] = useState(false);
  const [openSections, setOpenSections] = useState<string[]>(DEFAULT_SECTIONS);
  const showPlans = (analysis?.sample ?? 0) > 0;
  const plansOpen = open && showPlans && openSections.includes(PLANS_SECTION);

  const segmentQuery = useEnsembleSegment(moduleSlug, presetKey, open);
  const histogramsQuery = useEnsembleHistograms(moduleSlug, plansOpen);
  const sampleQuery = useEnsembleSample(moduleSlug, presetKey, plansOpen);
  const geometryQuery = useEnsembleGeometry(
    moduleSlug,
    presetKey,
    plansOpen && !!analysis?.geometry
  );
  const segment = segmentQuery.data;

  useEffect(() => {
    setOpenSections(readStoredSections());
  }, []);
  const handleSectionsChange = (values: string[]) => {
    setOpenSections(values);
    try {
      window.localStorage.setItem(SECTIONS_KEY, JSON.stringify(values));
    } catch {
      // A browser refusing storage costs the reader a remembered preference, nothing more.
    }
  };

  // Animation is a timer: it has no business running behind a closed dialog.
  useEffect(() => {
    if (!open) setAnimating(false);
  }, [open]);
  useEffect(() => {
    setStepIndex(0);
    setAnimating(false);
  }, [presetKey, moduleSlug]);

  const steps = segment?.steps ?? [];
  const step = steps[Math.min(stepIndex, Math.max(0, steps.length - 1))];
  const planCountText = nPlans.toLocaleString();
  const substitutions = {plans: planCountText, preset: presetLabel};

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content style={{maxWidth: MODAL_SIZE, width: MODAL_SIZE, maxHeight: MODAL_HEIGHT}}>
        <Flex align="start" justify="between">
          <Dialog.Title className="m-0 flex-1">
            <Heading size="4">{ENSEMBLE_MODAL_TEXT.title}</Heading>
          </Dialog.Title>
          <Dialog.Close
            className="rounded-full size-[24px] hover:bg-red-100 p-1"
            aria-label={ENSEMBLE_MODAL_TEXT.close}
          >
            <Cross2Icon />
          </Dialog.Close>
        </Flex>
        <Dialog.Description size="2" color="gray" mb="2">
          {fillEnsembleText(ENSEMBLE_MODAL_TEXT.subtitle, substitutions)}
        </Dialog.Description>
        {presets.length > 1 && onPresetChange && (
          <Flex align="center" gap="2" mb="2">
            <Text size="2">{ENSEMBLE_MODAL_TEXT.presetSelectLabel}</Text>
            <Select.Root size="1" value={presetKey} onValueChange={onPresetChange}>
              <Select.Trigger />
              <Select.Content>
                {presets.map(option => (
                  <Select.Item key={option.key} value={option.key}>
                    {option.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </Flex>
        )}
        {presets.length > 1 && (
          <Flex direction="column" gap="1" mb="3">
            <Text size="2" as="p">
              {ENSEMBLE_MODAL_TEXT.collectionsIntro}
            </Text>
            {presets.map((option, position) => (
              <Flex key={option.key} align="start" gap="2">
                <Flex align="center" style={{height: 'var(--line-height-2)'}}>
                  <SeriesSwatch
                    color={ENSEMBLE_SERIES_COLORS[position % ENSEMBLE_SERIES_COLORS.length]}
                    variant="fill"
                  />
                </Flex>
                <Text size="2">
                  <strong>{option.label}</strong>
                  {option.description ? ` ${option.description}. ` : ' '}
                  {option.region_weights && surchargeText(option)}
                </Text>
              </Flex>
            ))}
            <Text size="2" as="p">
              {ENSEMBLE_MODAL_TEXT.collectionsMechanism}
            </Text>
          </Flex>
        )}
        {countyNote && (
          <Text size="2" as="p" mb="3">
            {countyNote}
          </Text>
        )}

        <Flex direction="column" pr="2">
          <Accordion.Root type="multiple" value={openSections} onValueChange={handleSectionsChange}>
            <CollapsibleSection
              value="methodology"
              heading={ENSEMBLE_MODAL_TEXT.methodologyHeading}
            >
              <Flex direction="column" gap="2" pb="2">
                {ENSEMBLE_MODAL_TEXT.methodologyParagraphs.map((paragraph, index) => (
                  <Text size="2" as="p" key={index}>
                    {fillEnsembleText(paragraph, substitutions)}
                  </Text>
                ))}
                <Flex direction="column" gap="1" mt="1">
                  {ENSEMBLE_MODAL_TEXT.methodologyReferences.map(reference => (
                    <Text size="1" key={reference.text}>
                      {reference.href ? (
                        <Link href={reference.href} target="_blank" rel="noopener noreferrer">
                          {reference.text}
                        </Link>
                      ) : (
                        reference.text
                      )}
                    </Text>
                  ))}
                </Flex>
              </Flex>
            </CollapsibleSection>

            <CollapsibleSection
              value="demonstration"
              heading={ENSEMBLE_MODAL_TEXT.demonstrationHeading}
            >
              {segmentQuery.isLoading && (
                <Flex align="center" gap="2" py="3">
                  <Spinner />
                  <Text size="2">{ENSEMBLE_MODAL_TEXT.loading}</Text>
                </Flex>
              )}
              {segmentQuery.isError && (
                <Callout.Root color="amber" size="1" my="2">
                  <Callout.Icon>
                    <InfoCircledIcon />
                  </Callout.Icon>
                  <Callout.Text>{ENSEMBLE_MODAL_TEXT.loadFailed}</Callout.Text>
                </Callout.Root>
              )}
              {segment && step && (
                <Flex direction="column" gap="3" pb="2">
                  <Text size="2" as="p">
                    {fillEnsembleText(ENSEMBLE_MODAL_TEXT.demonstrationIntro, {
                      first: segment.start.toLocaleString(),
                      last: (segment.start + segment.steps.length - 1).toLocaleString(),
                    })}
                  </Text>
                  <div style={{width: '28%', minWidth: 200}}>
                    <SegmentThumbnail
                      moduleSlug={moduleSlug}
                      presetKey={presetKey}
                      stepCount={segment.steps.length}
                      index={stepIndex}
                      onIndexChange={setStepIndex}
                      planNumber={step.plan}
                      animating={animating}
                      onAnimatingChange={setAnimating}
                    />
                  </div>
                </Flex>
              )}
            </CollapsibleSection>

            {showPlans && (
              <CollapsibleSection value={PLANS_SECTION} heading={ENSEMBLE_MODAL_TEXT.plansHeading}>
                <SampleSection
                  presetKey={presetKey}
                  presetLabel={presetLabel}
                  presetColor={presetColor}
                  planCountText={planCountText}
                  sample={sampleQuery.data}
                  sampleLoading={sampleQuery.isLoading}
                  sampleFailed={sampleQuery.isError}
                  geometry={geometryQuery.data}
                  histograms={histogramsQuery.data}
                  evaluation={evaluation}
                />
              </CollapsibleSection>
            )}
          </Accordion.Root>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default EnsembleModal;
