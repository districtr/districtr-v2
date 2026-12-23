'use client';
import {EvalSection, EvalSubheading, EvalTableTitle} from './EvalSection';
import {EVAL_OPTION_VALUES, type EvalOptions, useEvalOption, useIsReport} from './evalMode';
import {DATA_SOURCE_NOTES, ReportNoteRef} from './ReportNotes';
import {helpTipContent} from '@components/HelpTip/helpTipContent';
import NextLink from 'next/link';
import {CheckIcon, Cross2Icon} from '@radix-ui/react-icons';
import {Flex, Link, Text, Table, HoverCard, Select} from '@radix-ui/themes';
import {DocumentEvaluation} from '@utils/api/apiHandlers/getEvaluation';
import {formatElectionKey, parseElectionKey, selectFtvElections} from '@/app/utils/elections';
import {formatNumber} from '@/app/utils/numbers';
import {NUMBER_FORMATS} from '@/app/constants/demography/format';
import {PovSwitcher} from '@components/Shared/PovSwitcher';
import {getReadableTextColor} from '@/app/utils/colors';
import {HelpTip, HELP_TIP_FAST_DELAY} from '@components/HelpTip/HelpTip';
import {HOVER_BTN_STYLE, HoverTrigger} from './HoverTrigger';
import {isPlanComplete} from './planCompleteness';
import {
  FTV_ELECTIONS_NEEDED,
  FTV_MEASURE_LABELS,
  FTV_THRESHOLD_PERCENTS,
  formatFtvThreshold,
  ftvResult,
  ftvThresholdSelectable,
  type FtvMeasure,
} from './freedomToVote';
import {useDistrictHover} from '@/app/hooks/useDistrictHover';
import {useEditableDocId} from '@/app/hooks/useEditableDocId';
import {useMapStore} from '@store/mapStore';
import {useToolbarStore} from '@/app/store/toolbarStore';
import {MAP_ROUTES} from '@constants/document/routes';
import {editPath, readPath} from '@utils/map/editUrl';

interface PartisanSectionProps {
  evaluation: DocumentEvaluation;
}

const DEM = '#2563eb';
const REP = '#dc2626';
const NEUTRAL = 'rgba(128, 128, 128, 0.08)';
// An icon that stands in a line of text, like a character.
const VERDICT_ICON_STYLE: React.CSSProperties = {display: 'inline', verticalAlign: 'text-bottom'};

const demBg = (alpha: number) =>
  `color-mix(in srgb, ${DEM} ${(alpha * 100).toFixed(0)}%, transparent)`;
const repBg = (alpha: number) =>
  `color-mix(in srgb, ${REP} ${(alpha * 100).toFixed(0)}%, transparent)`;

// "The intensity of coloring shows disproportionality cutoffs at 15 and 25 percentage points;
// efficiency gap cutoffs at 8 and 20 percentage points, MM at 3 points, PB at 5 seats (0.179)
// and 7 seats (0.250), and Eguia at 20 and 30 points." — Moon, Florida redistricting report.
// We scale to the lower cutoff (full intensity at that threshold); upper cutoff is ignored.
const METRIC_CUTOFF = {
  disp: 0.15,
  efficiency_gap: 0.08,
  mean_median: 0.03,
  partisan_bias: 0.179,
  eguia: 0.2,
} as const;

const MAX_ALPHA = 0.6;

// A pointer that only crosses the election count on its way elsewhere opens nothing.
const ELECTION_LIST_OPEN_DELAY_MS = 150;

// Slack for threshold comparisons so a share sitting exactly on a cutoff
// isn't flipped by floating-point rounding.
const FLOAT_TOLERANCE = 1e-9;

// All metrics are dem-POV: positive = dem advantage (blue), negative = rep advantage (red).
const scaledBg = (value: number | undefined, cutoff: number) => {
  if (value == null) return undefined;
  const alpha = Math.min(Math.abs(value) / cutoff, 1.0) * MAX_ALPHA;
  if (value > 0) return demBg(alpha);
  if (value < 0) return repBg(alpha);
  return undefined;
};

// Mirrors scaledBg's alpha calculation so cells near MAX_ALPHA (dark) get
// readable white text instead of the default dark text.
const scaledTextColor = (value: number | undefined, cutoff: number) => {
  if (value == null) return undefined;
  const alpha = Math.min(Math.abs(value) / cutoff, 1.0) * MAX_ALPHA;
  return getReadableTextColor(value > 0 ? DEM : REP, alpha);
};

function dispLabel(disp: number, numDistricts: number): string {
  const seatLean = disp * numDistricts;
  if (Math.abs(seatLean) < 0.05) return 'As proportional as possible';
  const abs = Math.abs(seatLean).toFixed(1);
  return seatLean > 0 ? `Skews Democratic by ${abs} seats` : `Skews Republican by ${abs} seats`;
}

/** The numbered note that carries the test's help text in the report. */
const ftvReportNote = (
  <ReportNoteRef
    note="freedomToVoteTest"
    title={helpTipContent.freedomToVoteTest.title}
    text={helpTipContent.freedomToVoteTest.text}
  />
);

/** The test's name: a help tip on screen, a numbered note in the report. */
const FtvTestName: React.FC = () => {
  const isReport = useIsReport();
  if (isReport) {
    return (
      <>
        Freedom-To-Vote Test
        {ftvReportNote}
      </>
    );
  }
  return (
    <HelpTip tip="freedomToVoteTest" openDelay={HELP_TIP_FAST_DELAY}>
      <button type="button" style={HOVER_BTN_STYLE}>
        Freedom-To-Vote Test
      </button>
    </HelpTip>
  );
};

/** What the standard efficiency gap counts, and how the test's simplified one differs. */
const EFFICIENCY_GAP_NOTE = {
  title: 'Efficiency gap',
  paragraphs: [
    'This is the standard efficiency gap. It counts wasted votes district by district: votes ' +
      "for the losing party, and the winner's votes beyond the majority needed to win. The gap " +
      "is the difference between the two parties' wasted votes, as a share of all votes.",
    'The Freedom-To-Vote Test above uses the simplified efficiency gap: seat share minus a ' +
      'target of 50% + 2 × (vote share − 50%), which needs only statewide totals. The two agree ' +
      'when every district casts the same number of votes, and differ as turnout varies ' +
      'between districts.',
  ],
};

/**
 * The column header of the standard efficiency gap: its explanation on hover on
 * screen, a numbered note in the report.
 */
const EfficiencyGapHeader: React.FC = () => {
  const isReport = useIsReport();
  const name = (
    <>
      Efficiency
      <br />
      Gap
    </>
  );
  if (isReport) {
    return (
      <>
        {name}
        <ReportNoteRef
          note="efficiencyGap"
          title={EFFICIENCY_GAP_NOTE.title}
          text={EFFICIENCY_GAP_NOTE.paragraphs.join(' ')}
        />
      </>
    );
  }
  return (
    <HoverCard.Root openDelay={ELECTION_LIST_OPEN_DELAY_MS} closeDelay={0}>
      <HoverCard.Trigger>
        <button type="button" style={{...HOVER_BTN_STYLE, fontWeight: 'bold', color: 'inherit'}}>
          {name}
        </button>
      </HoverCard.Trigger>
      <HoverCard.Content size="1" maxWidth="340px">
        {EFFICIENCY_GAP_NOTE.paragraphs.map((paragraph, index) => (
          <Text key={index} size="2" as="p" mb={index === 0 ? '2' : undefined}>
            {paragraph}
          </Text>
        ))}
      </HoverCard.Content>
    </HoverCard.Root>
  );
};

const ftvReadMoreTrigger = (
  <HelpTip tip="freedomToVoteTest" openDelay={HELP_TIP_FAST_DELAY}>
    <button type="button" style={HOVER_BTN_STYLE}>
      read more
    </button>
  </HelpTip>
);

/** Inline text that lists elections while hovered. */
const ElectionListHover: React.FC<{keys: string[]; bold?: boolean; children: React.ReactNode}> = ({
  keys,
  bold,
  children,
}) => (
  <HoverCard.Root openDelay={ELECTION_LIST_OPEN_DELAY_MS} closeDelay={0}>
    <HoverCard.Trigger>
      <button
        type="button"
        style={bold ? {...HOVER_BTN_STYLE, fontWeight: 'bold'} : HOVER_BTN_STYLE}
      >
        {children}
      </button>
    </HoverCard.Trigger>
    <HoverCard.Content size="1">
      <ul className="m-0 list-none p-0">
        {keys.map(key => (
          <Text key={key} size="2" asChild>
            <li>{formatElectionKey(key)}</li>
          </Text>
        ))}
      </ul>
    </HoverCard.Content>
  </HoverCard.Root>
);

type ElectionShowMode = EvalOptions['electionShowMode'];
const ELECTION_SHOW_MODE_LABEL: Record<ElectionShowMode, string> = {
  all: 'All elections',
  'ftv-only': 'FTV elections',
};

const joinWithAnd = (items: string[]): string =>
  items.length <= 1
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/** Seat share minus benchmark seat share as points towards a party, e.g. "6.0% D". */
const formatFtvDiff = (demAdvantage: number): string => {
  const points = (Math.abs(demAdvantage) * 100).toFixed(1);
  if (Number(points) === 0) return `${points}%`;
  return `${points}% ${demAdvantage > 0 ? 'D' : 'R'}`;
};

/** A share as a percentage with one decimal, e.g. "54.2%"; a dash where it is missing. */
const formatShare = (share: number | null): string =>
  formatNumber(share ?? undefined, NUMBER_FORMATS.PERCENT) ?? '—';

const LEVEL_ORDER: Record<string, number> = {pres: 0, sen: 1, gov: 2, ag: 3};

function sortElections(keys: string[]): string[] {
  return keys
    .map(parseElectionKey)
    .filter(e => e.type in LEVEL_ORDER) // Only show statewide elections
    .sort((a, b) => {
      if (b.year !== a.year) return b.year - a.year; // descending year
      return (LEVEL_ORDER[a.type] ?? 99) - (LEVEL_ORDER[b.type] ?? 99); // pres < sen < gov
    })
    .map(e => e.key);
}

export const PartisanSection: React.FC<PartisanSectionProps> = ({evaluation}) => {
  const isReport = useIsReport();
  const [pov, setPov] = useEvalOption('pov');
  const povName = pov === 'dem' ? 'Democratic' : 'Republican';
  const [electionShowMode, setElectionShowMode] = useEvalOption('electionShowMode');
  const [competitiveBand, setCompetitiveBand] = useEvalOption('competitiveBand');
  const [ftvMeasure, setFtvMeasure] = useEvalOption('ftvMeasure');
  const [ftvThresholdPercent, setFtvThresholdPercent] = useEvalOption('ftvThresholdPercent');
  const planDistricts = useMapStore(state => state.mapDocument?.num_districts);
  const publicId = useMapStore(state => state.mapDocument?.public_id ?? null);
  const editDocId = useEditableDocId();
  const setSuperDraw = useToolbarStore(state => state.setSuperDraw);
  const {onDistrictEnter, onDistrictLeave} = useDistrictHover();
  const elections = sortElections(Object.keys(evaluation.seats ?? {}));
  const n = elections.length;
  const competitiveness = evaluation.competitiveness;
  if (!n && !competitiveness) return null;

  // Vote and seat figures of an unfinished plan describe only its drawn part, so the
  // section points to where the plan is finished and where the drawn part's election
  // results are: the sidebar of Draw mode, or of View mode for a reader who cannot edit.
  if (isPlanComplete(evaluation, planDistricts) === false) {
    // Like the mode switcher's Draw entry, the link to Draw mode leaves Super Draw.
    const mapLink = editDocId
      ? {
          href: editPath(MAP_ROUTES.DISTRICTS, editDocId, publicId),
          label: 'Go to Draw mode',
          onClick: () => setSuperDraw(false),
        }
      : publicId !== null
        ? {
            href: readPath(MAP_ROUTES.DISTRICTS, publicId),
            label: 'Go to View mode',
            onClick: undefined,
          }
        : null;
    return (
      <EvalSection value="partisan" title="Election Results and Partisanship">
        <Text size="2" as="p">
          The partisan metrics are hidden for incomplete plans.
          {!isReport && mapLink && (
            <>
              {' '}
              <Link asChild>
                <NextLink href={mapLink.href} onClick={mapLink.onClick}>
                  {mapLink.label}
                </NextLink>
              </Link>{' '}
              {editDocId && 'to finish the plan, or '}to see the election results of the districts
              drawn so far, under Stats → Elections.
            </>
          )}
        </Text>
      </EvalSection>
    );
  }

  const povColor = pov === 'dem' ? DEM : REP;
  const povBg = pov === 'dem' ? demBg : repBg;
  // For signed metrics (dem-POV): positive = dem advantage. Rep POV negates.
  const povSign = (v: number | undefined) => (v != null && pov === 'rep' ? -v : v);

  const firstSeats = n > 0 ? evaluation.seats?.[elections[0]] : null;
  const numDistricts = firstSeats?.total ?? null;

  const ftv = selectFtvElections(Object.keys(evaluation.seats ?? {}));
  const ftvElections = ftv ? [...ftv.pres, ...ftv.sen] : [];
  // The Proportionality and Other Partisanship Metrics tables list every election or
  // only the test's; the Freedom-To-Vote table always lists the test's.
  const onlyFtvElections = ftv !== null && electionShowMode === 'ftv-only';
  const tableElections = onlyFtvElections
    ? elections.filter(key => ftvElections.includes(key))
    : elections;
  // null when the dataset lacks the four test elections or one of them lacks data.
  const ftvOutcome =
    ftv && numDistricts
      ? ftvResult({
          seats: evaluation.seats,
          voteShares: evaluation.vote_shares,
          elections: ftvElections,
          numDistricts,
          measure: ftvMeasure,
          thresholdPercent: Number(ftvThresholdPercent),
        })
      : null;
  // The Freedom-To-Vote table's seat share and target columns follow the pov toggle,
  // like the Proportionality table. The difference and the "R tilt"/"D tilt" verdict
  // name whichever party is favored under either point of view.
  const povShare = (demShare: number) => (pov === 'dem' ? demShare : 1 - demShare);
  // One seat's share exceeds the selected percentage, so one seat is the threshold.
  const ftvOneSeatBinds =
    numDistricts !== null && 1 / numDistricts > Number(ftvThresholdPercent) / 100 + FLOAT_TOLERANCE;
  const ftvDiffCutoff =
    ftvMeasure === 'simplified_efficiency_gap' ? METRIC_CUTOFF.efficiency_gap : METRIC_CUTOFF.disp;

  const avgSeatSkew =
    n > 0 && evaluation.disproportionality && numDistricts !== null
      ? elections.reduce((sum, key) => {
          return sum + (evaluation.disproportionality![key] ?? 0) * numDistricts;
        }, 0) / n
      : null;

  // Sweep/swing status doesn't depend on the band (plain-majority win/loss per
  // election); only which contests count as "competitive" does, so that's the
  // one thing the band dropdown re-filters client-side.
  const demSweepDistricts = competitiveness?.dem_sweep_districts ?? [];
  const repSweepDistricts = competitiveness?.rep_sweep_districts ?? [];
  const swingDistricts = competitiveness?.swing_districts ?? [];
  const contestDemVoteShares = competitiveness?.contest_dem_vote_shares ?? [];
  // Read directly from the metric rather than summing the three lists, so this
  // stays correct even when there's no election data (n_districts can be > 0
  // while every list above is empty) and doesn't assume this metric's election
  // count agrees with any other metric's.
  const nDistrictsTotal = competitiveness?.n_districts ?? 0;
  const nElectionsAnalyzed = competitiveness?.n_elections ?? 0;
  const competitiveBandFraction = Number(competitiveBand) / 100;
  const nCompetitiveContests = contestDemVoteShares.filter(
    s => Math.abs(s - 0.5) <= competitiveBandFraction + FLOAT_TOLERANCE
  ).length;

  // The target and the threshold of the Freedom-To-Vote test. A threshold below one
  // seat's share would bind nowhere, so it is disabled.
  const ftvSelectors = (
    <Flex align="center" gap="3" wrap="wrap">
      <Flex align="center" gap="1">
        <Text size="1" color="gray">
          Target
        </Text>
        <Select.Root
          size="1"
          value={ftvMeasure}
          onValueChange={v => setFtvMeasure(v as FtvMeasure)}
        >
          <Select.Trigger aria-label="Freedom-To-Vote target" />
          <Select.Content>
            {(Object.keys(FTV_MEASURE_LABELS) as FtvMeasure[]).map(measure => (
              <Select.Item key={measure} value={measure}>
                {FTV_MEASURE_LABELS[measure]}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </Flex>
      <Flex align="center" gap="1">
        <Text size="1" color="gray">
          Threshold
        </Text>
        <Select.Root size="1" value={ftvThresholdPercent} onValueChange={setFtvThresholdPercent}>
          <Select.Trigger aria-label="Freedom-To-Vote threshold" />
          <Select.Content>
            {FTV_THRESHOLD_PERCENTS.map(percent => (
              <Select.Item
                key={percent}
                value={String(percent)}
                disabled={numDistricts !== null && !ftvThresholdSelectable(percent, numDistricts)}
              >
                {percent}%
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
        {numDistricts !== null && (
          <Text size="1" color="gray" wrap="nowrap">
            or one seat ({formatFtvThreshold(1 / numDistricts)})
          </Text>
        )}
      </Flex>
    </Flex>
  );

  // Shared by the two tables it governs; hidden when the plan has no test elections.
  const electionSelector = ftv !== null && (
    <Flex align="center" gap="1">
      <Text size="1" color="gray">
        Show
      </Text>
      <Select.Root
        size="1"
        value={electionShowMode}
        onValueChange={v => setElectionShowMode(v as ElectionShowMode)}
      >
        <Select.Trigger />
        <Select.Content>
          {EVAL_OPTION_VALUES.electionShowMode.map(mode => (
            <Select.Item key={mode} value={mode}>
              {ELECTION_SHOW_MODE_LABEL[mode]}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </Flex>
  );

  const onlyFtvCaption = onlyFtvElections ? ', Freedom-To-Vote Test elections only' : '';
  // Defines the abbreviation the election selector uses; the report has no selector.
  const ftvAbbreviation = isReport ? '' : ' (FTV)';
  // The third cell of a district row in the competitiveness table: the one trigger
  // that highlights the row's districts on the map, where the row's name labels the
  // highlight. The report has no such column.
  const highlightCell = (districts: number[], rowName: string) =>
    !isReport && (
      <Table.Cell>
        {districts.length > 0 && (
          <Text size="2" wrap="nowrap">
            <HoverTrigger
              chip
              onEnter={() => onDistrictEnter(districts, rowName)}
              onLeave={onDistrictLeave}
            >
              {districts.length === 1 ? 'Highlight this district' : 'Highlight these districts'}
            </HoverTrigger>
          </Text>
        )}
      </Table.Cell>
    );

  return (
    <EvalSection value="partisan" title="Election Results and Partisanship">
      {n > 0 && (
        <Text size="2" mb="3" as="p">
          Our current dataset contains{' '}
          {isReport ? (
            <strong>
              {n} recent statewide election{n !== 1 ? 's' : ''}
            </strong>
          ) : (
            <ElectionListHover keys={elections} bold>
              {n} recent statewide election{n !== 1 ? 's' : ''}
            </ElectionListHover>
          )}
          <ReportNoteRef {...DATA_SOURCE_NOTES.electionResults} />.{' '}
        </Text>
      )}

      {/* Freedom-To-Vote Test */}
      {n > 0 && (
        <>
          <EvalSubheading>Freedom-To-Vote Test</EvalSubheading>
          {ftvOutcome === null && (
            <Text size="2" mb="3" as="p">
              Not enough recent Presidential and Senate election data is available to score this
              plan against the <FtvTestName />
              {ftvAbbreviation}.
            </Text>
          )}
          {ftvOutcome !== null && (
            <>
              <Text size="2" mb="2" as="p">
                Next we will look at the Freedom-To-Vote Test (FTV Test) for partisan balance,
                adapted from legislation first introduced in Congress in 2021
                {isReport ? ftvReportNote : <> ({ftvReadMoreTrigger})</>}. The FTV Test uses four
                specific elections to test a plan: the last two Senate races and the last two
                Presidential races. For this plan that is{' '}
                {isReport ? (
                  joinWithAnd(ftvElections.map(formatElectionKey))
                ) : (
                  <ElectionListHover keys={ftvElections}>these four</ElectionListHover>
                )}
                .
              </Text>
              <Text size="2" mb="2" as="p">
                To use the test, you must decide whether <strong>efficiency gap</strong> or{' '}
                <strong>proportionality</strong> sets the target for a fair number of seats.
                (Proportionality says that a party with 55% of the vote deserves 55% of the seats,
                and efficiency gap gives a double-bonus, preferring 60% of seats.) You must also
                choose a threshold, allowing deviation from the target by X percentage points or one
                seat, whatever is larger. A plan passes if it&apos;s within that tolerance in at
                least three out of four of the test elections. Under the proposed law, a plan that
                fails the test must be defended in court by giving the plan&apos;s justification in
                the context of what was possible.
              </Text>
              {/* The report has no selectors, so it names the target and the threshold in
                  force; a note says how the threshold follows from the selection. */}
              {isReport && numDistricts !== null && (
                <Text size="2" mb="2" as="p">
                  This report uses the{' '}
                  <strong>{FTV_MEASURE_LABELS[ftvMeasure].toLowerCase()}</strong> target and a
                  threshold of{' '}
                  <strong>
                    {ftvOneSeatBinds
                      ? `one seat (${formatFtvThreshold(ftvOutcome.threshold)})`
                      : formatFtvThreshold(ftvOutcome.threshold)}
                  </strong>
                  <ReportNoteRef
                    note="freedomToVoteThreshold"
                    title="Freedom-To-Vote threshold"
                    text={
                      `The threshold is the larger of the selected ${ftvThresholdPercent}% of ` +
                      `the seats and one seat. This plan has ${numDistricts} districts, so ` +
                      (ftvOneSeatBinds
                        ? `one seat (${formatFtvThreshold(1 / numDistricts)}) is the larger.`
                        : `${ftvThresholdPercent}% is the larger; one seat is ` +
                          `${formatFtvThreshold(1 / numDistricts)}.`)
                    }
                  />
                  .
                </Text>
              )}
              <EvalTableTitle reportOnly>
                Freedom-To-Vote Test by election, {povName} point of view
              </EvalTableTitle>
              <Flex
                mb="2"
                gap="4"
                align="center"
                justify="between"
                wrap="wrap"
                display={isReport ? 'none' : 'flex'}
              >
                <PovSwitcher pov={pov} setPov={setPov} />
                {ftvSelectors}
              </Flex>
              <div
                className="mb-2"
                style={{width: 'fit-content', overflowX: 'auto', maxWidth: '100%'}}
              >
                <Table.Root size="1" variant="surface">
                  <Table.Header>
                    <Table.Row>
                      <Table.ColumnHeaderCell justify="center">Election</Table.ColumnHeaderCell>
                      {/* Diff is the seat share minus the next column: the target seat
                              share under the efficiency gap, the vote share under
                              proportionality. */}
                      <Table.ColumnHeaderCell justify="center" style={{color: povColor}}>
                        {pov === 'dem' ? 'D' : 'R'} Seat
                        <br />
                        Share
                      </Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell justify="center" style={{color: povColor}}>
                        {ftvMeasure === 'simplified_efficiency_gap' && isReport ? (
                          <>
                            {pov === 'dem' ? 'D' : 'R'} Efficiency Gap
                            <br />
                            Target
                          </>
                        ) : ftvMeasure === 'simplified_efficiency_gap' ? (
                          <HoverCard.Root openDelay={ELECTION_LIST_OPEN_DELAY_MS} closeDelay={0}>
                            <HoverCard.Trigger>
                              <button
                                type="button"
                                style={{
                                  ...HOVER_BTN_STYLE,
                                  fontWeight: 'bold',
                                  color: 'inherit',
                                }}
                              >
                                {pov === 'dem' ? 'D' : 'R'} Efficiency Gap
                                <br />
                                Target
                              </button>
                            </HoverCard.Trigger>
                            <HoverCard.Content size="1">
                              <Text size="2">
                                50% + 2 × ({pov === 'dem' ? 'D' : 'R'} vote share − 50%), kept
                                between 0% and 100%
                              </Text>
                            </HoverCard.Content>
                          </HoverCard.Root>
                        ) : (
                          <>
                            {pov === 'dem' ? 'D' : 'R'} Vote
                            <br />
                            Share
                          </>
                        )}
                      </Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell justify="center">Diff</Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell justify="center">
                        Close enough
                        <br />({formatFtvThreshold(ftvOutcome.threshold)} Threshold)
                      </Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell justify="center">Test result</Table.ColumnHeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {ftvOutcome.elections.map(
                      ({key, demSeatShare, demTarget, demAdvantage, verdict}, index) => (
                        <Table.Row key={key}>
                          <Table.Cell justify="center">
                            <Text size="2" weight="bold" wrap="nowrap">
                              {formatElectionKey(key)}
                            </Text>
                          </Table.Cell>
                          <Table.Cell justify="center">
                            <Text size="2" wrap="nowrap">
                              {formatShare(povShare(demSeatShare))}
                            </Text>
                          </Table.Cell>
                          <Table.Cell justify="center">
                            <Text size="2" wrap="nowrap">
                              {formatShare(povShare(demTarget))}
                            </Text>
                          </Table.Cell>
                          <Table.Cell
                            justify="center"
                            style={{
                              backgroundColor: scaledBg(demAdvantage, ftvDiffCutoff),
                              color: scaledTextColor(demAdvantage, ftvDiffCutoff),
                            }}
                          >
                            <Text size="2" wrap="nowrap">
                              {formatFtvDiff(demAdvantage)}
                            </Text>
                          </Table.Cell>
                          <Table.Cell justify="center">
                            <Text size="2" wrap="nowrap">
                              {verdict === 'pass' ? (
                                <CheckIcon
                                  aria-label="Close enough"
                                  style={{...VERDICT_ICON_STYLE, color: 'var(--green-9)'}}
                                />
                              ) : (
                                <>
                                  <Cross2Icon
                                    aria-label="Not close enough"
                                    style={VERDICT_ICON_STYLE}
                                  />{' '}
                                  (
                                  <span style={{color: verdict === 'dem' ? DEM : REP}}>
                                    {verdict === 'dem' ? 'D' : 'R'} tilt
                                  </span>
                                  )
                                </>
                              )}
                            </Text>
                          </Table.Cell>
                          {/* The plan's result: one cell beside all the elections. */}
                          {index === 0 && (
                            <Table.Cell
                              rowSpan={ftvOutcome.elections.length}
                              justify="center"
                              style={{
                                verticalAlign: 'middle',
                                boxShadow: 'inset 1px 0 var(--gray-a5)',
                              }}
                            >
                              <Text size="4" weight="bold">
                                {ftvOutcome.passes ? 'PASS' : 'FAIL'}
                              </Text>
                            </Table.Cell>
                          )}
                        </Table.Row>
                      )
                    )}
                  </Table.Body>
                </Table.Root>
              </div>
              <Text size="2" mb="3" as="p">
                This is close enough <strong>{ftvOutcome.passCount} out of 4 times</strong>, so it{' '}
                {ftvOutcome.passes ? 'passes' : 'does not pass'} the test. ({FTV_ELECTIONS_NEEDED}{' '}
                out of 4 are needed to pass.)
              </Text>
            </>
          )}
        </>
      )}

      {/* Proportionality */}
      {n > 0 && (
        <>
          <EvalSubheading>Proportionality</EvalSubheading>
          <Text size="2" mb="3" as="p">
            Relative to proportionality, your plan has an average skew of{' '}
            {avgSeatSkew !== null ? (
              <>
                <strong>{Math.abs(avgSeatSkew).toFixed(1)} seats</strong> towards{' '}
                {avgSeatSkew >= 0 ? 'Democrats' : 'Republicans'}
              </>
            ) : (
              '—'
            )}{' '}
            over the {n} recent statewide election{n !== 1 ? 's' : ''}.
          </Text>
          <EvalTableTitle>
            Votes vs. Seats by Election (among the two major parties)
            {isReport && `, ${povName} point of view${onlyFtvCaption}`}
          </EvalTableTitle>
          <Flex
            mb="2"
            gap="4"
            align="center"
            justify="between"
            wrap="wrap"
            display={isReport ? 'none' : 'flex'}
          >
            <PovSwitcher pov={pov} setPov={setPov} />
            {electionSelector}
          </Flex>
          <div style={{width: 'fit-content', overflowX: 'auto', maxWidth: '100%'}}>
            <Table.Root size="1" mb="3" variant="surface">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell justify="center">Election</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="center">
                    Total (D+R)
                    <br />
                    Votes
                  </Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="center" style={{color: povColor, width: '8ch'}}>
                    {pov === 'dem' ? 'D' : 'R'} Vote
                    <br />
                    Share
                  </Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="center" style={{color: povColor, width: '8ch'}}>
                    {pov === 'dem' ? 'D>R' : 'R>D'}
                    <br />
                    Districts
                  </Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="center" style={{color: povColor, width: '8ch'}}>
                    {pov === 'dem' ? 'D' : 'R'} Seat
                    <br />
                    Share
                  </Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="center" style={{minWidth: '22ch'}}>
                    Disproportionality
                  </Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {tableElections.map(key => {
                  const seats = evaluation.seats?.[key];
                  const seatTotal = seats?.total ?? null;
                  const partySeatCount = seats?.[pov] ?? null;
                  const seatPct =
                    seatTotal && partySeatCount != null ? partySeatCount / seatTotal : null;
                  const votes = evaluation.votes?.[key];
                  const voteShare = evaluation.vote_shares?.[key]?.[pov] ?? null;
                  const rawDisp = evaluation.disproportionality?.[key] ?? null;
                  const disp = rawDisp !== null ? (pov === 'rep' ? -rawDisp : rawDisp) : null;
                  return (
                    <Table.Row key={key}>
                      <Table.Cell justify="center">
                        <Text size="2" weight="bold">
                          {formatElectionKey(key)}
                        </Text>
                      </Table.Cell>
                      <Table.Cell justify="center">
                        <Text size="2">{votes != null ? votes.total.toLocaleString() : '—'}</Text>
                      </Table.Cell>
                      <Table.Cell
                        justify="center"
                        style={{
                          backgroundColor:
                            voteShare != null
                              ? voteShare > 0.5
                                ? povBg((voteShare - 0.5) * 1.5)
                                : NEUTRAL
                              : undefined,
                        }}
                      >
                        <Text size="2">{formatShare(voteShare)}</Text>
                      </Table.Cell>
                      <Table.Cell justify="center">
                        <Text size="2">
                          {partySeatCount != null && seatTotal
                            ? `${partySeatCount}/${seatTotal}`
                            : '—'}
                        </Text>
                      </Table.Cell>
                      <Table.Cell
                        justify="center"
                        style={{
                          ...(seatPct !== null
                            ? {
                                backgroundColor:
                                  seatPct > 0.5 ? povBg((seatPct - 0.5) * 1.5) : NEUTRAL,
                              }
                            : {}),
                        }}
                      >
                        <Text size="2">{formatShare(seatPct)}</Text>
                      </Table.Cell>
                      <Table.Cell
                        justify="center"
                        style={{
                          backgroundColor: scaledBg(rawDisp ?? undefined, METRIC_CUTOFF.disp),
                          color: scaledTextColor(rawDisp ?? undefined, METRIC_CUTOFF.disp),
                        }}
                      >
                        <Text size="2">
                          {disp !== null && numDistricts !== null
                            ? dispLabel(rawDisp!, numDistricts)
                            : '—'}
                        </Text>
                      </Table.Cell>
                    </Table.Row>
                  );
                })}
              </Table.Body>
            </Table.Root>
          </div>
        </>
      )}

      {/* Other Partisanship Metrics */}
      {n > 0 && (
        <>
          <EvalSubheading>Other Partisanship Metrics</EvalSubheading>
          <EvalTableTitle reportOnly>
            Partisanship metrics by election, {povName} point of view
            {onlyFtvCaption}
          </EvalTableTitle>
          <Flex
            mb="2"
            gap="4"
            align="center"
            justify="between"
            wrap="wrap"
            display={isReport ? 'none' : 'flex'}
          >
            <PovSwitcher pov={pov} setPov={setPov} />
            {electionSelector}
          </Flex>
          <div style={{overflowX: 'auto', maxWidth: '100%', width: 'fit-content'}}>
            <Table.Root
              size="1"
              mb="3"
              variant="surface"
              style={{tableLayout: 'fixed', width: '58ch'}}
            >
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell justify="center" style={{width: '10ch'}}>
                    Election
                  </Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="center" style={{width: '9ch'}}>
                    Dispropor-
                    <br />
                    tionality
                  </Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="center" style={{width: '9ch'}}>
                    <EfficiencyGapHeader />
                  </Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="center" style={{width: '9ch'}}>
                    Mean
                    <br />
                    Median
                  </Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="center" style={{width: '9ch'}}>
                    Partisan
                    <br />
                    Bias
                  </Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="center" style={{width: '9ch'}}>
                    Eguia&apos;s
                    <br />
                    Metric
                  </Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {tableElections.map(key => (
                  <Table.Row key={key}>
                    <Table.Cell justify="center">
                      <Text size="2" weight="bold">
                        {formatElectionKey(key)}
                      </Text>
                    </Table.Cell>
                    <Table.Cell
                      justify="center"
                      style={{
                        backgroundColor: scaledBg(
                          evaluation.disproportionality?.[key],
                          METRIC_CUTOFF.disp
                        ),
                        color: scaledTextColor(
                          evaluation.disproportionality?.[key],
                          METRIC_CUTOFF.disp
                        ),
                      }}
                    >
                      <Text size="2">
                        {formatNumber(
                          povSign(evaluation.disproportionality?.[key]),
                          NUMBER_FORMATS.SIGNED_PCT
                        )}
                      </Text>
                    </Table.Cell>
                    <Table.Cell
                      justify="center"
                      style={{
                        backgroundColor: scaledBg(
                          evaluation.efficiency_gap?.[key],
                          METRIC_CUTOFF.efficiency_gap
                        ),
                        color: scaledTextColor(
                          evaluation.efficiency_gap?.[key],
                          METRIC_CUTOFF.efficiency_gap
                        ),
                      }}
                    >
                      <Text size="2">
                        {formatNumber(
                          povSign(evaluation.efficiency_gap?.[key]),
                          NUMBER_FORMATS.SIGNED_PCT
                        )}
                      </Text>
                    </Table.Cell>
                    <Table.Cell
                      justify="center"
                      style={{
                        backgroundColor: scaledBg(
                          evaluation.mean_median?.[key],
                          METRIC_CUTOFF.mean_median
                        ),
                        color: scaledTextColor(
                          evaluation.mean_median?.[key],
                          METRIC_CUTOFF.mean_median
                        ),
                      }}
                    >
                      <Text size="2">
                        {formatNumber(
                          povSign(evaluation.mean_median?.[key]),
                          NUMBER_FORMATS.SIGNED_PCT
                        )}
                      </Text>
                    </Table.Cell>
                    <Table.Cell
                      justify="center"
                      style={{
                        backgroundColor: scaledBg(
                          evaluation.partisan_bias?.[key],
                          METRIC_CUTOFF.partisan_bias
                        ),
                        color: scaledTextColor(
                          evaluation.partisan_bias?.[key],
                          METRIC_CUTOFF.partisan_bias
                        ),
                      }}
                    >
                      <Text size="2">
                        {formatNumber(
                          povSign(evaluation.partisan_bias?.[key]),
                          NUMBER_FORMATS.SIGNED_PCT
                        )}
                      </Text>
                    </Table.Cell>
                    <Table.Cell
                      justify="center"
                      style={{
                        backgroundColor: scaledBg(evaluation.eguia?.[key], METRIC_CUTOFF.eguia),
                        color: scaledTextColor(evaluation.eguia?.[key], METRIC_CUTOFF.eguia),
                      }}
                    >
                      <Text size="2">
                        {formatNumber(povSign(evaluation.eguia?.[key]), NUMBER_FORMATS.SIGNED_PCT)}
                      </Text>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Root>
          </div>
        </>
      )}

      {/* Competitiveness Metrics */}
      {competitiveness && (
        <>
          <EvalSubheading>Competitiveness</EvalSubheading>
          <Text size="2" mb="3" as="p">
            A district is considered <strong>competitive</strong> in a particular vote pattern if
            it&apos;s close to 50-50 within the major parties{' '}
            {isReport ? (
              <>
                — more specifically, if its vote shares deviate from even by an amount within{' '}
                <strong>±{competitiveBand} points</strong>
              </>
            ) : (
              '(you may select the threshold for closeness below)'
            )}
            . We call a district a <strong>swing</strong> district if each major party won it at
            least once over the elections in our dataset. If it was always won by the same party
            across those contests, we label it as <strong>D Sweep</strong> or{' '}
            <strong>R Sweep</strong>.
          </Text>
          <EvalTableTitle reportOnly>
            Competitive contests (within ±{competitiveBand} points), swing districts and sweep
            districts
          </EvalTableTitle>
          <div style={{width: 'fit-content'}}>
            <Table.Root size="1" variant="surface">
              <Table.Body>
                <Table.Row>
                  <Table.Cell justify="center">
                    <Text size="2">Elections analyzed</Text>
                  </Table.Cell>
                  <Table.Cell justify="center">
                    <Text size="2" weight="bold">
                      {nElectionsAnalyzed}
                    </Text>
                  </Table.Cell>
                  {!isReport && <Table.Cell />}
                </Table.Row>
                <Table.Row>
                  <Table.Cell justify="center">
                    <Text size="2">Competitive contests</Text>
                  </Table.Cell>
                  <Table.Cell justify="center">
                    <Text size="2" weight="bold" wrap="nowrap">
                      {nCompetitiveContests} / {contestDemVoteShares.length}
                    </Text>
                  </Table.Cell>
                  {!isReport && (
                    <Table.Cell>
                      <Flex align="center" gap="1">
                        <Text size="1" color="gray">
                          Threshold
                        </Text>
                        <Select.Root
                          value={competitiveBand}
                          onValueChange={v =>
                            setCompetitiveBand(v as EvalOptions['competitiveBand'])
                          }
                          size="1"
                        >
                          <Select.Trigger aria-label="Threshold" />
                          <Select.Content>
                            {EVAL_OPTION_VALUES.competitiveBand.map(band => (
                              <Select.Item key={band} value={band}>
                                ±{band} points
                              </Select.Item>
                            ))}
                          </Select.Content>
                        </Select.Root>
                      </Flex>
                    </Table.Cell>
                  )}
                </Table.Row>
                <Table.Row>
                  <Table.Cell justify="center">
                    <Text size="2">Swing districts</Text>
                  </Table.Cell>
                  <Table.Cell justify="center">
                    <Text size="2" weight="bold" wrap="nowrap">
                      {swingDistricts.length} / {nDistrictsTotal}
                    </Text>
                  </Table.Cell>
                  {highlightCell(swingDistricts, 'Swing districts')}
                </Table.Row>
                <Table.Row>
                  <Table.Cell justify="center">
                    <Text size="2">D Sweep districts</Text>
                  </Table.Cell>
                  <Table.Cell justify="center">
                    <Text size="2" weight="bold" wrap="nowrap">
                      {demSweepDistricts.length} / {nDistrictsTotal}
                    </Text>
                  </Table.Cell>
                  {highlightCell(demSweepDistricts, 'D Sweep districts')}
                </Table.Row>
                <Table.Row>
                  <Table.Cell justify="center">
                    <Text size="2">R Sweep districts</Text>
                  </Table.Cell>
                  <Table.Cell justify="center">
                    <Text size="2" weight="bold" wrap="nowrap">
                      {repSweepDistricts.length} / {nDistrictsTotal}
                    </Text>
                  </Table.Cell>
                  {highlightCell(repSweepDistricts, 'R Sweep districts')}
                </Table.Row>
              </Table.Body>
            </Table.Root>
          </div>
        </>
      )}
    </EvalSection>
  );
};
