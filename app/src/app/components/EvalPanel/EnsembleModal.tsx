'use client';
import {
  EnsembleModal as EnsembleModalDialog,
  ENSEMBLE_SERIES_COLORS,
} from '@components/EnsembleModal';
import type {EnsembleReference} from '@/app/hooks/useEnsembleReference';
import type {DocumentEvaluation} from '@utils/api/apiHandlers/getEvaluation';

/**
 * "About these plans": methodology, a walk through a hundred consecutive
 * plans, and a hundred plans drawn at random set against the whole run.
 *
 * The panel mounts this once and keeps it mounted, so everything the dialog
 * reads beyond what the panel already holds is fetched only while `open`.
 */
export interface EnsembleModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  moduleSlug: string;
  ensemble: EnsembleReference;
  /** The reader's own plan, which the dialog's charts mark. */
  evaluation?: DocumentEvaluation;
}

export const EnsembleModal: React.FC<EnsembleModalProps> = ({
  open,
  onOpenChange,
  moduleSlug,
  ensemble,
  evaluation,
}) => {
  const {preset, index} = ensemble;
  if (!preset || !index) return null;
  const position = Math.max(0, index.presets.indexOf(preset));
  return (
    <EnsembleModalDialog
      open={open}
      onOpenChange={onOpenChange}
      // An alias index names the module whose folder holds the preset's files.
      moduleSlug={preset.package ?? moduleSlug}
      presetKey={preset.key}
      presetLabel={preset.label}
      presetColor={ENSEMBLE_SERIES_COLORS[position % ENSEMBLE_SERIES_COLORS.length]}
      nPlans={preset.n_plans}
      presets={index.presets}
      onPresetChange={ensemble.selectPreset}
      evaluation={evaluation}
      analysis={preset.analysis}
      countyNote={index.county_note}
    />
  );
};
