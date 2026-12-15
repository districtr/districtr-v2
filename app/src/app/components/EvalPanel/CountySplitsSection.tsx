'use client';
import {useEffect, useState} from 'react';
import * as Accordion from '@radix-ui/react-accordion';
import {Flex, Text, Table, Heading, Switch, Select} from '@radix-ui/themes';
import {TriangleRightIcon} from '@radix-ui/react-icons';
import {DocumentEvaluation} from '@utils/api/apiHandlers/getEvaluation';
import {useMapStore} from '@store/mapStore';
import {useMapControlsStore} from '@/app/store/mapControlsStore';
import {type GeoUnit, GEO_UNITS, GEO_UNIT_LABELS} from '@constants/document/geoUnits';
import {useIsSingleCounty} from '@/app/hooks/useIsSingleCounty';
import {hoverHandlers} from './HoverTrigger';
import {countySplitStats} from './countySplits';

const GEO_UNIT_DESCRIPTIONS: Record<GeoUnit, string> = {
  [GEO_UNITS.VTD]:
    'VTDs, also called "voting tabulation districts" or "voting districts," are the closest approximation of electoral precincts in Census geography.',
  [GEO_UNITS.BLOCK_GROUP]:
    'Block groups are Census geographic units that nest within counties and tracts, typically containing 600–3,000 people.',
  [GEO_UNITS.BLOCK]:
    'Census blocks are the smallest Census geographic unit, corresponding roughly to city blocks.',
};

type CountyShowMode = 'all' | 'unforced';

// The row whose county the map highlights takes the hover chips' tint.
const HOVERED_ROW_CLASS = 'hover:bg-[var(--accent-a3)] focus-visible:bg-[var(--accent-a3)]';

/** A row of the county-splits table: a figure and its name. */
const SummaryRow: React.FC<{name: string; value: number}> = ({name, value}) => (
  <Table.Row>
    <Table.Cell justify="center">
      <Text size="2">{name}</Text>
    </Table.Cell>
    <Table.Cell justify="center">
      <Text size="2" weight="bold">
        {value.toLocaleString()}
      </Text>
    </Table.Cell>
  </Table.Row>
);

interface CountySplitsSectionProps {
  evaluation: DocumentEvaluation;
}

export const CountySplitsSection: React.FC<CountySplitsSectionProps> = ({evaluation}) => {
  const mapDocument = useMapStore(state => state.mapDocument);
  const mapOptions = useMapControlsStore(state => state.mapOptions);
  const setMapOptions = useMapControlsStore(state => state.setMapOptions);
  const setHoveredCountyGeoid = useMapControlsStore(state => state.setHoveredCountyGeoid);
  const isSingleCounty = useIsSingleCounty();
  const [showMode, setShowMode] = useState<CountyShowMode>('unforced');

  // The hovered county lives in a store the map pages share, and leaving this page
  // fires neither mouse-leave nor blur on the hovered row.
  useEffect(() => () => setHoveredCountyGeoid(null), [setHoveredCountyGeoid]);

  const countyPieces = evaluation.county_pieces;
  const idealPop = evaluation.ideal_population ?? null;
  const assignedUnits = evaluation.assigned_units;

  const unitLabel = mapDocument ? GEO_UNIT_LABELS[mapDocument.parent_geo_unit_type] : null;
  const unitDescription = mapDocument
    ? GEO_UNIT_DESCRIPTIONS[mapDocument.parent_geo_unit_type]
    : null;
  if (!countyPieces) return null;

  const zonesByCounty: Record<string, number[]> = {};
  Object.entries(evaluation.district_county_membership ?? {}).forEach(([zone, counties]) =>
    counties.forEach(county => (zonesByCounty[county] ??= []).push(Number(zone)))
  );

  const {
    counties: allEntries,
    splitCount: splitCounties,
    unforcedGeoids,
    smallSplitCount,
    largeUnforcedCount,
    totalPieces,
  } = countySplitStats(countyPieces, idealPop);

  const displayedEntries =
    showMode === 'unforced' ? allEntries.filter(e => unforcedGeoids.has(e.geoid)) : allEntries;

  // Derived unit assignment counts
  const unitSplitCount = assignedUnits?.split_count ?? 0;
  const unitPartialCount = assignedUnits?.partially_assigned_count ?? 0;
  const unitAssignedCount = assignedUnits?.assigned_count ?? 0;
  const unitTotalCount = assignedUnits?.total_count ?? null;
  const unitUnassignedCount =
    unitTotalCount !== null
      ? unitTotalCount - unitAssignedCount - unitSplitCount - unitPartialCount
      : null;

  return (
    <Accordion.Root type="single" collapsible>
      <Accordion.Item value="splits">
        <Accordion.Trigger asChild>
          <Flex align="center" gap="1" className="cursor-pointer w-full group" py="2">
            <TriangleRightIcon
              width={16}
              height={16}
              className="transition-transform duration-200 group-data-[state=open]:rotate-90"
            />
            <Heading size="5">Splits</Heading>
          </Flex>
        </Accordion.Trigger>
        <Accordion.Content className="pl-8">
          {/* Unit Assignment */}
          <Heading size="3" align="center" mb="2" mt="4">
            Unit Splits
          </Heading>
          {unitLabel && (
            <Text size="2" as="p" mb="2">
              This map uses <strong>{unitLabel}</strong> as the default unit of drawing.
              {unitDescription && <> {unitDescription}</>}
              {unitTotalCount !== null && (
                <>
                  {' '}
                  This map has <strong>{unitTotalCount.toLocaleString()}</strong> {unitLabel} in
                  total.
                </>
              )}
            </Text>
          )}
          {assignedUnits && unitTotalCount !== null && (
            <Text size="2" as="p" mb="2">
              {(() => {
                const label = unitLabel ?? 'units';
                const completelyAssigned = unitAssignedCount + unitSplitCount;
                return (
                  <>
                    Out of the <strong>{completelyAssigned.toLocaleString()}</strong> {label} that
                    are completely assigned, <strong>{unitAssignedCount.toLocaleString()}</strong>{' '}
                    are kept whole (in one district)
                    {unitSplitCount > 0 && (
                      <>
                        {' '}
                        and <strong>{unitSplitCount.toLocaleString()}</strong> are split
                      </>
                    )}
                    .
                    {unitPartialCount > 0 && (
                      <>
                        {' '}
                        <Text as="span" color="orange" weight="bold">
                          {unitPartialCount.toLocaleString()}
                        </Text>{' '}
                        are partially assigned.
                      </>
                    )}
                    {unitUnassignedCount !== null && unitUnassignedCount > 0 && (
                      <>
                        {' '}
                        <strong>{unitUnassignedCount.toLocaleString()}</strong> are unassigned.
                      </>
                    )}
                  </>
                );
              })()}
            </Text>
          )}

          {/* County Splits */}
          <Heading size="3" align="center" mb="2" mt="4">
            County Splits
          </Heading>
          <Text size="2" mb="3" as="p">
            A county is called <strong>split</strong> when its population is divided across two or
            more districts. Let&apos;s say a county is a <strong>small county</strong> (with respect
            to a districting plan) if its population is smaller than the ideal size of a district,
            otherwise it&apos;s a <strong>large county</strong>. And we&apos;ll say that{' '}
            <strong>unforced splits</strong> are those that result in more pieces than would have
            been necessary in that county. The <strong>county pieces</strong> in a plan are gotten
            by adding up over each county the number of districts that it touches.
          </Text>

          {!isSingleCounty && (
            <Flex align="center" gap="2" mb="3" justify="end">
              <Text size="1" color="gray">
                County boundaries
              </Text>
              <Switch
                size="1"
                checked={mapOptions.showCountyBoundaries ?? false}
                onCheckedChange={checked =>
                  setMapOptions({showCountyBoundaries: checked, prominentCountyNames: checked})
                }
              />
            </Flex>
          )}

          <Text size="2" weight="bold" mb="2" mt="4" as="p">
            County splits in this plan
          </Text>
          <div style={{width: 'fit-content'}}>
            <Table.Root size="1" mb="3" variant="surface">
              <Table.Body>
                <SummaryRow name="Total counties" value={allEntries.length} />
                <SummaryRow name="Split counties" value={splitCounties} />
                {smallSplitCount !== null && (
                  <SummaryRow
                    name="Small counties with splits (always unforced)"
                    value={smallSplitCount}
                  />
                )}
                {largeUnforcedCount !== null && (
                  <SummaryRow
                    name="Large counties with unforced splits"
                    value={largeUnforcedCount}
                  />
                )}
                <SummaryRow name="Total county pieces" value={totalPieces} />
              </Table.Body>
            </Table.Root>
          </div>

          <Flex align="center" gap="2" mb="2" mt="4" justify="end">
            <Text size="2" weight="bold">
              Population and pieces by county
            </Text>
            <Flex align="center" gap="1" style={{marginLeft: 'auto'}}>
              <Text size="1" color="gray">
                Show
              </Text>
              <Select.Root
                size="1"
                value={showMode}
                onValueChange={v => setShowMode(v as CountyShowMode)}
              >
                <Select.Trigger />
                <Select.Content>
                  <Select.Item value="all">All counties</Select.Item>
                  <Select.Item value="unforced">Unforced splits</Select.Item>
                </Select.Content>
              </Select.Root>
            </Flex>
          </Flex>
          {idealPop !== null && (
            <Text size="2" mb="2" as="p">
              The ideal district population for this plan is{' '}
              <strong>{idealPop.toLocaleString()}</strong>.
            </Text>
          )}
          {idealPop === null ? (
            <Text size="2" color="gray" mb="3" as="p">
              Population targets not yet available.
            </Text>
          ) : displayedEntries.length === 0 ? (
            <Text size="2" color="gray" mb="3" as="p">
              No counties are split more than necessary.
            </Text>
          ) : (
            // See https://github.com/radix-ui/themes/issues/584 and /767 —
            // Table.Root wraps in ScrollArea (overflow:scroll) which breaks position:sticky.
            // Workaround: use Radix CSS classes on our own scroll div + plain <table>.
            <div
              className="rt-TableRoot rt-r-size-1 rt-variant-surface"
              style={{width: 'fit-content', overflow: 'hidden'}}
            >
              <div
                className={
                  displayedEntries.length > 15
                    ? 'max-h-[400px] overflow-y-auto [scrollbar-gutter:stable] print:max-h-none print:overflow-visible'
                    : ''
                }
              >
                <table className="rt-TableRootTable" style={{overflow: 'visible'}}>
                  <Table.Header
                    style={{
                      position: 'sticky',
                      top: 0,
                      zIndex: 1,
                      backgroundColor: 'var(--color-panel-solid)',
                    }}
                  >
                    <Table.Row>
                      <Table.ColumnHeaderCell justify="center">County Name</Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell justify="center">
                        County
                        <br />
                        Population
                      </Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell justify="center">
                        How Many
                        <br />
                        Districts&apos; Worth
                      </Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell
                        justify="center"
                        style={{paddingRight: 'calc(var(--table-cell-padding) + 8px)'}}
                      >
                        Pieces in
                        <br />
                        This Plan
                      </Table.ColumnHeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {displayedEntries.map(({geoid, pop, pieces, name}) => {
                      const worth = idealPop !== null ? pop / idealPop : null;
                      const isUnforced = unforcedGeoids.has(geoid);
                      return (
                        <Table.Row
                          key={geoid}
                          tabIndex={0}
                          {...hoverHandlers(
                            () => setHoveredCountyGeoid(geoid, zonesByCounty[geoid]),
                            () => setHoveredCountyGeoid(null)
                          )}
                          className={HOVERED_ROW_CLASS}
                          style={{cursor: 'default'}}
                        >
                          <Table.Cell justify="center">
                            <Text size="2">{name}</Text>
                          </Table.Cell>
                          <Table.Cell justify="center">
                            <Text size="2">{pop.toLocaleString()}</Text>
                          </Table.Cell>
                          <Table.Cell justify="center">
                            <Text size="2">{worth !== null ? worth.toFixed(2) : '—'}</Text>
                          </Table.Cell>
                          <Table.Cell
                            justify="center"
                            style={{paddingRight: 'calc(var(--table-cell-padding) + 8px)'}}
                          >
                            <Text size="2" color={isUnforced ? 'red' : undefined}>
                              {pieces}
                            </Text>
                          </Table.Cell>
                        </Table.Row>
                      );
                    })}
                  </Table.Body>
                </table>
              </div>
            </div>
          )}
        </Accordion.Content>
      </Accordion.Item>
    </Accordion.Root>
  );
};
