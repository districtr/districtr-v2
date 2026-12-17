'use client';
import {Fragment} from 'react';
import * as Accordion from '@radix-ui/react-accordion';
import {Flex, Text, Heading, Table} from '@radix-ui/themes';
import {DistrictLabel} from './DistrictLabel';
import {TriangleRightIcon} from '@radix-ui/react-icons';
import {useMapStore} from '@store/mapStore';
import {useQuery} from '@tanstack/react-query';
import {getAvailableDistrictrMaps} from '@utils/api/apiHandlers/getAvailableDistrictrMaps';
import {DocumentEvaluation} from '@utils/api/apiHandlers/getEvaluation';
import {useDistrictHover} from '@/app/hooks/useDistrictHover';
import {useZoomToDistrict} from '@/app/hooks/useZoomToDistrict';
import {hoverHandlers} from './HoverTrigger';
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

  const dataSource = mapDocument?.data_source_name ?? null;
  const planDistricts = mapDocument?.num_districts ?? null;
  const {data: stateMaps} = useQuery({
    queryKey: ['districtr-maps', 'states'],
    queryFn: async () => {
      const result = await getAvailableDistrictrMaps({});
      if (!result.ok) throw new Error(result.error.detail);
      return result.response;
    },
    staleTime: Infinity,
  });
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
    <Accordion.Root type="single" collapsible>
      <Accordion.Item value="basics">
        <Accordion.Trigger asChild>
          <Flex align="center" gap="1" className="cursor-pointer w-full group" py="2">
            <TriangleRightIcon
              width={16}
              height={16}
              className="transition-transform duration-200 group-data-[state=open]:rotate-90"
            />
            <Heading size="5">Basics</Heading>
          </Flex>
        </Accordion.Trigger>
        <Accordion.Content className="pl-8">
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
                    people are assigned to a district.{' '}
                  </>
                ) : (
                  <>
                    <strong>{unassigned_population.unassigned_population.toLocaleString()}</strong>{' '}
                    of <strong>{unassigned_population.total_population.toLocaleString()}</strong>{' '}
                    people are not yet assigned to a district.{' '}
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
          <Heading size="3" align="center" mb="2" mt="4">
            Contiguity
          </Heading>
          <Text size="2" as="p" mb="2">
            A plan is called contiguous if every district is internally connected. (Note that
            contiguity can be subtle because of bodies of water and because of disconnected units,
            but usually it means you can get between any two points in the district without leaving
            the district.) This plan appears to be{' '}
            <strong>{isContiguous ? 'contiguous' : 'not contiguous'}</strong>.
          </Text>
          {nonContiguousDistricts.length > 0 && (
            <>
              <Text size="2" as="p" mb="1">
                The following districts are not contiguous:
              </Text>
              <Flex gap="2" wrap="wrap" mb="2">
                {nonContiguousDistricts.map(d => (
                  <DistrictLabel
                    key={d}
                    zone={Number(d)}
                    onClick={() => zoomToDistrict(Number(d))}
                    {...hoverHandlers(() => onDistrictEnter([d]), onDistrictLeave)}
                  />
                ))}
              </Flex>
            </>
          )}

          {/* Population Deviation */}
          <Heading size="3" align="center" mb="2" mt="4">
            Population Deviation
          </Heading>
          <Text size="2" as="p" mb="2">
            Ideal district size is the population of the state divided evenly into the specified
            number of districts.
            {totalPopulation !== null && planDistricts !== null && planDistricts > 0 && (
              <>
                {' '}
                For this plan, ideal size is {idealSizeExpression(totalPopulation, planDistricts)}.
              </>
            )}
          </Text>
          <Text size="2" as="p" mb="2">
            Population balance in a plan can be controlled by bounding the deviation of each
            individual district from ideal size, or by bounding the top-to-bottom population
            difference. Legislative plans should typically have each individual district within 5%
            of ideal size, which ensures top-to-bottom deviation within 10% of ideal district size.
            Congressional plans are typically more tightly balanced (often to one-person deviation
            from ideal).
          </Text>
          {population_deviation ? (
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
          ) : (
            <Text size="2">Not available for this plan.</Text>
          )}
        </Accordion.Content>
      </Accordion.Item>
    </Accordion.Root>
  );
};
