import {Link, Text} from '@radix-ui/themes';

// Hardcoded for now — every map currently draws from the same sources.
const DEMOGRAPHICS_CITATION = 'Source: U.S. Census Bureau, 2020 Decennial Census (P.L. 94-171)';
const ACS_CITATION =
  'Source: U.S. Census Bureau, American Community Survey 2020–2024 (5-year), at the block-group level';

/**
 * Small gray data-source line under demographic/election tables and legends.
 * Election sourcing is explained on the Data page, so the election line links
 * there; the link opens a new tab to keep the map editor open.
 */
export const DataSourceCitation: React.FC<{elections?: boolean; acs?: boolean}> = ({
  elections,
  acs,
}) => (
  <Text size="1" color="gray">
    {elections ? (
      <Link href="/data#election-data" target="_blank">
        Election data sourcing
      </Link>
    ) : acs ? (
      ACS_CITATION
    ) : (
      DEMOGRAPHICS_CITATION
    )}
  </Text>
);
