'use client';
import type {MapGeoJSONFeature} from 'maplibre-gl';
import type {MapRef} from 'react-map-gl/maplibre';
import {exposeStoreToWindow} from './exposeToWindow';
import {colorScheme as DefaultColorScheme} from '@constants/colors';
import {ACTIVE_TOOLS} from '@constants/map/tools';
import type {MapFeatureInfo} from '@constants/map/mapEvents';
import {
  Community,
  DistrictrMap,
  DocumentObject,
  DocumentMetadata,
  StatusObject,
  DocumentComment,
} from '@utils/api/apiHandlers/types';
import type * as maplibregl from 'maplibre-gl';
import type {MutableRefObject} from 'react';
import {QueryObserverResult} from '@tanstack/react-query';
import {resetZoneColors} from '@utils/map/resetZoneColors';
import {setZones} from '@utils/map/setZones';
import {blockTilesReady, requestBlockTiles} from '@utils/map/blockTiles';
import {checkIfSameZone} from '@utils/map/checkIfSameZone';
import {FALLBACK_NUM_COMMUNITIES} from '@/app/constants/document/limits';
import {
  aliasesForCount,
  cleanZoneLabel,
  uniqueZoneLabel,
  normalizeZoneOrder,
  renumberedAliases,
  renumberingForOrder,
  swapsToDropLastRows,
} from '../utils/zoneLabels';
import {MAP_TYPES} from '@constants/document/types';
import {BLOCK_SOURCE_ID} from '../constants/map/layerIds';
import {padBbox, queryRenderedGeoIdBounds} from '../utils/map/fitBounds';
import {createWithDevWrapperAndSubscribe} from './middlewares';
import GeometryWorker from '../utils/GeometryWorker';
import {nanoid} from 'nanoid';
import {useUnassignFeaturesStore} from './unassignedFeatures';
import {useOverlayStore} from './overlayStore';
import {demographyService} from '../utils/demography/demographyService';
import {useDemographyStore} from './demography/demographyStore';
import {extendColorArray} from '../utils/colors';
import {getChildEdges} from '../utils/api/apiHandlers/getChildEdges';
import {selectShownTool, DEFAULT_MAP_OPTIONS, useMapControlsStore} from './mapControlsStore';
import {useAssignmentsStore} from './assignmentsStore';
import {useCoiAssignmentsStore} from './coiAssignmentsStore';
import {patchUpdateReset} from '../utils/api/apiHandlers/patchUpdateReset';
import {idb} from '../utils/idb/idb';
import {MAP_MODE_DEFAULT_OPTIONS} from '@/app/constants/map/mapModeDefaults';
import {
  DEFAULT_COMMUNITY_DESCRIPTION,
  getNextCommunityName,
  getHighestCommunityId,
  getNextCommunityId,
  getNextUnusedCommunityColor,
  normalizeCommunities,
  removeCommunityAndShiftRenderOrder,
  sortCommunitiesByRenderOrder,
  syncCoiColorsToColorScheme,
} from '../utils/communities';
import {temporalManager} from '../utils/temporal';
import {MAP_MODES} from '@constants/map/mode';
import {APP_LOADING_STATES, type AppLoadingState, ACCESS_STATES} from '@constants/document/state';
import {RENDERING_STATES, type RenderingState} from '@constants/map/renderingState';
import {MAP_ROUTES} from '@constants/document/routes';

const resolveNumCommunities = (
  mapDocument: DocumentObject | null | undefined,
  fallbackDocument?: DocumentObject | null
) => {
  return Math.max(
    0,
    mapDocument?.community_metadata_list?.length ??
      fallbackDocument?.community_metadata_list?.length ??
      mapDocument?.num_communities ??
      fallbackDocument?.num_communities ??
      FALLBACK_NUM_COMMUNITIES
  );
};

const sanitizeCommunityDescription = (
  description: string | undefined,
  maxLength: number,
  fallback = DEFAULT_COMMUNITY_DESCRIPTION
) => (description?.trim() || fallback).slice(0, maxLength);

/** Keep only the first comment per zone; drop later duplicates. */
const deduplicateCommentsByZone = (
  comments: DocumentComment[]
): {deduplicated: DocumentComment[]; hadDuplicates: boolean} => {
  const seen = new Set<number>();
  const deduplicated: DocumentComment[] = [];
  for (const c of comments) {
    if (c.zone == null || !seen.has(c.zone)) {
      deduplicated.push(c);
      if (c.zone != null) seen.add(c.zone);
    }
  }
  return {deduplicated, hadDuplicates: deduplicated.length < comments.length};
};

const MISSING_DESCRIPTION_COMMENT_INDEX = -1;
// How long a shatter waits for the block tiles before it gives up and says so.
const BLOCK_TILES_TIMEOUT_MS = 20_000;
const trimCommentText = (text?: string | null) => (text ?? '').trim();

const syncCommunityDescriptionComment = ({
  comments,
  communityId,
  currentDescription,
  nextDescription,
  descriptionCommentId,
}: {
  comments: DocumentComment[];
  communityId: number;
  currentDescription: string;
  nextDescription: string;
  descriptionCommentId?: string | null;
}) => {
  let nextDescriptionCommentId = descriptionCommentId ?? null;
  const currentDescriptionText = currentDescription.trim();
  const nextDescriptionText = nextDescription.trim();
  let descriptionCommentIndex = MISSING_DESCRIPTION_COMMENT_INDEX;

  if (nextDescriptionCommentId !== null) {
    descriptionCommentIndex = comments.findIndex(
      comment => comment.comment_id === nextDescriptionCommentId
    );
  }

  if (descriptionCommentIndex === MISSING_DESCRIPTION_COMMENT_INDEX) {
    descriptionCommentIndex = comments.findIndex(
      comment =>
        comment.zone === communityId && trimCommentText(comment.text) === currentDescriptionText
    );

    // Failed to find an existing comment for the description, so we need to create one
    if (descriptionCommentIndex === MISSING_DESCRIPTION_COMMENT_INDEX) {
      const newCommentId = crypto.randomUUID();
      return {
        comments: [
          ...comments,
          {comment_id: newCommentId, zone: communityId, text: nextDescription},
        ],
        descriptionCommentId: newCommentId,
        changed: true,
      };
    }

    nextDescriptionCommentId = comments[descriptionCommentIndex].comment_id ?? null;
  }

  const currentComment = comments[descriptionCommentIndex];
  if (
    currentComment.zone === communityId &&
    trimCommentText(currentComment.text) === nextDescriptionText
  ) {
    return {
      comments,
      descriptionCommentId: nextDescriptionCommentId,
      changed: false,
    };
  }

  return {
    comments: comments.map((comment, index) =>
      index === descriptionCommentIndex
        ? {...comment, zone: communityId, text: nextDescription}
        : comment
    ),
    descriptionCommentId: nextDescriptionCommentId,
    changed: true,
  };
};

/**
 * Boolean loading/rendering trackers that drive the global LoadingOverlay and view
 * transitions. Each is owned by the component that produces it:
 *  - documentLoading: a document fetch is in flight (useDocumentWithSync).
 *  - publicSourceLoaded: the view page's map data has loaded (PublicSource for district
 *    plans; useDocumentWithSync's assignment ingest for community maps).
 *  - metricsLoaded: the evaluation metrics have loaded (EvalPanel).
 */
export interface LoadingStates {
  documentLoading: boolean;
  publicSourceLoaded: boolean;
  metricsLoaded: boolean;
}

export const DEFAULT_LOADING_STATES: LoadingStates = {
  documentLoading: false,
  publicSourceLoaded: false,
  metricsLoaded: false,
};

export interface MapStore {
  // LOAD AND RENDERING STATE TRACKING
  appLoadingState: AppLoadingState;
  setAppLoadingState: (state: MapStore['appLoadingState']) => void;
  mapRenderingState: RenderingState;
  setMapRenderingState: (state: MapStore['mapRenderingState']) => void;
  loadingStates: LoadingStates;
  setLoadingState: <K extends keyof LoadingStates>(key: K, value: LoadingStates[K]) => void;
  // MAP CANVAS REF AND CONTROLS
  getMapRef: () => maplibregl.Map | undefined;
  setMapRef: (map: MutableRefObject<MapRef | null>) => void;
  mapLock: {
    isLocked: boolean;
    reason: string;
    // Silent locks (background autosave) still block edits but skip the overlay.
    silent?: boolean;
  } | null;
  setMapLock: (lock: MapStore['mapLock']) => void;
  notification: {
    message?: string;
    importance?: 1 | 2 | 3; // 1: dialog, 2: toast, 3: silent
    type?: 'error' | 'notification' | 'success'; // default 'notification'
    id?: string;
  };
  setNotification: (notification: MapStore['notification']) => void;
  showSaveConflictModal: boolean;
  setShowSaveConflictModal: (show: boolean) => void;
  // MAP DOCUMENT
  mapDocument: DocumentObject | null;
  updated: {
    metadata: boolean;
    comments: boolean;
  };
  setMapDocument: (mapDocument: DocumentObject) => void;
  flushMapState: boolean;
  initiateFlushMapState: () => Promise<void>;
  mutateMapDocument: (mapDocument: Partial<DocumentObject>) => void;
  clearUpdatedChanges: () => void;
  /** Clear all editor-derived state when leaving the editor. Nulls mapDocument so
   * re-opening the same map fully re-initializes instead of hitting setMapDocument's
   * "same document" early-return (which is what left save state, the catalog
   * "current" badge, and zone-number labels stale across sessions). */
  resetMapState: () => void;
  mapStatus: StatusObject | null;
  setMapStatus: (mapStatus: Partial<StatusObject>) => void;
  /** Set the district count. Lowering it removes the panel's last rows, with
   * their assignments. */
  setNumDistricts: (numDistricts: number) => void;
  numCommunities: number;
  communities: Community[];
  setNumCommunities: (numCommunities: number) => void;
  setCommunities: (communities: Community[]) => void;
  addCommunity: (options?: {name?: string; description?: string; color?: string}) => void;
  updateCommunity: (
    communityId: number,
    options: {name?: string; description?: string; color?: string}
  ) => void;
  removeCommunity: (communityId: number) => void;

  // ZONE DESCRIPTIONS
  pinnedDescriptionZone: number | null;
  setPinnedDescriptionZone: (zone: number | null) => void;
  setZoneDescription: (zone: number, text: string) => void;
  clearZoneDescription: (zone: number) => void;
  getZoneDescriptionForZone: (zone: number) => DocumentComment | null;
  getZonesWithDescriptions: () => number[];

  // DISTRICT LABELS / PANEL ORDER
  /** Set (or reset to its number, with a blank name) a district's label. A
   * label another district already shows gets a _2, _3, … suffix. */
  setZoneAlias: (zone: number, alias: string) => void;
  /** Reorder the districts (`order`: current district numbers, first row first)
   * by renumbering them: row i becomes district i + 1. Assignments, labels,
   * descriptions, locks and focus move with each district; colors stay with the
   * rows, so a district takes the color of the row it lands on. */
  reorderZones: (order: number[]) => void;
  /** Merge into map_metadata as a local edit: marks the map unsaved, writes
   * IndexedDB, and saves with the next PUT /api/assignments. */
  editMapMetadata: (patch: Partial<DocumentMetadata>) => void;

  // PUBLIC-VIEW DISTRICT HOVER (evaluation panel stat rows -> map highlight)
  /** Zone IDs currently focused via useDistrictHover, so the map can dim every
   * other district and its label while one is hovered. */
  hoveredPublicZones: string[];
  /** What the focused districts have in common, shown on the map; null for none. */
  hoveredPublicZonesLabel: string | null;
  setHoveredPublicZones: (zones: string[], label?: string) => void;
  // True while an export is saved, built and downloaded, before the browser
  // receives the file; drives the topbar spinner and the map's progress pill.
  exportInProgress: boolean;
  setExportInProgress: (exporting: boolean) => void;

  // SHATTERING
  /**
   * A subset of IDs that a user is working on in a focused view.
   * When shattering, the view focuses on only the parent area,
   * and painting only occurs on the captive IDs.
   * Map render effects in `mapRenderSubs` -> `_applyFocusFeatureState`
   * Feature logic in `helpers` -> `getFeaturesInBbox`
   */
  captiveIds: Set<string>;
  /**
   * Leave the captive blocks view and return to the default painting mode.
   * Heals every unit opened since block view was entered whose blocks share one
   * zone (jumping between units leaves them broken until here).
   * @param {boolean} lock - On exit, optionally lock the features
   */
  exitBlockView: (lock?: boolean) => void;
  /**
   * Open the block view of an already-broken unit: its blocks become the
   * captive IDs, and the map fits to the unit. Shared by a fresh break
   * (handleShatter) and reopening a unit broken earlier.
   */
  enterBlockView: (parentId: string) => Promise<void>;
  /**
   * Handles the business logic of fetching the child edges from the backend,
   * breaking the parent into its children, and then entering a focused work mode
   * to draw on just those areas.
   *
   * This function performs the following steps:
   * 1. Checks if there are any features to shatter.
   * 2. If features exist, it locks the map to prevent further modifications.
   * 3. Determines if the specified features are already shattered.
   * 4. If not, it sends a request to the backend to shatter the parent feature.
   * 5. Updates the state with the new child features and prepares the map for focused editing.
   *
   * @param {string} document_id - The ID of the document associated with the parent feature.
   * @param {Array<Partial<MapGeoJSONFeature>} features - An array of features to be shattered. Each feature should contain at least an ID and geometry.
   *
   * TODO: Multiple break/shatter is not yet implemented.
   */
  handleShatter: (features: Array<Partial<MapGeoJSONFeature>>) => void;
  /** The data half of a break, with no block view: fetch the units' child
   * edges in one call, record the shatter state, and give each block its
   * parent's assignment, once the block tiles are in view. Pauses the undo
   * recorder (the next ingest makes the break plus its paint one undo step).
   * Returns the edges, or null after notifying on failure (or silently if the
   * user left the plan meanwhile). The caller owns the map lock. */
  breakUnits: (
    geoids: string[]
  ) => Promise<Array<{parent_path: string; child_path: string}> | null>;
  // LOCK
  // TODO: Refactor to something like this
  // featureStates: {
  //   locked: Array<MapFeatureInfo>,
  //   hovered: Array<MapFeatureInfo>,
  //   focused: Array<MapFeatureInfo>,
  //   highlighted: Array<MapFeatureInfo>
  // },
  // setFeatureStates: (
  //   features: Array<MapFeatureInfo>,
  //   state: keyof MapStore['featureStates'],
  //   action: "add" | "remove" | "toggle"
  // ) => void,
  // FOCUS
  /**
   * Parent IDs that a user is working on in break mode.
   * Map render effects in `mapRenderSubs` -> `_applyFocusFeatureState`
   */
  focusFeatures: Array<MapFeatureInfo>;
  handleReset: () => void;

  // user id
  userID: string | null;
  setUserID: () => void;

  mapName: () => string | undefined;
  mapMetadata: DocumentObject['map_metadata'];
  updateMetadata: (metadata: Partial<DocumentMetadata>) => void;
  // SHARE MAP
  passwordPrompt: boolean;
  setPasswordPrompt: (prompt: boolean) => void;
  password: string | null;
  setPassword: (password: string | null | undefined) => void;
}

// Units opened in the current block view session, healed together on exit (and
// before each save, for those left behind).
// Not store state: nothing renders from it.
const blockViewParents = new Set<string>();

/**
 * Heals the units this block view session left behind, so a save never stores a unit
 * still broken with all its blocks in one zone. Leaves the open unit alone (healing it
 * would close block view under the user); leaving block view heals that one.
 */
export const healBlockViewParentsBeforeSave = () => {
  const openParentId = useMapStore.getState().focusFeatures[0]?.id?.toString();
  const parentIds = new Set(Array.from(blockViewParents).filter(id => id !== openParentId));
  if (!parentIds.size) return;
  const isCoi = useMapControlsStore.getState().mapMode === MAP_MODES.COI;
  const store = isCoi ? useCoiAssignmentsStore : useAssignmentsStore;
  // A heal drops staged paint, so mid-stroke this waits for the next save.
  if (store.getState().accumulatedAssignments.size) return;
  if (isCoi) {
    useCoiAssignmentsStore.getState().healParentsIfAllChildrenInSameCommunities(parentIds);
  } else {
    const {pendingShatterUndoState} = useAssignmentsStore.getState();
    if (!healSameZoneParents(parentIds)) return;
    // The heal clears the session's pending undo snapshot; keep it so undo still
    // returns to before the session's first break.
    useAssignmentsStore.setState({pendingShatterUndoState});
  }
  const {parents} = store.getState().shatterIds;
  parentIds.forEach(id => !parents.has(id) && blockViewParents.delete(id));
};

// The district heal writes a new timestamp even when nothing heals, so pass it only
// units that will. Returns whether any did.
const healSameZoneParents = (parentIds: Iterable<string>) => {
  const {zoneAssignments, parentToChild} = useAssignmentsStore.getState();
  const healable = new Set(
    Array.from(parentIds).filter(id => {
      const children = parentToChild.get(id);
      return !!children?.size && checkIfSameZone(children, zoneAssignments).shouldHeal;
    })
  );
  if (!healable.size) return false;
  useAssignmentsStore
    .getState()
    .healParentsIfAllChildrenInSameZone({_parentIds: healable}, 'state');
  return true;
};

/**
 * Undo/redo restores assignments but not block view, and can land where it no longer
 * fits: the open unit's break undone (block view would trap paint on blocks that are
 * gone), or, outside block view, a unit a session left broken with all its blocks in one
 * zone. Leaves block view for the first and heals the second. Heals record no undo step,
 * so redo still works.
 */
export const syncBlockViewAfterUndoRedo = () => {
  const {focusFeatures, exitBlockView} = useMapStore.getState();
  const openParentId = focusFeatures[0]?.id?.toString();
  const isCoi = useMapControlsStore.getState().mapMode === MAP_MODES.COI;
  const store = isCoi ? useCoiAssignmentsStore : useAssignmentsStore;
  const {parents} = store.getState().shatterIds;
  if (openParentId) {
    if (!parents.has(openParentId)) exitBlockView();
  } else if (isCoi) {
    useCoiAssignmentsStore.getState().healParentsIfAllChildrenInSameCommunities();
  } else {
    healSameZoneParents(parents);
  }
};

const initialLoadingState =
  typeof window !== 'undefined' &&
  (window.location.pathname.startsWith(`/${MAP_ROUTES.DISTRICTS}/`) ||
    window.location.pathname.startsWith(`/${MAP_ROUTES.COI}/`))
    ? APP_LOADING_STATES.LOADING
    : APP_LOADING_STATES.INITIALIZING;

export const useMapStore = createWithDevWrapperAndSubscribe<MapStore>('Districtr Map Store')(
  (set, get) => ({
    appLoadingState: initialLoadingState,
    setAppLoadingState: appLoadingState => set({appLoadingState}),
    mapRenderingState: RENDERING_STATES.INITIALIZING,
    setMapRenderingState: mapRenderingState => set({mapRenderingState}),
    loadingStates: {...DEFAULT_LOADING_STATES},
    setLoadingState: (key, value) =>
      set(state => ({loadingStates: {...state.loadingStates, [key]: value}})),
    captiveIds: new Set<string>(),

    exitBlockView: (lock: boolean = false) => {
      const {focusFeatures} = get();
      const {healParentsIfAllChildrenInSameZone} = useAssignmentsStore.getState();
      const {healParentsIfAllChildrenInSameCommunities} = useCoiAssignmentsStore.getState();
      const {setMapOptions, mapMode} = useMapControlsStore.getState();
      const focusedParentId = focusFeatures?.[0]?.id?.toString();
      const parentIds = new Set(blockViewParents);
      if (focusedParentId) parentIds.add(focusedParentId);
      blockViewParents.clear();

      // Commit any paint still staged in accumulatedAssignments before healing:
      // the heal below reads zoneAssignments and discards the staged map, so an
      // unflushed click-paint would otherwise be reverted and lost.
      if (mapMode === MAP_MODES.COI) {
        useCoiAssignmentsStore.getState().ingestAccumulatedAssignments();
      } else {
        useAssignmentsStore.getState().ingestAccumulatedAssignments();
      }

      set({
        captiveIds: new Set<string>(),
        focusFeatures: [],
      });
      setMapOptions({mode: 'default'});

      if (mapMode === MAP_MODES.COI) {
        healParentsIfAllChildrenInSameCommunities(parentIds.size ? parentIds : undefined);
      } else {
        healParentsIfAllChildrenInSameZone(parentIds.size ? {_parentIds: parentIds} : {}, 'state');
      }
      // Paint by blocks: Paint/Erase go back to picking the next unit to break.
      useMapControlsStore.getState().syncBlockPicking();
      // Resume the temporal recorder regardless of mode.
      temporalManager.resume(mapMode);
    },

    getMapRef: () => undefined,

    setMapRef: mapRef => {
      set({
        getMapRef: () => mapRef.current?.getMap(),
        appLoadingState:
          initialLoadingState === APP_LOADING_STATES.INITIALIZING
            ? APP_LOADING_STATES.LOADED
            : get().appLoadingState,
      });
    },

    mapLock: null,

    setMapLock: mapLock => set({mapLock}),

    notification: {},

    setNotification: notification => set({notification}),

    showSaveConflictModal: false,

    setShowSaveConflictModal: show => set({showSaveConflictModal: show}),

    mapDocument: null,

    numCommunities: FALLBACK_NUM_COMMUNITIES,

    communities: normalizeCommunities({
      count: FALLBACK_NUM_COMMUNITIES,
      colorScheme: DefaultColorScheme,
    }),

    updated: {
      metadata: false,
      comments: false,
    },

    setMapDocument: mapDocument => {
      const currentMapDocument = get().mapDocument;
      const {resetZoneAssignments} = useAssignmentsStore.getState();
      const mapControlsState = useMapControlsStore.getState();

      const idIsSame = currentMapDocument?.document_id === mapDocument.document_id;
      const accessIsSame = currentMapDocument?.access === mapDocument.access;
      const documentIsSame = idIsSame && accessIsSame;
      // Same underlying plan across a view switch (edit↔display↔evaluate). public_id
      // is unique per plan, so a match means the user is just changing how they view
      // the same map — preserve their current viewport instead of re-fitting.
      const sameMapAcrossViews =
        !!currentMapDocument &&
        mapDocument.public_id != null &&
        currentMapDocument.public_id === mapDocument.public_id;
      const preservedBounds =
        sameMapAcrossViews && mapControlsState.lastViewBounds
          ? mapControlsState.lastViewBounds
          : mapDocument.extent;
      const bothHaveData =
        typeof currentMapDocument?.updated_at === 'string' &&
        typeof mapDocument?.updated_at === 'string';
      const remoteIsNewer =
        bothHaveData && currentMapDocument.updated_at! < mapDocument.updated_at!;
      if (documentIsSame && !remoteIsNewer) {
        return;
      }

      if (currentMapDocument?.tiles_s3_path !== mapDocument.tiles_s3_path) {
        GeometryWorker?.clear();
      }
      GeometryWorker?.resetZones();
      demographyService.clear();
      resetZoneAssignments();
      useDemographyStore.getState().clear();
      useUnassignFeaturesStore.getState().reset();
      // A different map is loading: drop the previous map's retained editable id so it
      // can't enable Edit (or route to the wrong editor) for the new map. Same-map view
      // switches (edit↔display↔evaluate) keep it so Edit stays reachable.
      if (!sameMapAcrossViews) {
        mapControlsState.setEditableDocId(null);
      }

      let newStateFipsSet: Set<string> = new Set();
      if (mapDocument.statefps) {
        newStateFipsSet = new Set(mapDocument.statefps);
      } else if (
        currentMapDocument?.parent_layer &&
        mapDocument?.parent_layer &&
        currentMapDocument.parent_layer === mapDocument.parent_layer
      ) {
        newStateFipsSet = new Set(mapControlsState.mapOptions.stateFipsSet);
      }

      const numCommunities = resolveNumCommunities(
        mapDocument,
        idIsSame ? currentMapDocument : undefined
      );
      const existingCommunities = normalizeCommunities({
        communities:
          mapDocument.community_metadata_list ??
          (idIsSame ? currentMapDocument?.community_metadata_list : null),
        count: numCommunities,
        colorScheme: mapDocument.color_scheme ?? DefaultColorScheme,
      });

      // If the color scheme does not cover all zones, extend it
      let colorScheme = mapDocument.color_scheme ?? DefaultColorScheme;
      const maxZoneCountForColors = Math.max(
        mapDocument.num_districts ?? 0,
        getHighestCommunityId(existingCommunities),
        numCommunities
      );
      if (maxZoneCountForColors > colorScheme.length) {
        colorScheme = extendColorArray(colorScheme, maxZoneCountForColors);
      }
      const communities = normalizeCommunities({
        communities: existingCommunities,
        count: numCommunities,
        colorScheme,
      });
      // Only community maps mirror community colors back into the scheme —
      // districts maps get a fallback phantom community whose frozen default
      // color would otherwise clobber customized district colors on every
      // mutate (the "custom colors don't save" bug).
      if (mapDocument.map_type === MAP_TYPES.COMMUNITY) {
        colorScheme = syncCoiColorsToColorScheme(communities, colorScheme);
      }

      useMapControlsStore.setState({
        mapOptions: {
          ...DEFAULT_MAP_OPTIONS,
          ...MAP_MODE_DEFAULT_OPTIONS[mapControlsState.mapMode],
          bounds: preservedBounds,
          stateFipsSet: newStateFipsSet,
          // Locks follow the plan across edit/display/evaluate switches; a different
          // map starts unlocked and restores its own saved locks below.
          lockPaintedAreas: sameMapAcrossViews ? mapControlsState.mapOptions.lockPaintedAreas : [],
        },
        // A fresh map (not just switching edit/display/eval views of the same
        // one) opens on the hand; a blank one switches to the brush once its
        // data loads (demographyStore's updateData knows when it's blank).
        // mapOptions resets paintBy to units, so a Paint-by-blocks pick goes
        // back to plain Paint or Erase.
        activeTool:
          mapDocument.access === ACCESS_STATES.EDIT && sameMapAcrossViews
            ? selectShownTool(mapControlsState)
            : ACTIVE_TOOLS.PAN,
        selectedZone: communities[0]?.id ?? mapControlsState.selectedZone,
        sidebarPanels: ['population'],
        focusedZones: [],
        showFocusedOnly: false,
        isPainting: false,
        // Drop a remembered viewport when loading a different map so a fresh map
        // fits to its extent; keep it across same-map view switches.
        lastViewBounds: sameMapAcrossViews ? mapControlsState.lastViewBounds : null,
        // Likewise clear the unlockable flag for a different map (re-derived from
        // the `?pw=true` share link by the view switcher).
        passwordUnlockable: sameMapAcrossViews ? mapControlsState.passwordUnlockable : false,
        isEditing: mapDocument.access === ACCESS_STATES.EDIT,
      });

      const documentId = mapDocument.document_id;
      if (mapDocument.access === ACCESS_STATES.EDIT && documentId) {
        // Restored in plain Draw too, which ignores them until Super Draw is back.
        idb.getZoneLocks(documentId).then(zones => {
          // Skip if another map loaded meanwhile or the user locked something already.
          const {mapOptions} = useMapControlsStore.getState();
          if (
            zones.length &&
            get().mapDocument?.document_id === documentId &&
            !mapOptions.lockPaintedAreas.length
          ) {
            useMapControlsStore.setState({mapOptions: {...mapOptions, lockPaintedAreas: zones}});
            useMapControlsStore.getState().selectUnlockedZone();
          }
        });
      }

      useAssignmentsStore.getState().resetShatterState();
      blockViewParents.clear();

      // Deduplicate zone descriptions — legacy docs may have >1 description per zone,
      // which causes save failures since the backend enforces a per-zone limit.
      const rawComments = mapDocument.document_comments || [];
      const {deduplicated, hadDuplicates} = deduplicateCommentsByZone(rawComments);

      const cleanedMapDocument = {
        ...mapDocument,
        num_communities: numCommunities,
        community_metadata_list: communities,
        color_scheme: colorScheme,
        ...(hadDuplicates ? {document_comments: deduplicated} : {}),
      };

      set({
        mapDocument: cleanedMapDocument,
        numCommunities,
        communities,
        mapStatus: {
          access: mapDocument.access,
          genesis: mapDocument.genesis,
          token: mapDocument.token,
          password: mapDocument.password,
        },
        captiveIds: new Set(),
        focusFeatures: [],
        mapLock: null,
        // Fresh document load: drop any stale "unsaved changes" markers so the save
        // indicator doesn't falsely flag a just-loaded doc as dirty.
        updated: {metadata: false, comments: false},
        appLoadingState:
          mapDocument?.genesis === 'copied'
            ? APP_LOADING_STATES.LOADED
            : APP_LOADING_STATES.INITIALIZING,
        mapRenderingState:
          mapDocument.tiles_s3_path === currentMapDocument?.tiles_s3_path
            ? RENDERING_STATES.LOADED
            : RENDERING_STATES.LOADING,
      });

      // Persist cleaned comments to IDB so stale duplicates don't resurface
      if (hadDuplicates && mapDocument.document_id) {
        const ts = new Date().toISOString();
        idb.updateIdbDocumentMetadata(cleanedMapDocument, ts);
      }
    },

    flushMapState: false,

    initiateFlushMapState: async () => {
      set({flushMapState: true});
      // wait for 50ms
      // This is enough time to trigger a state update on esesntially all machines
      // This forces an unmount and remount of the map sources, flushing the rendering state
      await new Promise(resolve => setTimeout(resolve, 50));
      set({flushMapState: false});
    },

    mutateMapDocument: mapDocument =>
      set(state => {
        if (!state.mapDocument) return {};
        const nextMapDocument = {...state.mapDocument, ...mapDocument};
        const nextNumCommunities = resolveNumCommunities(nextMapDocument, state.mapDocument);
        const existingCommunities = normalizeCommunities({
          communities: nextMapDocument.community_metadata_list,
          count: nextNumCommunities,
          colorScheme: nextMapDocument.color_scheme ?? DefaultColorScheme,
        });
        const nextColorScheme = extendColorArray(
          nextMapDocument.color_scheme ?? DefaultColorScheme,
          Math.max(
            nextNumCommunities,
            nextMapDocument.num_districts ?? 0,
            getHighestCommunityId(existingCommunities)
          )
        );
        const nextCommunities = normalizeCommunities({
          communities: existingCommunities,
          count: nextNumCommunities,
          colorScheme: nextColorScheme,
        });
        // See setMapDocument: community-color sync is COI-only, otherwise the
        // phantom fallback community reverts customized district colors.
        const syncedColorScheme =
          nextMapDocument.map_type === MAP_TYPES.COMMUNITY
            ? syncCoiColorsToColorScheme(nextCommunities, nextColorScheme)
            : nextColorScheme;
        return {
          mapDocument: {
            ...nextMapDocument,
            color_scheme: syncedColorScheme,
            num_communities: nextNumCommunities,
            community_metadata_list: nextCommunities,
          },
          numCommunities: nextNumCommunities,
          communities: nextCommunities,
        };
      }),
    clearUpdatedChanges: () => set({updated: {metadata: false, comments: false}}),

    resetMapState: () => {
      // Mirror the reset block in setMapDocument, but null the document so a later
      // re-open of the same map fully re-initializes instead of early-returning.
      const {resetZoneAssignments} = useAssignmentsStore.getState();
      GeometryWorker?.clear();
      GeometryWorker?.resetZones();
      demographyService.clear();
      resetZoneAssignments();
      useDemographyStore.getState().clear();
      useUnassignFeaturesStore.getState().reset();
      useOverlayStore.getState().reset();
      set({
        mapDocument: null,
        updated: {metadata: false, comments: false},
        loadingStates: {...DEFAULT_LOADING_STATES},
        mapLock: null,
      });
      const mapControls = useMapControlsStore.getState();
      mapControls.setEditableDocId(null);
      mapControls.setIsEditing(false);
      mapControls.setIsEval(false);
      mapControls.setViewTransition(null);
    },

    // ZONE DESCRIPTIONS
    pinnedDescriptionZone: null,
    setPinnedDescriptionZone: zone => set({pinnedDescriptionZone: zone}),

    setZoneDescription: (zone, text) => {
      const {mapDocument, updated} = get();
      if (!mapDocument) return;

      // Use the per-map comment_length_limit (set on DistrictrMap; falls back to the
      // 240-char default via the backend). Hardcoding 240 here would silently truncate
      // longer server-allowed descriptions on any map that raises the limit.
      const limit = mapDocument.comment_length_limit ?? 240;
      const trimmedText = (text ?? '').trim().slice(0, limit);
      const currentComments = mapDocument.document_comments || [];
      const existingIndex = currentComments.findIndex(c => c.zone === zone);

      let updatedComments: DocumentComment[];
      if (existingIndex >= 0) {
        updatedComments = currentComments.map((c, i) =>
          i === existingIndex ? {...c, text: trimmedText} : c
        );
      } else {
        updatedComments = [
          ...currentComments,
          {comment_id: crypto.randomUUID(), zone, text: trimmedText},
        ];
      }

      const newMapDocument = {
        ...mapDocument,
        document_comments: updatedComments,
      };
      set({
        mapDocument: newMapDocument,
        updated: {
          ...updated,
          comments: true,
        },
      });
      if (mapDocument.document_id) {
        const newClientLastUpdated = new Date().toISOString();
        idb.updateIdbDocumentMetadata(newMapDocument, newClientLastUpdated);
        useAssignmentsStore.getState().setClientLastUpdated(newClientLastUpdated);
      }
    },

    clearZoneDescription: zone => {
      const {mapDocument, updated} = get();
      if (!mapDocument) return;

      const currentComments = mapDocument.document_comments || [];
      const updatedComments = currentComments.filter(c => c.zone !== zone);

      const newMapDocument = {
        ...mapDocument,
        document_comments: updatedComments,
      };
      set({
        mapDocument: newMapDocument,
        updated: {
          ...updated,
          comments: true,
        },
      });
      if (mapDocument.document_id) {
        const newClientLastUpdated = new Date().toISOString();
        idb.updateIdbDocumentMetadata(newMapDocument, newClientLastUpdated);
        useAssignmentsStore.getState().setClientLastUpdated(newClientLastUpdated);
      }
    },

    getZoneDescriptionForZone: (zone: number) => {
      const {mapDocument} = get();
      return (mapDocument?.document_comments || []).find(c => c.zone === zone) || null;
    },

    getZonesWithDescriptions: () => {
      const {mapDocument} = get();
      const zones = new Set<number>();
      (mapDocument?.document_comments || []).forEach(c => {
        if (c.zone != null) zones.add(c.zone);
      });
      return Array.from(zones).sort((a, b) => a - b);
    },

    setZoneAlias: (zone, alias) => {
      const {mapDocument} = get();
      if (!mapDocument) return;
      const zone_aliases = {...mapDocument.map_metadata?.zone_aliases};
      // Same pipeline and cap the server applies, so the stored name is what's shown.
      // A label another district already shows gets a _2, _3, … suffix.
      const label = uniqueZoneLabel(
        zone,
        cleanZoneLabel(alias),
        zone_aliases,
        mapDocument.num_districts ?? 0
      );
      // A label equal to the district's number is its default: nothing to store.
      const stored = label && label !== String(zone) ? label : undefined;
      // Unchanged once cleaned: not an edit, so no unsaved mark and no save.
      if (stored === zone_aliases[zone]) return;
      if (stored) {
        zone_aliases[zone] = stored;
      } else {
        delete zone_aliases[zone];
      }
      get().editMapMetadata({zone_aliases});
    },

    reorderZones: order => {
      const {mapDocument, updated, pinnedDescriptionZone} = get();
      if (!mapDocument) return;
      const numDistricts = mapDocument.num_districts ?? 0;
      // Older plans may carry a panel order; the rows show it until a reorder
      // renumbers them, which also clears it.
      const current = normalizeZoneOrder(mapDocument.map_metadata?.zone_order, numDistricts);
      const next = normalizeZoneOrder(order, numDistricts);
      const renumber = renumberingForOrder(next);
      if (!renumber.size) return;
      const remap = (zone: number) => renumber.get(zone) ?? zone;
      // Row i keeps the color it showed.
      const scheme = extendColorArray(mapDocument.color_scheme ?? DefaultColorScheme, numDistricts);
      const color_scheme = [
        ...current.map(zone => scheme[zone - 1]),
        ...scheme.slice(numDistricts),
      ];
      const zone_aliases = renumberedAliases(
        mapDocument.map_metadata?.zone_aliases,
        renumber,
        numDistricts
      );
      set({
        mapDocument: {
          ...mapDocument,
          color_scheme,
          document_comments: mapDocument.document_comments?.map(c =>
            c.zone == null ? c : {...c, zone: remap(c.zone)}
          ),
          map_metadata: {...mapDocument.map_metadata, zone_aliases, zone_order: null},
        },
        pinnedDescriptionZone: pinnedDescriptionZone == null ? null : remap(pinnedDescriptionZone),
        updated: {...updated, metadata: true, comments: true},
      });
      const {lockPaintedAreas} = useMapControlsStore.getState().mapOptions;
      useMapControlsStore
        .getState()
        .setLockedZones(lockPaintedAreas.map(zone => (zone ? remap(zone) : zone)));
      useMapControlsStore.setState(state => ({
        focusedZones: state.focusedZones.map(remap),
        selectedZone: remap(state.selectedZone),
      }));
      const timestamp = new Date().toISOString();
      // Renumbers the units and writes IndexedDB with the document above.
      useAssignmentsStore
        .getState()
        .removeAssignmentsForZonesAbove(numDistricts, renumber, timestamp);
      useAssignmentsStore.getState().setClientLastUpdated(timestamp);
      // Labels, colors, descriptions and locks aren't in the undo history, so
      // undoing past the reorder would renumber the units back without them.
      // The dialog says it can't be undone, like the district-count change.
      temporalManager.clear(MAP_MODES.DISTRICTS);
    },

    editMapMetadata: patch => {
      const {mapDocument, updated} = get();
      if (!mapDocument) return;
      const newMapDocument = {
        ...mapDocument,
        map_metadata: {...mapDocument.map_metadata, ...patch},
      };
      set({mapDocument: newMapDocument, updated: {...updated, metadata: true}});
      if (mapDocument.document_id) {
        const newClientLastUpdated = new Date().toISOString();
        idb.updateIdbDocumentMetadata(newMapDocument, newClientLastUpdated);
        useAssignmentsStore.getState().setClientLastUpdated(newClientLastUpdated);
      }
    },

    hoveredPublicZones: [],
    hoveredPublicZonesLabel: null,
    setHoveredPublicZones: (zones, label) =>
      set({hoveredPublicZones: zones, hoveredPublicZonesLabel: label ?? null}),
    exportInProgress: false,
    setExportInProgress: exporting => set({exportInProgress: exporting}),

    mapStatus: null,
    setMapStatus: mapStatus => {
      const prev = get().mapStatus || {};
      set({mapStatus: {...prev, ...mapStatus} as StatusObject});
    },
    setNumDistricts: numDistricts => {
      const {mapDocument, updated, numCommunities, pinnedDescriptionZone} = get();
      if (!mapDocument) return;
      const prevCount = mapDocument.num_districts ?? 0;
      const lowering = numDistricts < prevCount;
      // The districts that go are the panel's last rows: they swap numbers with
      // the kept districts above the new count, carrying color, label,
      // description, lock and focus with them.
      const renumber = lowering
        ? swapsToDropLastRows(
            normalizeZoneOrder(mapDocument.map_metadata?.zone_order, prevCount),
            numDistricts
          )
        : new Map<number, number>();
      const remap = (zone: number) => renumber.get(zone) ?? zone;
      const colors = mapDocument.color_scheme ?? DefaultColorScheme;
      const swappedColors = [...colors];
      renumber.forEach((to, from) => (swappedColors[to - 1] = colors[from - 1]));
      const {zone_aliases, zone_order} = mapDocument.map_metadata ?? {};
      const updatedDocument = {
        ...mapDocument,
        num_districts: numDistricts,
        color_scheme: extendColorArray(swappedColors, Math.max(numDistricts, numCommunities)),
        document_comments: mapDocument.document_comments?.map(c =>
          c.zone == null ? c : {...c, zone: remap(c.zone)}
        ),
        ...(mapDocument.map_metadata && {
          map_metadata: {
            ...mapDocument.map_metadata,
            // Labels past the count go; a new district's default label can't
            // repeat another district's (see aliasesForCount).
            ...(zone_aliases && {
              zone_aliases: aliasesForCount(
                Object.fromEntries(
                  Object.entries(zone_aliases).map(([zone, label]) => [remap(Number(zone)), label])
                ),
                prevCount,
                numDistricts
              ),
            }),
            ...(zone_order && {zone_order: zone_order.map(remap)}),
          },
        }),
      };
      set({
        mapDocument: updatedDocument,
        pinnedDescriptionZone: pinnedDescriptionZone == null ? null : remap(pinnedDescriptionZone),
        updated: {
          ...updated,
          metadata: true,
          comments: updated.comments || renumber.size > 0,
        },
      });
      // Locks on districts that no longer exist would come back if the count is
      // raised again; dropping them through setLockedZones updates the saved copy too.
      const {lockPaintedAreas} = useMapControlsStore.getState().mapOptions;
      const keptLocks = lockPaintedAreas
        .map(zone => (zone ? remap(zone) : zone))
        .filter(zone => !zone || zone <= numDistricts);
      if (keptLocks.join() !== lockPaintedAreas.join()) {
        useMapControlsStore.getState().setLockedZones(keptLocks);
      }
      // Focus on districts that no longer exist would filter tables down to
      // rows that aren't there.
      useMapControlsStore.setState(state => {
        const focusedZones = state.focusedZones.map(remap).filter(zone => zone <= numDistricts);
        const selectedZone = remap(state.selectedZone);
        return {
          focusedZones,
          showFocusedOnly: focusedZones.length > 0 && state.showFocusedOnly,
          selectedZone: selectedZone <= numDistricts ? selectedZone : 1,
        };
      });
      const newClientLastUpdated = new Date().toISOString();
      if (lowering) {
        // Its IndexedDB write carries the document above: one write, not two racing.
        useAssignmentsStore
          .getState()
          .removeAssignmentsForZonesAbove(numDistricts, renumber, newClientLastUpdated);
      }
      // Update IDB to persist the change locally
      if (mapDocument.document_id) {
        // Update assignments store's clientLastUpdated so SavePopover detects the change
        useAssignmentsStore.getState().setClientLastUpdated(newClientLastUpdated);
        if (lowering) return;

        idb
          .getDocument(mapDocument.document_id)
          .then(idbDoc => {
            if (idbDoc) {
              idb
                .updateDocument({
                  id: mapDocument.document_id,
                  document_metadata: updatedDocument,
                  assignments: idbDoc.assignments,
                  clientLastUpdated: newClientLastUpdated,
                })
                .catch(err => {
                  console.error('Failed to update IDB with num_districts:', err);
                });
            }
          })
          .catch(err => {
            console.error('Failed to get IDB document:', err);
          });
      }
    },
    setNumCommunities: numCommunities => {
      const {mapDocument, updated} = get();
      if (!mapDocument) return;
      const normalizedNumCommunities = Math.max(0, numCommunities);
      const existingCommunities = get().communities;
      const newColorScheme = extendColorArray(
        mapDocument.color_scheme ?? DefaultColorScheme,
        Math.max(
          normalizedNumCommunities,
          mapDocument.num_districts ?? 0,
          getHighestCommunityId(existingCommunities)
        )
      );
      const nextCommunities = normalizeCommunities({
        communities: existingCommunities,
        count: normalizedNumCommunities,
        colorScheme: newColorScheme,
      });
      const syncedColorScheme = syncCoiColorsToColorScheme(nextCommunities, newColorScheme);
      const updatedDocument = {
        ...mapDocument,
        num_communities: normalizedNumCommunities,
        community_metadata_list: nextCommunities,
        color_scheme: syncedColorScheme,
      };
      set({
        mapDocument: updatedDocument,
        numCommunities: normalizedNumCommunities,
        communities: nextCommunities,
        updated: {
          ...updated,
          metadata: true,
        },
      });

      if (mapDocument.document_id) {
        const newClientLastUpdated = new Date().toISOString();
        if (useMapControlsStore.getState().mapMode === MAP_MODES.COI) {
          useCoiAssignmentsStore.getState().setClientLastUpdated(newClientLastUpdated);
        } else {
          useAssignmentsStore.getState().setClientLastUpdated(newClientLastUpdated);
        }

        idb
          .getDocument(mapDocument.document_id)
          .then(idbDoc => {
            if (idbDoc) {
              idb
                .updateDocument({
                  id: mapDocument.document_id,
                  document_metadata: updatedDocument,
                  assignments: idbDoc.assignments,
                  clientLastUpdated: newClientLastUpdated,
                })
                .catch(err => {
                  console.error('Failed to update IDB with num_communities:', err);
                });
            }
          })
          .catch(err => {
            console.error('Failed to get IDB document:', err);
          });
      }
    },
    setCommunities: communities => {
      const {mapDocument, updated} = get();
      if (!mapDocument) return;
      const count = Math.max(0, communities.length);
      const newColorScheme = extendColorArray(
        mapDocument.color_scheme ?? DefaultColorScheme,
        Math.max(count, mapDocument.num_districts ?? 0, getHighestCommunityId(communities))
      );
      const nextCommunities = normalizeCommunities({
        communities,
        count,
        colorScheme: newColorScheme,
      });
      const syncedColorScheme = syncCoiColorsToColorScheme(nextCommunities, newColorScheme);
      const updatedDocument = {
        ...mapDocument,
        num_communities: count,
        community_metadata_list: nextCommunities,
        color_scheme: syncedColorScheme,
      };
      set({
        mapDocument: updatedDocument,
        numCommunities: count,
        communities: nextCommunities,
        updated: {
          ...updated,
          metadata: true,
        },
      });
    },
    addCommunity: options => {
      const {mapDocument, updated, communities} = get();
      if (!mapDocument) return;
      const orderedCommunities = sortCommunitiesByRenderOrder(communities);
      const nextCount = communities.length + 1;
      const nextCommunityId = getNextCommunityId(orderedCommunities);
      const trimmedName = options?.name?.trim();
      const trimmedColor = options?.color?.trim();
      const nextDescription = sanitizeCommunityDescription(
        options?.description,
        mapDocument.comment_length_limit ?? 240
      );
      const currentComments = mapDocument.document_comments ?? [];
      const newColorScheme = extendColorArray(
        mapDocument.color_scheme ?? DefaultColorScheme,
        Math.max(nextCount, mapDocument.num_districts ?? 0, nextCommunityId)
      );
      const nextCommunities = [
        ...orderedCommunities,
        {
          id: nextCommunityId,
          render_order_id: orderedCommunities.length + 1,
          name: trimmedName || getNextCommunityName(orderedCommunities),
          description: nextDescription,
          color: trimmedColor || getNextUnusedCommunityColor(orderedCommunities, newColorScheme),
          createdAt: new Date().toISOString(),
        },
      ];
      const initialCommunityComment: DocumentComment = {
        comment_id: crypto.randomUUID(),
        zone: nextCommunityId,
        text: nextDescription,
      };
      nextCommunities[nextCommunities.length - 1].descriptionCommentId =
        initialCommunityComment.comment_id;
      const syncedColorScheme = syncCoiColorsToColorScheme(nextCommunities, newColorScheme);
      const updatedDocument = {
        ...mapDocument,
        num_communities: nextCount,
        community_metadata_list: nextCommunities,
        color_scheme: syncedColorScheme,
        document_comments: [...currentComments, initialCommunityComment],
      };
      const clientLastUpdated = new Date().toISOString();
      set({
        mapDocument: updatedDocument,
        numCommunities: nextCount,
        communities: nextCommunities,
        updated: {
          metadata: true,
          comments: true,
        },
      });
      useCoiAssignmentsStore.getState().ensureCommunityVisibility(nextCommunityId);
      useMapControlsStore.getState().setSelectedZone(nextCommunityId);
      useCoiAssignmentsStore.getState().setClientLastUpdated(clientLastUpdated);
      if (mapDocument.document_id) {
        idb
          .getDocument(mapDocument.document_id)
          .then(idbDoc => {
            idb.updateDocument({
              id: mapDocument.document_id,
              document_metadata: updatedDocument,
              assignments: idbDoc?.assignments ?? [],
              clientLastUpdated,
            });
          })
          .catch(err => {
            console.error('Failed to update IDB with community_metadata_list:', err);
          });
      }
    },
    updateCommunity: (communityId, options) => {
      const {mapDocument, updated, communities} = get();
      if (!mapDocument) return;

      const orderedCommunities = sortCommunitiesByRenderOrder(communities);
      const currentCommunity = orderedCommunities.find(community => community.id === communityId);
      if (!currentCommunity) return;

      const nextName = options.name?.trim() || currentCommunity.name;
      const nextColor = options.color?.trim() || currentCommunity.color;
      const nextDescription = sanitizeCommunityDescription(
        options.description,
        mapDocument.comment_length_limit ?? 240
      );
      const syncedDescriptionComment = syncCommunityDescriptionComment({
        comments: mapDocument.document_comments ?? [],
        communityId,
        currentDescription: currentCommunity.description,
        nextDescription,
        descriptionCommentId: currentCommunity.descriptionCommentId,
      });
      const nextCommunities = orderedCommunities.map(community =>
        community.id === communityId
          ? {
              ...community,
              name: nextName,
              color: nextColor,
              description: nextDescription,
              descriptionCommentId: syncedDescriptionComment.descriptionCommentId,
            }
          : community
      );
      const metadataChanged =
        nextName !== currentCommunity.name ||
        nextColor !== currentCommunity.color ||
        nextDescription !== currentCommunity.description ||
        syncedDescriptionComment.descriptionCommentId !== currentCommunity.descriptionCommentId;

      if (!metadataChanged && !syncedDescriptionComment.changed) {
        return;
      }

      const newColorScheme = extendColorArray(
        mapDocument.color_scheme ?? DefaultColorScheme,
        Math.max(mapDocument.num_districts ?? 0, getHighestCommunityId(nextCommunities))
      );
      const syncedColorScheme = syncCoiColorsToColorScheme(nextCommunities, newColorScheme);
      const updatedDocument = {
        ...mapDocument,
        community_metadata_list: nextCommunities,
        color_scheme: syncedColorScheme,
        document_comments: syncedDescriptionComment.comments,
      };
      const clientLastUpdated = new Date().toISOString();

      set({
        mapDocument: updatedDocument,
        communities: nextCommunities,
        updated: {
          metadata: updated.metadata || metadataChanged,
          comments: updated.comments || syncedDescriptionComment.changed,
        },
      });

      useCoiAssignmentsStore.getState().setClientLastUpdated(clientLastUpdated);

      if (mapDocument.document_id) {
        idb
          .getDocument(mapDocument.document_id)
          .then(idbDoc => {
            if (!idbDoc) return;
            idb.updateDocument({
              id: mapDocument.document_id,
              document_metadata: updatedDocument,
              assignments: idbDoc.assignments,
              clientLastUpdated,
            });
          })
          .catch(err => {
            console.error('Failed to update IDB after editing a COI community:', err);
          });
      }
    },
    removeCommunity: communityId => {
      const {mapDocument, communities, pinnedDescriptionZone} = get();
      if (!mapDocument || communities.length <= 0) return;
      const orderedCommunities = sortCommunitiesByRenderOrder(communities);
      const removedCommunityIndex = orderedCommunities.findIndex(
        community => community.id === communityId
      );
      if (removedCommunityIndex === -1) return;
      const remainingCommunities = removeCommunityAndShiftRenderOrder(
        orderedCommunities,
        communityId
      );
      const updatedComments = (mapDocument.document_comments ?? []).filter(
        comment => comment.zone !== communityId
      );

      const selectedZone = useMapControlsStore.getState().selectedZone;
      const neighboringCommunityId =
        remainingCommunities[removedCommunityIndex]?.id ??
        remainingCommunities[Math.max(0, removedCommunityIndex - 1)]?.id ??
        remainingCommunities[0]?.id ??
        1;

      const remappedSelectedZone =
        selectedZone === communityId ||
        !remainingCommunities.some(community => community.id === selectedZone)
          ? neighboringCommunityId
          : selectedZone;

      const remappedLockedZones = useMapControlsStore
        .getState()
        .mapOptions.lockPaintedAreas.filter(zone => zone !== communityId);

      const remappedPinnedZone =
        pinnedDescriptionZone === communityId ? null : pinnedDescriptionZone;
      const updatedDocument = {
        ...mapDocument,
        num_communities: remainingCommunities.length,
        community_metadata_list: remainingCommunities,
        color_scheme: syncCoiColorsToColorScheme(
          remainingCommunities,
          mapDocument.color_scheme ?? DefaultColorScheme
        ),
        document_comments: updatedComments,
      };

      const clientLastUpdated = new Date().toISOString();

      set({
        mapDocument: updatedDocument,
        numCommunities: remainingCommunities.length,
        communities: remainingCommunities,
        pinnedDescriptionZone: remappedPinnedZone,
        updated: {
          metadata: true,
          comments: true,
        },
      });

      useMapControlsStore.setState({selectedZone: remappedSelectedZone});
      useMapControlsStore.getState().setLockedZones(remappedLockedZones);

      useCoiAssignmentsStore.getState().removeCommunity(communityId);

      if (mapDocument.document_id) {
        idb
          .getDocument(mapDocument.document_id)
          .then(idbDoc => {
            if (!idbDoc) return;
            idb.updateDocument({
              id: mapDocument.document_id,
              document_metadata: updatedDocument,
              assignments: idbDoc.assignments,
              clientLastUpdated,
            });
          })
          .catch(err => {
            console.error('Failed to update IDB after removing a COI community:', err);
          });
      }
    },
    breakUnits: async geoids => {
      const {mapDocument} = get();
      if (!mapDocument?.districtr_map_slug || !geoids.length) return null;
      const {mapMode} = useMapControlsStore.getState();
      temporalManager.pause(mapMode);
      // The blocks come from the combined archive. Wait for its tiles to be in
      // view too, since a unit shattered before that draws as an empty hole.
      requestBlockTiles(mapDocument);
      const blockTilesLoaded = Promise.race([
        blockTilesReady(mapDocument).then(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), BLOCK_TILES_TIMEOUT_MS)),
      ]);
      const edgesResult = await getChildEdges({
        districtr_map_slug: mapDocument.districtr_map_slug,
        geoids,
      }).catch(err => {
        console.error(err);
        return undefined;
      });
      const failure = !edgesResult?.length
        ? 'no-children'
        : !(await blockTilesLoaded)
          ? 'no-block-tiles'
          : null;
      // The waits above can last seconds. If the user has left this plan meanwhile, the
      // rest would write the shatter, or its failure, into the plan now open. Loading a
      // plan resets the map lock, which leaves undo tracking to restore.
      if (get().mapDocument?.document_id !== mapDocument.document_id) {
        temporalManager.resume(mapMode);
        return null;
      }
      if (!edgesResult?.length || failure) {
        temporalManager.resume(mapMode);
        set({
          notification: {
            importance: 2,
            type: 'error',
            // The block tiles keep loading after the wait gives up, and a refresh would
            // start that load over.
            message:
              failure === 'no-block-tiles'
                ? `The blocks for this area are still loading. Please wait a moment and try again. If this error persists, please share the error code below the Districtr team.`
                : `Breaking this geography failed. Please refresh this page and try again. If this error persists, please share the error code below the Districtr team.`,
            id: `break-patchShatter-${failure}-${mapDocument?.districtr_map_slug}-${mapDocument?.document_id}-geoid-${JSON.stringify(geoids)}`,
          },
        });
        return null;
      }
      const {
        shatterIds,
        parentToChild: currentParentToChild,
        childToParent: currentChildToParent,
      } = mapMode === MAP_MODES.COI
        ? useCoiAssignmentsStore.getState()
        : useAssignmentsStore.getState();
      let parents = new Set(shatterIds.parents);
      let children = new Set(shatterIds.children);
      let parentToChild = new Map(currentParentToChild);
      let childToParent = new Map(currentChildToParent);
      const zonesToSet: Record<string, Set<string>> = {};
      edgesResult.forEach(edge => {
        parents.add(edge.parent_path);
        children.add(edge.child_path);
        childToParent.set(edge.child_path, edge.parent_path);
        if (!zonesToSet[edge.parent_path]) {
          zonesToSet[edge.parent_path] = new Set([edge.child_path]);
        } else {
          zonesToSet[edge.parent_path].add(edge.child_path);
        }

        // Update parentToChild
        if (!parentToChild.has(edge.parent_path)) {
          parentToChild.set(edge.parent_path, new Set([edge.child_path]));
        } else {
          parentToChild.get(edge.parent_path)!.add(edge.child_path);
        }
      });
      // Need to shatter all communities that that have that assignment since they can overlap
      if (mapMode === MAP_MODES.COI) {
        const {
          communityAssignments: currentCommunityAssignments,
          setShatterState,
          replaceCommunityAssignments,
        } = useCoiAssignmentsStore.getState();
        const newCommunityAssignments = new Map<number, Set<string>>();
        currentCommunityAssignments.forEach((assignedGeoids, community) => {
          newCommunityAssignments.set(community, new Set(assignedGeoids));
        });
        Object.entries(zonesToSet).forEach(([parent, childSet]) => {
          newCommunityAssignments.forEach(assignedGeoids => {
            if (!assignedGeoids.has(parent)) return;
            assignedGeoids.delete(parent);
            childSet.forEach(childId => {
              assignedGeoids.add(childId);
            });
          });
        });
        setShatterState({
          shatterIds: {
            parents,
            children,
          },
          parentToChild,
          childToParent,
        });
        replaceCommunityAssignments(newCommunityAssignments);
      } else {
        // Path for original zone shatter
        const {zoneAssignments: currentZoneAssignments, setShatterState} =
          useAssignmentsStore.getState();
        const zoneAssignments = new Map(currentZoneAssignments);
        Object.entries(zonesToSet).forEach(([parent, childSet]) => {
          setZones(zoneAssignments, parent, childSet);
        });
        setShatterState({
          shatterIds: {
            parents,
            children,
          },
          parentToChild,
          childToParent,
          zoneAssignments,
        });
      }
      return edgesResult;
    },
    handleShatter: async features => {
      const {mapDocument, mapLock, setMapLock} = get();
      if (!features.length) {
        setMapLock(null);
        return;
      }
      if (mapLock || !mapDocument?.districtr_map_slug) {
        return;
      }
      setMapLock({isLocked: true, reason: 'Breaking districts'});
      const geoids = features.map(f => f.id?.toString()).filter(Boolean) as string[];
      const edgesResult = await get().breakUnits(geoids);
      // Left the plan meanwhile: loading the new one reset the lock.
      if (get().mapDocument?.document_id !== mapDocument.document_id) return;
      setMapLock(null);
      if (edgesResult) await get().enterBlockView(geoids[0]);
    },
    enterBlockView: async parentId => {
      const {mapDocument, getMapRef} = get();
      const {setMapOptions, mapMode} = useMapControlsStore.getState();
      const {parentToChild} =
        mapMode === MAP_MODES.COI
          ? useCoiAssignmentsStore.getState()
          : useAssignmentsStore.getState();
      const children = parentToChild.get(parentId);
      if (!children?.size) return;
      blockViewParents.add(parentId);
      // The whole unit's extent across loaded tiles: a clicked feature is only
      // the piece in one tile. BlockModePill's re-center also takes in pieces
      // from tiles loaded later.
      const unitBbox = queryRenderedGeoIdBounds(getMapRef(), mapDocument, [parentId]);

      set({
        captiveIds: new Set(children),
        focusFeatures: [
          {
            id: parentId,
            source: BLOCK_SOURCE_ID,
            sourceLayer: mapDocument?.parent_layer,
          },
        ],
      });
      // Inside the broken unit, go back to the tool that picked it (Paint by
      // blocks picks with Paint or Erase), and Paint or Erase stay so a click
      // outside the unit moves on to the clicked one; anything else paints.
      const {activeTool, blockPaintTool} = useMapControlsStore.getState();
      if (activeTool !== ACTIVE_TOOLS.BRUSH && activeTool !== ACTIVE_TOOLS.ERASER) {
        useMapControlsStore.setState({
          activeTool: activeTool === ACTIVE_TOOLS.SHATTER ? blockPaintTool : ACTIVE_TOOLS.BRUSH,
        });
      }
      // Block view is Paint by blocks (counties or overlay areas make no sense
      // inside one unit).
      if (useMapControlsStore.getState().mapOptions.paintBy !== 'blocks') {
        setMapOptions({paintBy: 'blocks'});
      }
      setMapOptions({
        mode: 'break',
        // Padded so the fitted block view has breathing room around the unit.
        bounds: unitBbox ? padBbox(unitBbox, 0.3) : undefined,
      });
    },
    handleReset: async () => {
      const {mapDocument, getMapRef} = get();
      const {zoneAssignments, resetZoneAssignments, shatterIds, resetShatterState} =
        useAssignmentsStore.getState();
      const document_id = mapDocument?.document_id;

      if (!document_id) {
        return;
      }
      set({
        mapLock: {isLocked: true, reason: 'Resetting map'},
        appLoadingState: APP_LOADING_STATES.LOADING,
      });
      const resetResponse = await patchUpdateReset(document_id);
      if (!resetResponse.ok) {
        set({
          notification: {
            importance: 2,
            type: 'error',
            message:
              'Failed to reset map. Please refresh this page and try again. If this error persists, please share the error code below the Districtr team.',
          },
        });
        return;
      }

      if (resetResponse.response.document_id === document_id) {
        const initialState = useMapStore.getInitialState();
        GeometryWorker?.resetZones();
        resetZoneColors({
          zoneAssignments,
          mapRef: getMapRef(),
          mapDocument,
          shatterIds,
        });
        resetZoneAssignments();
        resetShatterState();
        // District labels go with the painting; they save like any label edit.
        get().editMapMetadata({zone_aliases: {}, zone_order: null});
        // Undo would bring back the painting the server just deleted.
        temporalManager.clear(MAP_MODES.DISTRICTS);

        set({
          appLoadingState: APP_LOADING_STATES.LOADED,
          mapLock: null,
        });
        useMapControlsStore.setState({activeTool: ACTIVE_TOOLS.PAN});
      }
    },
    focusFeatures: [],
    userID: null,
    setUserID: () => {
      set(state => {
        const userID = state.userID;
        if (userID === null) {
          return {userID: nanoid()};
        } else {
          return {userID};
        }
      });
    },
    mapName: () => get().mapDocument?.map_metadata?.name || undefined,
    mapMetadata: {
      name: null,
      tags: null,
      description: null,
      eventId: null,
      group: null,
      draft_status: null,
    },
    updateMetadata: metadata => {
      const {mapDocument} = get();
      if (!mapDocument) {
        set({
          notification: {
            importance: 2,
            type: 'error',
            message: 'Tried to update metadata on a map document that does not exist',
            id: 'updateMetadata-no-map-document',
          },
        });
        return;
      }
      set({
        mapDocument: {
          ...mapDocument,
          map_metadata: {
            ...mapDocument.map_metadata,
            ...metadata,
          },
        },
      });
    },
    passwordPrompt: false,
    setPasswordPrompt: prompt => set({passwordPrompt: prompt}),
    password: null,
    setPassword: password => set({password}),
  })
);

// Expose for Playwright E2E (see app/e2e/utils/store-helpers.ts). Dev-only, no-op in prod.
exposeStoreToWindow('mapStore', useMapStore);
