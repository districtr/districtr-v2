'use client';
import React, {useEffect, useState} from 'react';
import {Button, DropdownMenu, Flex, Spinner, Text} from '@radix-ui/themes';
import {
  BarChartIcon,
  CaretDownIcon,
  CheckIcon,
  EyeOpenIcon,
  LockClosedIcon,
  MagicWandIcon,
  Pencil1Icon,
} from '@radix-ui/react-icons';
import {useRouter, useSearchParams} from 'next/navigation';
import {useMapStore} from '@store/mapStore';
import {useMapControlsStore} from '@/app/store/mapControlsStore';
import {MAP_MODES} from '@constants/map/mode';
import {routeForMode} from '@constants/document/routes';
import {ACCESS_STATES} from '@constants/document/state';
import {useEditableDocId} from '@/app/hooks/useEditableDocId';
import {useToolbarStore} from '@/app/store/toolbarStore';
import {useMapSaveStatus} from '@/app/hooks/useMapSaveStatus';
import {patchSharePlan} from '@/app/utils/api/apiHandlers/patchSharePlan';
import {editPath, evalPath} from '@/app/utils/map/editUrl';
import {idb} from '@/app/utils/idb/idb';
import {useUiHintStore} from '@/app/store/uiHintStore';
import {HelpTip, HELP_TIP_HOVER_DELAY} from '@components/HelpTip/HelpTip';

type ViewMode = 'draw' | 'superdraw' | 'display' | 'evaluate';

const MODE_META: Record<
  ViewMode,
  {label: string; Icon: React.ComponentType<{className?: string}>}
> = {
  draw: {label: 'Draw', Icon: Pencil1Icon},
  superdraw: {label: 'Super Draw', Icon: MagicWandIcon},
  display: {label: 'View', Icon: EyeOpenIcon},
  evaluate: {label: 'Evaluate', Icon: BarChartIcon},
};

const isDrawMode = (mode: ViewMode): mode is 'draw' | 'superdraw' =>
  mode === 'draw' || mode === 'superdraw';

/** A single mode option in the switcher menu. Owns its own icon/description so the
 * switcher template stays declarative. `locked` is the password-gated edit state.
 *
 * Super Draw's explanation is a text-only HelpTip: this row is a DropdownMenu.Item,
 * whose own pointer handling closes the hover card before the cursor can reach any
 * interactive content inside it (see the superDraw entry in helpTipContent). */
const ModeSwitcherItem: React.FC<{
  mode: ViewMode;
  isCurrent: boolean;
  disabled: boolean;
  disabledReason: string;
  locked: boolean;
  onSelect: () => void;
}> = ({mode, isCurrent, disabled, disabledReason, locked, onSelect}) => {
  const meta = MODE_META[mode];
  const Icon = locked ? LockClosedIcon : meta.Icon;
  // Guide target for the helper's mode pointers (see uiHintStore).
  const guiding = useUiHintStore(state => state.guideTargets[0] === `mode-${mode}`);
  const row = (
    <Flex
      align="center"
      justify="between"
      gap="4"
      width="100%"
      py="1"
      className={guiding ? 'ui-guide' : ''}
    >
      <Flex align="center" gap="3">
        <Icon className="size-4 shrink-0" />
        <Flex direction="column" gap="1">
          <Text size="2" weight="medium">
            {meta.label}
          </Text>
        </Flex>
      </Flex>
      {isCurrent && <CheckIcon className="shrink-0" />}
    </Flex>
  );
  return (
    <DropdownMenu.Item disabled={disabled} onSelect={onSelect}>
      {mode === 'superdraw' ? (
        <HelpTip tip="superDraw" openDelay={HELP_TIP_HOVER_DELAY} side="right">
          {row}
        </HelpTip>
      ) : (
        row
      )}
    </DropdownMenu.Item>
  );
};

/**
 * Google Docs–style view-mode switcher for the map topbar. Lets the user move
 * fluently between Editing, Display, and Evaluate for the current map.
 *
 * The three views are route-based: Edit uses the document_id (UUID); Display and
 * Evaluate use the public_id. A public_id is minted only when a map is shared, so
 * when an editor switches to Display/Evaluate on an unshared draft we transparently
 * mint a read-only public_id first (no prompt) and then navigate.
 */
export const ModeSwitcher: React.FC = () => {
  const router = useRouter();
  const mapDocument = useMapStore(state => state.mapDocument);
  const access = useMapStore(state => state.mapStatus?.access);
  const mutateMapDocument = useMapStore(state => state.mutateMapDocument);
  const setNotification = useMapStore(state => state.setNotification);
  const isEditing = useMapControlsStore(state => state.isEditing);
  const isEval = useMapControlsStore(state => state.isEval);
  const superDraw = useToolbarStore(state => state.superDraw);
  const setSuperDraw = useToolbarStore(state => state.setSuperDraw);
  const setPendingSuperDraw = useToolbarStore(state => state.setPendingSuperDraw);
  const mapMode = useMapControlsStore(state => state.mapMode);
  const editDocId = useEditableDocId();
  const {isOutdated, save} = useMapSaveStatus();
  const setViewTransition = useMapControlsStore(state => state.setViewTransition);
  const passwordUnlockable = useMapControlsStore(state => state.passwordUnlockable);
  const setPasswordUnlockable = useMapControlsStore(state => state.setPasswordUnlockable);
  const setPasswordPrompt = useMapStore(state => state.setPasswordPrompt);
  const setLoadingState = useMapStore(state => state.setLoadingState);
  const publicIdForLookup = useMapStore(state => state.mapDocument?.public_id ?? null);
  const pwParam = useSearchParams().get('pw');
  const [isMinting, setIsMinting] = useState(false);

  // A map is unlockable if the share link carries `?pw=true` or the document itself
  // reports an edit password (so a viewer who landed on the bare public URL still gets
  // the affordance). Remember it so it survives dismissing the prompt or switching views.
  const passwordRequired = mapDocument?.password_required;
  useEffect(() => {
    if (pwParam || passwordRequired) setPasswordUnlockable(true);
  }, [pwParam, passwordRequired, publicIdForLookup, setPasswordUnlockable]);

  // Mode-pointer guide: pulses this trigger, then the meant mode item.
  const [menuOpen, setMenuOpen] = useState(false);
  const guideTarget = useUiHintStore(state => state.guideTargets[0]);
  const advanceGuide = useUiHintStore(state => state.advanceGuide);
  const cancelGuide = useUiHintStore(state => state.cancelGuide);
  const handleMenuOpenChange = (open: boolean) => {
    setMenuOpen(open);
    if (open) {
      advanceGuide('mode-switcher');
    } else if (guideTarget?.startsWith('mode-') && guideTarget !== 'mode-switcher') {
      // Closed without selecting: end the guide rather than pulse an unmounted item.
      cancelGuide();
    }
  };

  // No map loaded yet (e.g. the empty "start here" landing) — nothing to switch.
  if (!mapDocument) return null;

  const currentMode: ViewMode = isEval
    ? 'evaluate'
    : isEditing
      ? superDraw
        ? 'superdraw'
        : 'draw'
      : 'display';
  // COI has no evaluation route/view.
  const modes: ViewMode[] =
    mapMode === MAP_MODES.COI
      ? ['draw', 'superdraw', 'display']
      : ['draw', 'superdraw', 'display', 'evaluate'];
  const prefix = routeForMode(mapMode);

  const publicId = mapDocument.public_id ?? null;
  const canEdit = access === ACCESS_STATES.EDIT;
  const isUnlockable = passwordUnlockable;
  // Edit is reachable but gated behind a password (no local copy): show the unlock
  // affordance instead of routing straight into the editor.
  const editLocked = !editDocId && isUnlockable;

  const targetFor = (mode: ViewMode): string | null => {
    switch (mode) {
      case 'draw':
      case 'superdraw':
        return editDocId ? editPath(prefix, editDocId, publicId) : null;
      case 'display':
        return publicId ? `/${prefix}/${publicId}` : null;
      case 'evaluate':
        return publicId ? evalPath(prefix, publicId) : null;
    }
  };

  const isDisabled = (mode: ViewMode): boolean => {
    if (mode === currentMode) return false;
    if (isDrawMode(mode)) return !editDocId && !isUnlockable;
    // display / evaluate: available once a public_id exists; otherwise only an
    // editor can reach them (we mint a public_id on the fly).
    if (publicId) return false;
    return !canEdit;
  };

  const disabledReasonFor = (mode: ViewMode): string =>
    isDrawMode(mode) ? "You don't have edit access" : 'Unavailable for this map';

  /** Editor switching to display/evaluate on an unshared draft: mint a read-only
   * public_id, persist it, and return the freshly-resolved target route. */
  const mintAndResolve = async (mode: 'display' | 'evaluate'): Promise<string | null> => {
    if (!editDocId) return null;
    setIsMinting(true);
    try {
      const resp = await patchSharePlan({
        document_id: editDocId,
        password: null,
        access_type: ACCESS_STATES.READ,
      });
      if (!resp.ok) {
        setNotification({message: resp.error.detail, importance: 2, type: 'error'});
        return null;
      }
      const newPublicId = resp.response.public_id;
      mutateMapDocument({public_id: newPublicId});
      // Persist so reloads and the My-Maps list reflect the new public_id.
      const nextDoc = useMapStore.getState().mapDocument;
      if (nextDoc) idb.updateIdbDocumentMetadata(nextDoc);
      return mode === 'evaluate' ? evalPath(prefix, newPublicId) : `/${prefix}/${newPublicId}`;
    } finally {
      setIsMinting(false);
    }
  };

  const handleSelect = async (mode: ViewMode) => {
    if (mode === currentMode || isDisabled(mode)) return;
    // Draw / Super Draw: same edit route, different client-side toolset flag.
    // setSuperDraw handles backing out of super-only tools/settings on exit.
    if (isDrawMode(mode)) {
      // Only flip (and persist) the mode once we can actually enter the editor —
      // a cancelled password prompt must not leave superDraw switched on.
      if (isEditing || editDocId) {
        setSuperDraw(mode === 'superdraw');
      }
      // Already editing: pure client toggle, no navigation.
      if (isEditing) return;
      // Route straight in when we hold the UUID; otherwise unlock with a password.
      if (editDocId) {
        router.push(editPath(prefix, editDocId, publicId));
      } else if (isUnlockable) {
        // Remember which draw mode was requested so a successful unlock lands
        // in it; the password modal clears this on cancel without persisting.
        setPendingSuperDraw(mode === 'superdraw');
        setPasswordPrompt(true);
      }
      return;
    }
    // Persist any pending edits first so the read-only view reflects the latest map.
    // Show the transition overlay up front so the auto-save is visible — LoadingOverlay
    // renders it as "Saving changes…" while the save runs, then the normal transition.
    // Leaving from block view: heal its units first (the open one too) and save, even
    // when nothing else changed, so the view never shows a unit left broken with all
    // its blocks in one district.
    const inBlockView = canEdit && useMapStore.getState().captiveIds.size > 0;
    if (inBlockView) useMapStore.getState().exitBlockView();
    const needsSave = (isOutdated || inBlockView) && canEdit;
    if (needsSave) {
      // Reset the destination's load flags first so the transition overlay isn't
      // immediately cleared (useViewTransition clears it once data is "ready"), then
      // show it while the save runs — LoadingOverlay renders it as "Saving changes…".
      setLoadingState('publicSourceLoaded', false);
      setLoadingState('metricsLoaded', false);
      setViewTransition(mode);
      // No "Map saved" toast when the heal was the only change.
      await save(false, {silent: !isOutdated});
    }
    let target = targetFor(mode);
    if (!target && canEdit) {
      target = await mintAndResolve(mode);
    }
    if (!target) {
      if (needsSave) setViewTransition(null);
      return;
    }
    // Reset the destination's load flags and start the transition, then navigate
    // immediately so it spans the real load and only clears once the destination
    // view's data has loaded (see LoadingOverlay / useViewTransition). Evaluate
    // shows its overlay; Display opens directly behind an invisible click guard.
    setLoadingState('publicSourceLoaded', false);
    setLoadingState('metricsLoaded', false);
    setViewTransition(mode);
    router.push(target);
  };

  const CurrentIcon = MODE_META[currentMode].Icon;

  return (
    // Non-modal so clicks on other helper pointers aren't swallowed by the
    // modal dismiss layer.
    <DropdownMenu.Root open={menuOpen} onOpenChange={handleMenuOpenChange} modal={false}>
      {/* HelpTip wraps DropdownMenu.Trigger (not the reverse): HelpTip's own
          HoverCard.Trigger and DropdownMenu.Trigger both need asChild to reach the
          real Button underneath — chained asChild forwarding handles that (each
          layer forwards props it doesn't own down to its child), but only in this
          order. Reversed, DropdownMenu.Trigger's click-to-open props would land on
          HelpTip itself, which doesn't know to forward them anywhere. */}
      <HelpTip tip="modeSwitcher" openDelay={HELP_TIP_HOVER_DELAY}>
        <DropdownMenu.Trigger>
          <Button
            variant="surface"
            color="gray"
            size="2"
            className={`cursor-pointer transition-shadow hover:shadow-md ${
              guideTarget === 'mode-switcher' ? 'ui-guide' : ''
            }`}
            disabled={isMinting}
            aria-label="Switch view"
          >
            {isMinting ? <Spinner size="1" /> : <CurrentIcon />}
            {/* Icon-only on phones; the dropdown spells out the modes. */}
            <span className="hidden md:inline">Mode: {MODE_META[currentMode].label}</span>
            <CaretDownIcon />
          </Button>
        </DropdownMenu.Trigger>
      </HelpTip>
      <DropdownMenu.Content
        sideOffset={6}
        className="min-w-[var(--radix-dropdown-menu-trigger-width)]"
      >
        {modes.map(mode => (
          <ModeSwitcherItem
            key={mode}
            mode={mode}
            isCurrent={mode === currentMode}
            disabled={isDisabled(mode)}
            disabledReason={disabledReasonFor(mode)}
            locked={isDrawMode(mode) && editLocked}
            onSelect={() => {
              advanceGuide(`mode-${mode}`);
              handleSelect(mode);
            }}
          />
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
};
