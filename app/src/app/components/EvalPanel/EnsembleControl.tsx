'use client';
import {Flex, Link, Text} from '@radix-ui/themes';
import {ENSEMBLE_SERIES_COLORS, SeriesSwatch} from '@components/EnsembleModal';
import {useEnsembleStore} from '@store/ensembleStore';
import type {EnsembleReference} from '@/app/hooks/useEnsembleReference';

/**
 * What the panel compares this plan against: the module's collections of
 * computer-drawn plans, each named with the colour its bars take in the
 * charts below and with what its configuration prefers.
 *
 * A plan with unassigned units, or with a district count the ensemble was never
 * drawn for, has no place in the distributions: the control reduces to one
 * line saying so, and every other part of the ensemble layer stays off the page.
 * A custom-districts module reaches its base module's ensemble through an alias
 * index, so the district-count line is what its readers mostly see.
 */
export const EnsembleControl: React.FC<{ensemble: EnsembleReference}> = ({ensemble}) => {
  const openModal = useEnsembleStore(state => state.openModal);
  const {index, preset, blocked, summary} = ensemble;
  if (!index || !preset) return null;
  if (blocked) {
    return (
      <Text size="1" color="gray" mt="2" as="p">
        {blocked === 'district-count' && summary
          ? `Ensemble-based comparison available for complete ${summary.num_dists}-district plans`
          : 'Ensemble-based comparison available once all districts are drawn'}
      </Text>
    );
  }

  const presets = index.presets;
  const planCounts = new Set(presets.map(option => option.n_plans));
  const sizeText =
    planCounts.size === 1 ? ` of ${presets[0].n_plans.toLocaleString()} plans each` : '';
  const countText = presets.length === 1 ? 'one collection' : `${presets.length} collections`;

  return (
    <Flex direction="column" gap="1" mt="2">
      <Text size="1" as="p">
        Your plan is compared with {countText}
        {sizeText}, drawn by a computer for the same map.{' '}
        {presets.length > 1 &&
          'The collections differ in how strongly the computer prefers district boundaries that follow the lines of counties and of county subdivisions.'}
      </Text>
      {presets.map((option, position) => (
        <Flex key={option.key} align="start" gap="2">
          <SeriesSwatch
            color={ENSEMBLE_SERIES_COLORS[position % ENSEMBLE_SERIES_COLORS.length]}
            variant="fill"
          />
          <Text size="1">
            <strong>{option.label}</strong>
            {option.description ? ` ${option.description}.` : ''}
          </Text>
        </Flex>
      ))}
      <Link
        size="1"
        href="#"
        onClick={event => {
          event.preventDefault();
          openModal(null);
        }}
      >
        About these plans ▸
      </Link>
    </Flex>
  );
};
