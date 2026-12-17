'use client';
import type * as maplibregl from 'maplibre-gl';
import {op, table, escape} from 'arquero';
import type {ColumnTable} from 'arquero';
import {FALLBACK_NUM_DISTRICTS} from '../../constants/map/layerStyle';
import {FALLBACK_NUM_COMMUNITIES} from '../../constants/document/limits';
import {
  BLOCK_SOURCE_ID,
  SELECTION_POINTS_SOURCE_ID,
  SELECTION_POINTS_SOURCE_ID_CHILD,
} from '../../constants/map/layerIds';
import {MapGeoJSONFeature} from 'maplibre-gl';
import {MapStore, useMapStore} from '../../store/mapStore';
import {useAssignmentsStore, ZoneAssignmentsMap} from '../../store/assignmentsStore';
import {useCoiAssignmentsStore} from '../../store/coiAssignmentsStore';
import {useChartStore} from '../../store/chartStore';
import {useMapControlsStore} from '../../store/mapControlsStore';
import {
  DemographyRow,
  MaxValues,
  AllTabularColumns,
  SummaryRecord,
  summaryStatsConfig,
  summaryStatsWithPctConfig,
  SummaryTable,
  TableRow,
  TabularDataWithPercent,
  AllMapConfigs,
  possibleRollups,
  possibleDerivedColumns,
} from '../api/summaryStats';
import {getColumnDerives, getPctDerives, getRollups} from './arquero';
import * as scale from 'd3-scale';
import {type AnyD3Scale} from '@/app/store/demography/types';
import {
  choroplethMapVariables,
  DEFAULT_COLOR_SCHEME,
  DEFAULT_COLOR_SCHEME_GRAY,
  DEFAULT_CONTINUOUS_COLOR_SCHEME,
  DEFAULT_CONTINUOUS_COLOR_SCHEME_GRAY,
  SIZED_CIRCLE_COLOR_SCHEME,
} from '@/app/store/demography/constants';
import {ColumnarTableData} from '../ParquetWorker/parquetWorker.types';
import {useDemographyStore} from '@/app/store/demography/demographyStore';
import {evalColumnConfigs} from '@/app/store/demography/demographyTableConfig';
import {
  SUMMARY_TYPES,
  COALITION_UNIVERSES,
  type CoalitionUniverse,
} from '@constants/demography/summary';
import {
  CoalitionGroupKey,
  COALITION_TOTAL_COLUMN_BY_UNIVERSE,
  COALITION_VARIABLE_BY_UNIVERSE,
  DemographyVariable,
} from '@constants/demography/coalition';
import {
  getAvailableCoalitionGroups,
  getMissingCoalitionGroups,
  getSelectedCoalitionColumns,
  isCoalitionVariable,
} from './coalition';
import {compareCoiZonesByRenderOrder, sortCommunitiesByRenderOrder} from '../communities';
import {MAP_MODES} from '@constants/map/mode';
import {type NullableZone} from '@constants/map/zone';
import {DEMOGRAPHIC_MODES} from '@constants/map/demographicMode';

type MapVariableConfig = {
  value: string;
  expression?: (row: any) => number; // eslint-disable-line @typescript-eslint/no-explicit-any -- accepts DemographyRow or Record<string, number>
  fixedScale?: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- visx AnyD3Scale is broader than our local AnyD3Scale
  variants?: Array<'percent' | 'raw'>;
  customLegendLabels?: string[];
  /** Column driving circle size in sized-circles mode; resolved from rollup config if unset */
  sizeColumn?: string;
};

const MAX_SIZED_CIRCLE_RADIUS_PX = 20;

const asNumericRecord = (row: SummaryRecord | Record<string, unknown>): Record<string, number> =>
  row as unknown as Record<string, number>;

type PopulationAssignmentRow = {
  path: string;
  zone: NullableZone;
};

type PopulationAssignments = ZoneAssignmentsMap | PopulationAssignmentRow[];

const getActivePopulationAssignments = (): PopulationAssignments => {
  const mapMode = useMapControlsStore.getState().mapMode;
  if (mapMode !== MAP_MODES.COI) {
    return new Map(useAssignmentsStore.getState().zoneAssignments);
  }

  const communityAssignments = useCoiAssignmentsStore.getState().communityAssignments;
  const assignmentRows: PopulationAssignmentRow[] = [];
  communityAssignments.forEach((geoids, communityId) => {
    geoids.forEach(geoid => {
      assignmentRows.push({path: geoid, zone: communityId});
    });
  });
  return assignmentRows;
};
/**
 * Class to organize queries on current demographic data
 */
/**
 * Key for a demography load: the shattered parents whose blocks it includes, plus the
 * document. demographyStore keys each load with it, and isLoadedFor compares against it.
 */
export const demographyDataHash = (brokenIds: Iterable<string>, documentId?: string) =>
  `${Array.from(brokenIds).join(',')}|${documentId}`;

class DemographyService {
  /**
   * Arquero main data table.
   * Reflects the stats pulled from the api/document/{doc id}/demography endpoint
   */
  table?: ColumnTable;

  /**
   * Separate table for choropleth overlay data (VTD-level).
   * Used so that loading VTD data for the overlay doesn't overwrite
   * zone-level populations used by the sidebar.
   */
  overlayTable?: ColumnTable;
  overlayHash: string = '';

  /**
   * The zone data table.
   * Updates to match the zone assignments in the state.
   */
  zoneTable?: ColumnTable;

  /**
   * True once `updatePublicDemography()` (public/read-only views) has loaded data.
   * `this.table` is then already one row per zone — see document.district_unions —
   * so population calculation must skip the block/zone join and assignment stores
   * entirely, which are never populated in view mode. Reset by `update()` (edit/COI
   * path) and `clear()` so edit and view sessions can't leak state into each other.
   */
  private isPublicSource: boolean = false;

  /**
   * The summary of populations.
   */
  populations: SummaryTable = [];

  /**
   * The hash representing the current state of the cache.
   */
  hash: string = '';

  /**
   * The column used for identifying rows.
   */
  id_col: string = 'path';

  availableColumns: AllTabularColumns[number][] = [];

  /**
   * Available summary statistics / derived values.
   */
  summaryStats: {
    TOTPOP?: (typeof summaryStatsWithPctConfig)[typeof SUMMARY_TYPES.TOTPOP];
    VAP?: (typeof summaryStatsWithPctConfig)[typeof SUMMARY_TYPES.VAP];
    idealpop?: number;
    totalPopulation?: number;
    unassigned?: number;
  } = {};

  zoneStats: {
    maxValues?: MaxValues & Record<string, number>;
    maxPopulation?: number;
    minPopulation?: number;
    range?: number;
    paintedZones?: number;
  } = {};

  /**
   * Universe-wide totals (full geography rollup): COI mode comparison and the
   * elections table's Overall row.
   */
  universeTotals: SummaryRecord | null = null;

  colorScale?: AnyD3Scale;

  /**
   * Assigned ids with no demography row, recorded when a fresh load still fails the
   * population join. That's bad saved data: the panel shows an error instead of bars
   * and the assignment check reports them. Cleared by any successful calculation.
   */
  unmatchedPaths: string[] = [];
  private lastMissingPaths: string[] = [];

  /** Drops repaired ids from unmatchedPaths (they were flagged against the old table). */
  clearUnmatched(ids: string[]): void {
    const repaired = new Set(ids);
    this.unmatchedPaths = this.unmatchedPaths.filter(id => !repaired.has(id));
  }

  /**
   * Whether the loaded table (and so unmatchedPaths) is for these shattered parents on
   * this document. After a shatter or heal it isn't until the reload lands.
   */
  isLoadedFor(brokenIds: Iterable<string>, documentId: string): boolean {
    return this.hash === demographyDataHash(brokenIds, documentId);
  }

  /**
   * Cache of `getFiltered()` results keyed by county/VTD id, so repeatedly
   * re-entering the same county under the brush (e.g. dragging back and
   * forth across a border) doesn't re-scan `table`. Invalidated wherever
   * `table` is reassigned — see `update()`, `updatePublicDemography()`, and
   * `clear()`.
   */
  private filteredCache: Map<string, MapGeoJSONFeature[]> = new Map();

  /**
   * Updates the cache with freshly loaded demographic columns/results.
   *
   * @param columns - Available column names included in `data`.
   * @param data - Columnar demographic rows keyed by column name.
   * @param hash - Cache key for this data snapshot (document + shatter context).
   */
  update(
    columns: AllTabularColumns[number][],
    data: ColumnarTableData,
    hash: string,
    coalitionGroups: CoalitionGroupKey[] = []
  ): void {
    if (hash === this.hash) return;
    this.isPublicSource = false;
    this.availableColumns = columns;
    this.filteredCache.clear();
    this.table = table(data).derive(getColumnDerives(columns)).dedupe('path');
    const popsOk = this.updatePopulations({
      zoneAssignments: getActivePopulationAssignments(),
      coalitionGroups,
    });
    if (!popsOk) {
      // A failed join on a fresh load is bad saved data (updateData's request-id guard
      // drops stale loads), so record the unmatched ids for the panel and the check.
      // Summary stats only read the table, so finish them; a repair then only needs
      // updatePopulations.
      this.unmatchedPaths = this.lastMissingPaths;
      this.updateSummaryStats();
      this.hash = hash;
      useChartStore.getState().setDataUpdateHash(`${performance.now()}`);
      return;
    }
    this.updateSummaryStats();
    this.hash = hash;
  }

  /**
   * View-mode counterpart to `update()`: loads demography that the backend has
   * already aggregated per district (document.district_unions), so there is no
   * assignments concept to thread through — see calculatePopulationsFromZoneTable.
   */
  updatePublicDemography(
    columns: AllTabularColumns[number][],
    data: ColumnarTableData,
    hash: string,
    coalitionGroups: CoalitionGroupKey[] = []
  ): void {
    if (hash === this.hash) return;
    this.isPublicSource = true;
    this.availableColumns = columns;
    this.filteredCache.clear();
    this.table = table(data).derive(getColumnDerives(columns)).dedupe('path');
    const popsOk = this.updatePopulations({coalitionGroups});
    if (!popsOk) return;
    this.updateSummaryStats();
    this.hash = hash;
  }

  /**
   * Loads VTD-level data for the choropleth overlay without touching
   * the main table, populations, or summary stats.
   */
  updateOverlay(columns: AllTabularColumns[number][], data: ColumnarTableData, hash: string): void {
    if (hash === this.overlayHash) return;
    this.overlayTable = table(data)
      .derive(getColumnDerives(columns))
      .dedupe('path')
      .derive(getPctDerives(columns));
    this.overlayHash = hash;
  }

  /**
   * Updates the zone table with new zone assignments.
   *
   * @param zoneAssignments - The zone assignments to update.
   */
  updateZoneTable(zoneAssignments: PopulationAssignments): void {
    const assignmentRows =
      zoneAssignments instanceof Map
        ? Array.from(zoneAssignments.entries()).map(([path, zone]) => ({path, zone}))
        : zoneAssignments;
    const normalizedAssignmentRows = assignmentRows.filter(
      ({path, zone}) => Boolean(path) && zone !== undefined && zone !== null
    );
    const rows = normalizedAssignmentRows.length;
    const zoneColumns = {
      path: new Array(rows),
      zone: new Array(rows),
    };
    normalizedAssignmentRows.forEach(({path, zone}, i) => {
      zoneColumns.path[i] = path;
      zoneColumns.zone[i] = zone;
    });
    this.zoneTable = table(zoneColumns);
  }

  /**
   * Clears the cache.
   */
  clear(): void {
    this.table = undefined;
    this.overlayTable = undefined;
    this.overlayHash = '';
    this.zoneTable = undefined;
    this.isPublicSource = false;
    this.populations = [];
    this.summaryStats = {};
    this.universeTotals = null;
    this.hash = '';
    this.colorScale = undefined;
    this.zoneStats = {};
    this.unmatchedPaths = [];
    this.filteredCache.clear();
  }

  private getCoalitionColumns(
    coalitionGroups: CoalitionGroupKey[],
    universe: CoalitionUniverse
  ): Array<AllTabularColumns[number]> {
    return getSelectedCoalitionColumns({
      selectedGroups: coalitionGroups,
      availableColumns: this.availableColumns,
      universe,
    });
  }

  private applyCoalitionColumns(rows: SummaryTable, coalitionGroups: CoalitionGroupKey[]) {
    const coalitionColumnsByUniverse: Record<
      CoalitionUniverse,
      Array<AllTabularColumns[number]>
    > = {
      TOTPOP: this.getCoalitionColumns(coalitionGroups, SUMMARY_TYPES.TOTPOP),
      VAP: this.getCoalitionColumns(coalitionGroups, SUMMARY_TYPES.VAP),
    };
    rows.forEach(row => {
      const record = asNumericRecord(row);
      Object.values(COALITION_UNIVERSES).forEach(universe => {
        const coalitionVariable = COALITION_VARIABLE_BY_UNIVERSE[universe];
        const totalColumn = COALITION_TOTAL_COLUMN_BY_UNIVERSE[universe];
        const coalitionCount = coalitionColumnsByUniverse[universe].reduce((sum, column) => {
          const value = record[column];
          return sum + (Number.isFinite(value) ? value : 0);
        }, 0);
        const totalValue = record[totalColumn];
        record[coalitionVariable] = coalitionCount;
        record[`${coalitionVariable}_pct`] =
          Number.isFinite(totalValue) && totalValue > 0 ? coalitionCount / totalValue : NaN;
      });
    });
  }

  private updateCoalitionMaxValues(rows: SummaryTable) {
    const maxValues = {...(this.zoneStats.maxValues ?? {})} as Record<string, number>;
    Object.values(COALITION_UNIVERSES).forEach(universe => {
      const variable = COALITION_VARIABLE_BY_UNIVERSE[universe];
      const pctVariable = `${variable}_pct`;
      const rawMax = Math.max(0, ...rows.map(row => asNumericRecord(row)[variable] ?? 0));
      const pctMax = Math.max(
        0,
        ...rows
          .map(row => asNumericRecord(row)[pctVariable])
          .filter(value => Number.isFinite(value))
      );
      maxValues[variable] = rawMax;
      maxValues[pctVariable] = pctMax;
    });
    this.zoneStats.maxValues = maxValues as MaxValues & Record<string, number>;
  }
  /**
   * Gets the filtered data for a given ID.
   *
   * @param id - The ID to filter by.
   * @returns The filtered data.
   */
  getFiltered(id: string): MapGeoJSONFeature[] {
    if (!this.table) {
      return [];
    }
    const cached = this.filteredCache.get(id);
    if (cached) {
      return cached;
    }
    const ids = this.table
      .select(this.id_col, 'sourceLayer', 'total_pop_20')
      .params({
        id: id,
        vtdId: `vtd:${id}`,
      })
      .filter(
        (row: TableRow, $: {id: string; vtdId: string}) =>
          op.startswith(row['path'], $.id) || op.startswith(row['path'], $.vtdId)
      )
      .objects()
      .map((properties: TableRow) => ({
        id: properties.path,
        sourceLayer: properties.sourceLayer,
        source: BLOCK_SOURCE_ID,
        properties,
      })) as MapGeoJSONFeature[];
    this.filteredCache.set(id, ids);
    return ids;
  }

  /**
   * Whether the currently loaded units span more than one county. Early-exits
   * on the second distinct county FIPS found — callers only need "more than
   * one," never the actual count or the list, so there's no reason to scan
   * past that. `path` values look like `vtd:48001000001` (or without a type
   * prefix for some geography levels) — the state+county FIPS is always the
   * 5 digits right after any `<type>:` prefix.
   */
  spansMultipleCounties(): boolean {
    if (!this.table) return false;
    const paths = this.table.array(this.id_col) as string[];
    if (!paths.length) return false;
    const toGeoid = (path: string) =>
      path.includes(':') ? path.slice(path.indexOf(':') + 1) : path;
    const firstCountyFips = toGeoid(paths[0]).slice(0, 5);
    for (let i = 1; i < paths.length; i++) {
      if (!toGeoid(paths[i]).startsWith(firstCountyFips)) return true;
    }
    return false;
  }

  /**
   * Whether every loaded unit id starts with a 5-digit state+county FIPS
   * (after any `<type>:` prefix). County brush matches units by that prefix,
   * so on a map whose ids are names (Navajo Nation's chapters: `ALAMO`) it
   * finds nothing to paint.
   */
  hasCountyCodedIds(): boolean {
    if (!this.table) return false;
    const paths = this.table.array(this.id_col) as string[];
    return paths.every(path => /^\d{5}/.test(path.slice(path.indexOf(':') + 1)));
  }

  /**
   * Calculates the populations based on zone assignments.
   *
   * @param zoneAssignments - The zone assignments to use for calculation.
   * @returns The calculated populations.
   */
  calculatePopulations(
    zoneAssignments?: PopulationAssignments,
    coalitionGroups: CoalitionGroupKey[] = []
  ): {ok: true; table: SummaryTable} | {ok: false} {
    if (this.isPublicSource) {
      return this.calculatePopulationsFromZoneTable(coalitionGroups);
    }
    this.updateZoneTable(zoneAssignments ?? getActivePopulationAssignments());

    if (!this.table || !this.zoneTable) {
      return {
        ok: false,
      };
    }
    const joinedTable = this.table.join_full(this.zoneTable, ['path', 'path']);
    const missingPopulations = joinedTable.filter(
      escape(
        (row: TableRow & {zone: NullableZone}) =>
          row['total_pop_20'] === undefined && row['zone'] !== undefined
      )
    );
    if (missingPopulations.size) {
      // Deduped: community assignments repeat a geoid once per community it's in.
      this.lastMissingPaths = Array.from(new Set(missingPopulations.array('path') as string[]));
      return {
        ok: false,
      };
    }
    const columns = this.table.columnNames();
    const populationsTable = joinedTable
      .groupby('zone')
      .rollup(getRollups(columns, 'sum'))
      .derive(getPctDerives(columns));

    const maxRollups = populationsTable
      .rollup(getRollups(columns, 'max'))
      .objects()[0] as MaxValues;

    return this.finalizePopulations(
      populationsTable.objects() as SummaryTable,
      maxRollups,
      coalitionGroups
    );
  }

  /**
   * View-mode counterpart to the block-join path above. `this.table` is already
   * one row per zone (the backend pre-aggregates demography per district — see
   * document.district_unions), so population calculation is just deriving `zone`
   * from `path` and percent columns; no assignments/join concept applies.
   */
  private calculatePopulationsFromZoneTable(
    coalitionGroups: CoalitionGroupKey[]
  ): {ok: true; table: SummaryTable} | {ok: false} {
    if (!this.table) {
      return {ok: false};
    }
    const columns = this.table.columnNames();
    const populationsTable = this.table
      .derive({
        zone: escape((row: TableRow) => (row.path === '__unassigned__' ? null : +row.path)),
      })
      .derive(getPctDerives(columns));

    const maxRollups = populationsTable
      .rollup(getRollups(columns, 'max'))
      .objects()[0] as MaxValues;

    return this.finalizePopulations(
      populationsTable.objects() as SummaryTable,
      maxRollups,
      coalitionGroups
    );
  }

  /**
   * Shared tail of both population-calculation paths: fills in zero rows for
   * unpainted/unassigned zones, applies coalition columns, sorts, and updates
   * zoneStats/summaryStats derived from the final per-zone table.
   */
  private finalizePopulations(
    zonePopulationsTable: SummaryTable,
    maxRollups: MaxValues | undefined,
    coalitionGroups: CoalitionGroupKey[]
  ): {ok: true; table: SummaryTable} {
    const mapState = useMapStore.getState();
    const mapMode = useMapControlsStore.getState().mapMode;
    const zoneIds =
      mapMode === MAP_MODES.COI
        ? sortCommunitiesByRenderOrder(mapState.communities).map(community => community.id)
        : Array.from(
            {length: mapState.mapDocument?.num_districts ?? FALLBACK_NUM_DISTRICTS},
            (_, i) => i + 1
          );

    if (maxRollups) {
      this.zoneStats.maxValues = maxRollups as MaxValues & Record<string, number>;
    }
    const populatedZoneIds = new Set(
      zonePopulationsTable
        .map(row => row.zone)
        .filter((zone): zone is number => zone !== undefined && zone !== null)
    );
    for (const zoneId of zoneIds) {
      if (!populatedZoneIds.has(zoneId)) {
        // @ts-ignore
        zonePopulationsTable.push({zone: zoneId, total_pop_20: 0});
      }
    }
    this.applyCoalitionColumns(zonePopulationsTable, coalitionGroups);
    this.updateCoalitionMaxValues(zonePopulationsTable);
    this.populations = zonePopulationsTable.sort((left, right) => {
      if (left.zone === undefined || left.zone === null) return 1;
      if (right.zone === undefined || right.zone === null) return -1;
      if (mapMode === MAP_MODES.COI) {
        return compareCoiZonesByRenderOrder(left.zone, right.zone, mapState.communities);
      }
      return left.zone - right.zone;
    });
    const popNumbers = this.populations
      .filter(row => row.zone !== undefined && row.zone !== null)
      .map(row => row.total_pop_20);
    this.zoneStats.maxPopulation = Math.max(...popNumbers);
    this.zoneStats.minPopulation = Math.min(...popNumbers);
    this.zoneStats.range = this.zoneStats.maxPopulation - this.zoneStats.minPopulation;
    this.summaryStats.unassigned = this.populations.find(f => !f.zone)?.total_pop_20 ?? 0;
    this.zoneStats.paintedZones = popNumbers.filter(pop => pop > 0).length;
    return {
      ok: true,
      table: this.populations,
    };
  }

  /**
   * Calculates the summary statistics.
   */
  updateSummaryStats(): void {
    if (!this.table) return;
    const columns = this.table.columnNames();
    this.table = this.table.derive(getPctDerives(columns));
    const summaries = this.table.rollup(getRollups(columns, 'sum')).objects()[0] as SummaryRecord;
    const mapState = useMapStore.getState();
    const mapDocument = mapState.mapDocument;
    const mapMode = useMapControlsStore.getState().mapMode;
    const numZones =
      mapMode === MAP_MODES.COI
        ? Math.max(mapState.communities.length, FALLBACK_NUM_COMMUNITIES)
        : (mapDocument?.num_districts ?? FALLBACK_NUM_DISTRICTS);

    Object.entries(summaryStatsConfig).forEach(([key, config]) => {
      const summaryStats: Partial<DemographyRow> = {};
      config['columns'].forEach(col => (summaryStats[col] = summaries[col]));
      // @ts-ignore
      this.summaryStats[key] = summaryStats as SummaryRecord;
    });

    this.summaryStats.totalPopulation = summaries.total_pop_20;
    this.summaryStats.idealpop = Math.round(summaries.total_pop_20 / numZones);

    const universeRow: Record<string, unknown> = {...summaries, zone: 0};
    possibleRollups.forEach(rollup => {
      const totalVal = summaries[rollup.total as keyof typeof summaries];
      const colVal = summaries[rollup.col as keyof typeof summaries];
      if (typeof totalVal === 'number' && totalVal !== 0 && typeof colVal === 'number') {
        universeRow[rollup.col + '_pct'] = colVal / totalVal;
      }
    });
    this.universeTotals = universeRow as SummaryRecord;
    useChartStore.getState().setDataUpdateHash(`${performance.now()}`);
  }

  /** Sums for these loaded rows, plus `extraRows` (rows read on the side, such
   * as the blocks of unbroken units an area inspection reads). */
  calculateSummaryStats(
    ids: string[],
    _columns?: string[],
    extraRows?: ColumnarTableData
  ): Array<Record<string, number>> {
    if (!this.table) return [];
    const columns = this.table.columnNames().filter(f => !_columns || _columns.includes(f));
    const loaded = this.table
      .params({
        _hoverIds: ids,
      }) // @ts-expect-error
      .filter((d, $) => op.includes($._hoverIds, d.path));
    const extra = extraRows?.path.length
      ? table(extraRows).derive(getColumnDerives(this.availableColumns))
      : null;
    const rows = (
      extra
        ? loaded.concat(extra.select(extra.columnNames().filter(c => columns.includes(c))))
        : loaded
    )
      .rollup(getRollups(columns, 'sum'))
      .derive(getPctDerives(columns));
    return rows.objects();
  }

  /**
   * Helper to manage the arquero quantile function.
   *
   * Uses `overlayTable` (VTD-level choropleth data) when available,
   * falling back to `table` (zone-level data) for editor mode where
   * overlayTable is never populated.
   */
  calculateQuantiles(
    config: MapVariableConfig,
    variableName: string,
    numberOfBins: number
  ): {quantilesObject: {[q: string]: number}; quantilesList: number[]} | null {
    const dataTable = this.overlayTable ?? this.table;
    if (!dataTable) return null;
    const derives = {
      quantileVariable: config.expression
        ? escape(config.expression)
        : escape((row: Record<string, number>) => row[variableName]),
    };
    const rollups = new Array(numberOfBins + 1)
      .fill(0)
      .map((f, i) => (i === 0 ? i : Math.round((1 / numberOfBins) * i * 100) / 100))
      .reduce(
        (acc, curr, i) => {
          acc[`q${curr * 100}`] = op.quantile('quantileVariable', curr);
          return acc;
        },
        {} as {[key: string]: ReturnType<typeof op.quantile>}
      );
    const quantilesObject = dataTable.derive(derives).rollup(rollups).objects()[0] as {
      [q: string]: number;
    };
    const quantilesList = Object.values(quantilesObject)
      .sort((a, b) => a - b)
      .slice(1, -1);
    return {
      quantilesObject,
      quantilesList,
    };
  }

  paintDemography({
    config,
    variableName,
    mapRef,
    ids,
  }: {
    config: MapVariableConfig;
    variableName: string;
    mapRef: maplibregl.Map;
    ids?: string[];
  }) {
    // Use overlayTable (VTD-level) when available; fall back to table (zone-level).
    const dataTable = this.overlayTable ?? this.table;
    if (!dataTable || !this.colorScale) return;
    const source = mapRef.getSource(BLOCK_SOURCE_ID) as {type?: string} | undefined;
    const useVectorSourceLayer = source?.type === 'vector';
    const colorScale = this.colorScale!;

    if (!useVectorSourceLayer) {
      this.populations.forEach(row => {
        const zone = row.zone;
        if (!zone) return;
        const zoneId = String(zone);
        if (ids && !ids.includes(zoneId)) return;
        const value = config.expression
          ? config.expression(row as unknown as DemographyRow)
          : (row[variableName as keyof typeof row] as number | undefined);
        let color = '#CCCCCC';
        if (value !== undefined && !isNaN(+value)) {
          color = colorScale(+value);
        }
        mapRef.setFeatureState(
          {
            source: BLOCK_SOURCE_ID,
            id: zoneId,
          },
          {
            color,
            hasColor: true,
          }
        );
      });
      return;
    }

    const derives = {
      color: config.expression
        ? escape(config.expression)
        : escape((row: Record<string, number>) => row[variableName]),
    };
    let rows = dataTable.derive(derives).select('path', 'sourceLayer', 'color');
    if (ids) {
      rows = rows.filter(escape((row: TableRow) => ids.includes(row.path)));
    }
    (rows.objects() as Array<TableRow & {color: number}>).forEach(row => {
      const id = row.path;
      if (!id) return;
      const value = row['color'];
      let color = '#CCCCCC';
      if (!isNaN(+value)) {
        color = colorScale(+value);
      }
      mapRef.setFeatureState(
        {
          source: BLOCK_SOURCE_ID,
          sourceLayer: useVectorSourceLayer ? row.sourceLayer : undefined,
          id,
        },
        {
          color,
          hasColor: true,
        }
      );
    });
  }

  /**
   * Paints the sized-circles mode: circles at unit centroids on the selection
   * point sources, sized by the universe total population and shaded by the
   * current color scale (typically the percent share).
   */
  paintSizedCircles({
    config,
    variableName,
    mapRef,
  }: {
    config: MapVariableConfig;
    variableName: string;
    mapRef: maplibregl.Map;
  }) {
    const dataTable = this.overlayTable ?? this.table;
    if (!dataTable || !this.colorScale) return;
    const colorScale = this.colorScale;
    // Universe total for the selected variable: race groups and totals resolve via
    // rollup config; voter history via its derived `*_total` column.
    const sizeColumn =
      config.sizeColumn ??
      possibleRollups.find(r => r.col === config.value)?.total ??
      possibleDerivedColumns.find(d => d.column === config.value && d.label.endsWith('_total'))
        ?.label;
    if (!sizeColumn) return;
    const derives = {
      colorValue: config.expression
        ? escape(config.expression)
        : escape((row: Record<string, number>) => row[variableName]),
      sizeValue: escape((row: Record<string, number>) => row[sizeColumn]),
    };
    const rows = dataTable
      .derive(derives)
      .select('path', 'sourceLayer', 'colorValue', 'sizeValue')
      .objects() as Array<TableRow & {colorValue: number; sizeValue: number}>;
    const maxSize = rows.reduce((max, row) => Math.max(max, row.sizeValue || 0), 0);
    if (!maxSize) return;
    const parentLayer = useMapStore.getState().mapDocument?.parent_layer;
    rows.forEach(row => {
      if (!row.path) return;
      const color = isNaN(+row.colorValue) ? '#CCCCCC' : colorScale(+row.colorValue);
      // sqrt so circle AREA is proportional to population
      const radius =
        row.sizeValue > 0 ? MAX_SIZED_CIRCLE_RADIUS_PX * Math.sqrt(row.sizeValue / maxSize) : 0;
      mapRef.setFeatureState(
        {
          source:
            row.sourceLayer === parentLayer
              ? SELECTION_POINTS_SOURCE_ID
              : SELECTION_POINTS_SOURCE_ID_CHILD,
          id: row.path,
        },
        {color, radius, hasColor: true}
      );
    });
  }

  /**
   * Generates a color scale for demographic data and applies it to the map.
   *
   * @param {Object} params - The parameters for generating the color scale.
   * @param {AllDemographyVariables} params.variable - The demographic variable to visualize.
   * @param {maplibregl.Map} params.mapRef - The reference to the map instance.
   * @param {MapStore['mapDocument']} params.mapDocument - The map document from the store.
   * @param {number} params.numberOfBins - The number of bins for the color scale.
   * @param {boolean} params.paintMap - Whether to paint the map with the generated color scale.
   *
   * @returns {d3.ScaleThreshold<number, string> | undefined} The generated color scale or undefined if prerequisites are not met.
   */
  calculateDemographyColorScale({
    variable,
    variant,
    mapRef,
    mapDocument,
    numberOfBins,
    paintMap,
    coalitionGroups = [],
  }: {
    variable: DemographyVariable;
    variant: 'percent' | 'raw';
    mapRef: maplibregl.Map;
    mapDocument: MapStore['mapDocument'];
    numberOfBins: number;
    paintMap?: boolean;
    coalitionGroups?: CoalitionGroupKey[];
  }) {
    const dataSoureExists = mapRef?.getSource(BLOCK_SOURCE_ID);
    let config: MapVariableConfig | undefined = Object.values(choroplethMapVariables)
      .flat()
      .find(v => v.value === variable);

    if ((!this.table && !this.overlayTable) || !dataSoureExists) return;
    if (!config && isCoalitionVariable(variable)) {
      const universe =
        variable === COALITION_VARIABLE_BY_UNIVERSE.TOTPOP
          ? SUMMARY_TYPES.TOTPOP
          : SUMMARY_TYPES.VAP;
      const totalColumn = COALITION_TOTAL_COLUMN_BY_UNIVERSE[universe];
      const coalitionColumns = this.getCoalitionColumns(coalitionGroups, universe);
      if (!coalitionColumns.length) return;
      config = {
        value: variable,
        variants: ['percent', 'raw'],
        sizeColumn: totalColumn,
        expression: (row: Record<string, number>) => {
          const coalitionTotal = coalitionColumns.reduce((sum, column) => {
            const value = row[column];
            return sum + (Number.isFinite(value) ? value : 0);
          }, 0);
          if (variant === 'raw') return coalitionTotal;
          const total = row[totalColumn];
          return Number.isFinite(total) && total > 0 ? coalitionTotal / total : NaN;
        },
      };
    }
    if (!config) return;
    const variableName = (
      variant === 'percent' && config.variants?.includes('percent')
        ? `${config.value}_pct`
        : config.value
    ) as string;
    const isTotal = !config.variants;
    if (config.fixedScale) {
      this.colorScale = config.fixedScale as AnyD3Scale;
    } else if (isTotal || (variant === 'percent' && config.variants?.includes('percent'))) {
      // Unclassed continuous scale: 0-100% for share-of-population maps,
      // 0-max for total population maps
      const displayMode = useMapControlsStore.getState().mapOptions.demographicDisplayMode;
      // Grayscale only for the polygon overlay atop colored districts;
      // circles shade transparent-to-black so district colors show through
      const interpolator =
        displayMode === DEMOGRAPHIC_MODES.SIZED_CIRCLES
          ? SIZED_CIRCLE_COLOR_SCHEME
          : displayMode === DEMOGRAPHIC_MODES.OVERLAY
            ? DEFAULT_CONTINUOUS_COLOR_SCHEME_GRAY
            : DEFAULT_CONTINUOUS_COLOR_SCHEME;
      let domainMax = 1;
      if (isTotal) {
        const dataTable = (this.overlayTable ?? this.table)!;
        const stats = dataTable.rollup({maxValue: op.max(variableName)}).objects()[0] as {
          maxValue?: number;
        };
        domainMax = stats?.maxValue || 1;
      }
      this.colorScale = scale
        .scaleSequential(interpolator)
        .domain([0, domainMax])
        .clamp(true) as AnyD3Scale;
    } else {
      const quantiles = this.calculateQuantiles(config, variableName, numberOfBins);
      if (!quantiles) return;
      const uniqueQuantiles = Array.from(new Set(quantiles.quantilesList));
      const actualBinsLength = Math.min(numberOfBins, uniqueQuantiles.length + 1);

      const displayMode = useMapControlsStore.getState().mapOptions.demographicDisplayMode;
      const defaultColor =
        displayMode === DEMOGRAPHIC_MODES.OVERLAY
          ? DEFAULT_COLOR_SCHEME_GRAY
          : DEFAULT_COLOR_SCHEME;
      let colorscheme = defaultColor[Math.max(3, actualBinsLength)];

      if (actualBinsLength < 3) {
        colorscheme = colorscheme.slice(0, actualBinsLength);
      }
      this.colorScale = scale
        .scaleThreshold<number, string>()
        .domain(uniqueQuantiles)
        .range(colorscheme);
    }
    if (paintMap) {
      const displayMode = useMapControlsStore.getState().mapOptions.demographicDisplayMode;
      if (displayMode === DEMOGRAPHIC_MODES.SIZED_CIRCLES) {
        this.paintSizedCircles({config, variableName, mapRef});
      } else {
        this.paintDemography({
          config,
          variableName,
          mapRef,
        });
      }
    }
    return this.colorScale;
  }

  /**
   * Updates the populations based on zone assignments.
   *
   * @param zoneAssignments - The zone assignments to use for updating populations.
   */
  updatePopulations(
    {
      zoneAssignments,
      coalitionGroups,
    }: {
      zoneAssignments?: PopulationAssignments;
      coalitionGroups: CoalitionGroupKey[];
    } = {
      coalitionGroups: [],
    }
  ) {
    const populations = this.calculatePopulations(zoneAssignments, coalitionGroups);
    if (populations.ok) {
      this.unmatchedPaths = [];
      useChartStore.getState().setDataUpdateHash(`${performance.now()}`);
      return true;
    } else {
      return false;
    }
    // .max .range
  }

  getCoalitionUniverseStats(summaryType: CoalitionUniverse, coalitionGroups: CoalitionGroupKey[]) {
    const summaryStats = this.summaryStats[summaryType] as Record<string, number> | undefined;
    if (!summaryStats) {
      return {
        universeTotal: 0,
        coalitionTotal: 0,
        coalitionPct: NaN,
        availableGroups: [] as CoalitionGroupKey[],
        missingGroups: [] as CoalitionGroupKey[],
      };
    }
    const totalColumn = COALITION_TOTAL_COLUMN_BY_UNIVERSE[summaryType];
    const selectedColumns = this.getCoalitionColumns(coalitionGroups, summaryType);
    const universeTotal = summaryStats[totalColumn] ?? 0;
    const coalitionTotal = selectedColumns.reduce((sum, column) => {
      const value = summaryStats[column];
      return sum + (Number.isFinite(value) ? value : 0);
    }, 0);
    return {
      universeTotal,
      coalitionTotal,
      coalitionPct: universeTotal > 0 ? coalitionTotal / universeTotal : NaN,
      availableGroups: getAvailableCoalitionGroups(this.availableColumns, summaryType),
      missingGroups: getMissingCoalitionGroups(coalitionGroups, this.availableColumns, summaryType),
    };
  }
}

// global demography cache
export const demographyService = new DemographyService();
