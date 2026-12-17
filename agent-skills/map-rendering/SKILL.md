---
name: map-rendering
description: Changing what the interactive map shows or how painting, shattering, or map interaction behaves — MapLibre rendering, feature-state, Zustand map stores, undo/redo, and the geometry/parquet Web Workers.
user-invocable: false
---

# Map Rendering & Interaction

## Constraints

- **The map must feel synchronous under continuous mouse movement.** This is the value the rendering design serves; its consequences:
  - Heavy geometry/tabular work (dissolve/centroid math, parquet range scans) runs in `GeometryWorker`/`ParquetWorker`, never on the `mousemove`-driven paint path.
  - The paint path writes MapLibre feature-state directly and synchronously from the store action (see the comment at `assignmentsStore.ts`'s paint path) — do not marshal paint updates through an async layer re-render.
  - A gesture coalesces to **one undo entry**: assignments buffer in `accumulatedAssignments` and ingest once at gesture end. Any *automatic* post-paint side effect (e.g. auto-heal) must fold into the triggering gesture's undo entry, not open its own — commit `07af68f6` fixed exactly this regression after PR #634 made undo per-gesture (detail in `docs/adr/0048-undo-redo-per-gesture.md`).
  - District numbers are internal: users see labels (`map_metadata.zone_aliases`, defaulting to the number) in panel order (`map_metadata.zone_order`), both read through `utils/zoneLabels.ts`. Reordering (Map actions → Reorder districts, `mapStore.reorderZones`) renumbers districts: row N becomes district N, keeping the row's color, while assignments, labels, descriptions, locks and focus move with the district. It clears `zone_order` (legacy; nothing writes it now) and the undo history, since labels and colors aren't in that history.

## Vocabulary at this surface

- **Shatter / Break / Block Mode / Super Draw are one feature**: code says `shatter` (`ACTIVE_TOOLS.SHATTER`, ~45 files; Paint/Erase become it while picking a unit, and `selectShownTool` shows the tool it stands in for); the UI is the toolbar's "Break" button, a shortcut to "Paint by > Blocks" (`mapOptions.paintBy === 'blocks'`); user copy says "break down into blocks"; the pill component is `BlockModePill`; the tool is gated behind "Super Draw" mode. Grepping the UI word "break" misses the implementation.
- **"Public" means "read-only viewer," not a permissions/visibility property**: `PublicMap`/`PublicDistrictLayers`/`PUBLIC_SOURCE_ID` render a plan's already-computed district geometry (`GET /document/{id}/stats`) for the share-link/Evaluate view; `MainMap` is the interactive block-level editor, picked instead via `isPublicPage` in `MapPage.tsx`. There is no "private district" — reading "Public" as an access-control term is the trap.

## Where the rest lives

- Rendering architecture narrative (stores → subscribers → MapLibre, layer stack, worker contracts, event flow): `docs/overview.md`.
- Layer-separation and undo history: `docs/adr/` (ADRs 0028, 0048).
