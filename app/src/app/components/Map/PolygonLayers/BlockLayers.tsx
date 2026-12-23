'use client';
import type React from 'react';
import type {FilterSpecification} from 'maplibre-gl';
import {Layer} from 'react-map-gl/maplibre';
import {
  BLOCK_SOURCE_ID,
  CANONICAL_LAYER_IDS,
  MAP_LAYER_ANCHOR_IDS,
  BlockScope,
} from '@constants/map/layerIds';
import {useMapControlsStore} from '@/app/store/mapControlsStore';
import {useMapStore} from '@/app/store/mapStore';
import {BLOCK_VIEW_MASK_OPACITY, HIGHLIGHT_MASK_COLOR} from '@constants/map/layerStyle';
import GeometryOutlineLayer from './GeometryOutlineLayer';
import {HoverLayerGroup} from './HoverLayerGroup';
import {GeometryBackgroundLayer} from './GeometryBackgroundLayer';
import {DemographicLayer} from './DemographicLayer';
import {
  UNASSIGNED_BACKGROUND_OPACITY,
  DEFAULT_BLOCK_LAYER_ORDER,
} from '@constants/map/layerRenderConfig';
import {ZoneLayerGroup} from './ZoneLayers/ZoneLayerGroup';

/**
 * In block view, a white wash over every unit but the open one, so it is clear which
 * unit is open. Sits over the district colours and outlines, under the hover and
 * focus highlights. Rendered with the parent layer.
 */
export const BlockViewMask: React.FC<{sourceLayerId?: string}> = ({sourceLayerId}) => {
  const openParentId = useMapStore(state =>
    state.captiveIds.size ? state.focusFeatures[0]?.id?.toString() : undefined
  );
  if (!openParentId) return null;
  return (
    <Layer
      id="block-view-mask"
      type="fill"
      source={BLOCK_SOURCE_ID}
      source-layer={sourceLayerId}
      filter={['!=', ['get', 'path'], openParentId]}
      beforeId={MAP_LAYER_ANCHOR_IDS.assignments}
      paint={{'fill-color': HIGHLIGHT_MASK_COLOR, 'fill-opacity': BLOCK_VIEW_MASK_OPACITY}}
    />
  );
};

export const BlockLayers: React.FC<{
  scope: BlockScope;
  layerFilter: FilterSpecification;
  outlineFilter: FilterSpecification;
  sourceLayerId?: string;
}> = ({scope, layerFilter, outlineFilter, sourceLayerId}) => {
  const showDemographicMap = useMapControlsStore(state => state.mapOptions.demographicDisplayMode);
  const showDemographyOverlay = showDemographicMap === 'overlay';
  const showGeometryBackground = showDemographicMap !== 'overlay';
  const lineWidth = scope === 'CHILD' ? 1 : 2;
  const backgroundOpacity =
    scope === 'CHILD' ? UNASSIGNED_BACKGROUND_OPACITY.child : UNASSIGNED_BACKGROUND_OPACITY.parent;

  return (
    <>
      {showGeometryBackground && (
        <GeometryBackgroundLayer
          id={CANONICAL_LAYER_IDS.BLOCK[scope].BACKGROUND}
          sourceLayerId={sourceLayerId}
          filter={layerFilter}
          beforeId={DEFAULT_BLOCK_LAYER_ORDER.backgroundBeforeId}
          style={{
            backgroundOpacity,
          }}
        />
      )}

      {/* Hit-testing target for paint, erase, break and inspect, kept separate from
          the district colours so hiding them leaves clicks working. MapLibre skips
          drawing a zero-opacity fill but still queries it. */}
      <Layer
        id={CANONICAL_LAYER_IDS.BLOCK[scope].HOVER}
        type="fill"
        source={BLOCK_SOURCE_ID}
        source-layer={sourceLayerId}
        filter={layerFilter}
        beforeId={DEFAULT_BLOCK_LAYER_ORDER.zoneBeforeId}
        layout={{visibility: 'visible'}}
        paint={{'fill-opacity': 0}}
      />
      <ZoneLayerGroup
        ids={{
          highlightId: CANONICAL_LAYER_IDS.BLOCK[scope].HIGHLIGHT,
          assignmentId: CANONICAL_LAYER_IDS.BLOCK[scope].ASSIGNMENT,
        }}
        sourceLayerId={sourceLayerId}
        filter={layerFilter}
        layerBeforeId={DEFAULT_BLOCK_LAYER_ORDER.zoneBeforeId}
      />
      {showDemographyOverlay && (
        <DemographicLayer
          idBase={CANONICAL_LAYER_IDS.BLOCK[scope].HOVER}
          sourceLayerId={sourceLayerId}
          filter={layerFilter}
          layerBeforeId={DEFAULT_BLOCK_LAYER_ORDER.demographyBeforeId}
        />
      )}
      <HoverLayerGroup
        idBase={CANONICAL_LAYER_IDS.BLOCK[scope].HOVER}
        sourceLayerId={sourceLayerId}
        filter={layerFilter}
        layerBeforeId={DEFAULT_BLOCK_LAYER_ORDER.hoverBeforeId}
      />

      <GeometryOutlineLayer
        id={CANONICAL_LAYER_IDS.BLOCK[scope].OUTLINE}
        sourceLayerId={sourceLayerId}
        filter={outlineFilter}
        beforeId={DEFAULT_BLOCK_LAYER_ORDER.outlineBeforeId}
        style={{lineWidth}}
      />
      {scope === 'PARENT' && <BlockViewMask sourceLayerId={sourceLayerId} />}
    </>
  );
};
