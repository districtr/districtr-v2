import {create} from 'zustand';
import {persist} from 'zustand/middleware';
import {ACTIVE_TOOLS, SUPER_DRAW_TOOLS} from '@constants/map/tools';
import {DEMOGRAPHIC_MODES} from '@constants/map/demographicMode';
import {MAP_MODE_DEFAULT_OPTIONS} from '@constants/map/mapModeDefaults';
import {DEFAULT_MAP_OPTIONS, useMapControlsStore} from './mapControlsStore';
import {useOverlayStore} from './overlayStore';
import {setPaintBy} from '@utils/map/paintBy';
import {overlayIdOf} from '@constants/map/paintBy';

export type ToolbarState = {
  // Super Draw exposes the full editing toolset; plain Draw hides the advanced
  // tools/settings. Persisted so a user's choice sticks across sessions.
  superDraw: boolean;
  setSuperDraw: (superDraw: boolean) => void;
  // Super Draw can opt out of the workflow tabs back into the legacy stacked
  // sidebar panels. Only honored while superDraw is on; persisted alongside it.
  stackedSidebar: boolean;
  setStackedSidebar: (stackedSidebar: boolean) => void;
  /** Draw mode requested from the view switcher while an edit-password unlock
   * is pending — applied by the password modal on success, cleared on cancel.
   * Never persisted, so a cancelled prompt can't flip the saved mode. */
  pendingSuperDraw: boolean | null;
  setPendingSuperDraw: (pending: boolean | null) => void;
};

export const useToolbarStore = create(
  persist<ToolbarState>(
    set => ({
      pendingSuperDraw: null,
      setPendingSuperDraw: pendingSuperDraw => set({pendingSuperDraw}),
      stackedSidebar: false,
      setStackedSidebar: stackedSidebar => set({stackedSidebar}),
      superDraw: false,
      setSuperDraw: superDraw => {
        set({superDraw});
        if (superDraw) {
          // The plan's locks apply again; don't leave the brush on a locked district.
          useMapControlsStore.getState().selectUnlockedZone();
          return;
        }
        // Leaving Super Draw: back out of super-only state so the user isn't
        // stranded on a hidden tool or a setting Draw has no control for.
        // Draw mode always runs on the global defaults for these.
        // Painting by blocks or by overlay area is Super Draw only.
        const {paintBy} = useMapControlsStore.getState().mapOptions;
        if (paintBy === 'blocks' || overlayIdOf(paintBy)) setPaintBy('units');
        const controls = useMapControlsStore.getState();
        if (SUPER_DRAW_TOOLS.includes(controls.activeTool)) {
          controls.setActiveTool(ACTIVE_TOOLS.PAN);
        }
        // An armed mask selection swallows map clicks, and its cancel controls
        // are Super Draw only. An active mask stays: Draw can still release it.
        const overlays = useOverlayStore.getState();
        if (overlays.selectingLayerId) overlays.clearPaintConstraint();
        const {demographicDisplayMode} = controls.mapOptions;
        controls.setMapOptions({
          basemap: MAP_MODE_DEFAULT_OPTIONS[controls.mapMode].basemap,
          showPopulationNumbers: DEFAULT_MAP_OPTIONS.showPopulationNumbers,
          highlightBrokenDistricts: DEFAULT_MAP_OPTIONS.highlightBrokenDistricts,
          zonesOpacity: DEFAULT_MAP_OPTIONS.zonesOpacity,
          demographicDisplayMode:
            demographicDisplayMode === DEMOGRAPHIC_MODES.SIDE_BY_SIDE
              ? DEMOGRAPHIC_MODES.OVERLAY
              : demographicDisplayMode,
        });
      },
    }),
    {
      name: 'toolbarStore',
      // v3 drops the legacy toolbar layout state and the toolbar-size picker
      // (the size is a fixed constant now); only the mode choice persists.
      version: 3,
      // @ts-ignore - legacy persisted state had extra fields
      migrate: persistedState => {
        const prev = (persistedState ?? {}) as Partial<ToolbarState>;
        return {
          superDraw: prev.superDraw ?? false,
          stackedSidebar: prev.stackedSidebar ?? false,
        } as ToolbarState;
      },
      // @ts-ignore - persisted state is a partial of ToolbarState
      partialize: state => ({superDraw: state.superDraw, stackedSidebar: state.stackedSidebar}),
    }
  )
);
