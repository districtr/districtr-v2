import React, {useState, useRef, useEffect} from 'react';
import {useMapStore} from '@store/mapStore';
import {useMapControlsStore} from '@/app/store/mapControlsStore';
import {EVAL_TRANSITION_STEPS, EVAL_STEP_DURATION_MS} from './EvalTransitionOverlay';
import {queryClient} from '@utils/api/queryClient';
import {PUBLIC_DISTRICTS_QUERY_PREFIX} from '@utils/api/apiHandlers/getPublicDistricts';
import {EVALUATION_QUERY_PREFIX} from '@utils/api/apiHandlers/getEvaluation';

// Safety cap for when a load signal never arrives.
const MAX_TRANSITION_MS = 15000;
// Longer cap while stats/evaluation is still fetching (backend gives up at 120s).
const MAX_IN_FLIGHT_MS = 120_000;
const isViewDataFetching = () =>
  queryClient.isFetching({queryKey: PUBLIC_DISTRICTS_QUERY_PREFIX}) > 0 ||
  queryClient.isFetching({queryKey: EVALUATION_QUERY_PREFIX}) > 0;

/**
 * Drives the view transition overlay. Animates the evaluate step sequence and clears
 * the overlay only once the destination view's data has actually loaded — display
 * waits for the map source, evaluate also waits for the metrics — so users never see
 * a blank map. Evaluate keeps a minimum "speed bump" duration, and a max timeout
 * guarantees the overlay can never stick.
 *
 * Returns the current transition (or null) and the active eval step for rendering.
 */
export const useViewTransition = () => {
  const viewTransition = useMapControlsStore(state => state.viewTransition);
  const setViewTransition = useMapControlsStore(state => state.setViewTransition);
  const publicSourceLoaded = useMapStore(state => state.loadingStates.publicSourceLoaded);
  const metricsLoaded = useMapStore(state => state.loadingStates.metricsLoaded);
  const [step, setStep] = useState(0);
  const [minElapsed, setMinElapsed] = useState(false);
  // Mirror viewTransition into a ref so the data-ready effect can read the latest
  // value without depending on it — it only needs to re-run when the load flags change.
  const viewTransitionRef = useRef(viewTransition);
  viewTransitionRef.current = viewTransition;

  // Per transition: animate the eval steps, enforce the minimum duration, and arm
  // the safety timeout.
  useEffect(() => {
    if (!viewTransition) return;
    setStep(0);
    setMinElapsed(false);
    const isEval = viewTransition === 'evaluate';
    const minMs = isEval ? EVAL_TRANSITION_STEPS.length * EVAL_STEP_DURATION_MS : 0;
    const minTimer = setTimeout(() => setMinElapsed(true), minMs);
    let maxTimer = setTimeout(() => {
      if (isViewDataFetching()) {
        maxTimer = setTimeout(() => setViewTransition(null), MAX_IN_FLIGHT_MS - MAX_TRANSITION_MS);
      } else {
        setViewTransition(null);
      }
    }, MAX_TRANSITION_MS);
    const stepTimer = isEval
      ? setInterval(
          () => setStep(prev => Math.min(prev + 1, EVAL_TRANSITION_STEPS.length - 1)),
          EVAL_STEP_DURATION_MS
        )
      : undefined;
    return () => {
      clearTimeout(minTimer);
      clearTimeout(maxTimer);
      if (stepTimer) clearInterval(stepTimer);
    };
  }, [viewTransition, setViewTransition]);

  // Back to the editor mid-switch (browser Back): the destination never finishes
  // loading, so drop the transition instead of holding the editor until the cap.
  const isEditing = useMapControlsStore(state => state.isEditing);
  const wasEditing = useRef(isEditing);
  useEffect(() => {
    if (isEditing && !wasEditing.current && viewTransitionRef.current) setViewTransition(null);
    wasEditing.current = isEditing;
  }, [isEditing, setViewTransition]);

  // Clear once the destination view's data is loaded and the minimum has elapsed.
  useEffect(() => {
    if (!minElapsed || !viewTransitionRef.current) return;
    const dataReady =
      viewTransitionRef.current === 'evaluate'
        ? publicSourceLoaded && metricsLoaded
        : publicSourceLoaded;
    if (dataReady) setViewTransition(null);
  }, [minElapsed, publicSourceLoaded, metricsLoaded, setViewTransition]);

  return {viewTransition, step};
};
