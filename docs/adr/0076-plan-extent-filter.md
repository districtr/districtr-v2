# 76. A plan can be limited to counties of its state module through `document.extent_filter`

Date: 2026-12-23

## Status

Accepted.

## Context

A county-level plan needed a map module of its own: ten Tennessee county modules exist, each with its own layers and graph, and every further county meant onboarding another module. The state custom-districts modules already hold every unit of their state, so one state module can serve every county in it if a plan carries the rule for which of the module's units belong to it.

## Decision

The rule lives on the plan, in `document.extent_filter`, a JSONB value `{"layer": "county", "ids": ["47037", …]}`. `ids` are county FIPS codes, sorted and deduplicated. NULL means the whole module. The value holds identifiers only, no coordinates. `layer` names the layer the ids belong to, because an area id is unique only within its layer; `"county"` is the only layer, and any other is refused.

A unit belongs to a county plan when the first five digits of its ID, after any `vtd:` prefix, are in `ids`. The same rule is written once in SQL (`EXTENT_FILTER_CONDITION_SQL`, `EXTENT_COUNTY_OF_PATH_SQL`), once in Python (`extent_county_of_path`) and once in TypeScript (`countyFipsOfPath`). It holds because a precinct lies inside the county its ID names (checked against the county shapes for TN and IN) and a block's GEOID starts with its county code.

The filter is set when the plan is created and kept by every copy. A copy request that names a different filter is refused, as is a filter on a community map, or an id with no unit in the module. Backend totals, the unassigned check, evaluation unit counts and county splits, the opening zoom and the fallback thumbnail are limited to the filter. The frontend limits tiles, demography rows, population labels, the brush and paint-mask picks. An upload into a county plan skips units outside it.

`extent_filter` is distinct from `districtrmap.extent`, the module's bounding box used for the opening zoom.

Place pages offer "Draw a single county" when an admin switches `PlacePage.show_county_plans` on in the CMS, and the page's modules sit in one state with a custom-districts module.

## Path for other kinds of area

Cities and other areas get a backend table of areas (layer, area ID, name, shape), filled when a boundary layer is registered. `layer` and `ids` then point at its rows, and the backend answers "which units are inside" with one spatial query against the unit layer. Plans hold area ids only, never unit lists, and the backend resolves every id itself. Today a boundary layer's shapes exist only in its file on the tile server (`overlay.source`), and the `overlay` table has one row per file.

## Consequences

A county plan on a state module is drawn in that module's units (precincts with blocks below), so it differs from a plan on a county module that uses block groups.

A county plan still loads the state's tiles and demography and drops the rest on the client, so its download cost is the state's.

Every feature that reads units must apply the filter. A new one that forgets it shows statewide numbers on a county plan.
