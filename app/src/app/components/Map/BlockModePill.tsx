'use client';
import React, {useEffect, useState} from 'react';
import {Crosshair2Icon, InfoCircledIcon} from '@radix-ui/react-icons';
import {Button} from '@radix-ui/themes';
import {useMapStore} from '@/app/store/mapStore';
import {useMapControlsStore} from '@/app/store/mapControlsStore';
import {ACTIVE_TOOLS} from '@constants/map/tools';
import {GEO_UNIT_SINGULAR_NAMES} from '@constants/document/geoUnits';
import {MapPill} from './MapPill';
import {type Bbox, padBbox, queryRenderedGeoIdBounds, widenBbox} from '@utils/map/fitBounds';

const isBbox = (b: unknown): b is Bbox =>
  Array.isArray(b) && b.length === 4 && b.every(n => typeof n === 'number');

/**
 * Guides the break-into-blocks flow: prompts for a unit while the break tool
 * is armed, then (in block view) offers the exit, plus a re-center button
 * while the unit is out of view. Escape exits block view, or disarms the break
 * tool before a unit is picked.
 */
export const BlockModePill = () => {
  const activeTool = useMapControlsStore(state => state.activeTool);
  const setActiveTool = useMapControlsStore(state => state.setActiveTool);
  const bounds = useMapControlsStore(state => state.mapOptions.bounds);
  const captiveIds = useMapStore(state => state.captiveIds);
  const focusedParentId = useMapStore(state => state.focusFeatures[0]?.id?.toString());
  const parentGeoUnitType = useMapStore(state => state.mapDocument?.parent_geo_unit_type);
  const unitName = (parentGeoUnitType && GEO_UNIT_SINGULAR_NAMES[parentGeoUnitType]) || 'precinct';
  const exitBlockView = useMapStore(state => state.exitBlockView);
  const getMapRef = useMapStore(state => state.getMapRef);
  const inBlockView = captiveIds.size > 0;

  // Pan and zoom are free in block view; enterBlockView fits the map to the
  // unit via mapOptions.bounds. Offer a way back once the unit is off screen.
  const [unitOffscreen, setUnitOffscreen] = useState(false);
  useEffect(() => {
    const map = getMapRef();
    if (!inBlockView || !map || !isBbox(bounds)) return;
    const [west, south, east, north] = bounds;
    const fitZoom = map.cameraForBounds(bounds, {padding: 20})?.zoom ?? 0;
    const check = () => {
      const view = map.getBounds();
      const outside =
        east < view.getWest() ||
        west > view.getEast() ||
        north < view.getSouth() ||
        south > view.getNorth();
      // ponytail: "too far out" is a fixed 3 zoom levels below the entry fit,
      // where the unit is a speck; measure its on-screen size if that misfires.
      setUnitOffscreen(outside || map.getZoom() < fitZoom - 3);
    };
    check();
    map.on('move', check);
    return () => {
      map.off('move', check);
      setUnitOffscreen(false);
    };
  }, [inBlockView, bounds, getMapRef]);

  const recenter = () => {
    const map = getMapRef();
    if (!map || !isBbox(bounds)) return;
    // The entry bounds only count the unit's pieces in tiles loaded at entry;
    // take in any loaded since that reach past them.
    const seen =
      focusedParentId &&
      queryRenderedGeoIdBounds(map, useMapStore.getState().mapDocument, [focusedParentId]);
    map.fitBounds((seen && widenBbox(bounds, padBbox(seen, 0.3))) || bounds, {padding: 20});
  };

  if (inBlockView) {
    return (
      <>
        <div
          aria-hidden={!unitOffscreen}
          className={`absolute bottom-[96px] left-1/2 z-10 -translate-x-1/2 transition-all duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] motion-reduce:transition-none ${
            unitOffscreen
              ? 'scale-100 opacity-100'
              : 'pointer-events-none translate-y-2 scale-75 opacity-0'
          }`}
        >
          <Button
            size="2"
            variant="surface"
            className="shadow-lg"
            onClick={recenter}
            tabIndex={unitOffscreen ? 0 : -1}
            data-testid="block-view-recenter"
          >
            <Crosshair2Icon /> Re-center on the {unitName}
          </Button>
        </div>
        <MapPill
          testId="block-mode-pill"
          onEscape={exitBlockView}
          action={{label: 'Exit block view (Esc)', onClick: exitBlockView}}
        >
          {activeTool === ACTIVE_TOOLS.SHATTER ? (
            <>
              <b>Choose Paint</b> to paint these blocks, or another {unitName} to break
            </>
          ) : activeTool === ACTIVE_TOOLS.BRUSH || activeTool === ACTIVE_TOOLS.ERASER ? (
            <>
              {activeTool === ACTIVE_TOOLS.BRUSH ? 'Painting' : 'Erasing'} blocks ·{' '}
              <b>click another {unitName}</b> to move to it
            </>
          ) : (
            'Painting blocks'
          )}
        </MapPill>
      </>
    );
  }
  if (activeTool === ACTIVE_TOOLS.SHATTER) {
    return (
      <MapPill
        testId="block-mode-pill"
        icon={
          <InfoCircledIcon
            width={18}
            height={18}
            style={{color: 'var(--accent-9)', flexShrink: 0}}
          />
        }
        onEscape={() => setActiveTool(ACTIVE_TOOLS.BRUSH)}
      >
        <b>Choose a {unitName}</b> to break down into blocks
      </MapPill>
    );
  }
  return null;
};
