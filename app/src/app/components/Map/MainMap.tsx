'use client';
import {FilterSpecification} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {registerPmtilesProtocol} from '@/app/utils/map/pmtilesProtocol';
import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {MAP_OPTIONS} from '@constants/map/viewDefaults';
import {handleWheelOrPinch} from '@utils/events/mapEvents';
import {useMapStore} from '@store/mapStore';
import {useMapControlsStore} from '@store/mapControlsStore';
import {NavigationControl} from 'react-map-gl/maplibre';
import {CountyLayers} from './PolygonLayers/CountyLayers';
import {BlockSource} from './GeoSources/BlockSource';
import {MetaLayers} from './PointLayers/MetaLayers';
import {PointSelectionLayer} from './PointLayers/PointSelectionLayer';
import {SizedCircleLayer} from './PointLayers/SizedCircleLayers';
import {OverlayLayers} from './PolygonLayers/OverlayLayers';
import {MapLayerAnchors} from './MapLayerAnchors';
import {MapContainer} from './MapContainer';
import {BlockModePill} from './BlockModePill';
import {DistrictHighlightLabel} from './DistrictHighlightLabel';
import {PaintConstraintPill} from './PaintConstraintPill';
import {useMapRenderer} from '@/app/hooks/useMapRenderer';
import {PointSource} from './GeoSources/PointSource';
import {BlockLayers} from './PolygonLayers/BlockLayers';
import {MAP_LAYER_ANCHOR_IDS} from '@/app/constants/map/layerIds';
import {useLayerFilter} from '@/app/hooks/useLayerFilter';
import {combineWithCountyFilter, useCountyLayerFilter} from '@/app/hooks/useCountyFilter';
import {useAnchorLayersReady} from '@/app/hooks/useAnchorLayersReady';
import {RENDERER_TYPES} from '@constants/map/rendererType';

export const MainMap: React.FC = () => {
  const mapDocument = useMapStore(state => state.mapDocument);
  const countyLayerFilter = useCountyLayerFilter();
  const parentOutlineFilter = combineWithCountyFilter(useLayerFilter(false), countyLayerFilter);
  const childLayerFilter = combineWithCountyFilter(useLayerFilter(true), countyLayerFilter);
  const setMapRef = useMapStore(state => state.setMapRef);
  const mapOptions = useMapControlsStore(state => state.mapOptions);
  const {mapRef, onLoad} = useMapRenderer(RENDERER_TYPES.MAIN);
  const [isMapLoaded, setIsMapLoaded] = useState(false);
  const areAnchorLayersReady = useAnchorLayersReady(mapRef, isMapLoaded, mapOptions.basemap);

  const initialViewState = useMemo(() => {
    const center = MAP_OPTIONS.center as [number, number];
    return {
      latitude: center[1],
      longitude: center[0],
      zoom: MAP_OPTIONS.zoom ?? 3,
    };
  }, []);

  useEffect(() => {
    registerPmtilesProtocol();
  }, []);

  const fitMapToBounds = useCallback(() => {
    if (!mapRef.current || !mapOptions.bounds) return;
    mapRef.current.fitBounds(mapOptions.bounds, {
      padding: 20,
      animate: false,
    });
  }, [mapRef, mapOptions.bounds]);

  useEffect(() => {
    fitMapToBounds();
  }, [fitMapToBounds]);

  return (
    <MapContainer
      mapRef={mapRef}
      initialViewState={initialViewState}
      onMapLoad={e => {
        onLoad(e);
        setMapRef(mapRef);
        handleWheelOrPinch({} as TouchEvent, mapRef.current);
        fitMapToBounds();
        setIsMapLoaded(true);
      }}
    >
      {isMapLoaded && <MapLayerAnchors />}
      {areAnchorLayersReady && (
        <>
          <CountyLayers layerBeforeId={MAP_LAYER_ANCHOR_IDS.countyBoundaries} />
          <BlockSource>
            {!!mapDocument?.parent_layer && (
              <BlockLayers
                scope="PARENT"
                layerFilter={countyLayerFilter ?? (['literal', true] as FilterSpecification)}
                outlineFilter={parentOutlineFilter}
                sourceLayerId={mapDocument.parent_layer}
              />
            )}
            {!!mapDocument?.child_layer && (
              <BlockLayers
                scope="CHILD"
                layerFilter={childLayerFilter}
                outlineFilter={childLayerFilter}
                sourceLayerId={mapDocument.child_layer}
              />
            )}
          </BlockSource>
          <OverlayLayers layerBeforeId={MAP_LAYER_ANCHOR_IDS.overlays} />
          <PointSource>
            <PointSelectionLayer />
            <PointSelectionLayer child />
            <SizedCircleLayer />
            <SizedCircleLayer child />
            <MetaLayers isDemographicMap={false} />
          </PointSource>
          <NavigationControl showCompass={false} showZoom={true} position="bottom-right" />
          <BlockModePill />
          <PaintConstraintPill />
          <DistrictHighlightLabel />
        </>
      )}
    </MapContainer>
  );
};
