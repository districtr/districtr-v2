import click
import logging
import re
import uuid
import json
import boto3
import botocore.exceptions

from app.core.db import engine
from app.core.config import settings
from sqlalchemy import text, update, select
from sqlmodel import col
from app.utils import (
    create_districtr_map as _create_districtr_map,
    create_map_group as _create_map_group,
    create_shatterable_gerrydb_view as _create_shatterable_gerrydb_view,
    add_extent_to_districtrmap as _add_extent_to_districtrmap,
    add_districtr_map_to_map_group as _add_districtr_map_to_map_group,
    update_districtrmap as _update_districtrmap,
    create_spatial_index as _create_spatial_index,
)
from app.core.io import get_local_or_s3_path
from app.geoid_prefixes.main import (
    MissingStateLayerError,
    set_extent_geoid_prefixes as _set_extent_geoid_prefixes,
    set_new_map_extent_geoid_prefixes as _set_new_map_extent_geoid_prefixes,
)
from app.stats_refresh import refresh_stale_plans
from app.evaluation.graph_loader import S3_GRAPH_PREFIX
from app.constants import GERRY_DB_SCHEMA
from functools import wraps
from contextlib import contextmanager
from sqlmodel import Session
from typing import Callable, TypeVar, Any, Literal
from management.load_data import (
    load_sample_data,
    Config,
    import_gerrydb_view as _import_gerrydb_view,
)
from management.gerrydb_columns import (
    add_gerrydb_columns as _add_gerrydb_columns,
    invalidate_document_caches as _invalidate_document_caches,
    rebuild_shatterable_view as _rebuild_shatterable_view,
)
from os import environ
from app.models import DistrictrMap, Overlay
from datetime import datetime, timezone
from stress_test.config import settings as stress_settings
from stress_test.seed import (
    NAME_PREFIX as STRESS_TEST_NAME_PREFIX,
    delete_documents as _delete_stress_documents,
    find_stress_documents as _find_stress_documents,
    manifest_document_ids as _manifest_document_ids,
    seed_documents as _seed_stress_documents,
)


logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO)

GPKG_DATA_DIR = environ.get("GPKG_DATA_DIR", settings.VOLUME_PATH)

T = TypeVar("T")


@contextmanager
def session_scope():
    """Provide a transactional scope around a series of operations."""
    session = Session(engine)
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def with_session(f: Callable[..., T]) -> Callable[..., T]:
    """
    Decorator that handles database session creation and cleanup.
    Compatible with Click commands.
    """

    @wraps(f)
    def decorator(*args: Any, **kwargs: Any) -> T:
        with session_scope() as session:
            kwargs["session"] = session
            return f(*args, **kwargs)

    return decorator


@click.group()
def cli():
    pass


@cli.command("import-gerrydb-view")
@click.option("--layer", "-n", help="layer of the view", required=True)
@click.option("--gpkg", "-g", help="Path or URL to GeoPackage file", required=True)
@click.option("--rm", "-r", help="Delete file after loading to postgres", is_flag=True)
@with_session
def import_gerrydb_view(session: Session, layer: str, gpkg: str, rm: bool):
    _import_gerrydb_view(
        session=session,
        layer=layer,
        gpkg=gpkg,
        rm=rm,
    )


@cli.command("create-districtr-map")
@click.option("--name", help="Name of the districtr map", required=True)
@click.option("--parent-layer-name", help="Parent gerrydb layer name", required=True)
@click.option("--districtr-map-slug", help="Slug of the districtr map", required=True)
@click.option("--child-layer-name", help="Child gerrydb layer name", required=False)
@click.option("--group-slug", help="Map group slug", type=str, required=False)
@click.option("--map-type", help="Map UI type", type=str, required=False)
@click.option("--gerrydb-table-name", help="Name of the GerryDB table", required=True)
@click.option("--num-districts", help="Number of districts", required=False)
@click.option(
    "--num-districts-modifiable/--no-num-districts-modifiable",
    "num_districts_modifiable",
    default=True,
    help="Whether users can change the number of districts on the frontend (default: True)",
)
@click.option("--tiles-s3-path", help="S3 path to the tileset", required=False)
@click.option(
    "--no-extent", help="Do not calculate extent", is_flag=True, default=False
)
@click.option(
    "--bounds",
    "-b",
    help="Bounds of the extent as `--bounds x_min y_min x_max y_max`",
    required=False,
    type=float,
    default=None,
    nargs=4,
)
@click.option(
    "--statefps",
    help="State FIPS codes (can be specified multiple times)",
    required=False,
    type=str,
    multiple=True,
)
@click.option(
    "--comment-length-limit",
    help="Maximum length of a comment in characters",
    required=False,
    type=int,
    default=None,
)
@click.option(
    "--comment-count-limit",
    help="Maximum number of comments per district",
    required=False,
    type=int,
    default=None,
)
@with_session
def create_districtr_map(
    session: Session,
    name: str,
    parent_layer_name: str,
    districtr_map_slug: str,
    child_layer_name: str | None,
    gerrydb_table_name: str,
    num_districts: int | None,
    num_districts_modifiable: bool,
    tiles_s3_path: str | None,
    no_extent: bool = False,
    bounds: list[float] | None = None,
    group_slug: str = "states",
    map_type: str = "default",
    statefps: tuple[str, ...] = (),
    comment_length_limit: int | None = None,
    comment_count_limit: int | None = None,
):
    logger.info("Creating districtr map...")
    statefps_list = list(statefps) if statefps else None
    districtr_map_uuid = _create_districtr_map(
        session=session,
        name=name,
        parent_layer=parent_layer_name,
        child_layer=child_layer_name,
        districtr_map_slug=districtr_map_slug,
        group_slug=group_slug,
        map_type=map_type,
        gerrydb_table_name=gerrydb_table_name,
        num_districts=num_districts,
        num_districts_modifiable=num_districts_modifiable,
        tiles_s3_path=tiles_s3_path,
        statefps=statefps_list,
        comment_length_limit=comment_length_limit,
        comment_count_limit=comment_count_limit,
    )

    if not no_extent:
        logger.info(
            f"Calculating extent... bounds received: {bounds}. If none will use parent layer extent."
        )
        _add_extent_to_districtrmap(
            session=session, districtr_map_uuid=districtr_map_uuid, bounds=bounds
        )

    _set_new_map_extent_geoid_prefixes(
        session=session, districtr_map_uuid=districtr_map_uuid
    )

    logger.info(f"Districtr map created successfully {districtr_map_uuid}")


@cli.command("update-districtr-map")
@click.option(
    "--gerrydb-table-name",
    "-n",
    help="Name of the GerryDB table",
    type=str,
    required=True,
)
@click.option("--name", help="Name of the districtr map", type=str, required=False)
@click.option(
    "--parent-layer-name", help="Parent gerrydb layer name", type=str, required=False
)
@click.option(
    "--child-layer-name", help="Child gerrydb layer name", type=str, required=False
)
@click.option("--num-districts", help="Number of districts", type=str, required=False)
@click.option(
    "--num-districts-modifiable/--no-num-districts-modifiable",
    "num_districts_modifiable",
    default=None,
    help="Whether users can change the number of districts on the frontend",
)
@click.option(
    "--tiles-s3-path", help="S3 path to the tileset", type=str, required=False
)
@click.option("--visibility", "-v", help="Visibility", type=bool, required=False)
@click.option("--map-type", help="Map UI type", type=str, required=False)
@click.option(
    "--bounds",
    "-b",
    help="Bounds of the extent as `--bounds x_min y_min x_max y_max`",
    required=False,
    type=float,
    default=None,
    nargs=4,
)
@click.option("--comment", "-c", help="Comment", type=str, required=False)
@click.option(
    "--districtr-map-slug",
    "-s",
    help="Slug of the districtr map to update",
    type=str,
    required=True,
)
@click.option(
    "--data-source-name",
    help="Data source name",
    type=str,
    required=False,
)
@click.option(
    "--parent-geo-unit-type",
    "-pgeo",
    help="Parent geo unit type for display only.",
    type=str,
    required=False,
)
@click.option(
    "--child-geo-unit-type",
    "-cgeo",
    help="Child geo unit type for display only.",
    type=str,
    required=False,
)
@with_session
def update_districtr_map(
    session: Session,
    districtr_map_slug: str,
    gerrydb_table_name: str | None,
    name: str | None,
    parent_layer_name: str | None,
    child_layer_name: str | None,
    num_districts: int | None,
    num_districts_modifiable: bool | None,
    tiles_s3_path: str | None,
    visibility: bool = False,
    bounds: list[float] | None = None,
    map_type: str | None = None,
    comment: str | None = None,
    parent_geo_unit_type: str | None = None,
    child_geo_unit_type: str | None = None,
    data_source_name: str | None = None,
):
    logger.info("Updating districtr map...")

    _bounds = None
    if bounds and len(bounds) == 4:
        _bounds = bounds

    # map_type is omitted rather than passed as None: DistrictrMapUpdate.map_type
    # is non-optional (default "default"), unlike every other field here, so an
    # explicit None fails pydantic validation instead of falling back to unset.
    update_kwargs: dict[str, Any] = dict(
        session=session,
        districtr_map_slug=districtr_map_slug,
        gerrydb_table_name=gerrydb_table_name,
        name=name,
        parent_layer=parent_layer_name,
        child_layer=child_layer_name,
        num_districts=num_districts,
        num_districts_modifiable=num_districts_modifiable,
        tiles_s3_path=tiles_s3_path,
        visible=visibility,
        comment=comment,
        parent_geo_unit_type=parent_geo_unit_type,
        child_geo_unit_type=child_geo_unit_type,
        data_source_name=data_source_name,
        bounds=_bounds,
    )
    if map_type is not None:
        update_kwargs["map_type"] = map_type

    result = _update_districtrmap(**update_kwargs)
    logger.info(f"Districtr map updated successfully {result}")


@cli.command("create-shatterable-districtr-view")
@click.option("--parent-layer-name", help="Parent gerrydb layer name", required=True)
@click.option("--child-layer-name", help="Child gerrydb layer name", required=False)
@click.option("--gerrydb-table-name", help="Name of the GerryDB table", required=False)
@with_session
def create_shatterable_gerrydb_view(
    session: Session,
    parent_layer_name: str,
    child_layer_name: str,
    gerrydb_table_name: str,
):
    logger.info("Creating materialized shatterable gerrydb view...")
    inserted_uuid = _create_shatterable_gerrydb_view(
        session=session,
        parent_layer=parent_layer_name,
        child_layer=child_layer_name,
        gerrydb_table_name=gerrydb_table_name,
    )
    logger.info(
        f"Materialized shatterable gerrydb view created successfully {inserted_uuid}"
    )


@cli.command("add-gerrydb-columns")
@click.option(
    "--gpkg",
    "-g",
    help="Path or s3:// URI to the GeoPackage; its file name is the table to extend",
    required=True,
)
@click.option(
    "--columns",
    "-c",
    help="Comma-separated columns to fill; each must be missing or all NULL",
    required=True,
)
@with_session
def add_gerrydb_columns(session: Session, gpkg: str, columns: str):
    """Add GeoPackage columns to an onboarded GerryDB table, joined on path.

    Run rebuild-shatterable-view on every view built on the table, then
    invalidate-document-caches on the view and its tables: maps that read the
    table directly see the new columns at once.
    """
    result = _add_gerrydb_columns(
        session=session,
        gpkg=gpkg,
        columns=[c.strip() for c in columns.split(",") if c.strip()],
    )
    click.echo(f"Table: {GERRY_DB_SCHEMA}.{result.table}")
    click.echo(f"Filled columns: {', '.join(result.filled)}")
    click.echo(f"Newly added: {', '.join(result.added) or '(none)'}")
    click.echo(f"Rows updated: {result.rows_updated}")


@cli.command("rebuild-shatterable-view")
@click.option(
    "--gerrydb-table-name",
    "-n",
    help="Name of the shatterable materialized view",
    required=True,
)
@with_session
def rebuild_shatterable_view(session: Session, gerrydb_table_name: str):
    """Recreate a shatterable view so it carries its layers' current columns.

    The new view is built under a temporary name and swapped in within one
    transaction; readers keep the old view until commit.
    """
    result = _rebuild_shatterable_view(
        session=session, gerrydb_table_name=gerrydb_table_name
    )
    click.echo(
        f"Rebuilt {GERRY_DB_SCHEMA}.{gerrydb_table_name} from "
        f"{result.parent_layer} + {result.child_layer}"
    )
    click.echo(f"Columns ({len(result.columns)}): {', '.join(result.columns)}")


@cli.command("invalidate-document-caches")
@click.option(
    "--gerrydb-table-name",
    "-n",
    "gerrydb_table_names",
    multiple=True,
    help="GerryDB table or shatterable view whose documents to invalidate; "
    "repeat for each table and view whose columns changed",
    required=True,
)
@click.option(
    "--dry-run",
    is_flag=True,
    default=False,
    help="Print the counts and change nothing",
)
@with_session
def invalidate_document_caches(
    session: Session, gerrydb_table_names: tuple[str, ...], dry_run: bool
):
    """Drop cached stats and evaluations of documents on GerryDB tables or views.

    Affected documents recompute district stats and evaluation metrics on their
    next read. After adding columns, name the shatterable view and both of its
    tables, so maps that read a table directly are included.
    """
    counts = _invalidate_document_caches(
        session=session,
        gerrydb_table_names=list(gerrydb_table_names),
        dry_run=dry_run,
    )
    verb = "Would affect" if dry_run else "Affected"
    for name, c in counts.items():
        click.echo(f"{verb}, for maps on {name}:")
        click.echo(f"  documents: {c.documents}")
        click.echo(f"  document.district_unions rows: {c.district_unions}")
        click.echo(f"  document.evaluation rows: {c.evaluations}")
        click.echo(f"  stats_published_at cleared: {c.stats_published}")


@cli.command("add-extent-to-districtr-map")
@click.option("--districtr-map-slug", "-d", help="Districtr map slug", required=True)
@click.option(
    "--bounds",
    "-b",
    help="Bounds of the extent as `--bounds x_min y_min x_max y_max`",
    required=False,
    type=float,
    default=None,
    nargs=4,
)
@with_session
def add_extent_to_districtr_map(
    session: Session, districtr_map_slug: str, bounds: list[float] | None = None
):
    logger.info(f"User provided bounds: {bounds}")

    stmt = text(
        "SELECT uuid FROM districtrmap WHERE districtr_map_slug = :districtr_map_slug"
    )
    (districtr_map_uuid,) = session.execute(
        stmt, params={"districtr_map_slug": districtr_map_slug}
    ).one()
    logger.info(f"Found districtmap uuid: {districtr_map_uuid}")

    _add_extent_to_districtrmap(
        session=session, districtr_map_uuid=districtr_map_uuid, bounds=bounds
    )
    logger.info("Updated extent successfully.")


@cli.command("set-extent-geoid-prefixes")
@click.option("--districtr-map-slug", "-d", help="Districtr map slug", required=False)
@click.option(
    "--all", "all_maps", is_flag=True, default=False, help="Every districtr map"
)
@click.option(
    "--dry-run",
    is_flag=True,
    default=False,
    help="Print the lists and change nothing",
)
@with_session
def set_extent_geoid_prefixes(
    session: Session, districtr_map_slug: str | None, all_maps: bool, dry_run: bool
):
    """Compute and store the census block-ID prefix list of districtr maps.

    The list holds at most 16 prefixes; every census block of the map starts
    with one of them. Prints each map's slug, entries and multiple: the state
    blocks the list matches divided by the map's own blocks (1.00 = exact).
    Maps on one block layer share one computation. A map with no census block
    layer gets NULL.
    """
    if (districtr_map_slug is not None) == all_maps:
        raise click.UsageError("Give either --districtr-map-slug or --all")
    stmt = select(DistrictrMap).order_by(DistrictrMap.districtr_map_slug)
    if districtr_map_slug is not None:
        stmt = stmt.where(DistrictrMap.districtr_map_slug == districtr_map_slug)
    districtr_maps = session.execute(stmt).scalars().all()
    if not districtr_maps:
        raise click.ClickException(f"No districtr map with slug {districtr_map_slug}")

    try:
        results = _set_extent_geoid_prefixes(session, districtr_maps, dry_run=dry_run)
    except MissingStateLayerError as error:
        raise click.ClickException(str(error)) from error

    for result in results:
        if result.cover is None:
            click.echo(f"{result.districtr_map_slug}: no census block layer, NULL")
            continue
        entries = len(result.cover.prefixes)
        click.echo(
            f"{result.districtr_map_slug}: {entries} "
            f"{'entry' if entries == 1 else 'entries'}, "
            f"multiple {result.cover.multiple:.2f} ({result.block_layer}): "
            + " ".join(result.cover.prefixes)
        )
    if dry_run:
        click.echo("Dry run: nothing written.")


@cli.command("batch-create-districtr-maps")
@click.option("--config-file", "-c", help="Path to config file", required=True)
@click.option(
    "--data-dir",
    "-d",
    help="Path to data directory where the geopackages are located or will be downloaded to",
    default=GPKG_DATA_DIR,
)
@click.option(
    "--skip-gerrydb-loads",
    is_flag=True,
    help="Skip loading data into GerryDB",
)
@click.option(
    "--hidden",
    is_flag=True,
    help="Create every map with visible=false, overriding the config; "
    "a later UPDATE flips visibility to launch",
)
def batch_create_districtr_maps(
    config_file: str, data_dir: str, skip_gerrydb_loads: bool, hidden: bool
):
    logger.info(f"Loading data from {config_file}")

    config_path = get_local_or_s3_path(file_path=config_file)
    config = Config.from_file(file_path=config_path)

    logger.info("Loading sample data...")
    load_sample_data(
        config=config,
        data_dir=data_dir,
        skip_gerrydb_loads=skip_gerrydb_loads,
        visibility_override=False if hidden else None,
    )

    logger.info("Successfully loaded new data")


@cli.command("create-spatial-index")
@click.option("--table-name", "-t", help="Table name", required=True, multiple=True)
@click.option(
    "--schema", "-s", help="Schema name", required=False, default=GERRY_DB_SCHEMA
)
@click.option(
    "--geometry-column",
    "-g",
    help="Geometry column name",
    required=False,
    default="geometry",
)
@with_session
def create_spatial_index(
    session: Session, table_name: list[str], schema: str, geometry_column: str
):
    for table in table_name:
        _create_spatial_index(
            session=session,
            table_name=table,
            schema=schema,
            geometry=geometry_column,
            autocommit=True,
        )
        logger.info(f"Created spatial index successfully for table {table}.")


@cli.command("create-group")
@click.option("--name", "-n", help="Group name", required=True)
@click.option("--map-group-slug", "-s", help="Group slug", required=False)
@with_session
def create_map_group(session: Session, name: str, map_group_slug: str | None):
    # generate slug as lowercase a-z, no spaces
    if map_group_slug is None:
        map_group_slug = "".join(re.findall(r"[a-z]", name.lower()))

    _create_map_group(
        session=session,
        group_name=name,
        slug=map_group_slug,
        autocommit=True,
    )
    logger.info(f"Created map group named {name} and slug `{map_group_slug}`.")


@cli.command("add-districtr-map-to-map-group")
@click.option("--districtr-map-slug", "-d", help="DistrictrMap slug", required=True)
@click.option("--map-group-slug", "-s", help="Group slug", required=True)
@with_session
def add_districtr_map_to_map_group(
    session: Session, districtr_map_slug: str, map_group_slug: str
):
    _add_districtr_map_to_map_group(
        session=session,
        districtr_map_slug=districtr_map_slug,
        group_slug=map_group_slug,
        autocommit=True,
    )
    logger.info(f"Added {districtr_map_slug} to `{map_group_slug}`.")


@cli.command("create-overlay")
@click.option("--name", "-n", help="Overlay name", required=True)
@click.option("--description", "-d", help="Overlay description", required=False)
@click.option(
    "--data-type",
    "-dt",
    type=click.Choice(["geojson", "pmtiles"]),
    help="Data type (geojson or pmtiles)",
    required=True,
)
@click.option(
    "--layer-type",
    "-lt",
    type=click.Choice(["fill", "line", "text"]),
    help="Layer type (fill, line, or text)",
    required=True,
)
@click.option("--source", "-s", help="Source URL or S3 path", required=False)
@click.option(
    "--source-layer", "-sl", help="Source layer name for pmtiles", required=False
)
@click.option(
    "--custom-style", "-cs", help="Custom style as JSON string", required=False
)
@click.option(
    "--id-property",
    "-ip",
    help="Property name to use for text labels (for text layer type)",
    required=False,
)
@click.option(
    "--districtr-map-slugs",
    "-m",
    help="DistrictrMap slug(s) to add the overlay to (can be specified multiple times)",
    multiple=True,
    required=False,
)
@with_session
def create_overlay(
    session: Session,
    name: str,
    description: str | None,
    data_type: str,
    layer_type: Literal["fill", "line", "text"],
    source: str | None,
    source_layer: str | None,
    custom_style: str | None,
    id_property: str | None,
    districtr_map_slugs: tuple[str, ...],
):
    overlay_id = str(uuid.uuid4())
    parsed_style = None
    if custom_style:
        try:
            parsed_style = json.loads(custom_style)
        except json.JSONDecodeError:
            logger.error("Invalid JSON for custom-style")
            return

    stmt = text(
        """INSERT INTO overlay (overlay_id, name, description, data_type, layer_type, source, source_layer, custom_style, id_property)
        VALUES (:overlay_id, :name, :description, :data_type, :layer_type, :source, :source_layer, :custom_style, :id_property)
        RETURNING overlay_id"""
    )
    result = session.execute(
        stmt,
        {
            "overlay_id": overlay_id,
            "name": name,
            "description": description,
            "data_type": data_type,
            "layer_type": layer_type,
            "source": source,
            "source_layer": source_layer,
            "custom_style": json.dumps(parsed_style) if parsed_style else None,
            "id_property": id_property,
        },
    )
    inserted_id = result.scalar()
    logger.info(f"Created overlay with ID: {inserted_id}")

    # Add overlay to specified maps via junction table
    if districtr_map_slugs:
        for map_slug in districtr_map_slugs:
            add_stmt = text(
                """INSERT INTO districtrmap_overlays (districtr_map_id, overlay_id)
                SELECT uuid, CAST(:overlay_id AS uuid) FROM districtrmap
                WHERE districtr_map_slug = :districtr_map_slug
                ON CONFLICT (districtr_map_id, overlay_id) DO NOTHING
                RETURNING districtr_map_id"""
            )
            add_result = session.execute(
                add_stmt,
                {"districtr_map_slug": map_slug, "overlay_id": overlay_id},
            )
            updated = add_result.scalar()
            if updated:
                logger.info(f"Added overlay to map {map_slug}")
            else:
                logger.warning(f"Map with slug {map_slug} not found")


@cli.command("add-overlay-to-map")
@click.option("--districtr-map-slug", "-d", help="DistrictrMap slug", required=True)
@click.option("--overlay-id", "-o", help="Overlay ID to add", required=True)
@with_session
def add_overlay_to_map(session: Session, districtr_map_slug: str, overlay_id: str):
    # Validate UUID format
    try:
        overlay_uuid = uuid.UUID(overlay_id)
    except ValueError:
        logger.error(
            f"Invalid UUID format: {overlay_id}. Overlay ID must be a valid UUID."
        )
        return

    # First verify the overlay exists
    overlay_check = session.execute(
        text("SELECT overlay_id FROM overlay WHERE overlay_id = :overlay_id"),
        {"overlay_id": str(overlay_uuid)},
    ).one_or_none()

    if not overlay_check:
        logger.error(f"Overlay with ID {overlay_id} not found")
        return

    stmt = text(
        """INSERT INTO districtrmap_overlays (districtr_map_id, overlay_id)
        SELECT uuid, CAST(:overlay_id AS uuid) FROM districtrmap
        WHERE districtr_map_slug = :districtr_map_slug
        ON CONFLICT (districtr_map_id, overlay_id) DO NOTHING
        RETURNING districtr_map_id"""
    )
    result = session.execute(
        stmt,
        {"districtr_map_slug": districtr_map_slug, "overlay_id": str(overlay_uuid)},
    )
    updated = result.scalar()

    if updated:
        logger.info(f"Added overlay {overlay_id} to map {districtr_map_slug}")
    else:
        logger.error(f"Map with slug {districtr_map_slug} not found")


@cli.command("link-overlays-to-maps")
@click.option(
    "--overlay-name",
    "-n",
    "overlay_names",
    help="Link all overlays with this name (can be specified multiple times)",
    multiple=True,
    required=False,
)
@click.option(
    "--overlay-source",
    "-so",
    "overlay_sources",
    help="Link all overlays with this exact source URL or S3 path (can be specified multiple times)",
    multiple=True,
    required=False,
)
@click.option(
    "--overlay-id",
    "-o",
    "overlay_ids",
    help="Overlay UUID to link (can be specified multiple times)",
    multiple=True,
    required=False,
)
@click.option(
    "--all-overlays",
    is_flag=True,
    default=False,
    help="Link every overlay",
)
@click.option(
    "--statefps",
    "-s",
    help="Only link to maps whose statefps overlap these FIPS codes (can be specified multiple times). Omit to link to all maps",
    multiple=True,
    required=False,
)
@with_session
def link_overlays_to_maps(
    session: Session,
    overlay_names: tuple[str, ...],
    overlay_sources: tuple[str, ...],
    overlay_ids: tuple[str, ...],
    all_overlays: bool,
    statefps: tuple[str, ...],
):
    if (
        not overlay_names
        and not overlay_sources
        and not overlay_ids
        and not all_overlays
    ):
        raise click.UsageError(
            "Provide at least one of --overlay-name, --overlay-source, --overlay-id, or --all-overlays"
        )

    resolved_overlay_ids: list[str] = []

    for overlay_name in overlay_names:
        rows = session.execute(
            text(
                "SELECT overlay_id FROM overlay WHERE name = :name ORDER BY created_at"
            ),
            {"name": overlay_name},
        ).all()
        if not rows:
            raise click.UsageError(f"No overlays found with name {overlay_name}")
        resolved_overlay_ids.extend(str(row.overlay_id) for row in rows)

    for overlay_source in overlay_sources:
        rows = session.execute(
            text(
                "SELECT overlay_id FROM overlay WHERE source = :source ORDER BY created_at"
            ),
            {"source": overlay_source},
        ).all()
        if not rows:
            raise click.UsageError(f"No overlays found with source {overlay_source}")
        resolved_overlay_ids.extend(str(row.overlay_id) for row in rows)

    for overlay_id in overlay_ids:
        # Validate UUID format
        try:
            overlay_uuid = uuid.UUID(overlay_id)
        except ValueError:
            raise click.UsageError(
                f"Invalid UUID format: {overlay_id}. Overlay ID must be a valid UUID."
            )

        overlay_check = session.execute(
            text("SELECT overlay_id FROM overlay WHERE overlay_id = :overlay_id"),
            {"overlay_id": str(overlay_uuid)},
        ).one_or_none()
        if not overlay_check:
            raise click.UsageError(f"Overlay with ID {overlay_id} not found")
        resolved_overlay_ids.append(str(overlay_uuid))

    if all_overlays:
        rows = session.execute(
            text("SELECT overlay_id FROM overlay ORDER BY created_at")
        ).all()
        resolved_overlay_ids.extend(str(row.overlay_id) for row in rows)

    # Dedupe while preserving order
    resolved_overlay_ids = list(dict.fromkeys(resolved_overlay_ids))

    statefps_filter = list(statefps) if statefps else None

    stmt = text(
        """INSERT INTO districtrmap_overlays (districtr_map_id, overlay_id)
        SELECT uuid, CAST(:overlay_id AS uuid) FROM districtrmap
        WHERE (CAST(:statefps AS varchar[]) IS NULL OR statefps && CAST(:statefps AS varchar[]))
        ON CONFLICT (districtr_map_id, overlay_id) DO NOTHING
        RETURNING districtr_map_id"""
    )
    for overlay_id in resolved_overlay_ids:
        result = session.execute(
            stmt,
            {"overlay_id": overlay_id, "statefps": statefps_filter},
        )
        linked_map_ids = result.scalars().all()
        logger.info(f"Linked overlay {overlay_id} to {len(linked_map_ids)} map(s)")


@cli.command("remove-overlay-from-map")
@click.option("--districtr-map-slug", "-d", help="DistrictrMap slug", required=True)
@click.option("--overlay-id", "-o", help="Overlay ID to remove", required=True)
@with_session
def remove_overlay_from_map(session: Session, districtr_map_slug: str, overlay_id: str):
    # Validate UUID format
    try:
        overlay_uuid = uuid.UUID(overlay_id)
    except ValueError:
        logger.error(
            f"Invalid UUID format: {overlay_id}. Overlay ID must be a valid UUID."
        )
        return

    stmt = text(
        """DELETE FROM districtrmap_overlays
        WHERE overlay_id = CAST(:overlay_id AS uuid)
        AND districtr_map_id = (SELECT uuid FROM districtrmap WHERE districtr_map_slug = :districtr_map_slug)
        RETURNING districtr_map_id"""
    )
    result = session.execute(
        stmt,
        {"districtr_map_slug": districtr_map_slug, "overlay_id": str(overlay_uuid)},
    )
    updated = result.scalar()

    if updated:
        logger.info(f"Removed overlay {overlay_id} from map {districtr_map_slug}")
    else:
        logger.error(f"Map with slug {districtr_map_slug} not found")


@cli.command("update-overlay")
@click.option("--overlay-id", "-o", help="Overlay ID to update", required=True)
@click.option("--name", "-n", help="Overlay name", required=False)
@click.option("--description", "-d", help="Overlay description", required=False)
@click.option(
    "--data-type",
    "-dt",
    type=click.Choice(["geojson", "pmtiles"]),
    help="Data type (geojson or pmtiles)",
    required=False,
)
@click.option(
    "--layer-type",
    "-lt",
    type=click.Choice(["fill", "line", "text"]),
    help="Layer type (fill, line, or text)",
    required=False,
)
@click.option("--source", "-s", help="Source URL or S3 path", required=False)
@click.option(
    "--source-layer", "-sl", help="Source layer name for pmtiles", required=False
)
@click.option(
    "--custom-style", "-cs", help="Custom style as JSON string", required=False
)
@click.option(
    "--id-property",
    "-ip",
    help="Property name to use for text labels (for text layer type)",
    required=False,
)
@with_session
def update_overlay(
    session: Session,
    overlay_id: str,
    name: str | None,
    description: str | None,
    data_type: str | None,
    layer_type: str | None,
    source: str | None,
    source_layer: str | None,
    custom_style: str | None,
    id_property: str | None,
):
    import json

    # Validate UUID format
    try:
        overlay_uuid = uuid.UUID(overlay_id)
    except ValueError:
        logger.error(
            f"Invalid UUID format: {overlay_id}. Overlay ID must be a valid UUID."
        )
        return

    # First verify the overlay exists
    overlay_check = session.execute(
        text("SELECT overlay_id FROM overlay WHERE overlay_id = :overlay_id"),
        {"overlay_id": str(overlay_uuid)},
    ).one_or_none()

    if not overlay_check:
        logger.error(f"Overlay with ID {overlay_id} not found")
        return

    # Build update values dynamically based on provided parameters
    updates: dict[Any, Any] = {}

    if name is not None:
        updates[col(Overlay.name)] = name

    if description is not None:
        updates[col(Overlay.description)] = description

    if data_type is not None:
        updates[col(Overlay.data_type)] = data_type

    if layer_type is not None:
        updates[col(Overlay.layer_type)] = layer_type

    if source is not None:
        updates[col(Overlay.source)] = source

    if source_layer is not None:
        updates[col(Overlay.source_layer)] = source_layer

    if custom_style is not None:
        try:
            parsed_style = json.loads(custom_style)
            # Store the parsed object, not a string: custom_style is a JSON
            # column, so the ORM does the encoding itself.
            updates[col(Overlay.custom_style)] = parsed_style
        except json.JSONDecodeError:
            logger.error("Invalid JSON for custom-style")
            return

    if id_property is not None:
        updates[col(Overlay.id_property)] = id_property

    if not updates:
        logger.warning("No fields to update. Provide at least one field to update.")
        return

    updates[col(Overlay.updated_at)] = datetime.now(timezone.utc)

    update_stmt = (
        update(Overlay)
        .where(col(Overlay.overlay_id) == str(overlay_uuid))
        .values(updates)
        .returning(col(Overlay.overlay_id))
    )

    result = session.execute(update_stmt)
    updated = result.scalar()

    if updated:
        logger.info(f"Updated overlay {overlay_id}")
    else:
        logger.error(f"Failed to update overlay {overlay_id}")


@cli.command("delete-overlay")
@click.option("--overlay-id", "-o", help="Overlay ID to delete", required=True)
@with_session
def delete_overlay(session: Session, overlay_id: str):
    # Validate UUID format
    try:
        overlay_uuid = uuid.UUID(overlay_id)
    except ValueError:
        logger.error(
            f"Invalid UUID format: {overlay_id}. Overlay ID must be a valid UUID."
        )
        return

    # Junction rows are removed by ON DELETE CASCADE on overlay.overlay_id
    result = session.execute(
        text("DELETE FROM overlay WHERE overlay_id = :overlay_id RETURNING overlay_id"),
        {"overlay_id": str(overlay_uuid)},
    )
    deleted = result.scalar()

    if deleted:
        logger.info(f"Deleted overlay {overlay_id}")
    else:
        logger.error(f"Overlay with ID {overlay_id} not found")


@cli.command("sync-overlay-metadata")
@click.option(
    "--metadata",
    "-m",
    help="Path to the metadata JSON file",
    required=True,
)
@click.option(
    "--dry-run",
    is_flag=True,
    default=False,
    help="Log what would change without writing",
)
@with_session
def sync_overlay_metadata(session: Session, metadata: str, dry_run: bool):
    """Bulk-update overlay name and description from a published metadata JSON file.

    Overlays are matched to metadata entries by the basename of their source URL:
    a source ending in `{key}.geojson` matches the metadata entry keyed by `{key}`.
    """
    try:
        with open(metadata) as f:
            metadata_by_key = json.load(f)
    except FileNotFoundError:
        raise click.UsageError(f"Metadata file not found: {metadata}")
    except json.JSONDecodeError as e:
        raise click.UsageError(f"Invalid JSON in metadata file {metadata}: {e}")

    overlays = session.execute(
        text(
            "SELECT overlay_id, source, name, description FROM overlay WHERE source IS NOT NULL"
        )
    ).all()

    updated_count = 0
    for overlay in overlays:
        key = overlay.source.rsplit("/", 1)[-1].removesuffix(".geojson")
        entry = metadata_by_key.get(key)
        if entry is None:
            logger.info(f"No metadata entry for {key}; leaving overlay unchanged")
            continue

        new_name = entry["name"]
        new_description = entry["description"]
        if new_name == overlay.name and new_description == overlay.description:
            logger.debug(f"Overlay {key} already up to date")
            continue

        if dry_run:
            logger.info(f"Would update {key}: name/description")
            updated_count += 1
            continue

        session.execute(
            text(
                """UPDATE overlay
                SET name = :name, description = :description, updated_at = :updated_at
                WHERE overlay_id = :overlay_id"""
            ),
            {
                "name": new_name,
                "description": new_description,
                "updated_at": datetime.now(timezone.utc),
                "overlay_id": overlay.overlay_id,
            },
        )
        logger.info(f"Updated {key}: name/description")
        updated_count += 1

    if dry_run:
        logger.info(f"Dry run: {updated_count} overlay(s) would be updated")
    else:
        logger.info(f"Updated {updated_count} overlay(s)")


@cli.command("check-missing-graphs")
@click.option(
    "--skip-alert",
    is_flag=True,
    help="Log results without publishing to SNS (for local runs without ALARM_SNS_TOPIC_ARN)",
)
@with_session
def check_missing_graphs(session: Session, skip_alert: bool):
    """Query all visible DistrictrMap records and alert via SNS if any graph npz is absent from S3."""
    topic_arn = settings.ALARM_SNS_TOPIC_ARN
    if not skip_alert and not topic_arn:
        raise click.UsageError(
            "ALARM_SNS_TOPIC_ARN is not set. Set it, or pass --skip-alert to run without SNS."
        )

    maps = session.scalars(
        select(DistrictrMap).where(
            col(DistrictrMap.gerrydb_table_name).isnot(None),
            col(DistrictrMap.visible).is_(True),
        )
    ).all()

    if not maps:
        logger.info("No DistrictrMap records with gerrydb_table_name found.")
        return

    s3 = settings.get_s3_client()
    if not s3:
        logger.error("S3 client not available — check AWS credentials configuration.")
        raise SystemExit(1)

    # (gerrydb_table_name, status) where status is "missing" or an S3 error code
    problems = []
    for m in maps:
        assert m.gerrydb_table_name is not None
        key = f"{S3_GRAPH_PREFIX}/{m.gerrydb_table_name}.npz"
        status = None
        try:
            s3.head_object(Bucket=settings.AWS_S3_BUCKET, Key=key)
            logger.info("Graph present: s3://%s/%s", settings.AWS_S3_BUCKET, key)
        except botocore.exceptions.ClientError as e:
            code = e.response.get("Error", {}).get("Code", "")
            status = "missing" if code in ("404", "NoSuchKey") else code or str(e)
        except botocore.exceptions.BotoCoreError as e:
            # Non-HTTP failures: connection, timeout, credentials, etc.
            status = type(e).__name__
        if status is not None:
            logger.warning("Graph %s: s3://%s/%s", status, settings.AWS_S3_BUCKET, key)
            problems.append((m.gerrydb_table_name, status))

    if not problems:
        logger.info("All %d graph(s) present in S3.", len(maps))
        return

    if skip_alert:
        logger.info("--skip-alert set — not publishing to SNS.")
        return

    problem_list = "\n".join(
        f"  - s3://{settings.AWS_S3_BUCKET}/{S3_GRAPH_PREFIX}/{name}.npz — {status}"
        for name, status in problems
    )
    sns = boto3.client("sns")
    sns.publish(
        TopicArn=topic_arn,
        Subject=f"[Districtr] {len(problems)} graph file(s) missing or unreachable",
        Message=(
            f"The following graph files are missing or unreachable in S3:\n\n"
            f"{problem_list}\n\n"
            "For files marked 'missing', re-run the graph pipeline to regenerate; "
            "other entries show the S3 error code encountered."
        ),
    )
    logger.info("Alert published to SNS topic %s", topic_arn)


@cli.command("refresh-stale-stats")
@click.option(
    "--spread-seconds",
    default=0.0,
    show_default=True,
    help="Space the rebuilds over this many seconds (the nightly pass uses 3 h).",
)
def refresh_stale_stats(spread_seconds: float):
    """Publish stale district stats for idle plans now, as the nightly pass does (ADR 0067).

    Safe next to the in-process nightly threads: one advisory lock lets only
    one run at a time, and this exits with 0 published if another holds it.
    """
    published = refresh_stale_plans(spread_seconds=spread_seconds)
    logger.info("Published district stats for %s plan(s)", published)


@cli.command("stress-test-seed")
@click.option(
    "--config-url",
    help="Stress-test config JSON (URL or local path). Default: $STRESS_CONFIG_URL "
    "or the CDN config (see stress_test/config.py).",
)
@click.option(
    "--base-url",
    help="API origin to create seed documents against (seeding goes over HTTP so "
    "docs are created exactly as the app would). Default: $STRESS_BASE_URL or "
    "http://localhost:8000.",
)
@click.option(
    "--run-id",
    help="Tags document names, User-Agent, and the manifest filename. "
    "Default: $STRESS_RUN_ID.",
)
@click.option(
    "--manifest",
    help="Manifest output path (local or s3://). "
    "Default: stress_test_manifest_<run-id>.json.",
)
@with_session
def stress_test_seed(
    session: Session,
    config_url: str | None,
    base_url: str | None,
    run_id: str | None,
    manifest: str | None,
):
    """Create the stress-test seed documents from the config JSON and write the
    manifest of created document ids (consumed by the locustfile and by
    `stress-test-cleanup`)."""
    run_id = run_id or stress_settings.RUN_ID
    documents = _seed_stress_documents(
        session=session,
        base_url=base_url or stress_settings.BASE_URL,
        config_url=config_url or stress_settings.CONFIG_URL,
        run_id=run_id,
        manifest_path=manifest or f"stress_test_manifest_{run_id}.json",
    )
    logger.info(f"Seeded {len(documents)} documents")


@cli.command("stress-test-cleanup")
@click.option(
    "--manifest",
    "-m",
    "manifests",
    multiple=True,
    help="Manifest JSON (seed or runtime shape; local path or s3://). Repeatable.",
)
@click.option(
    "--yes",
    "-y",
    is_flag=True,
    help="Delete leftover [STRESS-TEST]-named documents without prompting",
)
@with_session
def stress_test_cleanup(session: Session, manifests: tuple[str, ...], yes: bool):
    """Delete stress-test documents (rows + assignment rows): everything
    listed in the given manifests, then — belt and suspenders — any leftover
    document whose metadata name starts with [STRESS-TEST], after confirmation."""
    ids: list[str] = []
    for path in manifests:
        ids.extend(_manifest_document_ids(get_local_or_s3_path(file_path=path)))
    if ids:
        deleted = _delete_stress_documents(session, ids)
        logger.info(f"Deleted {deleted} of {len(ids)} manifest-listed documents")

    leftovers = _find_stress_documents(session)
    if not leftovers:
        logger.info(f"No {STRESS_TEST_NAME_PREFIX}-named documents remain")
        return
    for document_id, name in leftovers:
        click.echo(f"  {document_id}  {name}")
    if yes or click.confirm(
        f"Delete these {len(leftovers)} {STRESS_TEST_NAME_PREFIX}-named document(s)?"
    ):
        _delete_stress_documents(session, [document_id for document_id, _ in leftovers])


if __name__ == "__main__":
    cli()
