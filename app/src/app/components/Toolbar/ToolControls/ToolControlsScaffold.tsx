'use client';
import type React from 'react';
import {Box, Flex} from '@radix-ui/themes';
import {styled} from '@stitches/react';
import {useMapControlsStore} from '@store/mapControlsStore';
import {BrushSizeSelector} from '@components/Toolbar/ToolControls/BrushSizeSelector';
import {PaintByControl} from '@components/Toolbar/ToolControls/PaintByControls';
import {ZonePicker} from '@components/Toolbar/ZonePicker';
import {KeyOptionToggles} from '@components/Toolbar/ToolControls/KeyOptionToggles';
import {overlayIdOf} from '@constants/map/paintBy';
import {MAP_MODES} from '@constants/map/mode';

// Sidebar container width (it defaults to 35vw and is user-resizable) at which
// the left/right columns stop stacking. The breakpoint is a fixed pixel value
// (container queries can't measure a column's own content), so it has to be
// picked per how wide the left column's content actually runs: Districts'
// zone picker is a compact grid of color swatches; Community's CoiZonePicker
// rows (name, description, three icon buttons) need much more room before
// two-column is worth it — sharing one breakpoint meant Community mode's rows
// got squeezed unreadable at widths where Districts mode looked fine.
const TWO_COLUMN_BREAKPOINT = 400;
const COI_TWO_COLUMN_BREAKPOINT = 550;

const makeTwoColumnGrid = (breakpoint: number) =>
  styled('div', {
    display: 'grid',
    gridTemplateColumns: '1fr',
    gap: 'var(--space-4)',
    width: '100%',
    [`@container (min-width: ${breakpoint}px)`]: {
      // max-content, not a fraction: the right column's toggle labels must
      // never wrap, regardless of container width or font metrics. The left
      // column (zone picker) absorbs whatever space is left. minmax(0, 1fr),
      // not a bare 1fr (which is minmax(auto, 1fr) by spec): a bare 1fr can't
      // shrink below its content's min-content width, so a wide left column
      // pushes the whole grid past the sidebar's edge instead of letting its
      // own text-truncate kick in — clipping both columns rather than
      // wrapping or eliding.
      gridTemplateColumns: 'minmax(0, 1fr) max-content',
    },
  });

const TwoColumnGrid = makeTwoColumnGrid(TWO_COLUMN_BREAKPOINT);
const CoiTwoColumnGrid = makeTwoColumnGrid(COI_TWO_COLUMN_BREAKPOINT);

const disabledSectionStyle = (disabled: boolean): React.CSSProperties =>
  disabled ? {opacity: 0.5, pointerEvents: 'none'} : {};

/** The one layout every paint-adjacent tool (pan, paint, erase, break) shares:
 * a Paint by / brush-size row on top, then a district/zone picker beside a
 * fixed column of map-display toggles. The controls stay live under every
 * tool, so the brush can be set up before it's picked; nothing mounts,
 * unmounts or greys out as the active tool changes. Inspector and Mask keep
 * their own layouts (InspectorControls, MaskControls). */
export const ToolControlsScaffold = () => {
  const mapMode = useMapControlsStore(state => state.mapMode);
  // Painting a whole overlay area is a click on it, so the brush size doesn't apply.
  const paintingByArea = useMapControlsStore(state => !!overlayIdOf(state.mapOptions.paintBy));
  const Grid = mapMode === MAP_MODES.COI ? CoiTwoColumnGrid : TwoColumnGrid;

  return (
    <Flex direction="column" gapY="4" width="100%">
      <Flex direction="row" gapX="4" gapY="2" wrap="wrap" align="start">
        <PaintByControl />
        <Box className="flex-grow" style={{flexGrow: 1, ...disabledSectionStyle(paintingByArea)}}>
          <BrushSizeSelector />
        </Box>
      </Flex>

      <Grid>
        <Box>
          <ZonePicker />
        </Box>
        <KeyOptionToggles />
      </Grid>
    </Flex>
  );
};
