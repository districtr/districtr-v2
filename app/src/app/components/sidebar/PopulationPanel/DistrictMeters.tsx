'use client';
import React, {useContext, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Box, Button, DropdownMenu, Flex, IconButton, Text, Tooltip} from '@radix-ui/themes';
import {
  ChevronRightIcon,
  DotsHorizontalIcon,
  EyeNoneIcon,
  EyeOpenIcon,
  LockClosedIcon,
  LockOpen2Icon,
  TableIcon,
  ZoomInIcon,
} from '@radix-ui/react-icons';
import {useMapStore} from '@store/mapStore';
import {useMapControlsStore} from '@store/mapControlsStore';
import {useToolbarStore} from '@store/toolbarStore';
import {DEFAULT_CHART_OPTIONS, useChartStore} from '@store/chartStore';
import {useZonePopulations} from '@/app/hooks/useDemography';
import {useSummaryStats} from '@/app/hooks/useSummaryStats';
import {useZoneColorGetter} from '@/app/hooks/useZoneColor';
import {useSelectCommunity} from '@/app/hooks/useSelectCommunity';
import {useZoneLabelGetter, useZoneOrder} from '@/app/hooks/useZoneLabel';
import {byZoneOrder} from '@utils/zoneLabels';
import {ZoneRowLabel} from './ZoneRowControls';
import {ZoneDescriptionPopover} from './ZoneDescriptionPopover';
import {
  ConditionalScrollArea,
  FlatRowsContext,
  SCROLL_RESERVED_WIDTH,
} from '../ConditionalScrollArea';
import {ShowAllDistrictsButton, useFocusFilter, useFocusedZones} from '../ShowAllDistrictsButton';
import {FocusIcon} from '../FocusIcon';
import {useFeatureFlag} from '@store/featureFlagStore';
import {ContiguityCell, ContiguityNotes, useDistrictContiguity} from './DistrictContiguity';
import {formatNumber, signedNumber, signedPercent} from '@utils/numbers';
import {HelpTip, HELP_TIP_FAST_DELAY, HELP_TIP_HOVER_DELAY} from '@components/HelpTip/HelpTip';
import {useContiguityOnScreen} from '@/app/hooks/useLiveContiguity';
import {NUMBER_FORMATS} from '@constants/demography/format';
import {ACCESS_STATES} from '@constants/document/state';
import GeometryWorker from '@utils/GeometryWorker';
import {zoomToBounds} from '@utils/map/fitBounds';

const POP_COL_WIDTH = 76;
const DEV_COL_WIDTH = 76;
// Width of the rows' Super Draw status icons (comment, lock), shared by the
// header strip so its x-scale matches the bars'.
const ICONS_WIDTH = 45;
// The focus mark's slot (its 23px button, trail and gap), ahead of the status
// icons while any district is focused.
const FOCUS_SLOT = 27;
// Extra space after the focus mark, so it doesn't crowd the comment button.
const FOCUS_TRAIL = 4;
// The row's trailing "more actions" menu (zoom, focus).
const MENU_COL_WIDTH = 24;
// ZoneDescriptionPopover's trigger carries mr-2 (8px); the header's invisible
// twin copies it so the lock-all sits over the rows' locks.
const TWIN_TRAIL = 8;
// Label column: as wide as the longest label, up to this many characters.
const MAX_LABEL_CH = 8;
// Tuning view's color swatch, in the bar's place ahead of the contiguity.
const SWATCH_SIZE = 12;

const ROW_SCROLL_THRESHOLD = 10;
// Small plans default to showing every district; larger ones start with
// started-only.
const SHOW_ALL_DEFAULT_MAX = 10;
// Ideal population sits at a fixed tick partway along the track, so a bar can
// visibly cross it: the darker excess segment past the tick shows how far over
// a district is (up to 1/IDEAL_TICK = 125% of ideal before clamping).
const IDEAL_TICK = 0.8;
const BAR_HEIGHT = 24;
// Row rhythm: one line of column text beside a 24px bar, plus breathing room.
const ROW_HEIGHT = 40;
// The per-row ideal-line segment overhangs the bar by this much on each side
// so the segments join into one continuous line across stacked rows.
const TICK_OVERHANG = (ROW_HEIGHT - BAR_HEIGHT) / 2;
// A playful spring so bars visibly *land* when population changes.
const BAR_SPRING = 'width 350ms cubic-bezier(0.34, 1.56, 0.64, 1)';
// Off-the-scale bars end flat, with one chevron per 25% over ideal (capped at
// three) marking how far past the track the district runs.
const CHEVRON_STEP = 0.25;
const MAX_CHEVRONS = 3;

// Scoreboard-style stat labels: small caps, wide tracking.
const STAT_LABEL_STYLE: React.CSSProperties = {
  textTransform: 'uppercase',
  letterSpacing: '0.08em',
  fontSize: 11,
};

// A row's numeric cells. Digits sit ~1.5px above their line box's center (the
// descender space below the baseline goes unused), so they read as floating
// high beside the geometrically-centered bar; the nudge optically centers them.
const NUM_CELL_STYLE: React.CSSProperties = {
  flexShrink: 0,
  textAlign: 'right',
  fontVariantNumeric: 'tabular-nums',
  transform: 'translateY(1.5px)',
};

// Column headers over the number columns; kept terse ("Pop") so they fit the
// column width horizontally.
const COL_LABEL_STYLE: React.CSSProperties = {
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  fontSize: 10,
};

// Population past ideal darkens toward black as the overage grows: the excess
// segment starts 30% black at the ideal line and is fully black at 100% over.
const overflowColorFor = (color: string, population: number, ideal?: number) => {
  const overRatio = ideal ? Math.min(1, Math.max(0, (population - ideal) / ideal)) : 0;
  return `color-mix(in srgb, ${color} ${Math.round(70 * (1 - overRatio))}%, black)`;
};

// Chevrons stacked at the bar's flat end: one per 25% over ideal, three max.
const chevronCount = (population: number, ideal: number) =>
  Math.min(MAX_CHEVRONS, Math.floor((population - ideal) / ideal / CHEVRON_STEP));

// Plain Draw's comment column: the comment button alone.
const COMMENT_COL_WIDTH = 28;

/** "Keeps going" marker on an off-the-scale bar's end. */
const OffScaleChevrons: React.FC<{count: number}> = ({count}) => (
  <Flex
    align="center"
    aria-hidden
    style={{position: 'absolute', top: 0, bottom: 0, right: 4, color: 'white'}}
  >
    {Array.from({length: count}, (_, i) => (
      // Overlapped so the chevrons read as one ">>" cluster, not spaced icons.
      <ChevronRightIcon key={i} style={{marginRight: i < count - 1 ? -6 : 0}} />
    ))}
  </Flex>
);

/**
 * District overview as a set of population meters: each district's colored bar
 * fills toward a shared ideal line; population past ideal renders in a darker
 * shade of the district color. Rows lead with their district label and show
 * population and signed deviation in labeled columns. Bars pinned at the
 * track's end (125% of ideal and beyond) turn their row text red and carry a
 * chevron per 25% over ideal. A plan-wide scoreboard (unassigned, top-to-bottom
 * deviation, max deviation) sits at the bottom; the two deviation stats only
 * resolve once every district is started.
 *
 * Super Draw's tuning view keeps these rows and swaps each bar for the
 * district's contiguity, so the exact numbers stay where they were.
 */
export const DistrictMeters = () => {
  const {populationData} = useZonePopulations();
  const {summaryStats} = useSummaryStats();
  const idealPopulation = summaryStats?.idealpop;
  const selectedZone = useMapControlsStore(state => state.selectedZone);
  const lockPaintedAreas = useMapControlsStore(state => state.mapOptions.lockPaintedAreas);
  const setLockedZones = useMapControlsStore(state => state.setLockedZones);
  const toggleLockAllAreas = useMapControlsStore(state => state.toggleLockAllAreas);
  const focusedZones = useFocusedZones();
  const toggleFocusedZone = useMapControlsStore(state => state.toggleFocusedZone);
  const higlightUnassigned = useMapControlsStore(
    state => state.mapOptions.higlightUnassigned ?? false
  );
  const setMapOptions = useMapControlsStore(state => state.setMapOptions);
  const isEditing = useMapControlsStore(state => state.isEditing);
  const superDraw = useToolbarStore(state => state.superDraw);
  const access = useMapStore(state => state.mapStatus?.access);
  const documentComments = useMapStore(state => state.mapDocument?.document_comments);
  // comment_length_limit 0/null disables descriptions — gate the icon so it
  // can't open empty.
  const descriptionsEnabled = !!useMapStore(state => state.mapDocument?.comment_length_limit);
  const popTuningView = useChartStore(state => state.chartOptions.popTuningView);
  const tuningFlag = useFeatureFlag('tuningView');
  const focusFlag = useFeatureFlag('districtFocus');
  const labelsFlag = useFeatureFlag('districtLabels');
  const setChartOptions = useChartStore(state => state.setChartOptions);
  useContiguityOnScreen('meters');

  // The tuning view turns population numbers on while it's open, then puts
  // back whatever the user had.
  const numbersBeforeTuning = useRef<boolean | undefined>(undefined);
  const setTuningView = (on: boolean) => {
    const {mapOptions} = useMapControlsStore.getState();
    if (on) numbersBeforeTuning.current = mapOptions.showPopulationNumbers;
    setChartOptions({popTuningView: on});
    setMapOptions({showPopulationNumbers: on || !!numbersBeforeTuning.current});
  };
  // A console override turning the flag off mid-session closes the view,
  // putting the numbers back. (CMS changes wait for the next page load.)
  useEffect(() => {
    if (!tuningFlag && useChartStore.getState().chartOptions.popTuningView) setTuningView(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tuningFlag]);
  // Plain Draw has no tuning view, so leaving Super Draw turns it off.
  useEffect(() => {
    if (superDraw) return;
    if (useChartStore.getState().chartOptions.popTuningView) setTuningView(false);
    setChartOptions(DEFAULT_CHART_OPTIONS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [superDraw, setChartOptions]);
  const getZoneColor = useZoneColorGetter();
  const selectCommunity = useSelectCommunity();
  const startPainting = useMapControlsStore(state => state.startPainting);
  // Picking a row picks the district to paint, so it switches to the brush.
  // Clicking the label to rename it selects the row but keeps the tool.
  const selectRow = (zone: number, e: React.MouseEvent) => {
    selectCommunity(zone);
    if (!(e.target as Element).closest('[data-zone-rename]')) startPainting();
  };
  const getZoneLabel = useZoneLabelGetter();
  const zoneOrder = useZoneOrder();

  // Both Draw and Super Draw default to started-districts-only (small plans
  // default to all); null = no explicit choice yet. Focusing doesn't change
  // that choice, and focused districts always get a row. Only the shared "Show
  // focused districts" (in the line atop each table) narrows the rows to the
  // focused ones and replaces the started/all toggle.
  const [showAllOverride, setShowAllOverride] = useState<boolean | null>(null);
  const focusFilter = useFocusFilter(populationData.length);
  const focusing = focusFilter.filtering;
  const showAll = !focusing && (showAllOverride ?? populationData.length < SHOW_ALL_DEFAULT_MAX);
  const startedData = populationData.filter(d => (d.total_pop_20 ?? 0) > 0);
  const inSubset = (d: (typeof populationData)[number]) =>
    focusedZones.includes(d.zone) || (!focusing && (d.total_pop_20 ?? 0) > 0);
  // The selected district always gets a row, in the subset or not: picking an
  // empty district to draw into and having no bar appear reads as a broken
  // panel, and it's how an unfocused district shows up to be focused.
  const byOrder = byZoneOrder(zoneOrder);
  const orderedData = [...populationData].sort((a, b) => byOrder(a.zone, b.zone));
  const visibleData = showAll
    ? orderedData
    : orderedData.filter(d => inSubset(d) || d.zone === selectedZone);
  const hiddenCount = showAll
    ? populationData.length - populationData.filter(inSubset).length
    : populationData.length - visibleData.length;
  const nothingStarted = startedData.length === 0;

  const tuningView = superDraw && tuningFlag && popTuningView;
  const contiguity = useDistrictContiguity(tuningView);

  const isReadOnly = access === ACCESS_STATES.READ;
  const populations = populationData.map(d => d.total_pop_20 ?? 0);
  // Population represented by the full track: 125% of ideal, so ideal sits at
  // the IDEAL_TICK.
  const scaleTotal = idealPopulation ? idealPopulation / IDEAL_TICK : undefined;
  const tickFraction = idealPopulation && scaleTotal ? idealPopulation / scaleTotal : undefined;

  // Plan-wide deviation stats are meaningless while districts sit at zero
  // population (top-to-bottom would just be the largest district), so they
  // stay unresolved until every district is started.
  const allStarted = populations.length > 0 && populations.every(pop => pop > 0);
  // Largest minus smallest district population.
  const topToBottom = allStarted ? Math.max(...populations) - Math.min(...populations) : undefined;
  // The single worst signed deviation from ideal across districts.
  const maxDeviation =
    allStarted && idealPopulation
      ? populations.reduce(
          (worst, pop) =>
            Math.abs(pop - idealPopulation) > Math.abs(worst) ? pop - idealPopulation : worst,
          0
        )
      : undefined;
  const pendingStatTitle = allStarted ? undefined : 'Available once every district is started';
  const unassigned = summaryStats?.unassigned;
  const allAssigned = unassigned === 0;

  const allLocked =
    populationData.length > 0 && populationData.every(d => lockPaintedAreas.includes(d.zone));
  const handleLockChange = (zone: number) => {
    if (lockPaintedAreas.includes(zone)) {
      setLockedZones(lockPaintedAreas.filter(f => f !== zone));
    } else {
      setLockedZones([...lockPaintedAreas, zone]);
    }
  };

  const lockAllButton = (
    <HelpTip tip="districtLock">
      <IconButton
        onClick={toggleLockAllAreas}
        variant="ghost"
        size="1"
        disabled={isReadOnly}
        aria-label={allLocked ? 'Unlock all districts' : 'Lock all districts'}
      >
        {allLocked ? <LockClosedIcon /> : <LockOpen2Icon />}
      </IconButton>
    </HelpTip>
  );

  // Row controls split by kind. Status toggles a row shows at a glance (focus,
  // comment, lock) sit right after the label; actions (zoom, focus) live in a
  // trailing "more actions" menu, like a list row's overflow menu.
  //
  // The focus mark's column appears only while some district is focused (the
  // focus line atop the table appears with it). Focused rows show the filled
  // mark, which unfocuses on click; the rest show an outline mark on hover or
  // keyboard focus, which focuses that row too. iconHeader holds the column's
  // place with this twin.
  const showFocusCol = focusedZones.length > 0;
  const focusTwin = (
    <IconButton
      variant="ghost"
      size="1"
      aria-hidden
      tabIndex={-1}
      style={{visibility: 'hidden', marginRight: FOCUS_TRAIL}}
    >
      <FocusIcon />
    </IconButton>
  );
  const focusMark = (zone: number) => {
    const focused = focusedZones.includes(zone);
    if (!focused && !focusFlag) return focusTwin;
    return (
      <HelpTip tip="districtFocus" text={focused ? 'Remove this district from focus.' : undefined}>
        <IconButton
          onClick={() => toggleFocusedZone(zone)}
          variant="ghost"
          size="1"
          aria-pressed={focused}
          aria-label={
            focused
              ? `Remove district ${getZoneLabel(zone)} from focus`
              : `Focus district ${getZoneLabel(zone)}`
          }
          className={
            focused
              ? undefined
              : 'opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100'
          }
          style={{marginRight: FOCUS_TRAIL}}
        >
          <FocusIcon filled={focused} />
        </IconButton>
      </HelpTip>
    );
  };

  // Fits the map to the district as painted now, unsaved edits included: the
  // geometry worker's unit centroids under the client-side assignments.
  // zoomToBounds pads the fit (centroids understate the extent) and leaves
  // block view first.
  const cancelDistrictZoom = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelDistrictZoom.current?.(), []);
  const zoomToDistrict = async (zone: number) => {
    const extent = await GeometryWorker?.getZoneBounds(zone);
    const {getMapRef, mapDocument} = useMapStore.getState();
    const map = getMapRef();
    if (!extent || !map) return;
    cancelDistrictZoom.current?.();
    cancelDistrictZoom.current = zoomToBounds(map, mapDocument, {
      bounds: extent.bbox,
      geoIds: extent.geoIds,
    });
  };
  // The row's trailing menu. Its trigger is hidden until the row is hovered or
  // holds keyboard focus (opacity, so it stays focusable), and while open;
  // :focus-visible, so the focus Radix returns after a mouse pick doesn't pin
  // it. The wrapper
  // stops clicks, the portaled menu's included, from re-selecting the row.
  const rowMenu = (zone: number) => {
    const label = getZoneLabel(zone);
    const focused = focusedZones.includes(zone);
    return (
      <Flex
        align="center"
        justify="end"
        flexShrink="0"
        style={{width: MENU_COL_WIDTH}}
        onClick={e => e.stopPropagation()}
      >
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            <IconButton
              variant="ghost"
              size="1"
              color="gray"
              aria-label={`More actions for district ${label}`}
              className="opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 data-[state=open]:opacity-100"
            >
              <DotsHorizontalIcon />
            </IconButton>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content size="1" align="end">
            <DropdownMenu.Item
              disabled={!startedData.some(d => d.zone === zone)}
              onSelect={() => zoomToDistrict(zone)}
            >
              <ZoomInIcon />
              Zoom to district
            </DropdownMenu.Item>
            {focusFlag && (
              <DropdownMenu.Item onSelect={() => toggleFocusedZone(zone)}>
                <FocusIcon filled={!focused} />
                {focused ? 'Remove from focus' : 'Focus district'}
              </DropdownMenu.Item>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </Flex>
    );
  };

  // A row's Super Draw status icons (focus mark, comment, lock), right after
  // the label. Icons manage their own interactions; clicks don't re-select the
  // row.
  const rowIcons = (zone: number) => {
    const locked = lockPaintedAreas.includes(zone);
    const label = getZoneLabel(zone);
    return (
      <Flex
        align="center"
        gap="1"
        flexShrink="0"
        style={{width: ICONS_WIDTH + (showFocusCol ? FOCUS_SLOT : 0)}}
        onClick={e => e.stopPropagation()}
      >
        {showFocusCol && focusMark(zone)}
        <ZoneDescriptionPopover zone={zone} color={getZoneColor(zone)} />
        <Tooltip
          delayDuration={HELP_TIP_HOVER_DELAY}
          content={
            locked
              ? 'Unlock this district to allow painting over it'
              : "Lock this district so it can't be painted over"
          }
        >
          <IconButton
            onClick={() => handleLockChange(zone)}
            variant="ghost"
            size="1"
            disabled={isReadOnly}
            aria-label={locked ? `Unlock district ${label}` : `Lock district ${label}`}
          >
            {locked ? <LockClosedIcon /> : <LockOpen2Icon />}
          </IconButton>
        </Tooltip>
      </Flex>
    );
  };

  // Header over rowIcons: invisible twins of the focus mark (while shown) and
  // the comment button, then the lock-all, so it lands directly above the
  // rows' locks (ghost-margin quirks included).
  const iconHeader = (
    <Flex
      align="center"
      gap="1"
      style={{width: ICONS_WIDTH + (showFocusCol ? FOCUS_SLOT : 0), flexShrink: 0}}
    >
      {showFocusCol && focusTwin}
      <IconButton
        variant="ghost"
        size="1"
        aria-hidden
        tabIndex={-1}
        style={{visibility: 'hidden', marginRight: TWIN_TRAIL}}
      >
        <LockOpen2Icon />
      </IconButton>
      {lockAllButton}
    </Flex>
  );

  // Fixed label column sized to the longest label (capped; longer ones end in an
  // ellipsis) so every bar starts at the same x.
  const labelChars = Math.min(
    MAX_LABEL_CH,
    Math.max(1, ...populationData.map(d => Array.from(getZoneLabel(d.zone)).length))
  );
  // `ch` is a digit's width, exact for numbers. Letters vary, so other labels
  // are measured in the row font, bold (the selected row's weight) so selecting
  // a row doesn't move the bars; until then, a quarter more room per character.
  const labels = populationData.map(d => getZoneLabel(d.zone));
  const allDigits = labels.every(label => /^\d+$/.test(label));
  const labelCh = allDigits ? labelChars : Math.ceil(labelChars * 1.25);
  const labelSizerRef = useRef<HTMLDivElement>(null);
  // The header strip sticks just under the sidebar's own sticky strip (tabs or
  // stacked-layout controls), whose height differs by layout.
  // ponytail: measured once at mount; a layout switch remounts this panel.
  const rootRef = useRef<HTMLDivElement>(null);
  const [stickyTop, setStickyTop] = useState(0);
  useLayoutEffect(() => {
    const strip = rootRef.current
      ?.closest('[data-testid="data-panels"]')
      ?.querySelector<HTMLElement>('[data-sidebar-strip]');
    setStickyTop(strip?.offsetHeight ?? 0);
  }, []);
  const [labelPx, setLabelPx] = useState<number | null>(null);
  const labelsKey = allDigits ? '' : labels.join('\n');
  useLayoutEffect(() => {
    const el = labelSizerRef.current;
    const ctx = labelsKey && el ? document.createElement('canvas').getContext('2d') : null;
    if (!el || !ctx) return setLabelPx(null);
    const {fontSize, fontFamily} = getComputedStyle(el);
    ctx.font = `bold ${fontSize} ${fontFamily}`;
    // Digits render tabular, as wide as "0".
    const widths = labelsKey
      .split('\n')
      .map(label => ctx.measureText(label.replace(/\d/g, '0')).width);
    const widest = Math.max(...widths);
    setLabelPx(Math.ceil(widest) + 1);
  }, [labelsKey]);
  const labelWidth = labelPx ? `min(${labelPx}px, ${labelCh}ch)` : `${labelCh}ch`;
  const labelColWidth = `calc(${labelWidth} + 1ch)`;
  const showRowIcons = superDraw && isEditing;
  const canRename = isEditing && !isReadOnly && labelsFlag;
  const showCommentCol =
    !showRowIcons && descriptionsEnabled && (isEditing || (documentComments?.length ?? 0) > 0);
  const flatRows = useContext(FlatRowsContext);
  const rowsScroll = visibleData.length > ROW_SCROLL_THRESHOLD && !flatRows;

  // While showing focused districts only, the focus line atop the rows
  // replaces the started/all toggle.
  const footer = (
    <Flex align="center" justify="between" mt="1">
      {!focusing && (
        <ShowAllDistrictsButton
          showAll={showAll}
          onToggle={() => setShowAllOverride(!showAll)}
          total={populationData.length}
          hiddenCount={hiddenCount}
        />
      )}
      {superDraw && tuningFlag && (
        <Flex align="center" gap="1" style={{marginLeft: 'auto'}}>
          {/* Same toggle-button treatment as Show on map; its help shows on
              hovering the button, like the toolbar toggles'. */}
          <HelpTip tip="tuningView" openDelay={HELP_TIP_HOVER_DELAY}>
            <Button
              size="1"
              variant={tuningView ? 'solid' : 'surface'}
              color="gray"
              highContrast={tuningView}
              onClick={() => setTuningView(!tuningView)}
              aria-pressed={tuningView}
            >
              <TableIcon />
              Tuning view
            </Button>
          </HelpTip>
        </Flex>
      )}
    </Flex>
  );

  return (
    <Flex ref={rootRef} direction="column" gap="0" mt="2" style={{width: '100%'}}>
      {/* Above the empty state too: with every district erased, it's the way
          out of a focused-only filter the other tables still apply. */}
      {focusFilter.line}
      {nothingStarted ? (
        <Text color="gray" size="2" my="4" style={{textAlign: 'center'}}>
          Start painting to see population bars
        </Text>
      ) : (
        <>
          {/* Header strip: vertical column labels, and the ideal population
              labeled where its line crosses the bars. It sits outside the
              rows' ScrollArea, so it has to reserve the same right-edge width
              the scrollbar takes or the columns and the ideal line drift out
              from under their labels. Sticky and opaque, so the labels stay
              atop the bars while the sidebar scrolls them. */}
          <Flex
            gap="2"
            px="2"
            pb="1"
            align="end"
            style={{
              position: 'sticky',
              top: stickyTop,
              zIndex: 1,
              background: 'var(--color-panel-solid)',
              ...(rowsScroll && {
                paddingRight: `calc(var(--space-2) + ${SCROLL_RESERVED_WIDTH})`,
              }),
            }}
          >
            {/* labelColWidth is partly in ch, so the spacer takes the rows' size-2
                font or it comes out wider than their label cells. */}
            <Box
              ref={labelSizerRef}
              style={{width: labelColWidth, flexShrink: 0, fontSize: 'var(--font-size-2)'}}
            />
            {showRowIcons && iconHeader}
            {showCommentCol && <Box style={{width: COMMENT_COL_WIDTH, flexShrink: 0}} />}
            <Box flexGrow="1" style={{position: 'relative', alignSelf: 'stretch'}}>
              {/* Tuning view draws no ideal line; its column is contiguity,
                  labeled over the verdicts, past the rows' swatch and gap. */}
              {tuningView && (
                <Text
                  color="gray"
                  style={{
                    ...COL_LABEL_STYLE,
                    position: 'absolute',
                    left: `calc(${SWATCH_SIZE}px + var(--space-2))`,
                    bottom: 0,
                    whiteSpace: 'nowrap',
                  }}
                >
                  Contiguity
                </Text>
              )}
              {!tuningView && !!idealPopulation && tickFraction !== undefined && (
                /* The label itself is the help trigger — an extra info icon
                   would crowd the header strip. */
                <HelpTip tip="idealPopulation" openDelay={HELP_TIP_FAST_DELAY}>
                  <Text
                    size="1"
                    color="gray"
                    className="cursor-help"
                    style={{
                      position: 'absolute',
                      left: `${tickFraction * 100}%`,
                      bottom: 0,
                      transform: 'translateX(-50%)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Ideal {formatNumber(idealPopulation, NUMBER_FORMATS.STRING)}
                  </Text>
                </HelpTip>
              )}
            </Box>
            <Text
              color="gray"
              style={{...COL_LABEL_STYLE, width: POP_COL_WIDTH, flexShrink: 0, textAlign: 'right'}}
            >
              Pop
            </Text>
            <Text
              color="gray"
              style={{...COL_LABEL_STYLE, width: DEV_COL_WIDTH, flexShrink: 0, textAlign: 'right'}}
            >
              Deviation
            </Text>
            {showRowIcons && <Box style={{width: MENU_COL_WIDTH, flexShrink: 0}} />}
          </Flex>
          <ConditionalScrollArea shouldUseScrollableRows={rowsScroll} maxHeight="60vh">
            <Flex direction="column" gap="0">
              {visibleData.map(d => {
                const population = d.total_pop_20 ?? 0;
                const fill = scaleTotal ? population / scaleTotal : 0;
                // Off the scale: 125% of ideal and beyond. The row goes red and
                // the bar, pinned at the track's end, breaks off in a squiggle.
                const offScale = !!idealPopulation && population >= idealPopulation / IDEAL_TICK;
                const chevrons = idealPopulation ? chevronCount(population, idealPopulation) : 0;
                const color = getZoneColor(d.zone);
                const overflowColor = overflowColorFor(color, population, idealPopulation);
                const label = getZoneLabel(d.zone);
                const deviation = idealPopulation ? population - idealPopulation : undefined;
                const overflowsIdeal =
                  tickFraction !== undefined && !!idealPopulation && population > idealPopulation;
                return (
                  <Flex
                    key={d.zone}
                    align="center"
                    gap="2"
                    px="2"
                    // Clicking anywhere on the row selects it, but the row
                    // itself stays a plain div: a role="button" wrapping the
                    // lock/comment controls is invalid ARIA and hides them
                    // from assistive tech. The bar carries the real <button>.
                    onClick={e => selectRow(d.zone, e)}
                    // `group`: ZoneDescriptionPopover's bubble fades in on row hover
                    className={`group cursor-pointer rounded-md transition-colors duration-150 ${
                      selectedZone === d.zone ? 'bg-[var(--accent-3)]' : 'hover:bg-[var(--gray-2)]'
                    }`}
                    style={{height: ROW_HEIGHT}}
                    data-testid={`district-meter-row-${d.zone}`}
                  >
                    <Flex
                      align="center"
                      justify="end"
                      flexShrink="0"
                      // A minimum, so the field can widen the cell while editing.
                      style={{minWidth: labelColWidth, fontSize: 'var(--font-size-2)'}}
                    >
                      <ZoneRowLabel
                        zone={d.zone}
                        size="2"
                        editable={canRename}
                        color={offScale ? 'red' : 'gray'}
                        weight={selectedZone === d.zone ? 'bold' : 'regular'}
                        style={{...NUM_CELL_STYLE, maxWidth: labelColWidth}}
                      />
                    </Flex>
                    {/* Focus, comment, per-district lock and the row menu are
                        Super Draw features. */}
                    {showRowIcons && rowIcons(d.zone)}
                    {showCommentCol && (
                      <Flex
                        align="center"
                        flexShrink="0"
                        style={{width: COMMENT_COL_WIDTH}}
                        onClick={e => e.stopPropagation()}
                      >
                        <ZoneDescriptionPopover zone={d.zone} color={color} />
                      </Flex>
                    )}
                    {/* The bar is the row's keyboard/AT control — a real
                        <button>, unlike the row, which has to wrap the
                        lock/comment buttons. Its clicks (including the one
                        Enter/Space synthesizes) bubble to the row's handler,
                        so it needs no onClick of its own. */}
                    {tuningView ? (
                      <Flex align="center" gap="2" flexGrow="1" minWidth="0">
                        {/* The bar's stand-in: the row's keyboard control, in
                            the district's color. */}
                        <button
                          type="button"
                          aria-label={`Select district ${label}`}
                          className="shrink-0 cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-8)]"
                          style={{
                            width: SWATCH_SIZE,
                            height: SWATCH_SIZE,
                            borderRadius: 3,
                            border: 'none',
                            padding: 0,
                            background: color,
                            outlineOffset: 2,
                          }}
                        />
                        <ContiguityCell zone={d.zone} label={label} contiguity={contiguity} />
                      </Flex>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Select district ${label}`}
                        className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-8)]"
                        style={{
                          flexGrow: 1,
                          height: BAR_HEIGHT,
                          position: 'relative',
                          padding: 0,
                          border: 'none',
                          background: 'none',
                          cursor: 'pointer',
                          outlineOffset: 2,
                        }}
                      >
                        {offScale && tickFraction !== undefined ? (
                          /* Off the scale: the bar runs to the track's end and
                           stops flat. Rounded cap on the left, darker shaft
                           past the ideal line, and chevrons on the end: this
                           district is off the chart. */
                          <>
                            <Box
                              style={{
                                position: 'absolute',
                                top: 0,
                                bottom: 0,
                                left: 0,
                                width: `${tickFraction * 100}%`,
                                background: color,
                                borderRadius: '99px 0 0 99px',
                              }}
                            />
                            <Box
                              style={{
                                position: 'absolute',
                                top: 0,
                                bottom: 0,
                                left: `${tickFraction * 100}%`,
                                right: 0,
                                background: overflowColor,
                              }}
                            />
                            <OffScaleChevrons count={chevrons} />
                          </>
                        ) : (
                          <>
                            {/* The track runs from the bar's start to the ideal
                              line: rounded cap on the left, squared off exactly
                              at ideal. */}
                            <Box
                              style={{
                                position: 'absolute',
                                top: 0,
                                bottom: 0,
                                left: 0,
                                width: `${(tickFraction ?? 1) * 100}%`,
                                borderRadius: '99px 0 0 99px',
                                background: 'var(--gray-a4)',
                                overflow: 'hidden',
                              }}
                            >
                              <Box
                                style={{
                                  width: `${Math.min(fill / (tickFraction ?? 1), 1) * 100}%`,
                                  height: '100%',
                                  background: color,
                                  transition: BAR_SPRING,
                                }}
                              />
                            </Box>
                            {/* Population past ideal extends beyond the track's
                              square end in a darker shade of the district
                              color. */}
                            {overflowsIdeal && tickFraction !== undefined && (
                              <Box
                                style={{
                                  position: 'absolute',
                                  left: `${tickFraction * 100}%`,
                                  top: 0,
                                  bottom: 0,
                                  width: `${(Math.min(fill, 1) - tickFraction) * 100}%`,
                                  background: overflowColor,
                                  transition: BAR_SPRING,
                                }}
                              />
                            )}
                          </>
                        )}
                        {/* Per-row segment of the shared ideal line; the overhang
                          bridges the gap to the neighboring rows' bars so the
                          line reads as continuous. */}
                        {tickFraction !== undefined && (
                          <Box
                            style={{
                              position: 'absolute',
                              left: `${tickFraction * 100}%`,
                              top: -TICK_OVERHANG,
                              bottom: -TICK_OVERHANG,
                              width: 2,
                              marginLeft: -1,
                              background: 'var(--gray-a6)',
                            }}
                          />
                        )}
                      </button>
                    )}
                    <Text
                      size="2"
                      weight="medium"
                      color={offScale ? 'red' : undefined}
                      style={{...NUM_CELL_STYLE, width: POP_COL_WIDTH}}
                    >
                      {formatNumber(population, NUMBER_FORMATS.STRING)}
                    </Text>
                    <Text
                      size="2"
                      color={offScale ? 'red' : 'gray'}
                      style={{...NUM_CELL_STYLE, width: DEV_COL_WIDTH}}
                    >
                      {/* An unstarted district's "deviation" is just the
                          ideal restated as a negative; leave it blank. */}
                      {population > 0 && deviation !== undefined ? signedNumber(deviation) : '—'}
                    </Text>
                    {showRowIcons && rowMenu(d.zone)}
                  </Flex>
                );
              })}
            </Flex>
          </ConditionalScrollArea>
          {tuningView && <ContiguityNotes contiguity={contiguity} />}
          {footer}
        </>
      )}
      {/* Plan-wide scoreboard: always visible, even with unstarted districts. */}
      <Flex
        gap="4"
        px="2"
        pt="3"
        mt="2"
        justify="between"
        wrap="wrap"
        style={{borderTop: '1px solid var(--gray-4)'}}
      >
        <Flex direction="column">
          <Text color="gray" style={STAT_LABEL_STYLE}>
            Unassigned
          </Text>
          <Text size="4" weight="bold" style={{fontVariantNumeric: 'tabular-nums'}}>
            {unassigned !== undefined ? formatNumber(unassigned, NUMBER_FORMATS.STRING) : '—'}
          </Text>
          {!allAssigned && isEditing && (
            <Flex gap="3" mt="1" align="center">
              {/* Same toggle-button treatment as Lock painted. */}
              <Button
                size="1"
                variant={higlightUnassigned ? 'solid' : 'surface'}
                color="gray"
                highContrast={higlightUnassigned}
                onClick={() => setMapOptions({higlightUnassigned: !higlightUnassigned})}
                aria-pressed={higlightUnassigned}
              >
                {higlightUnassigned ? <EyeOpenIcon /> : <EyeNoneIcon />}
                Show on map
              </Button>
            </Flex>
          )}
        </Flex>
        <Flex direction="column">
          <Flex align="center" gap="1">
            <Text color="gray" style={STAT_LABEL_STYLE}>
              Top-to-bottom
            </Text>
            {/* Counters the trigger icon's built-in baseline nudge (made for
                body text) so it centers on the small-caps label line. */}
            <Flex align="center" style={{transform: 'translateY(-1.5px)'}}>
              <HelpTip tip="topToBottomDeviation" openDelay={HELP_TIP_FAST_DELAY} />
            </Flex>
          </Flex>
          <Flex align="baseline" gap="1" title={pendingStatTitle}>
            <Text size="4" weight="bold" style={{fontVariantNumeric: 'tabular-nums'}}>
              {topToBottom !== undefined ? formatNumber(topToBottom, NUMBER_FORMATS.STRING) : '—'}
            </Text>
            {topToBottom !== undefined && !!idealPopulation && (
              <Text size="1" color="gray" style={{fontVariantNumeric: 'tabular-nums'}}>
                {formatNumber(topToBottom / idealPopulation, NUMBER_FORMATS.PERCENT)}
              </Text>
            )}
          </Flex>
        </Flex>
        <Flex direction="column" align="end">
          <Flex align="center" gap="1">
            <Text color="gray" style={STAT_LABEL_STYLE}>
              Max deviation
            </Text>
            <Flex align="center" style={{transform: 'translateY(-1.5px)'}}>
              <HelpTip tip="maxDeviation" openDelay={HELP_TIP_FAST_DELAY} />
            </Flex>
          </Flex>
          <Flex align="baseline" gap="1" title={pendingStatTitle}>
            <Text size="4" weight="bold" style={{fontVariantNumeric: 'tabular-nums'}}>
              {maxDeviation !== undefined ? signedNumber(maxDeviation) : '—'}
            </Text>
            {maxDeviation !== undefined && !!idealPopulation && (
              <Text size="1" color="gray" style={{fontVariantNumeric: 'tabular-nums'}}>
                {signedPercent(maxDeviation, idealPopulation)}
              </Text>
            )}
          </Flex>
        </Flex>
      </Flex>
    </Flex>
  );
};
