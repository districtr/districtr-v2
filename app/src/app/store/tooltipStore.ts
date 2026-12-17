import {TooltipState} from '@utils/map/types';
import {SUMMARY_TYPES, type SummaryType} from '@constants/demography/summary';
import type {ColumnarTableData} from '@utils/ParquetWorker/parquetWorker.types';
import {type Pov} from '@components/Shared/PovSwitcher';
import {createWithDevWrapperAndSubscribe} from './middlewares';

/** Inspect by overlay area's reading of one area (inspectOverlayArea): the
 * loaded rows inside it, plus block rows read on the side when exact. */
export interface AreaReading {
  key: string;
  exact: boolean;
  ids: string[];
  extraRows?: ColumnarTableData;
  loading: boolean;
  /** Exact, but the area was too big to fit on screen: only its part there. */
  partial?: boolean;
}

export interface ZoneDescriptionTooltipState {
  zone: number;
  x: number;
  y: number;
}

export interface TooltipStore {
  tooltip: TooltipState | null;
  setTooltip: (menu: TooltipState | null) => void;
  inspectorMode: SummaryType;
  setInspectorMode: (mode: SummaryType) => void;
  inspectorPov: Pov;
  setInspectorPov: (pov: Pov) => void;
  activeColumns: string[];
  setActiveColumns: (columns: string[]) => void;
  zoneDescriptionTooltip: ZoneDescriptionTooltipState | null;
  setZoneDescriptionTooltip: (tooltip: ZoneDescriptionTooltipState | null) => void;
  zoneDescriptionModalZone: number | null;
  setZoneDescriptionModalZone: (zone: number | null) => void;
  areaReading: AreaReading | null;
  setAreaReading: (reading: AreaReading | null) => void;
}

export const useTooltipStore = createWithDevWrapperAndSubscribe<TooltipStore>(
  'Districtr Tooltip Store'
)((set, get) => ({
  tooltip: null,
  setTooltip: tooltip => {
    const currentTooltip = get().tooltip;
    if (currentTooltip === tooltip) return;
    set({tooltip});
  },
  inspectorMode: SUMMARY_TYPES.VAP,
  setInspectorMode: mode => set({inspectorMode: mode}),
  inspectorPov: 'dem',
  setInspectorPov: pov => set({inspectorPov: pov}),
  activeColumns: [],
  setActiveColumns: columns => set({activeColumns: columns}),
  zoneDescriptionTooltip: null,
  setZoneDescriptionTooltip: tooltip => set({zoneDescriptionTooltip: tooltip}),
  zoneDescriptionModalZone: null,
  setZoneDescriptionModalZone: zone => set({zoneDescriptionModalZone: zone}),
  areaReading: null,
  setAreaReading: areaReading => set({areaReading}),
}));
