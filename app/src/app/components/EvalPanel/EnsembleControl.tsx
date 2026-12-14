'use client';
import {Link, Text} from '@radix-ui/themes';
import {useEnsembleStore} from '@store/ensembleStore';
import type {EnsembleReference} from '@/app/hooks/useEnsembleReference';

/**
 * What the panel compares this plan against, in one sentence, with the way
 * into the dialog that explains the collections.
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
    <Text size="1" as="p" mt="2">
      Your plan is compared with {countText}
      {sizeText}, drawn by a computer for the same map.{' '}
      <Link
        href="#"
        onClick={event => {
          event.preventDefault();
          openModal(null);
        }}
      >
        About these plans ▸
      </Link>
    </Text>
  );
};
