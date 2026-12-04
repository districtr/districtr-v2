'use client';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {Protocol} from 'pmtiles';
import React, {useCallback, useEffect, useMemo} from 'react';
import {MAP_OPTIONS} from '@constants/map/viewDefaults';
import {handleWheelOrPinch} from '@utils/events/mapEvents';
import {useMapStore} from '@store/mapStore';
import {useMapControlsStore} from '@store/mapControlsStore';
import {NavigationControl} from 'react-map-gl/maplibre';
import {CountyLayers} from './PolygonLayers/CountyLayers';
import {MetaLayers} from './PointLayers/MetaLayers';
import {OverlayLayers} from './PolygonLayers/OverlayLayers';
import {MapLayerAnchors} from './MapLayerAnchors';
import {MapContainer} from './MapContainer';
import {useMapRenderer} from '@/app/hooks/useMapRenderer';

import {MAP_LAYER_ANCHOR_IDS} from '@/app/constants/map/layerIds';
import {PublicSource} from './GeoSources/PublicSource';
import {PublicDistrictLayers} from './PolygonLayers/PublicDistrictLayers';
import {DistrictHighlightLabel} from './DistrictHighlightLabel';
import {BlockDemographicLayers} from './PolygonLayers/BlockDemographicLayers';
import {BlockSource} from './GeoSources/BlockSource';
import {PublicPointSource} from './GeoSources/PublicPointSource';
import type {FilterSpecification} from 'maplibre-gl';
import {RENDERER_TYPES} from '@constants/map/rendererType';

export const PublicMap: React.FC = () => {
  const mapDocument = useMapStore(state => state.mapDocument);
  const setMapRef = useMapStore(state => state.setMapRef);
  const mapOptions = useMapControlsStore(state => state.mapOptions);
  const {mapRef, onLoad} = useMapRenderer(RENDERER_TYPES.MAIN, true);
  const showPopulationNumbers = useMapControlsStore(
    state => state.mapOptions.showPopulationNumbers
  );
  const hasDemographicOverlay =
    useMapControlsStore(state => state.mapOptions.demographicDisplayMode) === 'overlay';

  const initialViewState = useMemo(() => {
    const center = MAP_OPTIONS.center as [number, number];
    return {
      latitude: center[1],
      longitude: center[0],
      zoom: MAP_OPTIONS.zoom ?? 3,
    };
  }, []);

  useEffect(() => {
    const protocol = new Protocol();
    maplibregl.addProtocol('pmtiles', protocol.tile);
    return () => maplibregl.removeProtocol('pmtiles');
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
        handleWheelOrPinch(new MouseEvent('wheel'), mapRef.current);
        fitMapToBounds();
      }}
    >
      <MapLayerAnchors />
      <CountyLayers layerBeforeId={MAP_LAYER_ANCHOR_IDS.countyBoundaries} />
      <PublicSource>
        <PublicDistrictLayers />
      </PublicSource>
      {hasDemographicOverlay && (
        <BlockSource>
          {!!mapDocument?.parent_layer && (
            <BlockDemographicLayers
              scope="PARENT"
              layerFilter={['literal', true] as FilterSpecification}
              outlineFilter={['literal', true] as FilterSpecification}
              sourceLayerId={mapDocument.parent_layer}
            />
          )}
        </BlockSource>
      )}
      <OverlayLayers layerBeforeId={MAP_LAYER_ANCHOR_IDS.overlays} />
      {showPopulationNumbers && <PublicPointSource />}
      <MetaLayers isDemographicMap={false} />
      <NavigationControl showCompass={false} showZoom={true} position="bottom-right" />
      <DistrictHighlightLabel />
    </MapContainer>
  );
};
