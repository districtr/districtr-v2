'use client';
import React, {useState} from 'react';
import {Button, DropdownMenu, Spinner, Text} from '@radix-ui/themes';
import {CaretDownIcon, MixIcon} from '@radix-ui/react-icons';
import {useMapStore} from '@store/mapStore';
import {useUiHintStore} from '@store/uiHintStore';
import {ANONYMOUS_DOCUMENT_ID} from '@/app/constants/document/limits';
import {ACCESS_STATES} from '@constants/document/state';
import {DocumentMetadata} from '@utils/api/apiHandlers/types';
import {SaveShareModal} from '../Toolbar/SaveShareModal/SaveShareModal';
import {ColorChangeModal} from '../Toolbar/ColorChangeModal';
import {ReorderDistrictsModal} from '../Toolbar/ReorderDistrictsModal';
import {useMapControlsStore} from '@store/mapControlsStore';
import {MAP_MODES} from '@constants/map/mode';
import {useDraftStatusHelperDismissal} from '@components/sidebar/DraftStatusHelper';
import {fetchWithSession} from '@utils/api/session';
import {HelpTip, HELP_TIP_HOVER_DELAY} from '@components/HelpTip/HelpTip';
import {useMapSaveStatus} from '@/app/hooks/useMapSaveStatus';
import {useMapMetadata} from '@/app/hooks/useMapMetadata';
import {canSubmitDraft, getDraftSubmission} from '@/app/utils/draftSubmissions';
import {useDraftSubmissionStore} from '@store/draftSubmissionStore';
import {useFeatureFlag} from '@store/featureFlagStore';

// Shortest time the export notice stays up, so a fast export can still be read.
const EXPORT_NOTICE_MIN_MS = 1500;

/** Consolidated "Map actions" menu for the editor topbar: share, export,
 * district colors, and reset in one dropdown. Saving lives in the topbar SaveButton;
 * Visual settings sit next to the toolbar (sidebar or mobile dock). */
export const MapActionsDropdown: React.FC<{
  handleMetadataChange: (updates: Partial<DocumentMetadata>) => Promise<void>;
}> = ({handleMetadataChange}) => {
  const [modal, setModal] = useState<'share' | 'colors' | 'reorder' | null>(null);
  const isCommunityMode = useMapControlsStore(state => state.mapMode) === MAP_MODES.COI;
  const reorderFlag = useFeatureFlag('reorderDistricts');
  const mapDocument = useMapStore(state => state.mapDocument);
  const access = useMapStore(state => state.mapStatus?.access);
  const handleReset = useMapStore(state => state.handleReset);
  const setNotification = useMapStore(state => state.setNotification);
  const exporting = useMapStore(state => state.exportInProgress);
  const setExportInProgress = useMapStore(state => state.setExportInProgress);
  const {save} = useMapSaveStatus();
  // Maps started from a portal carry a draft submission. Once the map is
  // ready to share, the user can submit from here as well as from Map
  // Details, so declining the prompt doesn't hide the action.
  const draftStatus = useMapMetadata()?.draft_status;
  const draftSubmission = getDraftSubmission(mapDocument?.document_id);
  const openSubmitPrompt = useDraftSubmissionStore(state => state.openPrompt);
  const showSubmitToPortal =
    access === ACCESS_STATES.EDIT && canSubmitDraft(draftSubmission, draftStatus);

  const notifyExportFailed = (reason: string) =>
    setNotification({
      importance: 2,
      type: 'error',
      message: 'Exporting this map failed. Please try again in a moment.',
      id: `export-failed-${exportId}-${reason}`,
    });

  // Defer past the dropdown's close so Radix doesn't leave pointer-events:none
  // stuck on the body when a dialog opens from onSelect.
  const openModal = (which: 'share' | 'colors' | 'reorder') => setTimeout(() => setModal(which), 0);

  // "Share your map" guide: pulses this trigger, then the Share item.
  const guideTarget = useUiHintStore(state => state.guideTargets[0]);
  const advanceGuide = useUiHintStore(state => state.advanceGuide);
  const cancelGuide = useUiHintStore(state => state.cancelGuide);
  const {dismissed: guideDismissed, restore: restoreGuide} = useDraftStatusHelperDismissal();
  const handleMenuOpenChange = (open: boolean) => {
    if (open) {
      advanceGuide('map-actions');
    } else if (guideTarget === 'map-actions-share') {
      // Closed without selecting: end the guide rather than pulse an unmounted item.
      cancelGuide();
    }
  };

  // Export works for view-only users too: the backend resolves a public_id the same
  // as a document UUID, so fall back to the public_id when the loaded doc is the
  // anonymous read-only copy.
  const exportId =
    mapDocument?.document_id && mapDocument.document_id !== ANONYMOUS_DOCUMENT_ID
      ? mapDocument.document_id
      : mapDocument?.public_id;

  const downloadExport = async (exportType: string) => {
    if (!exportId || exporting) return;
    setExportInProgress(true);
    const startedAt = Date.now();
    let handedOver = false;
    try {
      handedOver = await runExport(exportType);
    } finally {
      // Held long enough to read when the file arrives fast; a failure clears
      // at once so the notice doesn't sit beside the error.
      const remaining = EXPORT_NOTICE_MIN_MS - (Date.now() - startedAt);
      if (handedOver && remaining > 0) await new Promise(r => setTimeout(r, remaining));
      setExportInProgress(false);
    }
  };

  /** Resolves true once the file is handed to the browser. */
  const runExport = async (exportType: string): Promise<boolean> => {
    if (!exportId) return false;
    // Save first so the export reflects local edits — but only for editors.
    // On failure just abort: handlePutAssignments already surfaced
    // it (conflict modal or error toast), so a toast here would double-notify.
    if (access === ACCESS_STATES.EDIT) {
      const saveResponse = await save();
      if (!saveResponse.ok) return false;
    }
    // Fetch via the session-aware client (plain anchor navigation can't attach
    // the X-Districtr-Session header) and save the blob through a transient
    // anchor. The backend names the file "{public_id}_{ExportType}_{timestamp}.{ext}"
    // (exports/main.py) — public_id is numeric (no underscores), so splitting
    // on the first "_" cleanly separates it from the "{ExportType}_{timestamp}.{ext}"
    // suffix, which is always kept as-is. The public_id prefix is swapped for the
    // user's own plan name when set; dropped entirely (not replaced) when not.
    try {
      const response = await fetchWithSession(
        `${process.env.NEXT_PUBLIC_API_URL}/api/document/${exportId}/export?export_type=${exportType}`
      );
      if (!response.ok) {
        notifyExportFailed(`${response.status}`);
        return false;
      }
      const backendFilename = response.headers
        .get('Content-Disposition')
        ?.match(/filename="?([^";]+)"?/)?.[1];
      const underscoreIndex = backendFilename?.indexOf('_') ?? -1;
      const suffix =
        backendFilename && underscoreIndex >= 0
          ? backendFilename.slice(underscoreIndex + 1)
          : (backendFilename ?? `${exportType}.${exportType.toLowerCase()}`);
      const planName = mapDocument?.map_metadata?.name?.trim();
      const safeName = planName
        ? planName
            .replace(/[^a-zA-Z0-9-_ ]/g, '')
            .trim()
            .replace(/\s+/g, '-')
        : '';
      const filename = safeName ? `${safeName}_${suffix}` : suffix;
      const url = URL.createObjectURL(await response.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      return true;
    } catch (e) {
      console.error('Export failed', e);
      notifyExportFailed('network');
      return false;
    }
  };

  return (
    <>
      <DropdownMenu.Root onOpenChange={handleMenuOpenChange}>
        {/* HelpTip wraps DropdownMenu.Trigger (not the reverse) — see ModeSwitcher.tsx
            for why the order matters (chained asChild forwarding). */}
        <HelpTip tip="mapActions" openDelay={HELP_TIP_HOVER_DELAY}>
          <DropdownMenu.Trigger>
            <Button
              variant="surface"
              color="gray"
              size="2"
              className={`cursor-pointer relative transition-shadow hover:shadow-md ${
                guideTarget === 'map-actions' ? 'ui-guide' : ''
              }`}
              data-testid="map-actions-trigger"
            >
              {exporting ? <Spinner /> : <MixIcon />}
              {/* Icon-only on phones to keep the topbar to one row. */}
              <span className="hidden md:inline">Map actions</span>
              <CaretDownIcon />
            </Button>
          </DropdownMenu.Trigger>
        </HelpTip>
        <DropdownMenu.Content
          sideOffset={6}
          className="min-w-[var(--radix-dropdown-menu-trigger-width)]"
        >
          <DropdownMenu.Item
            className={`cursor-pointer ${guideTarget === 'map-actions-share' ? 'ui-guide' : ''}`}
            disabled={!mapDocument?.document_id}
            data-testid="share-button"
            onSelect={() => {
              advanceGuide('map-actions-share');
              openModal('share');
            }}
          >
            Share map
          </DropdownMenu.Item>
          {showSubmitToPortal && (
            <DropdownMenu.Item
              className="cursor-pointer"
              data-testid="submit-to-portal"
              onSelect={() => {
                const id = mapDocument?.document_id;
                // Defer past the dropdown's close, like openModal above: opening
                // the dialog synchronously makes it restore the dropdown's
                // pointer-events:none on the body, freezing the map editor.
                if (id) setTimeout(() => openSubmitPrompt(id), 0);
              }}
            >
              Submit to portal
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Sub>
            <DropdownMenu.SubTrigger disabled={!exportId || exporting}>
              Export assignments
            </DropdownMenu.SubTrigger>
            <DropdownMenu.SubContent>
              <DropdownMenu.Item
                className="cursor-pointer"
                onSelect={() => downloadExport('BlockAssignmentsCSV')}
              >
                Block assignments (CSV)
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="cursor-pointer"
                onSelect={() => downloadExport('DistrictsGeoJSON')}
              >
                District boundaries (GeoJSON)
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="cursor-pointer"
                onSelect={() => downloadExport('DistrictsShapefile')}
              >
                District boundaries (Shapefile)
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="cursor-pointer"
                onSelect={() => downloadExport('EvaluationJSON')}
              >
                Evaluation metrics (JSON)
              </DropdownMenu.Item>
            </DropdownMenu.SubContent>
          </DropdownMenu.Sub>
          {!isCommunityMode && (
            <DropdownMenu.Item
              className="cursor-pointer"
              disabled={!mapDocument?.document_id || access === ACCESS_STATES.READ}
              onSelect={() => openModal('colors')}
            >
              Customize district colors
            </DropdownMenu.Item>
          )}
          {!isCommunityMode && reorderFlag && (
            <DropdownMenu.Item
              className="cursor-pointer"
              disabled={!mapDocument?.document_id || access === ACCESS_STATES.READ}
              onSelect={() => openModal('reorder')}
            >
              Reorder districts
            </DropdownMenu.Item>
          )}
          {guideDismissed && (
            <DropdownMenu.Item
              className="cursor-pointer"
              onSelect={restoreGuide}
              data-testid="show-map-guide"
            >
              Show hints
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Separator />
          <DropdownMenu.Sub>
            <DropdownMenu.SubTrigger
              disabled={!mapDocument?.document_id || access === ACCESS_STATES.READ}
            >
              Reset map
            </DropdownMenu.SubTrigger>
            <DropdownMenu.SubContent>
              <Text size="2" className="w-[50vw] max-w-60 p-3">
                Are you sure? This will reset all zone assignments, broken geographies and district
                labels. <b>Resetting your map cannot be undone.</b>
              </Text>
              <DropdownMenu.Item onClick={handleReset} color="red">
                Reset map
              </DropdownMenu.Item>
            </DropdownMenu.SubContent>
          </DropdownMenu.Sub>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <SaveShareModal
        open={modal === 'share'}
        onClose={() => setModal(null)}
        handleMetadataChange={handleMetadataChange}
      />
      <ColorChangeModal open={modal === 'colors'} onClose={() => setModal(null)} />
      <ReorderDistrictsModal open={modal === 'reorder'} onClose={() => setModal(null)} />
    </>
  );
};
