import {useMapStore} from '@/app/store/mapStore';
import {contiguityQueryKey, getContiguity} from '@/app/utils/api/apiHandlers/getContiguity';
import {Blockquote, Box, Flex, Table, Text} from '@radix-ui/themes';
import {useQuery} from '@tanstack/react-query';
import {useEffect, useMemo} from 'react';
import {FALLBACK_NUM_DISTRICTS} from '@/app/constants/map/layerStyle';
import ContiguityDetail from './ContiguityDetail';
import {useZoneColorGetter} from '@/app/hooks/useZoneColor';
import {ConditionalScrollArea} from '../ConditionalScrollArea';
import {useFocusFilter} from '../ShowAllDistrictsButton';
import {useZoneLabelGetter, useZoneOrder} from '@/app/hooks/useZoneLabel';
import {byZoneOrder} from '@/app/utils/zoneLabels';
import {isLiveContiguityOn, useLiveContiguity} from '@/app/hooks/useLiveContiguity';

export const Contiguity = () => {
  const mapDocument = useMapStore(store => store.mapDocument);
  const getZoneColor = useZoneColorGetter();
  const getZoneLabel = useZoneLabelGetter();
  const zoneOrder = useZoneOrder();
  const focusFilter = useFocusFilter(mapDocument?.num_districts ?? FALLBACK_NUM_DISTRICTS);
  // While contiguity is live each save brings it back into this cache entry
  // (putUpdateAssignmentsAndVerify), and the key already encodes the version,
  // so an entry is taken as it is rather than fetched again.
  const liveContiguity = useLiveContiguity();
  const {data, isLoading, refetch, dataUpdatedAt} = useQuery({
    queryKey: contiguityQueryKey(mapDocument),
    queryFn: async () => {
      return await getContiguity(mapDocument);
    },
    enabled: !!mapDocument,
    staleTime: liveContiguity ? Infinity : 0,
    retry: false,
    placeholderData: previousData => previousData,
    refetchOnWindowFocus: false,
  });

  const lastUpdatedContiguity = dataUpdatedAt
    ? new Date(dataUpdatedAt ?? null).toISOString()
    : null;

  useEffect(() => {
    // A key with no entry yet fetches on its own.
    if (!isLiveContiguityOn()) refetch();
  }, [mapDocument?.document_id, mapDocument?.updated_at, refetch]);

  const tableData = useMemo(() => {
    if (!data || !data.ok) return [];
    const entries = data.response;
    const cleanData: any = [];
    const numDistricts = mapDocument?.num_districts ?? FALLBACK_NUM_DISTRICTS;
    for (let i = 1; i < numDistricts + 1; i++) {
      if (i in entries) {
        cleanData.push({
          zone: i,
          contiguity: entries[i],
        });
      } else {
        cleanData.push({
          zone: i,
          contiguity: null,
        });
      }
    }
    // Most components first, then panel order; unchecked (null) districts sort last.
    const compareDistricts = byZoneOrder(zoneOrder);
    cleanData.sort(
      (a: any, b: any) =>
        (b.contiguity ?? 0) - (a.contiguity ?? 0) || compareDistricts(a.zone, b.zone)
    );
    return cleanData;
  }, [data, zoneOrder]);

  if (isLoading) {
    return <div>Loading...</div>;
  }

  if (!data || !data.ok) {
    return (
      <Blockquote color="red">{data?.error?.detail ?? 'Error fetching contiguity'}</Blockquote>
    );
  }

  const rows = focusFilter.filter(tableData);

  return (
    <Box>
      {focusFilter.line}
      {/* One row per district — scroll past ten, like the population panel. */}
      <ConditionalScrollArea shouldUseScrollableRows={rows.length > 10} maxHeight="60vh">
        <Table.Root size="1">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>
                <Text>District</Text>
              </Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Number of components</Table.ColumnHeaderCell>
            </Table.Row>
          </Table.Header>

          <Table.Body>
            {rows.map((row: any) => (
              <Table.Row key={row.zone}>
                <Table.Cell>
                  <Flex align="center" gap="2">
                    <div
                      style={{
                        width: '15px',
                        height: '15px',
                        backgroundColor: getZoneColor(row.zone),
                        borderRadius: '4px',
                      }}
                    />
                    <Text weight="bold">{getZoneLabel(row.zone)}</Text>
                  </Flex>
                </Table.Cell>
                <Table.Cell>
                  <ContiguityDetail
                    zone={row.zone}
                    contiguity={row.contiguity}
                    lastUpdated={lastUpdatedContiguity}
                    handleUpdateParent={refetch}
                  />
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </ConditionalScrollArea>
    </Box>
  );
};
