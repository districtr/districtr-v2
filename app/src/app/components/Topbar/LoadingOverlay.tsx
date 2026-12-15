'use client';
import React from 'react';
import {Flex, Spinner, Text} from '@radix-ui/themes';
import {useIsFetching} from '@tanstack/react-query';
import {useMapStore} from '@store/mapStore';
import {useMapControlsStore} from '@store/mapControlsStore';
import {MapPill} from '@components/Map/MapPill';
import {PUBLIC_DISTRICTS_QUERY_PREFIX} from '@utils/api/apiHandlers/getPublicDistricts';
import {EvalTransitionOverlay} from './EvalTransitionOverlay';
import {useViewTransition} from './useViewTransition';

// Delay before showing the loading/lock overlay so quick operations don't flash.
const BUSY_SHOW_DELAY_MS = 150;

/** Full-screen busy card: a spinner with a short message. */
const OverlayCard: React.FC<{message: string}> = ({message}) => (
  <div
    className="fixed inset-0 z-[100000] flex items-center justify-center bg-white/90 backdrop-blur-sm"
    role="status"
    aria-live="polite"
  >
    <Flex
      direction="column"
      align="center"
      gap="3"
      className="rounded-xl border border-gray-200 bg-white px-8 py-6 shadow-xl"
    >
      <Spinner size="3" />
      <Text size="2" weight="medium">
        {message}
      </Text>
    </Flex>
  </div>
);

/**
 * "Loading map…" pill over the map while View mode loads: during a switch into it,
 * and while a view link opened directly fetches its document and district stats.
 * Rendered by the map pages (not the root overlay) so it sits over the map, not the
 * sidebar.
 */
export const ViewLoadingPill: React.FC = () => {
  const switching = useMapControlsStore(state => state.viewTransition === 'display');
  const viewMode = useMapControlsStore(state => !state.isEditing && !state.isEval);
  const documentLoading = useMapStore(state => state.loadingStates.documentLoading);
  const publicSourceLoaded = useMapStore(state => state.loadingStates.publicSourceLoaded);
  // Only the first load: a background refetch keeps the drawn districts on screen.
  const statsLoading =
    useIsFetching({queryKey: PUBLIC_DISTRICTS_QUERY_PREFIX}) > 0 && !publicSourceLoaded;
  if (!switching && !(viewMode && (documentLoading || statsLoading))) return null;
  return (
    <div role="status" aria-live="polite">
      <MapPill icon={<Spinner />}>Loading map…</MapPill>
    </div>
  );
};

/** Returns true only once `active` has been true continuously for `delayMs`. */
function useDelayed(active: boolean, delayMs: number) {
  const [shown, setShown] = React.useState(false);
  React.useEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return shown;
}

/**
 * Root-mounted overlay for every "map busy" state, in priority order:
 *  1. View transition into Evaluate — themed step sequence.
 *  2. View transition into Display — no card: the view opens directly and fills in
 *     as it loads, with ViewLoadingPill over the map. An invisible guard holds clicks
 *     until the map's data arrives, so nothing is edited mid-navigation.
 *  3. Operation lock (save / revert / reset / copy / conflict resolution) — shows
 *     the lock reason.
 *  4. Document loading — generic "Loading map" while a document fetch is in flight,
 *     in the editor and Evaluate. View mode opens without it, from a link too.
 *
 * The Evaluate transition shows immediately (intentional); loading/lock states wait
 * a beat so quick operations don't flash. Replaces the legacy MapLockShade.
 */
export const LoadingOverlay: React.FC = () => {
  const {viewTransition, step} = useViewTransition();
  const mapLock = useMapStore(state => state.mapLock);
  const documentLoading = useMapStore(state => state.loadingStates.documentLoading);

  // View mode has nothing to protect while its document loads, so it shows the
  // page filling in rather than a card.
  const viewMode = useMapControlsStore(state => !state.isEditing && !state.isEval);

  // Silent locks (background autosave) block edits but never show the overlay.
  const busy = Boolean(mapLock?.isLocked && !mapLock.silent) || (documentLoading && !viewMode);
  const showBusy = useDelayed(busy, BUSY_SHOW_DELAY_MS);

  // Auto-save kicked off by a mode switch: the transition is already active, so surface
  // the save explicitly and immediately (skipping the busy delay below).
  if (viewTransition && mapLock?.isLocked && !mapLock.silent) {
    return <OverlayCard message="Saving changes…" />;
  }
  if (viewTransition === 'evaluate') {
    return <EvalTransitionOverlay activeStep={step} />;
  }
  if (viewTransition === 'display') {
    return <div className="fixed inset-0 z-[100000] cursor-progress" aria-hidden />;
  }
  // Silent locks (background autosave) keep the page-wide interaction guard the
  // visible card used to provide — otherwise topbar/sidebar edits landing while
  // the save PUT is in flight get clobbered by its completion handlers — just
  // without rendering anything. Shown immediately: it's invisible, so the
  // anti-flash delay below doesn't apply. Autosaves while contiguity is live take
  // no lock, so they skip this guard (SaveOptions.unlocked, ADR 0075).
  if (mapLock?.isLocked && mapLock.silent) {
    return <div className="fixed inset-0 z-[100000] cursor-not-allowed" aria-hidden />;
  }
  if (showBusy) {
    return <OverlayCard message={mapLock?.reason || 'Loading map…'} />;
  }
  return null;
};
