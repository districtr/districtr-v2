export interface HelpTipEntry {
  /** Short heading shown at the top of the expanded video modal. */
  title: string;
  text: string;
  /** Single clip. Use `videoFiles` instead for an entry covering more than one clip. */
  videoFile?: string;
  /** Multiple clips, shown one after another when expanded (e.g. two related checks). */
  videoFiles?: string[];
  guideAnchor?: string;
  /** Plain (non-clickable) text trailing after the "Quick demonstration ▸" link,
   * on the same line — e.g. "Quick demonstration ▸ on how to undo/redo". The
   * link label itself and its arrow stay fixed; this only adds context after. */
  linkSuffix?: string;
}

// Stats' Demographics/Elections text — declared ahead of helpTipContent so
// the stacked layout's combined tips (below) can reuse it instead of
// duplicating it.
const demographicsStatsText = 'Click here to view the racial makeup of your districts.';
const electionsStatsText =
  'Click here to view how your districts would have performed in past elections.';

// Not annotated as `Record<string, HelpTipEntry>` on purpose: that annotation would widen
// `keyof typeof helpTipContent` to `string | number`, defeating HelpTipKey as a literal-key
// safety net for callers (e.g. the `helpKey` field on toolbar tool configs).
export const helpTipContent = {
  // Draw mode's basic tools (pan, paint, erase, county brush) share this one
  // entry: each button/toggle renders its own HelpTip instance (like undoRedo
  // below) but passes text="" to suppress this entry's `text` in the hover
  // card, leaving only the demonstration link — so title/videoFile/text still
  // need to exist here even though the hover card itself never shows `text`
  // (the video modal's description still does).
  drawToolsCombination: {
    title: 'Draw tools',
    text: 'Paint by counties to draw the basic outline, and use smaller brushes/erasers to refine the edges:',
    videoFile: 'draw_tools_combination.webm',
    guideAnchor: 'drawing-the-districts',
    linkSuffix: 'on how to combine tools efficiently',
  },
  // Super Draw's basic tools (pan, paint, erase, inspect)
  // share this one entry, same pattern as drawToolsCombination above.
  superdrawToolsCombination: {
    title: 'Super Draw tools',
    text: 'After drawing a district in approximation, switch Paint by to Blocks and paint the units on its edge block by block to fine-tune its population balance:',
    // Shows the earlier tools; re-record (districtr_v2-6i4).
    videoFile: 'superdraw_tools_combination.webm',
    guideAnchor: 'super-draw',
    linkSuffix: 'on how to combine tools efficiently',
  },
  // Same text-suppression pattern as the combos above in plain Draw mode
  // (ToolButtons.tsx passes text=""). Super Draw mode passes the chorded
  // shortcuts as an override instead — that override supplements this entry's
  // own video rather than describing a different situation, so the link still
  // shows alongside it (see HelpTip's `hideLink`).
  undoRedo: {
    title: 'Undo & redo',
    text: 'Click the undo/redo buttons to revert or reapply changes to your district plan.',
    videoFile: 'undo_redo.webm',
    guideAnchor: 'drawing-the-districts',
    linkSuffix: 'on how to undo/redo',
  },
  brushSize: {
    title: 'Brush size',
    text: 'Drag this slider to change how many units the paintbrush or eraser affects at once.',
    videoFile: 'brush_size.webm',
    guideAnchor: 'drawing-the-districts',
  },
  // Draw mode passes its own shorter text (no blocks or overlay areas there).
  paintBy: {
    title: 'Paint by',
    text: 'Choose what one brush stroke paints: single units, or whole counties. Blocks lets you paint inside one unit: click a unit to break it into blocks, paint them, then click another unit to move on. A boundary layer such as school districts paints one whole area per click, exactly: units on its edge are broken and only their blocks inside it are painted.',
    // Shows the earlier tools; re-record (districtr_v2-6i4).
    videoFile: 'county_brush.webm',
    guideAnchor: 'drawing-the-districts',
    linkSuffix: 'on painting by county',
  },
  // No video for this one yet — text-only, unlike the other brush tips.
  tuningView: {
    title: 'Tuning view',
    text: "Once districts are close to ideal, the bars look alike. The tuning view replaces each bar with the district's exact population, its deviation, and whether it is contiguous, and turns on population numbers on the map.",
  },
  // No video for this one yet — text-only, unlike the other brush tips.
  showPopulationTooltip: {
    title: 'Show population tooltip',
    text: "Shows the total population of areas the brush can paint. Forbid paint-over areas or locked districts aren't counted.",
    guideAnchor: 'drawing-the-districts',
  },
  // No video for this one yet — text-only, unlike the other brush tips.
  disallowPaintOver: {
    title: 'Disallow paint over',
    text: 'When enabled, the brush will only add unassigned units, leaving painted areas untouched.',
    guideAnchor: 'drawing-the-districts',
  },
  switchDistrict: {
    title: 'Switching districts',
    text: 'Click a color to switch which district you’re painting. For plans with many districts, use the dropdown to find the one you want.',
    videoFile: 'drawing_another_district.webm',
    guideAnchor: 'drawing-the-districts',
  },
  sidebarLayoutToggle: {
    title: 'Sidebar layout',
    text: 'Switch the sidebar between the tabbed and the stacked layouts.',
  },
  visualSettings: {
    title: 'Visual settings',
    text: 'Click to see a list of controls for what the map shows',
    videoFile: 'visual_settings.webm',
    guideAnchor: 'map-layers',
    linkSuffix:
      'on how to hide painted districts, toggle county boundaries, or highlight unassigned areas that still need a district.',
  },
  districtOverview: {
    title: 'District overview',
    text: 'Expand here to monitor the district populations as you draw.',
  },
  districtLock: {
    title: 'Locking districts',
    text: 'Toggle it to protect this district from being painted over or erased.',
    videoFile: 'lock_district.webm',
    guideAnchor: 'population',
  },
  districtFocus: {
    title: 'Focusing districts',
    text: 'Focus: mark districts to work on together. Choose Show focused districts to narrow the district tables to them.',
  },
  idealPopulation: {
    title: 'Ideal population',
    text: 'The ideal population is the total population divided by the number of districts. Each district should be as close to this number as possible so everyone has equal representation.',
    guideAnchor: 'population',
  },
  topToBottomDeviation: {
    title: 'Top-to-bottom deviation',
    text: 'The top-to-bottom deviation is the difference in population between the largest and smallest districts.',
  },
  barScaling: {
    title: 'Bar scaling',
    text: 'Scale population bars based on the current zone population range to work on detailed population balancing. By default, bars show from zero to the ideal population.',
  },
  maxDeviation: {
    title: 'Maximum deviation',
    text: 'The maximum deviation is the largest deviation from the ideal population, shown as a number of people and as a percentage of the ideal population.',
  },
  // Stacked layout's Demographics accordion combines the Map Layers and Stats
  // tabs' content into one section, and keeps the original panel clip (which
  // shows both halves together) rather than either tab's own split-out clip.
  // Text is still shared with demographicsStats, since that description
  // holds regardless.
  demographics: {
    title: 'Demographics',
    text: demographicsStatsText,
    videoFile: 'demographics_panel.webm',
    // Covers both the Map Layers and Stats tabs' content at once here, so
    // neither sub-anchor alone represents it — points at the section itself.
    guideAnchor: 'data-tabs',
  },
  // Map Layers' Demographics section is a live list of map-display toggles —
  // self-explanatory, but worth a demonstration link.
  demographicsMapLayer: {
    title: 'Demographics',
    text: '',
    videoFile: 'demographics_display.webm',
    guideAnchor: 'map-layers',
  },
  demographicsStats: {
    title: 'Demographics',
    text: demographicsStatsText,
  },
  elections: {
    title: 'Elections',
    text: electionsStatsText,
    videoFile: 'election_panel.webm',
    guideAnchor: 'data-tabs',
  },
  electionsMapLayer: {
    title: 'Elections',
    text: '',
    videoFile: 'election_display.webm',
    guideAnchor: 'map-layers',
  },
  electionsStats: {
    title: 'Elections',
    text: electionsStatsText,
  },
  mapValidation: {
    title: 'Validity check',
    text: 'Click here to see whether your map is missing any geographic units, and whether each district forms a single, connected shape.',
    videoFiles: ['completeness_check.webm', 'contiguity_check.webm'],
    guideAnchor: 'stats',
  },
  boundariesAndAreas: {
    title: 'Boundaries and areas',
    text: 'Click here to see optional toggles for reference overlays relevant to redistricting, such as existing political boundaries.',
  },
  paintMask: {
    title: 'Masking painting to an area',
    text: 'With the Mask tool, choose a layer under Mask by, then click one of its areas on the map (a county, a district, a metro area…). Paint and Erase then only change units inside that area until you release the mask or press Esc.',
    // Shows the earlier tools; re-record (districtr_v2-6i4).
    videoFile: 'mask_area.webm',
    guideAnchor: 'additional-controls',
  },
  // Text-only on purpose (no videoFile): this renders inside the Mode switcher's
  // DropdownMenu.Item, whose own pointer handling closes the hover card before the
  // cursor can reach an interactive link inside it. Without a video there's no
  // link, so nothing ever needs to travel into the card.
  superDraw: {
    title: 'Super Draw',
    text: 'Super Draw unlocks additional tools for fine-tuning your districts, including the break and mask tools, painting by area, and a side-by-side view of demographic or election data next to your map.',
    guideAnchor: 'super-draw',
  },
  editMapDetails: {
    title: 'Edit map names and details',
    text: 'Click here to rename your map, add a description, or update its map status.',
    videoFile: 'edit_metadata.webm',
    guideAnchor: 'edit-map-names-and-details',
  },
  mapActions: {
    title: 'Map actions',
    text: 'Share a link to your map, export it as a CSV, GeoJSON, Shapefile, or JSON, or customize district colors.',
    videoFiles: ['share_map.webm', 'export.webm'],
    guideAnchor: 'saving-sharing-importing-and-exporting',
  },
  modeSwitcher: {
    title: 'Switching modes',
    text: 'Switch between Draw, View, and Evaluate modes.',
    videoFiles: ['view_mode.webm', 'evaluation_mode.webm'],
    guideAnchor: 'map-modes',
  },
  freedomToVoteTest: {
    title: 'Freedom-to-Vote test',
    text: 'From the Freedom to Vote Act, first introduced in 2021 (S.2747, 117th Congress) and proposed again in S.2344 and H.R.11 (118th Congress, 2023). In each of the two most recent Presidential elections and the two most recent Senate elections, the test measures a party\'s advantage as its seat share minus a target seat share set by its statewide vote share. A plan passes when the advantage stays within max(7%, 1/number of seats) in at least three of the four elections. The bill names the simplified efficiency gap as a measure, (seat share − 50%) − 2 × (vote share − 50%), and excludes strict proportionality, seat share − vote share. This panel offers both targets, Proportionality and Efficiency gap, and a choice of thresholds. See Duchin & Schoenbach, "Redistricting for Proportionality" (2022).',
  },
  // No video for either of these — they're live status indicators, not features to
  // demo, so `text` is always supplied via HelpTip's override prop instead of this
  // fallback (kept only so the entry satisfies HelpTipEntry's required `text`).
  saveStatus: {
    title: 'Autosave',
    text: 'Autosave is on: changes save automatically after 30 seconds of inactivity.',
  },
  mapAccessStatus: {
    title: 'Map access',
    text: 'Shows who can currently edit this map.',
  },
} satisfies Record<string, HelpTipEntry>;

export type HelpTipKey = keyof typeof helpTipContent;
