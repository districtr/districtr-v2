'use client';
import {Fragment} from 'react';
import {EvalSection, EvalSubheading, EvalTableTitle} from './EvalSection';
import {useIsReport} from './evalMode';
import {Flex, Text, Table} from '@radix-ui/themes';
import {DistrictLabel} from './DistrictLabel';
import {useMapStore} from '@store/mapStore';
import {useQuery} from '@tanstack/react-query';
import {getAvailableDistrictrMaps} from '@utils/api/apiHandlers/getAvailableDistrictrMaps';
import {DocumentEvaluation} from '@utils/api/apiHandlers/getEvaluation';
import {useDistrictHover} from '@/app/hooks/useDistrictHover';
import {useZoomToDistrict} from '@/app/hooks/useZoomToDistrict';
import {useHoverHandlers} from './HoverTrigger';
import {DATA_SOURCE_NOTES, ReportNoteRef} from './ReportNotes';
import {useReportPart} from './reportStatus';
import {drawnDistrictCount, isEveryoneAssigned, isPlanComplete} from './planCompleteness';
import {
  chambersWithSeatCount,
  formatSignedPeople,
  formatTopToBottom,
  idealSizeExpression,
  planKindFromSlug,
  planStateName,
  planStructureSentence,
} from './planBasics';

interface BasicsSectionProps {
  evaluation: DocumentEvaluation;
}

export const BasicsSection: React.FC<BasicsSectionProps> = ({evaluation}) => {
  const mapDocument = useMapStore(state => state.mapDocument);
  const {onDistrictEnter, onDistrictLeave} = useDistrictHover();
  const zoomToDistrict = useZoomToDistrict();
  const isReport = useIsReport();
  const hoverHandlers = useHoverHandlers();

  const dataSource = mapDocument?.data_source_name ?? null;
  const planDistricts = mapDocument?.num_districts ?? null;
  const {data: stateMaps, isPending: stateMapsPending} = useQuery({
    queryKey: ['districtr-maps', 'states'],
    queryFn: async () => {
      const result = await getAvailableDistrictrMaps({});
      if (!result.ok) throw new Error(result.error.detail);
      return result.response;
    },
    staleTime: Infinity,
  });
  // The report waits for the map list, which decides the plan sentence's "matching"
  // clause. A failed request leaves the clause to the plan's own map.
  useReportPart('stateMaps', stateMapsPending ? 'loading' : 'ready');
  // The chambers whose seat count the plan matches; without the map list, the chamber
  // the plan's own map is drawn for.
  const ownKind = planKindFromSlug(mapDocument?.districtr_map_slug);
  const matchedChambers =
    planDistricts === null
      ? []
      : stateMaps
        ? chambersWithSeatCount(planDistricts, mapDocument?.statefps, stateMaps)
        : ownKind === 'other'
          ? []
          : [ownKind];
  const structureSentence =
    planDistricts !== null && planDistricts > 0
      ? planStructureSentence(planDistricts, planStateName(mapDocument?.statefps), matchedChambers)
      : null;

  const {assigned_units, unassigned_population, population_deviation, contiguous} = evaluation;
  const isComplete = isPlanComplete(evaluation, planDistricts) === true;
  // The plan's districts that hold no unit; null when either count is unknown.
  const drawnDistricts = drawnDistrictCount(evaluation);
  const undrawnDistricts =
    planDistricts !== null && drawnDistricts !== null
      ? Math.max(0, planDistricts - drawnDistricts)
      : null;
  const isContiguous = contiguous ? Object.values(contiguous).every(Boolean) : null;
  const nonContiguousDistricts = contiguous
    ? Object.entries(contiguous)
        .filter(([, v]) => !v)
        .map(([k]) => k)
        .sort((a, b) => Number(a) - Number(b))
    : [];
  const totalPopulation = unassigned_population?.total_population ?? null;

  return (
    <EvalSection value="basics" title="Basics">
      {/* Data Source and Plan Type */}
      {mapDocument && (dataSource || structureSentence) && (
        <Text size="2" as="p" mb="2">
          {dataSource && (
            <>
              Uses <strong>{dataSource}</strong> data.{' '}
            </>
          )}
          {structureSentence}
        </Text>
      )}

      {/* Completeness */}
      {assigned_units && (
        <Text size="2" as="p" mb="2">
          {undrawnDistricts !== null &&
            (undrawnDistricts === 0 ? (
              <>
                All <strong>{planDistricts}</strong> districts are drawn.{' '}
              </>
            ) : (
              <>
                <strong>{undrawnDistricts}</strong> of the <strong>{planDistricts}</strong>{' '}
                districts {undrawnDistricts === 1 ? 'is' : 'are'} not started.{' '}
              </>
            ))}
          {unassigned_population &&
            (isEveryoneAssigned(evaluation) ? (
              <>
                All <strong>{unassigned_population.total_population.toLocaleString()}</strong>{' '}
                people
                <ReportNoteRef {...DATA_SOURCE_NOTES.population} /> are assigned to a district.{' '}
              </>
            ) : (
              <>
                <strong>{unassigned_population.unassigned_population.toLocaleString()}</strong> of{' '}
                <strong>{unassigned_population.total_population.toLocaleString()}</strong> people
                <ReportNoteRef {...DATA_SOURCE_NOTES.population} /> are not yet assigned to a
                district.{' '}
              </>
            ))}
          {/* Without the unassigned population, completeness rests on the blocks, and
                  unassigned blocks matter only while the plan is incomplete. */}
          {!unassigned_population &&
            !isComplete &&
            assigned_units.total_child_count !== null &&
            assigned_units.assigned_child_count !== null &&
            (() => {
              const unassignedBlocks =
                assigned_units.total_child_count - assigned_units.assigned_child_count;
              return (
                <>
                  <strong>{unassignedBlocks.toLocaleString()}</strong> of{' '}
                  <strong>{assigned_units.total_child_count.toLocaleString()}</strong>{' '}
                  {unassignedBlocks === 1 ? 'block is' : 'blocks are'} not yet assigned to a
                  district.{' '}
                </>
              );
            })()}
          So the plan is <strong>{isComplete ? 'complete' : 'incomplete'}</strong>.
        </Text>
      )}

      {/* Contiguity */}
      <EvalSubheading>Contiguity</EvalSubheading>
      <Text size="2" as="p" mb="2">
        A plan is called contiguous if every district is internally connected. (Note that contiguity
        can be subtle because of bodies of water and because of disconnected units, but usually it
        means you can get between any two points in the district without leaving the district.) This
        plan appears to be <strong>{isContiguous ? 'contiguous' : 'not contiguous'}</strong>.
      </Text>
      {nonContiguousDistricts.length > 0 &&
        (() => {
          const intro = 'The following districts are not contiguous:';
          const districts = nonContiguousDistricts.map(d => (
            <DistrictLabel
              key={d}
              zone={Number(d)}
              onClick={() => zoomToDistrict(Number(d))}
              {...hoverHandlers(() => onDistrictEnter([d]), onDistrictLeave)}
            />
          ));
          // The report names the districts within the sentence; the screen shows
          // their badges on a line of their own.
          return isReport ? (
            <Text size="2" as="p" mb="2" className="eval-district-list">
              {intro} {districts}.
            </Text>
          ) : (
            <>
              <Text size="2" as="p" mb="1">
                {intro}
              </Text>
              <Flex gap="2" wrap="wrap" mb="2">
                {districts}
              </Flex>
            </>
          );
        })()}

      {/* Population Deviation */}
      <EvalSubheading>Population Deviation</EvalSubheading>
      <Text size="2" as="p" mb="2">
        Ideal district size is the population of the state divided evenly into the specified number
        of districts.
        {totalPopulation !== null && planDistricts !== null && planDistricts > 0 && (
          <> For this plan, ideal size is {idealSizeExpression(totalPopulation, planDistricts)}.</>
        )}
      </Text>
      <Text size="2" as="p" mb="2">
        Population balance in a plan can be controlled by bounding the deviation of each individual
        district from ideal size, or by bounding the top-to-bottom population difference.
        Legislative plans should typically have each individual district within 5% of ideal size,
        which ensures top-to-bottom deviation within 10% of ideal district size. Congressional plans
        are typically more tightly balanced (often to one-person deviation from ideal).
      </Text>
      {population_deviation ? (
        <>
          <EvalTableTitle reportOnly>
            Population deviation of the plan: most and least populous districts and top-to-bottom
            difference
          </EvalTableTitle>
          <div style={{width: 'fit-content', maxWidth: '100%', overflowX: 'auto'}}>
            <Table.Root size="1" variant="surface">
              <Table.Body>
                {(
                  [
                    [
                      'Most populous',
                      population_deviation.most_populous_district,
                      population_deviation.most_populous_deviation,
                    ],
                    [
                      'Least populous',
                      population_deviation.least_populous_district,
                      population_deviation.least_populous_deviation,
                    ],
                  ] as const
                ).map(([rowName, zone, deviation]) => (
                  <Table.Row key={rowName}>
                    <Table.Cell justify="center" style={{verticalAlign: 'middle'}}>
                      <Text size="2">{rowName}</Text>
                    </Table.Cell>
                    <Table.Cell justify="center" style={{verticalAlign: 'middle'}}>
                      <DistrictLabel
                        zone={zone}
                        onClick={() => zoomToDistrict(zone)}
                        {...hoverHandlers(() => onDistrictEnter([zone]), onDistrictLeave)}
                      />
                    </Table.Cell>
                    <Table.Cell justify="center" style={{verticalAlign: 'middle'}}>
                      <Text size="2" weight="bold" wrap="nowrap">
                        {deviation != null && formatSignedPeople(deviation)}
                      </Text>
                    </Table.Cell>
                  </Table.Row>
                ))}
                <Table.Row>
                  <Table.Cell justify="center" style={{verticalAlign: 'middle'}}>
                    <Text size="2">Top-to-bottom</Text>
                  </Table.Cell>
                  <Table.Cell justify="center" style={{verticalAlign: 'middle'}}>
                    <Flex align="center" justify="center" gap="1">
                      {[
                        population_deviation.most_populous_district,
                        population_deviation.least_populous_district,
                      ].map((zone, index) => (
                        <Fragment key={index}>
                          {index > 0 && <Text size="2">−</Text>}
                          <DistrictLabel
                            zone={zone}
                            onClick={() => zoomToDistrict(zone)}
                            {...hoverHandlers(() => onDistrictEnter([zone]), onDistrictLeave)}
                          />
                        </Fragment>
                      ))}
                    </Flex>
                  </Table.Cell>
                  <Table.Cell justify="center" style={{verticalAlign: 'middle'}}>
                    <Text size="2" weight="bold" wrap="nowrap">
                      {formatTopToBottom(
                        population_deviation.top_to_bottom_deviation,
                        evaluation.ideal_population
                      )}
                    </Text>
                  </Table.Cell>
                </Table.Row>
              </Table.Body>
            </Table.Root>
          </div>
        </>
      ) : (
        <Text size="2">Not available for this plan.</Text>
      )}
    </EvalSection>
  );
};
