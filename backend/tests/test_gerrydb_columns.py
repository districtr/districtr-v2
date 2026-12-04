"""Adding columns to an onboarded GerryDB layer and refreshing its derivatives.

`add-gerrydb-columns` runs through the CLI on its own committing session,
so the target table is committed and dropped by the fixture. The view rebuild and cache invalidation run on the
rollback session, next to documents created through the API.
"""

import json
import subprocess
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import cli
import pytest
from click.testing import CliRunner
from sqlalchemy import func, text, update
from sqlmodel import Session, select

from app.constants import GERRY_DB_SCHEMA
from app.evaluation.models import Evaluation
from app.models import DistrictUnions, Document
from app.utils import get_gerrydb_numeric_cols
import management.gerrydb_columns as gerrydb_columns
from management.gerrydb_columns import (
    REBUILD_PREFIX,
    add_gerrydb_columns,
    invalidate_document_caches,
    rebuild_shatterable_view,
)
from tests.constants import GERRY_DB_FIXTURE_NAME, OGR2OGR_PG_CONNECTION_STRING
from tests.test_cli import _patch_cli_engine  # noqa: F401

TARGET_TABLE = "add_columns_test_layer"

BASE_ROWS = [
    {"path": "blk_a", "total_pop_20": 10, "pres_20_dem": 4},
    {"path": "blk_b", "total_pop_20": 20, "pres_20_dem": 7},
    {"path": "blk_c", "total_pop_20": 30, "pres_20_dem": 11},
]
# Shared columns carry different values, so an overwrite would show.
SOURCE_ROWS = [
    {
        "path": row["path"],
        "total_pop_20": row["total_pop_20"] + 1000,
        "pres_20_dem": row["pres_20_dem"] + 1000,
        "pres_24_dem": row["total_pop_20"] // 2,
        "pres_24_rep": row["total_pop_20"] // 3,
        "county_name": f"County {row['path']}",
    }
    for row in BASE_ROWS
]


def _write_geojson(path: Path, rows: list[dict]) -> None:
    features = [
        {
            "type": "Feature",
            "properties": props,
            "geometry": {
                "type": "MultiPolygon",
                "coordinates": [
                    [[[i, 0], [i + 1, 0], [i + 1, 1], [i, 1], [i, 0]]],
                ],
            },
        }
        for i, props in enumerate(rows)
    ]
    path.write_text(json.dumps({"type": "FeatureCollection", "features": features}))


def _write_gpkg(
    tmp_path: Path, name: str, rows: list[dict], layer: str = TARGET_TABLE
) -> Path:
    folder = tmp_path / name
    folder.mkdir()
    geojson = folder / f"{layer}.geojson"
    gpkg = folder / f"{layer}.gpkg"
    _write_geojson(geojson, rows)
    subprocess.run(
        ["ogr2ogr", "-f", "GPKG", str(gpkg), str(geojson), "-nln", layer],
        check=True,
    )
    return gpkg


@pytest.fixture
def target_table(engine, tmp_path):
    geojson = tmp_path / "target.geojson"
    _write_geojson(geojson, BASE_ROWS)
    subprocess.run(
        [
            "ogr2ogr",
            "-f",
            "PostgreSQL",
            OGR2OGR_PG_CONNECTION_STRING,
            str(geojson),
            "-lco",
            "OVERWRITE=yes",
            "-lco",
            "GEOMETRY_NAME=geometry",
            "-nlt",
            "MULTIPOLYGON",
            "-nln",
            f"{GERRY_DB_SCHEMA}.{TARGET_TABLE}",
        ],
        check=True,
    )
    yield TARGET_TABLE
    with engine.begin() as conn:
        conn.execute(text(f"DROP TABLE IF EXISTS {GERRY_DB_SCHEMA}.{TARGET_TABLE}"))


def _table_rows(engine) -> dict[str, dict]:
    with engine.connect() as conn:
        rows = (
            conn.execute(text(f"SELECT * FROM {GERRY_DB_SCHEMA}.{TARGET_TABLE}"))
            .mappings()
            .all()
        )
    return {
        row["path"]: {k: v for k, v in row.items() if k not in ("geometry", "ogc_fid")}
        for row in rows
    }


def _table_columns(engine) -> list[str]:
    with engine.connect() as conn:
        return list(
            conn.execute(
                text(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_schema = :schema AND table_name = :name "
                    "ORDER BY ordinal_position"
                ),
                {"schema": GERRY_DB_SCHEMA, "name": TARGET_TABLE},
            ).scalars()
        )


def _add_columns(*extra: str, gpkg: Path) -> SimpleNamespace:
    """Run the command in-process; a refusal's message is the raised exception's."""
    result = CliRunner().invoke(
        cli.cli, ["add-gerrydb-columns", "--gpkg", str(gpkg), *extra]
    )
    return SimpleNamespace(
        returncode=result.exit_code,
        stderr=result.output + str(result.exception or ""),
    )


def test_add_gerrydb_columns_preserves_existing_values(engine, tmp_path, target_table):
    before = _table_rows(engine)
    gpkg = _write_gpkg(tmp_path, "source", SOURCE_ROWS)

    result = _add_columns("--columns", "pres_24_dem,pres_24_rep", gpkg=gpkg)

    assert result.returncode == 0, result.stderr
    after = _table_rows(engine)
    assert after.keys() == before.keys()
    for path, row in before.items():
        for column, value in row.items():
            assert after[path][column] == value, (path, column)
    for source in SOURCE_ROWS:
        assert after[source["path"]]["pres_24_dem"] == source["pres_24_dem"]
        assert after[source["path"]]["pres_24_rep"] == source["pres_24_rep"]
    assert "county_name" not in _table_columns(engine)


def test_add_gerrydb_columns_reads_gpkg_outside_a_transaction(
    engine, tmp_path, target_table, monkeypatch
):
    """A slow download inside an open transaction would hit the pool's
    idle-in-transaction timeout."""
    gpkg = _write_gpkg(tmp_path, "source", SOURCE_ROWS)
    read = gerrydb_columns._read_gpkg_columns
    in_transaction = []

    def spy(*args, **kwargs):
        in_transaction.append(session.in_transaction())
        return read(*args, **kwargs)

    monkeypatch.setattr(gerrydb_columns, "_read_gpkg_columns", spy)
    with Session(engine) as session:
        add_gerrydb_columns(session, str(gpkg), ["pres_24_dem", "pres_24_rep"])
        session.commit()
    assert in_transaction == [False]


def test_add_gerrydb_columns_fill_leaves_readers_unblocked(
    engine, tmp_path, target_table
):
    """The column addition commits before the fill, so its exclusive lock is
    gone while the fill's transaction is still open."""
    gpkg = _write_gpkg(tmp_path, "source", SOURCE_ROWS)
    with Session(engine) as session:
        add_gerrydb_columns(session, str(gpkg), ["pres_24_dem", "pres_24_rep"])
        with engine.connect() as reader:
            reader.execute(text("SET lock_timeout = '500ms'"))
            rows = reader.execute(
                text(f"SELECT count(*) FROM {GERRY_DB_SCHEMA}.{TARGET_TABLE}")
            ).scalar_one()
        session.rollback()
    assert rows == len(BASE_ROWS)


def test_add_gerrydb_columns_refuses_existing_columns(engine, tmp_path, target_table):
    gpkg = _write_gpkg(tmp_path, "source", SOURCE_ROWS)
    columns = ("--columns", "pres_24_dem,pres_24_rep")
    assert _add_columns(*columns, gpkg=gpkg).returncode == 0
    first = _table_rows(engine)

    changed = _write_gpkg(
        tmp_path,
        "changed",
        [{**row, "pres_24_dem": row["pres_24_dem"] + 100} for row in SOURCE_ROWS],
    )
    result = _add_columns(*columns, gpkg=changed)
    assert result.returncode != 0
    assert "already hold data" in result.stderr, result.stderr
    assert _table_rows(engine) == first


def test_add_gerrydb_columns_overwrite_replaces_existing_values(
    engine, tmp_path, target_table
):
    before = _table_rows(engine)
    gpkg = _write_gpkg(tmp_path, "source", SOURCE_ROWS)

    result = _add_columns(
        "--columns", "pres_20_dem,pres_24_dem", "--overwrite", gpkg=gpkg
    )

    assert result.returncode == 0, result.stderr
    after = _table_rows(engine)
    for source in SOURCE_ROWS:
        row = after[source["path"]]
        assert row["pres_20_dem"] == source["pres_20_dem"]
        assert row["pres_24_dem"] == source["pres_24_dem"]
        assert row["total_pop_20"] == before[source["path"]]["total_pop_20"]


def test_add_gerrydb_columns_overwrite_refuses_type_mismatch(
    engine, tmp_path, target_table
):
    """Postgres would round the GeoPackage's floats into the integer column."""
    columns_before = _table_columns(engine)
    rows_before = _table_rows(engine)
    gpkg = _write_gpkg(
        tmp_path,
        "source",
        [{**row, "pres_20_dem": row["pres_20_dem"] + 0.5} for row in SOURCE_ROWS],
    )

    result = _add_columns(
        "--columns", "pres_20_dem,pres_24_dem", "--overwrite", gpkg=gpkg
    )

    assert result.returncode != 0
    assert "Column types differ" in result.stderr, result.stderr
    assert _table_columns(engine) == columns_before
    assert _table_rows(engine) == rows_before


def test_add_gerrydb_columns_sets_the_table_timestamp(engine, tmp_path, target_table):
    """Backends reload a layer's county data when this timestamp changes."""
    name = {"name": TARGET_TABLE}
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO gerrydbtable (uuid, name, updated_at) "
                "VALUES (gen_random_uuid(), :name, '2020-01-01')"
            ),
            name,
        )
    try:
        gpkg = _write_gpkg(tmp_path, "source", SOURCE_ROWS)
        result = _add_columns("--columns", "pres_24_dem", gpkg=gpkg)
        assert result.returncode == 0, result.stderr
        with engine.connect() as conn:
            updated_at = conn.execute(
                text("SELECT updated_at FROM gerrydbtable WHERE name = :name"), name
            ).scalar_one()
        assert updated_at.year > 2020
    finally:
        with engine.begin() as conn:
            conn.execute(text("DELETE FROM gerrydbtable WHERE name = :name"), name)


def test_add_gerrydb_columns_fills_all_null_column(engine, tmp_path, target_table):
    with engine.begin() as conn:
        conn.execute(
            text(
                f"ALTER TABLE {GERRY_DB_SCHEMA}.{TARGET_TABLE} "
                "ADD COLUMN pres_24_dem double precision"
            )
        )
    before = _table_rows(engine)
    gpkg = _write_gpkg(tmp_path, "source", SOURCE_ROWS)

    result = _add_columns("--columns", "pres_24_dem,pres_24_rep", gpkg=gpkg)

    assert result.returncode == 0, result.stderr
    after = _table_rows(engine)
    for source in SOURCE_ROWS:
        row = after[source["path"]]
        assert row["pres_24_dem"] == source["pres_24_dem"]
        assert row["pres_24_rep"] == source["pres_24_rep"]
        for column in ("total_pop_20", "pres_20_dem"):
            assert row[column] == before[source["path"]][column]


def test_add_gerrydb_columns_refuses_text_column(engine, tmp_path, target_table):
    columns_before = _table_columns(engine)
    rows_before = _table_rows(engine)
    gpkg = _write_gpkg(tmp_path, "source", SOURCE_ROWS)

    result = _add_columns("--columns", "pres_24_dem,county_name", gpkg=gpkg)

    assert result.returncode != 0
    assert "not numeric" in result.stderr, result.stderr
    assert _table_columns(engine) == columns_before
    assert _table_rows(engine) == rows_before


@pytest.mark.parametrize(
    "source_rows",
    [
        pytest.param(SOURCE_ROWS[:-1], id="table_row_missing_from_gpkg"),
        pytest.param(
            [*SOURCE_ROWS, {**SOURCE_ROWS[0], "path": "blk_z"}],
            id="gpkg_row_missing_from_table",
        ),
    ],
)
def test_add_gerrydb_columns_refuses_partial_coverage(
    engine, tmp_path, target_table, source_rows
):
    columns_before = _table_columns(engine)
    rows_before = _table_rows(engine)
    gpkg = _write_gpkg(tmp_path, "source", source_rows)

    result = _add_columns("--columns", "pres_24_dem,pres_24_rep", gpkg=gpkg)

    assert result.returncode != 0
    assert "cover different paths" in result.stderr, result.stderr
    # The columns this run added are dropped again.
    assert _table_columns(engine) == columns_before
    assert _table_rows(engine) == rows_before


def test_add_gerrydb_columns_refuses_uppercase_column(engine, tmp_path, target_table):
    columns_before = _table_columns(engine)
    gpkg = _write_gpkg(tmp_path, "source", SOURCE_ROWS)

    result = _add_columns("--columns", "pres_24_dem,PRES_24_REP", gpkg=gpkg)

    assert result.returncode != 0
    assert "lowercase" in result.stderr, result.stderr
    assert _table_columns(engine) == columns_before


def test_add_gerrydb_columns_refuses_gpkg_named_for_no_table(
    engine, tmp_path, target_table
):
    columns_before = _table_columns(engine)
    rows_before = _table_rows(engine)
    gpkg = _write_gpkg(tmp_path, "source", SOURCE_ROWS, layer="another_layer")

    result = _add_columns("--columns", "pres_24_dem", gpkg=gpkg)

    assert result.returncode != 0
    assert "is not an existing table" in result.stderr, result.stderr
    assert _table_columns(engine) == columns_before
    assert _table_rows(engine) == rows_before


def _add_election_column(session: Session, table: str) -> None:
    session.execute(
        text(f"ALTER TABLE {GERRY_DB_SCHEMA}.{table} ADD COLUMN pres_24_dem integer")
    )
    session.execute(
        text(f"UPDATE {GERRY_DB_SCHEMA}.{table} SET pres_24_dem = total_pop_20 / 2")
    )


def _view_state(session: Session) -> tuple[int, int]:
    rows = session.execute(
        text("SELECT count(*) FROM gerrydb.simple_geos")
    ).scalar_one()
    gerrydbtable_rows = session.execute(
        text("SELECT count(*) FROM gerrydbtable WHERE name = 'simple_geos'")
    ).scalar_one()
    return rows, gerrydbtable_rows


def test_rebuild_shatterable_view_adds_columns_keeps_rows(
    session: Session, simple_shatterable_districtr_map
):
    before = _view_state(session)
    _add_election_column(session, "simple_parent_geos")
    _add_election_column(session, "simple_child_geos")
    assert "pres_24_dem" not in get_gerrydb_numeric_cols(session, "simple_geos")

    # A second run over the rebuilt view is the idempotence check.
    for _ in range(2):
        rebuild_shatterable_view(session, "simple_geos")

        assert "pres_24_dem" in get_gerrydb_numeric_cols(session, "simple_geos")
        assert _view_state(session) == before
    layer_total = session.execute(
        text(
            "SELECT (SELECT sum(pres_24_dem) FROM gerrydb.simple_parent_geos)"
            " + (SELECT sum(pres_24_dem) FROM gerrydb.simple_child_geos)"
        )
    ).scalar_one()
    view_total = session.execute(
        text("SELECT sum(pres_24_dem) FROM gerrydb.simple_geos")
    ).scalar_one()
    assert view_total == layer_total
    leftovers = session.execute(
        text(
            "SELECT count(*) FROM pg_class c "
            "JOIN pg_namespace n ON n.oid = c.relnamespace "
            "WHERE n.nspname = 'gerrydb' "
            "AND left(c.relname, length(:prefix)) = :prefix"
        ),
        {"prefix": REBUILD_PREFIX},
    ).scalar_one()
    assert leftovers == 0


def test_rebuild_shatterable_view_refuses_column_only_on_child(
    session: Session, simple_shatterable_districtr_map
):
    before = _view_state(session)
    _add_election_column(session, "simple_child_geos")

    with pytest.raises(ValueError, match="lacks child columns"):
        rebuild_shatterable_view(session, "simple_geos")

    assert "pres_24_dem" not in get_gerrydb_numeric_cols(session, "simple_geos")
    assert _view_state(session) == before


SIMPLE_ASSIGNMENTS = [
    ["000010000000001", 1],
    ["000010000000002", 1],
    ["000010000000003", 2],
]


def _create_document(client, districtr_map_slug: str) -> str:
    response = client.post(
        "/api/create_document", json={"districtr_map_slug": districtr_map_slug}
    )
    assert response.status_code == 201, response.json()
    return response.json()["document_id"]


def _put_assignments(client, document_id: str, assignments: list[list]) -> None:
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": assignments,
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200, response.json()


def _read_stats(client, document_id: str) -> list[dict]:
    response = client.get(f"/api/document/{document_id}/stats")
    assert response.status_code == 200, response.text
    return [feature["properties"] for feature in response.json()["features"]]


def _cache_state(session: Session, document_id: str) -> tuple[int, int, bool]:
    unions = session.exec(
        select(func.count())
        .select_from(DistrictUnions)
        .where(DistrictUnions.document_id == document_id)
    ).one()
    evaluations = session.exec(
        select(func.count())
        .select_from(Evaluation)
        .where(Evaluation.document_id == document_id)
    ).one()
    published_at = session.exec(
        select(Document.stats_published_at).where(Document.document_id == document_id)
    ).one()
    return unions, evaluations, published_at is not None


def _seed_caches(session: Session, document_id: str) -> None:
    session.add(Evaluation(document_id=document_id, metrics={}, payload_version=0))
    session.execute(
        update(Document)
        .where(Document.document_id == document_id)
        .values(stats_published_at=func.now())
    )
    session.commit()


def test_invalidate_document_caches_scoped_to_target_table(
    client,
    session: Session,
    simple_shatterable_districtr_map,
    ks_demo_view_census_blocks_districtrmap,
):
    target = _create_document(client, "simple_geos")
    other = _create_document(client, GERRY_DB_FIXTURE_NAME)
    _put_assignments(client, target, SIMPLE_ASSIGNMENTS)
    _put_assignments(client, other, [["202090441022004", 1]])
    _read_stats(client, target)
    _read_stats(client, other)
    _seed_caches(session, target)
    _seed_caches(session, other)

    target_before = _cache_state(session, target)
    other_before = _cache_state(session, other)
    assert target_before[0] > 0 and target_before[1:] == (1, True)
    assert other_before[0] > 0 and other_before[1:] == (1, True)

    dry = invalidate_document_caches(session, ["simple_geos"], dry_run=True)[
        "simple_geos"
    ]
    assert (
        dry.documents,
        dry.district_unions,
        dry.evaluations,
        dry.stats_published,
    ) == (1, target_before[0], 1, 1)
    assert _cache_state(session, target) == target_before

    counts = invalidate_document_caches(session, ["simple_geos"])["simple_geos"]
    assert counts == dry
    assert _cache_state(session, target) == (0, 0, False)
    assert _cache_state(session, other) == other_before

    # Re-running over already-invalidated documents is a no-op.
    again = invalidate_document_caches(session, ["simple_geos"])["simple_geos"]
    assert (again.district_unions, again.evaluations, again.stats_published) == (
        0,
        0,
        0,
    )


def test_invalidate_document_caches_covers_every_named_table(
    client,
    session: Session,
    simple_shatterable_districtr_map,
    ks_demo_view_census_blocks_districtrmap,
):
    """A view and a table read directly by another map, plus a table no map
    reads, are invalidated in one call."""
    on_view = _create_document(client, "simple_geos")
    on_table = _create_document(client, GERRY_DB_FIXTURE_NAME)
    _seed_caches(session, on_view)
    _seed_caches(session, on_table)
    names = ["simple_geos", GERRY_DB_FIXTURE_NAME, "simple_parent_geos"]

    counts = invalidate_document_caches(session, names)

    assert [counts[n].documents for n in names] == [1, 1, 0]
    assert _cache_state(session, on_view) == (0, 0, False)
    assert _cache_state(session, on_table) == (0, 0, False)


def test_invalidate_document_caches_commits_per_batch(
    client,
    session: Session,
    simple_shatterable_districtr_map,
    ks_demo_view_census_blocks_districtrmap,
    monkeypatch,
):
    """Each batch commits, so a run cut short keeps the batches it finished."""
    on_view = _create_document(client, "simple_geos")
    on_table = _create_document(client, GERRY_DB_FIXTURE_NAME)
    _seed_caches(session, on_view)
    _seed_caches(session, on_table)
    monkeypatch.setattr(gerrydb_columns, "INVALIDATE_BATCH", 1)
    commit = session.commit
    commits = []
    monkeypatch.setattr(session, "commit", lambda: (commits.append(1), commit())[1])

    invalidate_document_caches(session, ["simple_geos", GERRY_DB_FIXTURE_NAME])

    assert len(commits) == 2
    assert _cache_state(session, on_view) == (0, 0, False)
    assert _cache_state(session, on_table) == (0, 0, False)


def test_invalidate_document_caches_refuses_names_no_map_reads(
    session: Session, simple_shatterable_districtr_map
):
    with pytest.raises(ValueError, match="No districtr maps use any of"):
        invalidate_document_caches(session, ["simple_parent_geos", "no_such_table"])


def test_stats_recompute_after_invalidation_include_new_columns(
    client, session: Session, simple_shatterable_districtr_map
):
    document_id = _create_document(client, "simple_geos")
    _put_assignments(client, document_id, SIMPLE_ASSIGNMENTS)
    assert all(
        "pres_24_dem" not in zone["demographic_data"]
        for zone in _read_stats(client, document_id)
    )

    _add_election_column(session, "simple_parent_geos")
    _add_election_column(session, "simple_child_geos")
    rebuild_shatterable_view(session, "simple_geos")
    # Cached zone rows keep serving the old column set until invalidated.
    assert all(
        "pres_24_dem" not in zone["demographic_data"]
        for zone in _read_stats(client, document_id)
    )

    invalidate_document_caches(session, ["simple_geos"])
    zones = {zone["zone"]: zone for zone in _read_stats(client, document_id)}

    assert set(zones) == {1, 2, None}
    assert all("pres_24_dem" in zone["demographic_data"] for zone in zones.values())
    zone_1_expected = session.execute(
        text(
            "SELECT sum(pres_24_dem) FROM gerrydb.simple_child_geos "
            "WHERE path = ANY(:paths)"
        ),
        {"paths": [geo_id for geo_id, zone in SIMPLE_ASSIGNMENTS if zone == 1]},
    ).scalar_one()
    assert zones[1]["demographic_data"]["pres_24_dem"] == zone_1_expected
