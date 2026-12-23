import gzip
import csv
from datetime import datetime, timedelta, timezone
import io
import json as json_mod
import logging
import re
import msgpack
from enum import Enum
from time import monotonic, sleep
from uuid import uuid4
from typing import Callable, NewType

from fastapi import BackgroundTasks, HTTPException, status
from sqlalchemy import text, update
from sqlalchemy import bindparam
from sqlalchemy.types import UUID
from sqlmodel import Session, select, Float

from app.constants import GERRY_DB_SCHEMA
from typing import Iterable, Sequence
from fastapi import Response
from app.models import (
    UUIDType,
    DistrictrMap,
    DistrictrMapUpdate,
    Document,
    DistrictUnionsResponse,
    GeoUnitType,
)
from app.thumbnails.main import generate_thumbnail, THUMBNAIL_BUCKET
from app.core.config import settings, s3_environment_folder
from app.core.db import engine

logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO)


class RowFormat(str, Enum):
    """Wire formats supported by `package_rows`."""

    msgpack = "msgpack"
    json = "json"
    csv = "csv"


def package_rows(
    rows: Iterable[Sequence],
    fmt: RowFormat = RowFormat.msgpack,
    columns: Sequence[str] | None = None,
    filename: str | None = None,
) -> Response:
    """Serialize tabular rows into the requested format and wrap them in a Response.

    Args:
        rows: Iterable of row sequences (e.g. SQLAlchemy Row objects or tuples).
        fmt: Output format — msgpack (default), json, or csv.
        columns: Optional column names. Used as keys for json objects and as the
            header row for csv. Ignored by msgpack, which always emits row tuples.
        filename: Optional download filename; sets Content-Disposition when given.

    Returns:
        A FastAPI Response with the serialized payload and matching media type.
    """
    tuples = [tuple(row) for row in rows]
    headers = (
        {"Content-Disposition": f'attachment; filename="{filename}"'}
        if filename
        else None
    )

    if fmt == RowFormat.msgpack:
        return Response(
            content=msgpack.packb(tuples, use_bin_type=True),
            media_type="application/msgpack",
            headers=headers,
        )

    if fmt == RowFormat.json:
        data = (
            [dict(zip(columns, row)) for row in tuples]
            if columns
            else [list(row) for row in tuples]
        )
        return Response(
            content=json_mod.dumps(data),
            media_type="application/json",
            headers=headers,
        )

    if fmt == RowFormat.csv:
        buffer = io.StringIO()
        writer = csv.writer(buffer)
        if columns:
            writer.writerow(columns)
        writer.writerows(tuples)
        return Response(
            content=buffer.getvalue(),
            media_type="text/csv",
            headers=headers,
        )

    raise ValueError(f"Unsupported row format: {fmt}")  # pragma: no cover


_SAFE_IDENT_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")

Geoid = NewType("Geoid", str)

# gerrydb sources (v2 onward) split discontiguous units into contiguous parts
# whose geo_ids carry a `-datadem-N` suffix on the base id. VTDs and block
# groups can be split; blocks are atomic census units and are never split.
_BG_GEOID_RE = re.compile(r"\d{12}(-datadem-\d+)?")

# Predicates for identifying parent-unit geo_ids based on the document's parent_geo_unit_type.
GEOID_PREDICATES: dict[GeoUnitType, Callable[[Geoid], bool]] = {
    GeoUnitType.VTD: lambda geo_id: geo_id.startswith("vtd:"),
    GeoUnitType.BLOCK_GROUP: lambda geo_id: bool(_BG_GEOID_RE.fullmatch(geo_id)),
    GeoUnitType.BLOCK: lambda geo_id: len(geo_id) == 15 and geo_id.isdigit(),
}


def assert_safe_ident(name: str) -> str:
    """Assert that `name` is safe to interpolate into a SQL identifier position."""
    if not _SAFE_IDENT_RE.match(name):
        raise ValueError(f"Unsafe SQL identifier: {name!r}")
    return name


# A document's extent_filter scopes its universe (stats totals, unassigned,
# evaluation unit counts, zoom) to the units whose county FIPS — the first 5
# chars of the bare path, after any "vtd:"-style prefix — is in the filter's
# ids. Same rule as extent_county_of_path below and countyFipsOfPath on the
# frontend. EXTENT_COUNTY_OF_PATH_SQL is a unit's county FIPS as an expression
# over `path`; EXTENT_FILTER_CONDITION_SQL is a bare condition: the caller
# supplies its own WHERE and binds :extent_ids.
EXTENT_COUNTY_OF_PATH_SQL = (
    "LEFT(CASE WHEN path LIKE '%:%' THEN SPLIT_PART(path, ':', 2) ELSE path END, 5)"
)
EXTENT_FILTER_CONDITION_SQL = f"{EXTENT_COUNTY_OF_PATH_SQL} = ANY(:extent_ids)"


def extent_county_of_path(path: str) -> str:
    """A unit's county FIPS, by the rule of EXTENT_COUNTY_OF_PATH_SQL."""
    return (path.split(":")[1] if ":" in path else path)[:5]


def extent_ids_without_units(
    session: Session, parent_layer: str, extent_ids: list[str]
) -> list[str]:
    """The ids in `extent_ids` that no unit of `parent_layer` belongs to, sorted."""
    layer = assert_safe_ident(parent_layer)
    found = set(
        session.execute(
            text(
                f"SELECT {EXTENT_COUNTY_OF_PATH_SQL} FROM gerrydb.{layer} "
                f"WHERE {EXTENT_FILTER_CONDITION_SQL} GROUP BY 1"
            ),
            {"extent_ids": list(extent_ids)},
        ).scalars()
    )
    return sorted(set(extent_ids) - found)


def extent_filter_names(extent_filter: dict) -> list[str]:
    """Display names of the areas in `extent_filter["ids"]`, in the same order.

    Names come from the layer's own data, so a plan stores ids only: the
    county names file for the county layer. An id whose name can't be read is
    returned as is; opening a plan must not depend on the names file.
    """
    # Function-level: app.evaluation.context imports this module.
    from app.evaluation.context import COUNTY_CONTEXT

    names: list[str] = []
    for area_id in extent_filter["ids"]:
        try:
            names.append(COUNTY_CONTEXT.county_name(area_id))
        except Exception:
            logger.warning("No name for extent_filter id %s", area_id)
            names.append(area_id)
    return names


_county_extent_cache: dict[tuple[str, tuple[str, ...]], list[float] | None] = {}


def extent_filter_bbox(
    session: Session, parent_layer: str, extent_ids: list[str]
) -> list[float] | None:
    """Lon/lat bbox of a county plan's counties, so it opens zoomed to them.

    Cached per process: gerrydb geometry is static and a document's filter is
    set once at creation, while this is read on every document GET (each save).
    """
    key = (parent_layer, tuple(sorted(extent_ids)))
    if key in _county_extent_cache:
        return _county_extent_cache[key]
    # ponytail: crude bound, one entry per distinct (layer, counties) pair
    if len(_county_extent_cache) >= 1024:
        _county_extent_cache.clear()
    layer = assert_safe_ident(parent_layer)
    params = {"extent_ids": list(extent_ids)}
    row = session.execute(
        text(f"""
            SELECT ST_XMin(g), ST_YMin(g), ST_XMax(g), ST_YMax(g) FROM (
                SELECT ST_Transform(
                    ST_SetSRID(ST_Extent(geometry)::geometry, MIN(ST_SRID(geometry))),
                    4326
                ) AS g
                FROM gerrydb.{layer} WHERE {EXTENT_FILTER_CONDITION_SQL}
            ) t WHERE g IS NOT NULL
        """),
        params,
    ).first()
    if row and row[2] - row[0] > 180:
        # Straddles the antimeridian (the Aleutians): recompute in 0..360
        # longitudes, as add_extent_to_districtrmap does for whole layers.
        row = session.execute(
            text(f"""
                SELECT ST_XMin(b), ST_YMin(b), ST_XMax(b), ST_YMax(b) FROM (
                    SELECT ST_Extent(ST_ShiftLongitude(ST_Transform(geometry, 4326))) AS b
                    FROM gerrydb.{layer} WHERE {EXTENT_FILTER_CONDITION_SQL}
                ) t
            """),
            params,
        ).first()
    extent = [float(v) for v in row] if row and row[0] is not None else None
    _county_extent_cache[key] = extent
    return extent


def infer_geo_unit_type(session: Session, layer_name: str) -> GeoUnitType:
    """Infer the geo unit type of a GerryDB layer by sampling one path value.

    Raises ValueError if the layer is empty or the path format is unrecognised.
    """
    safe = assert_safe_ident(layer_name)
    row = session.execute(
        text(f"SELECT path FROM gerrydb.{safe} LIMIT 1")
    ).one_or_none()
    if row is None:
        raise ValueError(f"Layer {layer_name!r} is empty or does not exist")
    path: str = row[0]
    for unit_type, predicate in GEOID_PREDICATES.items():
        if predicate(path):
            return unit_type
    raise ValueError(f"Unrecognised path format {path!r} in layer {layer_name!r}")


def get_gerrydb_numeric_cols(session: Session, gerrydb_table: str) -> list[str]:
    """Return validated numeric column names for a gerrydb table, excluding geometry columns."""
    rows = session.execute(
        text("""
            SELECT a.attname AS column_name
            FROM pg_attribute a
            JOIN pg_class t  ON a.attrelid = t.oid
            JOIN pg_namespace s ON t.relnamespace = s.oid
            WHERE a.attnum > 0
              AND NOT a.attisdropped
              AND t.relname = :mvname
              AND s.nspname = 'gerrydb'
              AND a.attname NOT IN ('geometry', 'geography', 'fid', 'path')
              AND pg_catalog.format_type(a.atttypid, a.atttypmod) IN (
                'double precision','integer','smallint','bigint',
                'decimal','numeric','real','smallserial','bigserial','serial'
              )
            ORDER BY a.attnum
        """),
        {"mvname": gerrydb_table},
    ).fetchall()
    return [assert_safe_ident(row.column_name) for row in rows]


def _quote_ident(name: str) -> str:
    """Quote a PostgreSQL identifier (double-quote and escape).

    This function carries a light SQL injection risk and should only be used
    with trusted input.

    Args:
        name (str): The name of the identifier to quote.

    Returns:
        str: The quoted identifier.
    """
    return '"' + name.replace('"', '""') + '"'


def create_districtr_map(
    session: Session,
    name: str,
    districtr_map_slug: str,
    parent_layer: str,
    child_layer: str | None = None,
    gerrydb_table_name: str | None = None,
    num_districts: int | None = None,
    tiles_s3_path: str | None = None,
    group_slug: str | None = None,
    map_type: str = "default",
    visibility: bool = True,
    statefps: list[str] | None = None,
    num_districts_modifiable: bool = True,
    comment_length_limit: int | None = None,
    comment_count_limit: int | None = None,
) -> str:
    """
    Create a new districtr map.

    Args:
        session: The database session.
        name: The name of the map.
        districtr_map_slug: The slug of the districtr map.
        parent_layer: The name of the parent layer.
        child_layer: The name of the child layer.
        gerrydb_table_name: The name of the gerrydb table.
        num_districts: The number of districts.
        tiles_s3_path: The S3 path to the tiles.
        group_slug: The slug of the map group.
        map_type: The type of map.
        visibility: The visibility of the map.
        statefps: The state FIPS codes associated with the map.
        num_districts_modifiable: If False, users cannot change the number of districts on the frontend.
        comment_length_limit: Max characters per comment (optional).
        comment_count_limit: Max comments per district (optional).

    Returns:
        The UUID of the inserted map.
    """
    map_uuid = str(uuid4())
    districtr_map = DistrictrMap(
        uuid=map_uuid,
        name=name,
        districtr_map_slug=districtr_map_slug,
        gerrydb_table_name=gerrydb_table_name,
        num_districts=num_districts,
        tiles_s3_path=tiles_s3_path,
        parent_layer=parent_layer,
        child_layer=child_layer,
        visible=visibility,
        map_type=map_type,
        num_districts_modifiable=num_districts_modifiable,
        statefps=statefps,
        comment_length_limit=comment_length_limit,
        comment_count_limit=comment_count_limit,
        parent_geo_unit_type=infer_geo_unit_type(session, parent_layer),
        child_geo_unit_type=infer_geo_unit_type(session, child_layer)
        if child_layer
        else None,
    )
    session.add(districtr_map)
    session.flush()

    if group_slug is not None:
        add_districtr_map_to_map_group(
            session=session,
            districtr_map_slug=districtr_map_slug,
            group_slug=group_slug,
        )

    return districtr_map.uuid


def update_districtrmap(
    session: Session,
    districtr_map_slug: str,
    **kwargs,
):
    """
    Update a districtr map.

    Args:
        session: The database session.
        districtr_map_slug: The name of the gerrydb table.
        **kwargs: The fields to update.

    Returns:
        The updated districtr map.
    """
    data = DistrictrMapUpdate(districtr_map_slug=districtr_map_slug, **kwargs)
    update_districtrmap = data.model_dump(
        exclude_unset=True, exclude={"districtr_map_slug"}, exclude_none=True
    )

    if not update_districtrmap.keys():
        raise KeyError("No fields to update")

    stmt = (
        update(DistrictrMap)
        .where(DistrictrMap.districtr_map_slug == data.districtr_map_slug)  # type: ignore
        .values(update_districtrmap)
        .returning(DistrictrMap)
    )
    (updated_districtrmap,) = session.execute(stmt).one()

    return updated_districtrmap


def build_shatterable_view(
    session: Session, parent_layer: str, child_layer: str, view_name: str
) -> list[str]:
    """Create `gerrydb.<view_name>` as the parent layer's rows UNION ALL the child's.

    The view carries every column of the two layers except geometry and
    `ogc_fid`; the layers must carry exactly the same set. The view is analyzed
    so the planner has statistics for it immediately. Returns the columns.
    """
    parent = assert_safe_ident(parent_layer)
    child = assert_safe_ident(child_layer)
    view = assert_safe_ident(view_name)

    def view_columns(table: str) -> list[str]:
        return list(
            session.execute(
                text(
                    """
                    SELECT column_name
                    FROM information_schema.columns
                    WHERE table_schema = :schema
                      AND table_name = :name
                      AND data_type != 'USER-DEFINED'
                      AND udt_name != 'geometry'
                      AND column_name != 'ogc_fid'
                    ORDER BY ordinal_position
                    """
                ),
                {"schema": GERRY_DB_SCHEMA, "name": table},
            ).scalars()
        )

    columns = view_columns(parent)
    child_columns = view_columns(child)
    missing = sorted(set(columns) - set(child_columns))
    if missing:
        raise ValueError(f"Child layer {child} lacks parent columns: {missing}")
    child_only = sorted(set(child_columns) - set(columns))
    if child_only:
        raise ValueError(f"Parent layer {parent} lacks child columns: {child_only}")

    column_sql = ", ".join(_quote_ident(c) for c in columns)
    session.execute(
        text(
            f"CREATE MATERIALIZED VIEW {GERRY_DB_SCHEMA}.{view} AS "
            f"SELECT {column_sql} FROM {GERRY_DB_SCHEMA}.{parent} "
            f"UNION ALL "
            f"SELECT {column_sql} FROM {GERRY_DB_SCHEMA}.{child}"
        )
    )
    session.execute(text(f"ANALYZE {GERRY_DB_SCHEMA}.{view}"))
    return columns


def create_shatterable_gerrydb_view(
    session: Session,
    parent_layer: str,
    child_layer: str,
    gerrydb_table_name: str,
) -> None:
    """Register `gerrydb_table_name` in `gerrydbtable` and build its shatterable view.

    The registration comes first, so a name that is already taken fails before
    any view is built.
    """
    session.execute(
        text(
            "INSERT INTO gerrydbtable (created_at, uuid, name) "
            "VALUES (now(), gen_random_uuid(), :name)"
        ),
        {"name": gerrydb_table_name},
    )
    build_shatterable_view(
        session,
        parent_layer=parent_layer,
        child_layer=child_layer,
        view_name=gerrydb_table_name,
    )


def add_extent_to_districtrmap(
    session: Session, districtr_map_uuid: str | UUID, bounds: list[float] | None = None
) -> None:
    """
    Add the extent to the districtr map.

    Args:
        session: The database session.
        districtr_map_uuid: The UUID of the districtr map.
        bounds: The bounds of the map.
    """
    logger.info(f"Adding extent for {districtr_map_uuid}...")

    if bounds:
        assert all(
            b is not None for b in bounds
        ), "If setting the extent manually, all values must be set."
        assert len(bounds) == 4, "The extent must have 4 values."
        assert all(isinstance(b, float) for b in bounds), "All values must be floats."
        x_min, y_min, x_max, y_max = bounds
        assert (
            x_max > x_min and y_max > y_min
        ), "The max values must be greater than the min values."
        stmt = text(
            "UPDATE districtrmap SET extent = ARRAY[:x_min, :y_min, :x_max, :y_max] WHERE uuid = :districtr_map_uuid RETURNING extent"
        ).bindparams(
            bindparam(key="districtr_map_uuid", type_=UUIDType),
            bindparam(key="x_min", type_=Float),
            bindparam(key="y_min", type_=Float),
            bindparam(key="x_max", type_=Float),
            bindparam(key="y_max", type_=Float),
        )
        (result,) = session.execute(
            stmt,
            {
                "districtr_map_uuid": districtr_map_uuid,
                "x_min": x_min,
                "y_min": y_min,
                "x_max": x_max,
                "y_max": y_max,
            },
        ).one()
        logger.info(
            f"Updated extent for districtr map {districtr_map_uuid} to {result}"
        )
        return

    _select_result = session.execute(
        statement=text(
            "SELECT uuid FROM districtrmap WHERE uuid = :districtr_map_uuid"
        ).bindparams(bindparam(key="districtr_map_uuid", type_=UUIDType)),
        params={"districtr_map_uuid": districtr_map_uuid},
    ).scalar_one_or_none()
    if _select_result is None:
        raise ValueError(
            f"Districtr map with UUID {districtr_map_uuid} does not exist."
        )
    stmt = text(
        f"""
        DO $$
        DECLARE
            rec RECORD;
            layer_extent GEOMETRY;
        BEGIN
            SELECT uuid, parent_layer
            FROM districtrmap
            WHERE uuid = '{districtr_map_uuid}'::UUID
            INTO rec;

            EXECUTE format('
                SELECT ST_Transform(
                    ST_SetSRID(
                        ST_Extent(
                            geometry
                        ),
                        (SELECT ST_SRID(geometry) FROM gerrydb.%I WHERE geometry IS NOT NULL LIMIT 1)
                    ),
                    4326
                )
                FROM gerrydb.%I',
                rec.parent_layer,
                rec.parent_layer
            ) INTO layer_extent;

            -- A >180-degree-wide bbox is impossible for a legitimate single-state
            -- layer. It means the geometry straddles the antimeridian (e.g.
            -- Alaska's Aleutian islands, recorded with longitudes on both the
            -- -179.x and +179.x side), and the naive ST_XMin/ST_XMax above
            -- produced a near-global span instead of the true, much narrower,
            -- extent. Recompute using ST_ShiftLongitude, which maps negative
            -- longitudes into the 0..360 range so the data becomes contiguous;
            -- the resulting bbox may have coordinates outside +/-180, which
            -- MapLibre's fitBounds handles correctly for antimeridian-crossing
            -- regions.
            IF (ST_XMax(layer_extent) - ST_XMin(layer_extent)) > 180 THEN
                EXECUTE format('
                    SELECT ST_Extent(
                        ST_ShiftLongitude(
                            ST_Transform(
                                ST_SetSRID(
                                    geometry,
                                    (SELECT ST_SRID(geometry) FROM gerrydb.%I WHERE geometry IS NOT NULL LIMIT 1)
                                ),
                                4326
                            )
                        )
                    )
                    FROM gerrydb.%I
                    WHERE geometry IS NOT NULL',
                    rec.parent_layer,
                    rec.parent_layer
                ) INTO layer_extent;
            END IF;

            UPDATE districtrmap
            SET extent = ARRAY[
                ST_XMin(layer_extent),
                ST_YMin(layer_extent),
                ST_XMax(layer_extent),
                ST_YMax(layer_extent)
            ]
            WHERE uuid = rec.uuid;

            EXCEPTION WHEN undefined_table THEN
                RAISE NOTICE 'Table % does not exist for layer %', rec.parent_layer, rec.name;
        END $$;
        """
    )
    session.execute(stmt)


def create_spatial_index(
    session: Session,
    table_name: str,
    schema: str = GERRY_DB_SCHEMA,
    geometry: str = "geometry",
    autocommit: bool = False,
):
    """
    Create a spatial index on the specified table.

    Args:
        session (Session): The database session.
        table_name (str): The name of the table to create the index on.
    """
    session.execute(
        text(f"CREATE INDEX ON {GERRY_DB_SCHEMA}.{table_name} USING GIST ({geometry})"),
    )
    if autocommit:
        session.commit()


def create_map_group(
    session: Session,
    group_name: str,
    slug: str,
    autocommit: bool = True,
):
    """
    Create a MapGroup which can organize multiple DistrictrMaps.

    Args:
        session (Session): The database session.
        group_name (str): The name of the group.
        slug (str): The slug for the group used in URLs and queries.
    """
    session.execute(
        text("INSERT INTO map_group (name, slug) VALUES (:group_name, :slug)"),
        {
            "group_name": group_name,
            "slug": slug,
        },
    )
    if autocommit:
        session.commit()


def add_districtr_map_to_map_group(
    session: Session, districtr_map_slug: str, group_slug: str, autocommit: bool = True
):
    districtr_map = session.exec(
        select(DistrictrMap).where(
            DistrictrMap.districtr_map_slug == districtr_map_slug  # pyright: ignore
        )
    ).one()
    existing_map_group = session.execute(
        text("""
        SELECT 1
        FROM districtrmaps_to_groups
        WHERE districtrmap_uuid = :uuid
        AND group_slug = :slug
    """),
        {
            "uuid": districtr_map.uuid,
            "slug": group_slug,
        },
    ).scalar_one_or_none()

    if existing_map_group:
        session.rollback()
        return

    group_stmt = text("""
        INSERT INTO districtrmaps_to_groups (group_slug, districtrmap_uuid)
        VALUES (:slug, :uuid)""")
    session.execute(
        group_stmt,
        {
            "uuid": districtr_map.uuid,
            "slug": group_slug,
        },
    )

    if autocommit:
        session.commit()


def _json_build_object_sql(pairs: list[str]) -> str:
    """Build a JSON-object SQL expression from "'key', value" pair strings.

    Postgres caps variadic functions at 100 arguments, so a single
    json_build_object() breaks past 50 columns. Chunk into ≤50 pairs and
    concatenate the jsonb pieces, casting back to json at the end.
    """
    chunks = [pairs[i : i + 50] for i in range(0, len(pairs), 50)]
    joined = " || ".join(f"jsonb_build_object({', '.join(c)})" for c in chunks)
    return f"({joined})::json"


# Wait budget matches the ALB idle timeout: past it the client is gone.
STATS_LOCK_POLL_SECONDS = 1.0
STATS_LOCK_WAIT_SECONDS = 120.0


def update_or_select_district_stats(
    session: Session,
    document_id: str,
    background_tasks: BackgroundTasks,
) -> list[DistrictUnionsResponse]:
    """Return up-to-date per-zone stats for a document.

    Per-zone caching: rows in document.district_unions are authoritative for
    zones still present in document.assignments. The PUT /api/assignments
    handler is responsible for dropping rows belonging to zones whose
    membership changed (and the unassigned row when anything changed), so any
    row that survives here is fresh.

    Cache miss path rebuilds only the missing zones (and the unassigned row),
    using `ST_UnaryUnion(ST_Collect(...))` for the per-zone union — faster
    than the `ST_Union(...)` aggregate for many small inputs — and emits
    geometry as native JSON (`ST_AsGeoJSON(...)::json`) so callers don't have
    to re-parse a stringified payload.
    """
    public_id = None  # names the plan in logs; the document UUID never goes in one
    try:
        # Identify the zones that need rebuilding by comparing current
        # assignments against whatever rows are already cached.
        current_zones_rows = session.execute(
            text(
                "SELECT DISTINCT zone FROM document.assignments "
                "WHERE document_id = :document_id AND zone IS NOT NULL"
            ).bindparams(bindparam(key="document_id", type_=UUIDType)),
            {"document_id": document_id},
        ).all()
        current_zones: set[int] = {int(r[0]) for r in current_zones_rows}

        cached_rows = (
            session.execute(
                text(
                    """
                SELECT
                    du.zone,
                    ST_AsGeoJSON(du.geometry)::json AS geometry,
                    du.demographic_data,
                    du.updated_at
                FROM document.district_unions du
                WHERE du.document_id = :document_id
                """
                ).bindparams(bindparam(key="document_id", type_=UUIDType)),
                {"document_id": document_id},
            )
            .mappings()
            .all()
        )

        cached_assigned = [r for r in cached_rows if r["zone"] is not None]
        cached_unassigned = next((r for r in cached_rows if r["zone"] is None), None)
        cached_zone_set = {int(r["zone"]) for r in cached_assigned}

        missing_zones = sorted(current_zones - cached_zone_set)
        # If the assignments shrank (a zone was emptied), the orphaned cache
        # row was already dropped by the assignments endpoint, so we don't
        # need to delete it here. The cache only ever drifts on the
        # "needs-rebuild" side.

        # Fast path: every current zone is cached and unassigned is present.
        if not missing_zones and cached_unassigned is not None:
            # Mark the plan as read, at most once a day, so the nightly
            # eviction (ADR 0069) keeps plans people still open. Touches
            # district_unions only: document.updated_at drives save-conflict
            # checks and must not move on a read.
            if min(r["updated_at"] for r in cached_rows) < datetime.now(
                timezone.utc
            ) - timedelta(days=1):
                # SKIP LOCKED: never wait on a concurrent eviction or touch.
                session.execute(
                    text(
                        "UPDATE document.district_unions SET updated_at = now() "
                        "WHERE id IN (SELECT id FROM document.district_unions "
                        "WHERE document_id = :document_id FOR UPDATE SKIP LOCKED)"
                    ).bindparams(bindparam(key="document_id", type_=UUIDType)),
                    {"document_id": document_id},
                )
                session.commit()
            return [DistrictUnionsResponse.model_validate(r) for r in cached_rows]

        # Need the gerrydb table + columns for any rebuild work.
        doc_row = session.exec(
            select(
                DistrictrMap.gerrydb_table_name.label("gerrydb_table_name"),
                DistrictrMap.parent_layer.label("parent_layer"),
                Document.public_id.label("public_id"),
                Document.extent_filter.label("extent_filter"),
            )
            .join(
                DistrictrMap,
                Document.districtr_map_slug == DistrictrMap.districtr_map_slug,
            )
            .where(Document.document_id == document_id)
        ).one()
        public_id = doc_row.public_id
        gerrydb_table = doc_row.gerrydb_table_name
        parent_layer = doc_row.parent_layer

        demographic_json = None
        demo_cols: list[str] = []
        if gerrydb_table:
            demo_cols = get_gerrydb_numeric_cols(session, gerrydb_table)
            if demo_cols:
                json_pairs = [f"'{col}', SUM(demo.{col})" for col in demo_cols]
                demographic_json = _json_build_object_sql(json_pairs)

        # One rebuild per document; losers poll rather than block, since a
        # blocked waiter holds a pooled connection and trips the 15s
        # lock_timeout (core/db.py). Once locked, re-check the cache — the
        # winner may have warmed it.
        if missing_zones and doc_row.public_id is not None:
            deadline = monotonic() + STATS_LOCK_WAIT_SECONDS
            while not session.execute(
                text("SELECT pg_try_advisory_xact_lock(:key)"),
                {"key": doc_row.public_id},
            ).scalar_one():
                # Free the connection while sleeping (no caller has pending writes).
                session.rollback()
                sleep(STATS_LOCK_POLL_SECONDS)
                if monotonic() >= deadline:
                    raise HTTPException(
                        status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                        detail="District stats are still being computed; retry shortly",
                    )
            post_lock_rows = (
                session.execute(
                    text(
                        "SELECT du.zone, ST_AsGeoJSON(du.geometry)::json AS geometry, "
                        "du.demographic_data, du.updated_at "
                        "FROM document.district_unions du "
                        "WHERE du.document_id = :document_id"
                    ).bindparams(bindparam(key="document_id", type_=UUIDType)),
                    {"document_id": document_id},
                )
                .mappings()
                .all()
            )
            cached_assigned = [r for r in post_lock_rows if r["zone"] is not None]
            cached_unassigned = next(
                (r for r in post_lock_rows if r["zone"] is None), None
            )
            cached_zone_set = {int(r["zone"]) for r in cached_assigned}
            missing_zones = sorted(current_zones - cached_zone_set)
            if not missing_zones and cached_unassigned is not None:
                return [
                    DistrictUnionsResponse.model_validate(r) for r in post_lock_rows
                ]
            cached_rows = post_lock_rows

        # Rebuild missing zones. document_id is interpolated directly because
        # SQLAlchemy doesn't bind values for SELECT targets in INSERT/SELECT;
        # it's a UUID from our own DB, not user input.
        rebuilt_rows: list[dict] = []
        if missing_zones:
            doc_id_sql = f"'{document_id}'::UUID"
            demo_select = (
                f"{demographic_json} AS demographic_data"
                if (gerrydb_table and demographic_json)
                else "NULL AS demographic_data"
            )
            demo_join = (
                f"INNER JOIN gerrydb.{gerrydb_table} demo ON demo.path = geos.geo_id"
                if (gerrydb_table and demographic_json)
                else ""
            )
            insert_sql = f"""
                INSERT INTO document.district_unions
                    (document_id, zone, geometry, demographic_data, created_at, updated_at)
                WITH geos AS (
                    SELECT * FROM get_zone_assignments_geo(:document_id)
                    WHERE zone IS NOT NULL AND zone::INTEGER = ANY(:missing_zones)
                )
                SELECT
                    {doc_id_sql} AS document_id,
                    zone::INTEGER AS zone,
                    ST_Multi(
                        ST_Transform(
                            ST_UnaryUnion(ST_Collect(geos.geometry)),
                            4326
                        )
                    ) AS geometry,
                    {demo_select},
                    NOW(),
                    NOW()
                FROM geos
                {demo_join}
                GROUP BY zone
                ON CONFLICT DO NOTHING
                RETURNING
                    zone,
                    ST_AsGeoJSON(geometry)::json AS geometry,
                    demographic_data,
                    updated_at
            """
            # ST_CoverageUnion is faster (linear) but requires valid coverage
            # topology (no overlaps, shared edges identical). Fall back to
            # ST_UnaryUnion if it errors (topology violation or old PostGIS).
            coverage_sql = insert_sql.replace(
                "ST_UnaryUnion(ST_Collect(geos.geometry))",
                "ST_CoverageUnion(ST_Collect(geos.geometry))",
            )
            sp = session.begin_nested()
            try:
                result = session.execute(
                    text(coverage_sql),
                    {"document_id": document_id, "missing_zones": list(missing_zones)},
                )
                rebuilt_rows = list(result.mappings().all())
                sp.commit()
            except Exception:
                sp.rollback()
                logger.info(
                    "ST_CoverageUnion failed for plan %s zones %s; "
                    "falling back to ST_UnaryUnion",
                    public_id,
                    list(missing_zones),
                )
                result = session.execute(
                    text(insert_sql),
                    {"document_id": document_id, "missing_zones": list(missing_zones)},
                )
                rebuilt_rows = list(result.mappings().all())
            # Zones that lost the race (DO NOTHING) won't appear in RETURNING —
            # re-select them from the now-populated cache.
            if len(rebuilt_rows) < len(missing_zones):
                inserted_zones = {r["zone"] for r in rebuilt_rows}
                conflicted = [z for z in missing_zones if z not in inserted_zones]
                fill = (
                    session.execute(
                        text(
                            "SELECT zone, ST_AsGeoJSON(geometry)::json AS geometry, "
                            "demographic_data, updated_at "
                            "FROM document.district_unions "
                            "WHERE document_id = :document_id AND zone = ANY(:zones)"
                        ).bindparams(bindparam(key="document_id", type_=UUIDType)),
                        {"document_id": document_id, "zones": conflicted},
                    )
                    .mappings()
                    .all()
                )
                rebuilt_rows.extend(fill)

        assigned_rows: list[dict] = list(cached_assigned) + rebuilt_rows
        returned_rows: list[DistrictUnionsResponse] = [
            DistrictUnionsResponse.model_validate(r) for r in assigned_rows
        ]

        # Recompute the unassigned row if any zone was rebuilt or if it was
        # missing entirely. The unassigned demographics depend on the sum
        # across all assigned zones, so it must be regenerated alongside any
        # zone-level change.
        needs_unassigned = (
            cached_unassigned is None and parent_layer and demographic_json
        ) or (rebuilt_rows and parent_layer and demographic_json)

        if needs_unassigned and parent_layer and demographic_json:
            session.execute(
                text(
                    "DELETE FROM document.district_unions "
                    "WHERE document_id = :document_id AND zone IS NULL"
                ).bindparams(bindparam(key="document_id", type_=UUIDType)),
                {"document_id": document_id},
            )

            safe_parent_layer = assert_safe_ident(parent_layer)
            # demo_cols already validated by get_gerrydb_numeric_cols
            total_json_pairs = [f"'{col}', SUM({col})" for col in demo_cols]
            total_json = _json_build_object_sql(total_json_pairs)
            total_sql = (
                f"SELECT {total_json} AS demographic_data "
                f"FROM gerrydb.{safe_parent_layer}"
            )
            total_params: dict = {}
            if doc_row.extent_filter:
                # The "total universe" is only the plan's counties.
                total_sql += f" WHERE {EXTENT_FILTER_CONDITION_SQL}"
                total_params["extent_ids"] = doc_row.extent_filter["ids"]
            total_result = (
                session.execute(text(total_sql), total_params).mappings().first()
            )

            if total_result and total_result["demographic_data"]:
                total_demo = total_result["demographic_data"]

                assigned_sum: dict = {}
                for r in returned_rows:
                    if r.demographic_data:
                        for col, val in r.demographic_data.items():
                            assigned_sum[col] = assigned_sum.get(col, 0) + val

                # Clamp at 0: for shatterable maps the parent-layer SUM can
                # double-count vs. child-level assignments, otherwise we'd
                # surface a negative "unassigned" bucket.
                # SUM over zero rows is NULL (e.g. an extent_filter id with no units).
                unassigned_demo: dict = {
                    col: max(0, (val or 0) - assigned_sum.get(col, 0))
                    for col, val in total_demo.items()
                }

                unassigned_insert = text("""
                    INSERT INTO document.district_unions
                        (document_id, zone, geometry, demographic_data, created_at, updated_at)
                    VALUES (:document_id, NULL, NULL, :demographic_data, NOW(), NOW())
                    ON CONFLICT DO NOTHING
                    RETURNING
                        zone,
                        ST_AsGeoJSON(geometry)::json AS geometry,
                        demographic_data,
                        updated_at
                """)
                unassigned_row = (
                    session.execute(
                        unassigned_insert,
                        {
                            "document_id": document_id,
                            "demographic_data": json_mod.dumps(unassigned_demo),
                        },
                    )
                    .mappings()
                    .first()
                )
                if not unassigned_row:
                    # Lost the race — re-fetch from the winner's insert.
                    unassigned_row = (
                        session.execute(
                            text(
                                "SELECT zone, ST_AsGeoJSON(geometry)::json AS geometry, "
                                "demographic_data, updated_at "
                                "FROM document.district_unions "
                                "WHERE document_id = :document_id AND zone IS NULL"
                            ).bindparams(bindparam(key="document_id", type_=UUIDType)),
                            {"document_id": document_id},
                        )
                        .mappings()
                        .first()
                    )
                if unassigned_row:
                    returned_rows.append(
                        DistrictUnionsResponse.model_validate(unassigned_row)
                    )
        elif cached_unassigned is not None:
            returned_rows.append(
                DistrictUnionsResponse.model_validate(cached_unassigned)
            )

        session.commit()

        s3 = settings.get_s3_client()
        if returned_rows and s3 and rebuilt_rows:
            # Thumbnail regen only matters when geometry actually changed.
            background_tasks.add_task(
                generate_thumbnail,
                document_id=document_id,
                out_directory=THUMBNAIL_BUCKET,
            )

        return returned_rows

    except Exception as e:
        # Type only: SQLAlchemy messages carry the bound document UUID.
        logger.error(
            "Failed to update district unions for plan %s: %s",
            public_id,
            type(e).__name__,
        )
        raise


def district_stats_to_feature_collection(
    rows: list[DistrictUnionsResponse],
) -> dict:
    """Wrap per-zone district stats as a GeoJSON FeatureCollection.

    The unassigned row (zone=None, geometry=None) becomes a Feature with a
    null geometry — GeoJSON allows this — so consumers can iterate features
    uniformly and still see the totals bucket.
    """
    features = []
    for r in rows:
        features.append(
            {
                "type": "Feature",
                "geometry": r.geometry,
                "properties": {
                    "zone": r.zone,
                    "demographic_data": r.demographic_data,
                    "updated_at": r.updated_at.isoformat(),
                },
            }
        )
    return {"type": "FeatureCollection", "features": features}


def _stats_object_key(public_id: int | str) -> str:
    folder = s3_environment_folder(settings.ENVIRONMENT)
    return f"plans/display/{folder}/{public_id}.geojson"


def publish_district_stats_to_s3(
    document_id: str,
    public_id: int | str,
) -> bool:
    """Rebuild stats + upload to S3 + stamp stats_published_at. Returns
    whether it published (False: no S3, plan gone, or already fresh).

    Runs as a request background task (/stats, submissions) and from the
    nightly refresh (app/stats_refresh.py). Owns its own session because
    background tasks must not share the request-scoped session (closed at
    teardown — would leak the checkout).
    """
    s3 = settings.get_s3_client()
    bucket = settings.AWS_S3_BUCKET
    if s3 is None or bucket is None:
        return False

    with Session(engine) as owned_session:
        # Read freshness snapshot before any work. In test environments the
        # calling request's transaction can be rolled back before this task
        # runs, leaving the document invisible — exit quietly in that case.
        doc_snap = owned_session.execute(
            text(
                "SELECT assignments_updated_at, stats_published_at "
                "FROM document.document WHERE document_id = :document_id"
            ).bindparams(bindparam(key="document_id", type_=UUIDType)),
            {"document_id": document_id},
        ).first()
        if not doc_snap:
            return False
        # Thundering-herd guard — skip if another task already published
        # a fresh object for this document.
        if (
            doc_snap.stats_published_at is not None
            and doc_snap.assignments_updated_at is not None
            and doc_snap.stats_published_at >= doc_snap.assignments_updated_at
        ):
            return False
        # Snapshot the assignments timestamp before rebuilding so the stamp
        # reflects what we built from, not when we finished. If a save commits
        # mid-publish its newer assignments_updated_at will still exceed our
        # stats_published_at, keeping cdn_fresh False.
        snap_ts = doc_snap.assignments_updated_at

        rows = update_or_select_district_stats(
            owned_session, document_id, BackgroundTasks()
        )
        # Check again after the rebuild, which may have waited on the
        # per-plan lock behind another publish of this plan (viewers who
        # arrive together each queue one). If that one has stamped this
        # snapshot by now, skip the duplicate thumbnail and upload.
        published_at = owned_session.execute(
            text(
                "SELECT stats_published_at FROM document.document "
                "WHERE document_id = :document_id"
            ).bindparams(bindparam(key="document_id", type_=UUIDType)),
            {"document_id": document_id},
        ).scalar_one_or_none()
        if published_at is not None and published_at >= snap_ts:
            return False
        # Call thumbnail directly — passing BackgroundTasks() would swallow the enqueue.
        if any(r.zone is not None and r.geometry is not None for r in rows):
            generate_thumbnail(document_id=document_id, out_directory=THUMBNAIL_BUCKET)

        body = json_mod.dumps(
            district_stats_to_feature_collection(rows),
            separators=(",", ":"),
        ).encode("utf-8")
        gzipped = gzip.compress(body)

        s3.put_object(
            Bucket=bucket,
            Key=_stats_object_key(public_id),
            Body=gzipped,
            ContentType="application/geo+json",
            ContentEncoding="gzip",
            CacheControl="public, max-age=60, must-revalidate",
        )

        # Stamp with the pre-rebuild snapshot, not NOW().
        owned_session.execute(
            text(
                "UPDATE document.document SET stats_published_at = :ts "
                "WHERE document_id = :document_id"
            ).bindparams(bindparam(key="document_id", type_=UUIDType)),
            {"document_id": document_id, "ts": snap_ts},
        )
        owned_session.commit()
        return True


def stats_cdn_url(public_id: int | str, cache_buster: str | None = None) -> str | None:
    cdn = settings.cnd_url
    if not cdn:
        return None
    url = f"{cdn.rstrip('/')}/{_stats_object_key(public_id)}"
    if cache_buster:
        url = f"{url}?v={cache_buster}"
    return url
