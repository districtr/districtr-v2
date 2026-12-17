/**
 Port over from map events declared at: https://github.com/uchicago-dsi/districtr-components/blob/2e8f9e5657b9f0fd2419b6f3258efd74ae310f32/src/Districtr/Districtr.tsx#L230
 */
'use client';
import type {
  MapLayerMouseEvent,
  MapLayerTouchEvent,
  MapGeoJSONFeature,
  MapSourceDataEvent,
} from 'maplibre-gl';
import type {
  MapEvent,
  MapRef as MapLibreMap,
  MapRef,
  ViewStateChangeEvent,
} from 'react-map-gl/maplibre';
import {MapStore, useMapStore} from '@/app/store/mapStore';
import {useMapControlsStore} from '@/app/store/mapControlsStore';
import {useOverlayStore} from '@/app/store/overlayStore';
import {
  BLOCK_HOVER_LAYER_ID,
  BLOCK_HOVER_LAYER_ID_CHILD,
  BLOCK_POINTS_LAYER_ID,
  BLOCK_POINTS_LAYER_ID_CHILD,
  ZONE_LABEL_LAYER_LIST,
  INTERACTIVE_LAYERS,
  CANONICAL_LAYER_IDS,
  COUNTY_SOURCE_ID,
  BLOCK_SOURCE_ID,
} from '@constants/map/layerIds';
import {ACTIVE_TOOLS, type ActiveTool} from '@constants/map/tools';
import {ResetMapSelectState} from '@utils/events/handlers';
import GeometryWorker from '../GeometryWorker';
import {throttle} from 'lodash';
import {useTooltipStore} from '@/app/store/tooltipStore';
import {useAssignmentsStore} from '@/app/store/assignmentsStore';
import {useCoiAssignmentsStore} from '@/app/store/coiAssignmentsStore';
import {useToolbarStore} from '@/app/store/toolbarStore';
import {setHoverFeatures} from '../map/hoverFeatures';
import {filterFeatures} from '../map/filterFeatures';
import {maskOverlayArea, paintOverlayArea} from '../map/paintOverlayArea';
import {inspectOverlayArea} from '../map/inspectOverlayArea';
import {overlayIdOf} from '@constants/map/paintBy';
import {getBreakTarget} from '../map/breakTarget';
import {MAP_MODES} from '@constants/map/mode';
import {RENDERING_STATES} from '@constants/map/renderingState';
import {isBlocksTilesUrl} from '@constants/map/sources';
import {ACCESS_STATES} from '@constants/document/state';

export const AREA_SELECT_TOOLS: ActiveTool[] = [
  ACTIVE_TOOLS.BRUSH,
  ACTIVE_TOOLS.ERASER,
  ACTIVE_TOOLS.INSPECTOR,
];
export const POINT_SELECT_TOOLS: ActiveTool[] = [ACTIVE_TOOLS.SHATTER];
export const ALL_BRUSHING_TOOLS: ActiveTool[] = [...AREA_SELECT_TOOLS, ...POINT_SELECT_TOOLS];
export const TOOLTIP_TOOLS: ActiveTool[] = [ACTIVE_TOOLS.INSPECTOR];
export const MUTATION_TOOLS: ActiveTool[] = [
  ACTIVE_TOOLS.BRUSH,
  ACTIVE_TOOLS.ERASER,
  ACTIVE_TOOLS.SHATTER,
];

export const EMPTY_FEATURE_ARRAY: MapGeoJSONFeature[] = [];

/**
 * The clickable layer while selecting a paint-mask area. The built-in county
 * layer (COUNTY_SOURCE_ID sentinel) uses its always-on invisible fill layer;
 * overlays use their dedicated click layer.
 */
export const getSelectingClickLayer = (selectingLayerId: string) =>
  selectingLayerId === COUNTY_SOURCE_ID
    ? CANONICAL_LAYER_IDS.COUNTIES.FILL
    : `overlay-click-${selectingLayerId}`;
/*
 MapEvent handling; these functions are called by the event listeners in the MapComponent
 */

/**
 * Get the layer IDs to paint based on whether we have
 * a shatterable map (based on whether a child layer is
 * present) and the active tool. If the active tool is
 * shatter, we only want to paint the shatterable layer.
 *
 * @param child_layer - string | undefined | null, the child layer
 * @param activeTool - ActiveTool, the active tool
 * @returns string[], the layer IDs to paint
 */
function getLayerIdsToPaint(child_layer: string | undefined | null, activeTool: ActiveTool) {
  if (activeTool === ACTIVE_TOOLS.SHATTER) {
    return [BLOCK_HOVER_LAYER_ID];
  }

  return child_layer
    ? [
        BLOCK_POINTS_LAYER_ID,
        BLOCK_POINTS_LAYER_ID_CHILD,
        BLOCK_HOVER_LAYER_ID,
        BLOCK_HOVER_LAYER_ID_CHILD,
      ]
    : [BLOCK_POINTS_LAYER_ID, BLOCK_HOVER_LAYER_ID];
}

// Cached per-session: access level doesn't change after document load.
let _canMutate: boolean | null = null;
const canMutateAssignments = () => {
  if (_canMutate === null) {
    _canMutate = useMapStore.getState().mapDocument?.access === ACCESS_STATES.EDIT;
  }
  return _canMutate;
};
// Reset when document changes (called from subscription teardown / new document load).
// Store the unsubscribe so HMR can dispose the previous subscription; otherwise every
// dev-mode hot reload stacks another listener on top of the Zustand store.
const _canMutateUnsubscribe = useMapStore.subscribe(
  state => state.mapDocument,
  () => {
    _canMutate = null;
  }
);
if (typeof module !== 'undefined' && (module as any).hot) {
  (module as any).hot.dispose(() => {
    _canMutateUnsubscribe();
  });
}

/**
 * Break the clicked unit, or reopen it if it's already broken (the click is on
 * one of its blocks). From inside block view this jumps, leaving the current
 * unit broken: the units opened in one session heal together on exit
 * (exitBlockView), and those left behind at the next save. Returns whether the
 * click picked a unit.
 */
export const breakUnit = (features: MapGeoJSONFeature[]) => {
  const mapStore = useMapStore.getState();
  const {childToParent} =
    useMapControlsStore.getState().mapMode === MAP_MODES.COI
      ? useCoiAssignmentsStore.getState()
      : useAssignmentsStore.getState();
  const target = getBreakTarget(features, childToParent, mapStore.focusFeatures[0]?.id?.toString());
  if (!target) return false;
  if ('units' in target) {
    mapStore.handleShatter(target.units);
  } else if (!mapStore.mapLock) {
    // Reopening needs no fetch, but a break in flight still holds the map.
    mapStore.enterBlockView(target.parentId);
  }
  return true;
};

/**
 * In block view with Paint or Erase, the units and blocks under the pointer that a
 * click could move to, or undefined outside that state. Broken units drop out of the
 * unit layer here (filterFeatures skips parents that have blocks), so they're picked
 * by their blocks. Same filtering as picking a unit to break: not the brush's
 * paint-over or locked-zone rules (activeTool is Paint here), only units and blocks
 * in locked zones.
 */
const blockViewJumpCandidates = (e: MapLayerMouseEvent | MapLayerTouchEvent) => {
  const {activeTool, mapOptions} = useMapControlsStore.getState();
  if (
    (activeTool !== ACTIVE_TOOLS.BRUSH && activeTool !== ACTIVE_TOOLS.ERASER) ||
    !useMapStore.getState().captiveIds.size
  ) {
    return undefined;
  }
  const lockedAreas = useToolbarStore.getState().superDraw ? mapOptions.lockPaintedAreas : [];
  const {zoneAssignments} = useAssignmentsStore.getState();
  return filterFeatures({
    _features: e.target.queryRenderedFeatures(e.point, {
      layers: [BLOCK_HOVER_LAYER_ID, BLOCK_HOVER_LAYER_ID_CHILD],
    }),
    allowOutsideCaptiveIds: true,
    filterLocked: false,
    additionalFilters: [
      f => !lockedAreas.includes(zoneAssignments.get(f.id?.toString() || '') ?? null),
    ],
  });
};

/**
 * In block view, a Paint or Erase click outside the unit's blocks moves to
 * the clicked unit instead: it breaks an unbroken one, or reopens a broken
 * one, with the tool kept. Returns whether it did.
 */
export const breakClickedUnitFromBlockView = (e: MapLayerMouseEvent | MapLayerTouchEvent) => {
  const units = blockViewJumpCandidates(e);
  return units ? breakUnit(units) : false;
};

/**
 * The unit a click at the pointer would break or move to, to highlight instead of the
 * brush footprint: with Break, picked as its click picks (handleMapClick); with Paint or
 * Erase in block view, as breakClickedUnitFromBlockView picks, where it also sets a
 * crosshair (Break's comes from the container's cursor-shatter class). Using the
 * clicks' own rules keeps the highlight and the click in agreement. With Paint or Erase,
 * null (the brush's own hover applies) during a stroke or where a click would paint.
 */
export const breakTargetHover = (
  e: MapLayerMouseEvent | MapLayerTouchEvent
): MapGeoJSONFeature[] | null => {
  const {activeTool, paintFunction, isPainting, mapMode} = useMapControlsStore.getState();
  const {focusFeatures, mapDocument} = useMapStore.getState();
  const isBreak = activeTool === ACTIVE_TOOLS.SHATTER;
  const units = isBreak
    ? paintFunction(
        e.target,
        e,
        0,
        mapDocument?.child_layer
          ? [BLOCK_HOVER_LAYER_ID, BLOCK_HOVER_LAYER_ID_CHILD]
          : [BLOCK_HOVER_LAYER_ID]
      )
    : blockViewJumpCandidates(e);
  const {childToParent} =
    mapMode === MAP_MODES.COI ? useCoiAssignmentsStore.getState() : useAssignmentsStore.getState();
  const target = units && getBreakTarget(units, childToParent, focusFeatures[0]?.id?.toString());
  const canvas = e.target.getCanvas();
  const cursor = !isBreak && target ? 'crosshair' : '';
  if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
  if (!target || isPainting) return isBreak ? EMPTY_FEATURE_ARRAY : null;
  if ('units' in target) return target.units;
  // A broken unit lights up as its whole feature, not the block under the pointer.
  return [
    {
      id: target.parentId,
      source: BLOCK_SOURCE_ID,
      sourceLayer: mapDocument?.parent_layer,
      properties: {},
    } as unknown as MapGeoJSONFeature,
  ];
};

/** The Mask tool: the Mask by layer's area under the cursor (to hover or mask). */
export const maskAreaAt = (e: MapLayerMouseEvent | MapLayerTouchEvent) => {
  const {maskByLayerId} = useOverlayStore.getState();
  const layer = maskByLayerId && getSelectingClickLayer(maskByLayerId);
  if (!layer || !e.target.getLayer(layer)) return EMPTY_FEATURE_ARRAY;
  return e.target.queryRenderedFeatures(e.point, {layers: [layer]}).slice(0, 1);
};

/**
 * The Mask tool's map click and hover, shared by the districts and community
 * handlers. A Boundaries-row "Mask" picked while the tool is open (a pending
 * selectingLayerId) takes precedence: they return false and the caller's
 * one-shot selection path handles the event (MaskControls then follows the
 * new mask's layer).
 */
export const handleMaskToolClick = (e: MapLayerMouseEvent | MapLayerTouchEvent) => {
  const {selectingLayerId, maskByLayerId} = useOverlayStore.getState();
  if (selectingLayerId) return false;
  // Sets the mask, or moves it to the clicked area.
  const [area] = maskAreaAt(e);
  if (area && maskByLayerId) maskOverlayArea(e.target, maskByLayerId, String(area.id));
  return true;
};
export const handleMaskToolHover = (e: MapLayerMouseEvent | MapLayerTouchEvent) => {
  if (useOverlayStore.getState().selectingLayerId) return false;
  setHoverFeatures(maskAreaAt(e));
  useTooltipStore.getState().setTooltip(null);
  return true;
};

/** Paint by overlay area is a click tool for Paint/Erase: hover highlights the
 * area, a click paints it (paintOverlayArea), and there's no drag stroke. */
const isPaintingByArea = () => {
  const {activeTool, mapOptions} = useMapControlsStore.getState();
  return (
    (activeTool === ACTIVE_TOOLS.BRUSH || activeTool === ACTIVE_TOOLS.ERASER) &&
    !!overlayIdOf(mapOptions.paintBy)
  );
};

/** Inspect by overlay area: hover reads the area under the cursor roughly, a
 * click reads it exactly (inspectOverlayArea). */
const isInspectingByArea = () => {
  const {activeTool, mapOptions} = useMapControlsStore.getState();
  return activeTool === ACTIVE_TOOLS.INSPECTOR && !!overlayIdOf(mapOptions.paintBy);
};

export const handleFeatureSelection = (
  selectedFeatures: MapGeoJSONFeature[] | undefined,
  mapStore: MapStore,
  sourceLayer: string | undefined,
  mapRef: (MapLayerMouseEvent | MapLayerTouchEvent)['target'] | null
) => {
  const {activeTool, selectedZone, setIsPainting} = useMapControlsStore.getState();
  if (MUTATION_TOOLS.includes(activeTool) && !canMutateAssignments()) return;
  const {mutateZoneAssignments, ingestAccumulatedAssignments} = useAssignmentsStore.getState();
  switch (activeTool) {
    case ACTIVE_TOOLS.SHATTER:
      const documentId = mapStore.mapDocument?.document_id;
      if (documentId && selectedFeatures?.length) {
        breakUnit(selectedFeatures);
      }
      return;
    case ACTIVE_TOOLS.BRUSH:
    case ACTIVE_TOOLS.ERASER:
      if (sourceLayer && selectedFeatures && mapRef && mapStore) {
        // select on both the map object and the store
        mutateZoneAssignments(
          mapRef,
          selectedFeatures || [],
          activeTool === ACTIVE_TOOLS.BRUSH ? selectedZone : null
        );
        setIsPainting(false);
        // Click-paints run after mouseup has already flipped isPainting to false,
        // so the isPainting-subscription flush never fires for them — ingest directly.
        ingestAccumulatedAssignments();
      }
  }
};
/**
 * What happens when the map is clicked on; incomplete implementation
 * @param e - MapLayerMouseEvent | MapLayerTouchEvent, the event object
 * @param map - Map | null, the maplibre map instance
 */
export const handleMapClick = throttle((e: MapLayerMouseEvent | MapLayerTouchEvent) => {
  const mapRef = e.target;
  const mapStore = useMapStore.getState();
  const mapControls = useMapControlsStore.getState();
  const {selectingLayerId} = useOverlayStore.getState();
  const {activeTool, paintFunction, brushSize} = mapControls;
  const sourceLayer = mapStore.mapDocument?.parent_layer;
  let selectedFeatures: MapGeoJSONFeature[] | undefined = undefined;

  // Check for zone label click (for pinning comments)
  const zoneLabelFeatures = mapRef.queryRenderedFeatures(e.point, {
    layers: ZONE_LABEL_LAYER_LIST.filter(id => {
      try {
        return mapRef.getLayer(id);
      } catch {
        return false;
      }
    }),
  });

  if (zoneLabelFeatures.length > 0 && activeTool === ACTIVE_TOOLS.PAN) {
    const zone = zoneLabelFeatures[0].properties?.zone;
    if (zone !== undefined) {
      const hasDescription = !!mapStore.getZoneDescriptionForZone(zone);
      if (hasDescription) {
        useTooltipStore.getState().setZoneDescriptionModalZone(zone);
        return;
      }
    }
  }

  if (activeTool === ACTIVE_TOOLS.MASK && handleMaskToolClick(e)) return;
  if (selectingLayerId) {
    const features = mapRef.queryRenderedFeatures(e.point, {
      layers: [getSelectingClickLayer(selectingLayerId)],
    });
    if (features.length > 0) {
      maskOverlayArea(mapRef, selectingLayerId, String(features[0].id));
      setHoverFeatures(EMPTY_FEATURE_ARRAY);
    }
    return;
  }
  if (isInspectingByArea()) {
    const [area] = paintFunction(mapRef, e, 0) ?? [];
    if (area) inspectOverlayArea(mapRef, area, true);
    return;
  }
  if (isPaintingByArea()) {
    const [area] = paintFunction(mapRef, e, 0) ?? [];
    if (area && canMutateAssignments()) {
      paintOverlayArea(mapRef, area, features =>
        handleFeatureSelection(features, useMapStore.getState(), sourceLayer, mapRef)
      );
    }
    return;
  }
  if (breakClickedUnitFromBlockView(e)) return;
  if (POINT_SELECT_TOOLS.includes(activeTool)) {
    // Blocks too: a click on a broken unit's block reopens that unit.
    selectedFeatures = paintFunction(
      mapRef,
      e,
      0,
      mapStore.mapDocument?.child_layer
        ? [BLOCK_HOVER_LAYER_ID, BLOCK_HOVER_LAYER_ID_CHILD]
        : [BLOCK_HOVER_LAYER_ID]
    );
  } else if (AREA_SELECT_TOOLS.includes(activeTool)) {
    const paintLayers = getLayerIdsToPaint(mapStore.mapDocument?.child_layer, activeTool);
    // The inspector reads data everywhere, including locked areas.
    selectedFeatures = paintFunction(
      mapRef,
      e,
      brushSize,
      paintLayers,
      !TOOLTIP_TOOLS.includes(activeTool)
    );
  } else {
    // tbd, for pan mode - is there an info mode on click?
  }
  handleFeatureSelection(selectedFeatures, mapStore, sourceLayer, mapRef);
}, 25);

export const handleMapMouseUp = (e: MapLayerMouseEvent | MapLayerTouchEvent) => {
  const mapStore = useMapStore.getState();
  const mapControls = useMapControlsStore.getState();
  const activeTool = mapControls.activeTool;
  const isPainting = mapControls.isPainting;

  if ((activeTool === ACTIVE_TOOLS.BRUSH || activeTool === ACTIVE_TOOLS.ERASER) && isPainting) {
    // set isPainting to false
    mapControls.setIsPainting(false);
  }
  // Touch has no mouseleave/move-away to dismiss the paint tooltip, so it
  // would stick at the last finger position — clear it on lift.
  if ('touches' in e.originalEvent) {
    useTooltipStore.getState().setTooltip(null);
  }
};

// Cleanup for an in-flight middle-mouse pan; module-level so a second
// middle-click can never stack a duplicate listener pair.
let endMiddleMousePan: (() => void) | null = null;

export const handleMapMouseDown = (e: MapLayerMouseEvent | MapLayerTouchEvent) => {
  const mapRef = e.target;
  const mapControls = useMapControlsStore.getState();
  const activeTool = mapControls.activeTool;

  // A second finger means a pinch/two-finger gesture, never a paint stroke —
  // cancel any in-progress paint and let maplibre's touchZoomRotate handle it.
  if ('points' in e && e.points.length > 1) {
    mapControls.setIsPainting(false);
    return;
  }

  // Middle-mouse drag always pans the map, regardless of the active tool.
  const originalEvent = 'button' in e.originalEvent ? (e.originalEvent as MouseEvent) : null;
  if (originalEvent?.button === 1) {
    // Suppress the browser's middle-click autoscroll and any tool behavior.
    originalEvent.preventDefault();
    endMiddleMousePan?.();
    let last = originalEvent;
    const onMove = (me: MouseEvent) => {
      // A release outside the window never delivers a mouseup; the buttons
      // bitmask (4 = middle) tells us the drag ended, so end the pan here.
      if (!(me.buttons & 4)) {
        endMiddleMousePan?.();
        return;
      }
      mapRef.panBy([last.clientX - me.clientX, last.clientY - me.clientY], {animate: false});
      last = me;
    };
    const onUp = () => endMiddleMousePan?.();
    endMiddleMousePan = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      endMiddleMousePan = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
    return;
  }

  if (activeTool === ACTIVE_TOOLS.PAN) {
    // enable drag pan
    mapRef.dragPan.enable();
  } else if (isPaintingByArea()) {
    // A click tool: no stroke, and dragging pans.
    mapRef.dragPan.enable();
  } else if (activeTool === ACTIVE_TOOLS.BRUSH || activeTool === ACTIVE_TOOLS.ERASER) {
    if (!canMutateAssignments()) {
      mapRef.dragPan.enable();
      mapControls.setIsPainting(false);
      return;
    }
    // disable drag pan
    mapRef.dragPan.disable();
    mapControls.setIsPainting(true);
  }
};

export const handleMapMouseEnter = (e: MapLayerMouseEvent | MapLayerTouchEvent) => {
  const {activeTool, setIsPainting} = useMapControlsStore.getState();
  if (
    (activeTool !== ACTIVE_TOOLS.BRUSH && activeTool !== ACTIVE_TOOLS.ERASER) ||
    isPaintingByArea() ||
    !canMutateAssignments()
  )
    return;
  // check if mouse is down
  // if so, set is painting true
  // @ts-ignore this is the correct behavior but event types are incorrect
  if (e.originalEvent?.buttons === 1) {
    setIsPainting(true);
  }
};

export const handleMapMouseOver = (e: MapLayerMouseEvent | MapLayerTouchEvent) => {};

export const handleMapMouseLeave = (e: MapLayerMouseEvent | MapLayerTouchEvent) => {
  setTimeout(() => {
    setHoverFeatures(EMPTY_FEATURE_ARRAY);
    useTooltipStore.getState().setTooltip(null);
    useTooltipStore.getState().setZoneDescriptionTooltip(null);
  }, 125);
  useMapControlsStore.getState().setIsPainting(false);
};

export const handleMapMouseOut = (e: MapLayerMouseEvent | MapLayerTouchEvent) => {
  setTimeout(() => {
    setHoverFeatures(EMPTY_FEATURE_ARRAY);
    useTooltipStore.getState().setTooltip(null);
    useTooltipStore.getState().setZoneDescriptionTooltip(null);
  }, 250);
  useMapControlsStore.getState().setIsPainting(false);
};

export const handleMapMouseMove = throttle((e: MapLayerMouseEvent | MapLayerTouchEvent) => {
  const mapRef = e.target;
  const jumpHover = breakTargetHover(e);
  const mapStore = useMapStore.getState();
  const mapControls = useMapControlsStore.getState();

  const {mapOptions, activeTool, isPainting, paintFunction, brushSize} = mapControls;
  const {mapDocument} = mapStore;
  const {selectedZone} = mapControls;
  const {mutateZoneAssignments} = useAssignmentsStore.getState();
  const {selectingLayerId} = useOverlayStore.getState();
  const {setTooltip, setZoneDescriptionTooltip} = useTooltipStore.getState();
  const sourceLayer = mapDocument?.parent_layer;
  const paintLayers = getLayerIdsToPaint(
    // Boolean(mapStore.mapDocument?.child_layer && mapStore.captiveIds.size),
    mapStore.mapDocument?.child_layer,
    activeTool
  );

  // Check for zone label hover (for description tooltip)
  const zoneLabelFeatures = mapRef.queryRenderedFeatures(e.point, {
    layers: ZONE_LABEL_LAYER_LIST.filter(id => {
      try {
        return mapRef.getLayer(id);
      } catch {
        return false;
      }
    }),
  });

  if (zoneLabelFeatures.length > 0 && activeTool === ACTIVE_TOOLS.PAN) {
    const zone = zoneLabelFeatures[0].properties?.zone;
    if (zone !== undefined) {
      const hasDescription = !!mapStore.getZoneDescriptionForZone(zone);
      if (hasDescription) {
        setZoneDescriptionTooltip({
          zone,
          x: e.point.x,
          y: e.point.y,
        });
        setTooltip(null);
        return;
      }
    }
  }
  // Clear zone description tooltip if not hovering over zone label with descriptions
  setZoneDescriptionTooltip(null);

  const isBrushingTool = sourceLayer && ALL_BRUSHING_TOOLS.includes(activeTool);
  if (activeTool === ACTIVE_TOOLS.MASK && handleMaskToolHover(e)) return;
  if (selectingLayerId) {
    const features = mapRef.queryRenderedFeatures(e.point, {
      layers: [getSelectingClickLayer(selectingLayerId)],
    });
    if (features.length > 0) {
      setHoverFeatures([features[0]]);
      setTooltip(null);
    }
    return;
  }
  if (!isBrushingTool) {
    setHoverFeatures(EMPTY_FEATURE_ARRAY);
    setTooltip(null);
    return;
  }
  if (isPaintingByArea()) {
    setHoverFeatures(paintFunction(mapRef, e, brushSize) ?? EMPTY_FEATURE_ARRAY);
    setTooltip(null);
    return;
  }
  if (isInspectingByArea()) {
    const [area] = paintFunction(mapRef, e, 0) ?? [];
    setHoverFeatures(area ? [area] : EMPTY_FEATURE_ARRAY);
    if (!area) {
      setTooltip(null);
      return;
    }
    setTooltip({...e.point, data: []});
    inspectOverlayArea(mapRef, area, false);
    return;
  }

  // The inspector reads data everywhere, including locked areas.
  const selectedFeatures = paintFunction(
    mapRef,
    e,
    brushSize,
    paintLayers,
    !TOOLTIP_TOOLS.includes(activeTool)
  );
  // sourceCapabilities exists on the UIEvent constructor, which does not appear
  // properly tpyed in the default map events
  // https://developer.mozilla.org/en-US/docs/Web/API/UIEvent/sourceCapabilities
  // Maplibre touch events carry `points`/`lngLats` (not `touches`) — the
  // TouchEvent lives on originalEvent.
  const isTouchEvent =
    'touches' in e.originalEvent || (e.originalEvent as any)?.sourceCapabilities?.firesTouchEvents;
  // Keep updating while painting too, so the brush footprint follows the
  // cursor during a drag instead of freezing at the mousedown spot.
  if (isBrushingTool && !isTouchEvent) {
    setHoverFeatures(jumpHover ?? selectedFeatures ?? []);
  }
  const isMutationTool = activeTool === ACTIVE_TOOLS.BRUSH || activeTool === ACTIVE_TOOLS.ERASER;
  if (
    selectedFeatures &&
    isBrushingTool &&
    isPainting &&
    isMutationTool &&
    canMutateAssignments()
  ) {
    // selects in the map object; the store object
    // is updated in the mouseup event
    mutateZoneAssignments(
      mapRef,
      selectedFeatures,
      activeTool === ACTIVE_TOOLS.BRUSH ? selectedZone : null
    );
  }

  if (
    isBrushingTool &&
    selectedFeatures?.length &&
    (mapOptions.showPopulationTooltip || TOOLTIP_TOOLS.includes(activeTool))
  ) {
    setTooltip({
      ...e.point,
      data:
        mapOptions.showPopulationTooltip && !TOOLTIP_TOOLS.includes(activeTool)
          ? [
              {
                label: 'Total Pop',
                value: selectedFeatures.reduce(
                  (acc, curr) => acc + parseInt(curr.properties.total_pop_20),
                  0
                ),
              },
            ]
          : [],
    });
  } else {
    setTooltip(null);
  }
}, 5);

export const handleMapZoom = (e: ViewStateChangeEvent) => {};

export const handleMapIdle = (e: MapEvent) => {
  const mapDocument = useMapStore.getState().mapDocument;
  const currentZoom = e.target.getZoom();
  if (GeometryWorker && mapDocument) {
    GeometryWorker.setMaxParentZoom(currentZoom);
  }
};

export const handleMapMoveEnd = (e: ViewStateChangeEvent) => {
  // Remember the current viewport so switching between the edit/display/evaluate
  // views of the same map can restore it instead of re-fitting to the plan extent.
  const map = e?.target;
  if (!map?.getBounds) return;
  const b = map.getBounds();
  useMapControlsStore
    .getState()
    .setLastViewBounds([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
};

export const handleMapZoomEnd = (e: ViewStateChangeEvent) => {};

export const handleResetMapSelectState = (map: MapLibreMap | null) => {
  const mapStore = useMapStore.getState();
  const sourceLayer = mapStore.mapDocument?.parent_layer;
  if (sourceLayer) {
    ResetMapSelectState(map, mapStore, sourceLayer);
  } else {
    console.error('No source layer selected');
  }
};

// MapLibre suppresses the browser's right-click menu only while the map has a
// 'contextmenu' listener, so this no-op stays registered.
export const handleMapContextMenu = () => {};

export const handleDataLoad = (e: MapSourceDataEvent) => {
  const {mapDocument, setMapRenderingState} = useMapStore.getState();
  const {setStateFp} = useMapControlsStore.getState();
  const {tiles_s3_path, parent_layer} = mapDocument || {};
  if (
    !tiles_s3_path ||
    !parent_layer ||
    !isBlocksTilesUrl((e?.source as {url?: string})?.url, tiles_s3_path)
  )
    return;
  const tileData = e?.tile?.latestFeatureIndex;
  if (!tileData) return;
  if (!tileData.vtLayers) {
    tileData.loadVTLayers();
  }
  if (!mapDocument?.statefps) {
    const ft = e?.tile?.latestFeatureIndex?.vtLayers?.[parent_layer];
    const stateFipsSet = ft?.feature(0)?.properties?.path?.replace('vtd:', '')?.slice(0, 2);
    stateFipsSet && setStateFp(stateFipsSet);
  }
  setMapRenderingState(RENDERING_STATES.LOADED);
};

export const mapEventHandlers = {
  onClick: handleMapClick,
  onMouseUp: handleMapMouseUp,
  onMouseDown: handleMapMouseDown,
  onMouseEnter: handleMapMouseEnter,
  onMouseOver: handleMapMouseOver,
  onMouseLeave: handleMapMouseLeave,
  onMouseOut: handleMapMouseOut,
  onMouseMove: handleMapMouseMove,
  onZoom: handleMapZoom,
  onIdle: handleMapIdle,
  onMoveEnd: handleMapMoveEnd,
  onZoomEnd: handleMapZoomEnd,
  onContextMenu: handleMapContextMenu,
  onData: handleDataLoad,
  // The mouse handlers are typed for MapLayerTouchEvent too; wiring them here
  // is what makes touch painting work (maplibre does not synthesize
  // mousedown/mousemove for touch drags).
  onTouchStart: handleMapMouseDown,
  onTouchMove: handleMapMouseMove,
  onTouchEnd: handleMapMouseUp,
  onTouchCancel: handleMapMouseUp,
} as const;

export const handleWheelOrPinch = (e: MouseEvent | TouchEvent, map: MapRef | null) => {
  if (!map) return;
  // Both trackpad pinchn and mousewheel scroll (or two finger scroll)
  // are 'wheel' events, except in safari which has gesture events
  // The ctrlKey property is how most browsers indicate a pinch event
  // https://developer.mozilla.org/en-US/docs/Web/API/WheelEvent#browser_compatibility
  const wheelRate = e.ctrlKey ? 100 : 450;
  const zoomRate = e.ctrlKey ? 50 : 100;
  // TODO: Safari on iOS does not use this standard and needs additional cases
  // If the experience feels bad on mobile
  // if (map.scrollZoom._wheelZoomRate === 1 / wheelRate) return;
  // map.scrollZoom.setWheelZoomRate(1 / wheelRate);
  // map.scrollZoom.setZoomRate(1 / zoomRate);
};
export const mapContainerEvents = [{action: 'wheel', handler: handleWheelOrPinch}];
