import hashlib
import pytest
from sqlmodel import Session, select
from app.core.db import get_session
from app.constants import GERRY_DB_SCHEMA
from sqlalchemy import text
import subprocess
import threading
import time
import uuid
from tests.constants import (
    OGR2OGR_PG_CONNECTION_STRING,
    FIXTURES_PATH,
    GERRY_DB_FIXTURE_NAME,
)
from app.utils import create_districtr_map, create_map_group
from app.evaluation.context import (
    elections_from_columns,
    demographic_columns_from_columns,
)
from app.core.models import DocumentID
from pydantic import ValidationError
from tests.test_utils import patch_turnstile
from datetime import datetime, timedelta, timezone
from fastapi import BackgroundTasks
import app.evaluation.main as evaluation_main
from unittest.mock import MagicMock
from app.evaluation.models import Evaluation
from app.models import Document
from app.assignments import assignments_count_and_hash, diff_district_assignments
from tests.conftest import seed_assignments
from app.evaluation.registry import (
    Metric,
    CURRENT_PAYLOAD_VERSION,
    hash_payload_version,
)

REQUIRED_AUTO_FIXTURES = [patch_turnstile]


def test_document_id_public_numeric_string():
    """Test that numeric strings are considered public documents."""
    doc_id = DocumentID(document_id="123")
    assert doc_id.is_public is True
    assert doc_id.value == 123


def test_document_id_public_integer_string():
    """Test that integer strings are considered public documents."""
    doc_id = DocumentID(document_id="456789")
    assert doc_id.is_public is True
    assert doc_id.value == 456789


def test_document_id_private_valid_uuid():
    """Test that valid UUIDs are accepted for private documents."""
    test_uuid = str(uuid.uuid4())
    doc_id = DocumentID(document_id=test_uuid)
    assert doc_id.is_public is False
    assert doc_id.value == test_uuid


def test_document_id_private_uuid_with_hyphens():
    """Test that standard UUID format with hyphens works."""
    test_uuid = "550e8400-e29b-41d4-a716-446655440000"
    doc_id = DocumentID(document_id=test_uuid)
    assert doc_id.is_public is False
    assert doc_id.value == test_uuid


def test_document_id_private_invalid_uuid():
    """Test that invalid UUIDs raise ValidationError for private documents."""
    with pytest.raises(ValidationError) as exc_info:
        DocumentID(document_id="not-a-valid-uuid")

    error_details = exc_info.value.errors()[0]
    assert "Private document_id must be a valid UUID" in error_details["msg"]


def test_document_id_empty():
    """Test that invalid UUIDs raise ValidationError for private documents."""
    with pytest.raises(ValidationError) as exc_info:
        DocumentID(document_id="")

    error_details = exc_info.value.errors()[0]
    assert "Private document_id must be a valid UUID" in error_details["msg"]


def test_read_main(client):
    response = client.get("/")
    assert response.status_code == 200
    assert response.json() == {"message": "Hello World"}


def test_get_session():
    session = get_session()
    assert session is not None
    for s in session:
        assert isinstance(s, Session)


GERRY_DB_TOTAL_VAP_FIXTURE_NAME = "ks_demo_view_census_blocks_total_vap"
GERRY_DB_NO_POP_FIXTURE_NAME = "ks_demo_view_census_blocks_no_pop"
GERRY_DB_TOTPOP_FIXTURE_NAME = "ks_demo_view_census_blocks_summary_stats"
GERRY_DB_VAP_FIXTURE_NAME = "ks_demo_view_census_blocks_summary_stats_vap"
GERRY_DB_ALL_FIXTURE_NAME = "ks_demo_view_census_blocks_summary_stats_all_stats"
# Map slug for fixture with num_districts_modifiable=False
GERRY_DB_ALL_STATS_FIXED_NUM_DISTRICTS_SLUG = "ks_demo_all_stats_fixed_num_districts"

## Test DB


@pytest.fixture(name=GERRY_DB_TOTAL_VAP_FIXTURE_NAME)
def ks_demo_view_census_blocks_total_vap_fixture(session: Session):
    layer = GERRY_DB_TOTAL_VAP_FIXTURE_NAME
    subprocess.run(
        args=[
            "ogr2ogr",
            "-f",
            "PostgreSQL",
            OGR2OGR_PG_CONNECTION_STRING,
            FIXTURES_PATH / "gerrydb" / f"{layer}.geojson",
            "-lco",
            "OVERWRITE=yes",
            "-lco",
            "GEOMETRY_NAME=geometry",
            "-nln",
            f"{GERRY_DB_SCHEMA}.{layer}",  # Forced that the layer is imported into the gerrydb schema
        ],
    )


@pytest.fixture(name="ks_demo_view_census_total_vap_blocks_districtrmap")
def ks_demo_view_census_blocks_total_vap_districtrmap_fixture(
    session: Session, ks_demo_view_census_blocks_total_vap: None
):
    upsert_query = text("""
        INSERT INTO gerrydbtable (uuid, name, updated_at)
        VALUES (gen_random_uuid(), :name, now())
        ON CONFLICT (name)
        DO UPDATE SET
            updated_at = now()
    """)

    session.begin()
    session.connection().execute(
        upsert_query, {"name": GERRY_DB_TOTAL_VAP_FIXTURE_NAME}
    )
    create_districtr_map(
        session=session,
        name=f"Districtr map {GERRY_DB_TOTAL_VAP_FIXTURE_NAME}",
        districtr_map_slug=GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
        gerrydb_table_name=GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
        parent_layer=GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
    )
    session.commit()


@pytest.fixture(name=GERRY_DB_NO_POP_FIXTURE_NAME)
def ks_demo_view_census_blocks_no_pop_fixture(session: Session):
    layer = GERRY_DB_NO_POP_FIXTURE_NAME
    subprocess.run(
        args=[
            "ogr2ogr",
            "-f",
            "PostgreSQL",
            OGR2OGR_PG_CONNECTION_STRING,
            FIXTURES_PATH / "gerrydb" / f"{layer}.geojson",
            "-lco",
            "OVERWRITE=yes",
            "-lco",
            "GEOMETRY_NAME=geometry",
            "-nln",
            f"{GERRY_DB_SCHEMA}.{layer}",  # Forced that the layer is imported into the gerrydb schema
        ],
    )


@pytest.fixture(name="ks_demo_view_census_no_pop_blocks_districtrmap")
def ks_demo_view_census_blocks_no_pop_districtrmap_fixture(
    session: Session, ks_demo_view_census_blocks_no_pop: None
):
    upsert_query = text("""
        INSERT INTO gerrydbtable (uuid, name, updated_at)
        VALUES (gen_random_uuid(), :name, now())
        ON CONFLICT (name)
        DO UPDATE SET
            updated_at = now()
    """)

    session.begin()
    session.connection().execute(upsert_query, {"name": GERRY_DB_NO_POP_FIXTURE_NAME})
    create_districtr_map(
        session=session,
        name=f"Districtr map {GERRY_DB_NO_POP_FIXTURE_NAME}",
        districtr_map_slug=GERRY_DB_NO_POP_FIXTURE_NAME,
        gerrydb_table_name=GERRY_DB_NO_POP_FIXTURE_NAME,
        parent_layer=GERRY_DB_NO_POP_FIXTURE_NAME,
    )
    session.commit()


@pytest.fixture(name="districtr_maps")
def districtr_map_fixtures(
    session: Session, ks_demo_view_census_blocks_districtrmap: None
):
    for i in range(4):
        create_districtr_map(
            session=session,
            name=f"Districtr map {i}",
            districtr_map_slug=f"districtr_map_{i}",
            gerrydb_table_name=f"districtr_map_{i}",
            parent_layer=GERRY_DB_FIXTURE_NAME,
            group_slug="states",
        )
    session.commit()


@pytest.fixture(name="document_id_total_vap")
def document_total_vap_fixture(
    client, ks_demo_view_census_total_vap_blocks_districtrmap
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
        },
    )

    document_id = response.json()["document_id"]
    return document_id


@pytest.fixture(name="document_id_all_stats")
def document_all_stats_fixture(
    client, ks_demo_view_census_blocks_summary_stats_all_stats
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_ALL_FIXTURE_NAME,
        },
    )
    document_id = response.json()["document_id"]
    return document_id


@pytest.fixture(name="document_no_gerrydb_pop")
def document_no_gerrydb_pop_fixture(
    client, ks_demo_view_census_no_pop_blocks_districtrmap
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_NO_POP_FIXTURE_NAME,
        },
    )
    document_id = response.json()["document_id"]
    return document_id


@pytest.fixture(name="assignments_document_id")
def assignments_fixture(client, document_id_all_stats):
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_all_stats,
            "assignments": [
                ["202090441022004", 1],
                ["202090428002008", 1],
                ["200979691001108", 2],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    return document_id_all_stats


@pytest.fixture(name="assignments_document_id_total_vap")
def assignments_total_vap_fixture(client, document_id_total_vap):
    document_id = document_id_total_vap
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [
                ["202090441022004", 1],
                ["202090428002008", 1],
                ["200979691001108", 2],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    return document_id


@pytest.fixture(name="assignments_document_no_gerrydb_pop_id")
def assignments_no_gerrydb_pop_fixture(client, document_no_gerrydb_pop):
    document_id = document_no_gerrydb_pop
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [
                ["202090441022004", 1],
                ["202090428002008", 1],
                ["200979691001108", 2],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    return document_id


def test_db_is_alive(client):
    response = client.get("/db_is_alive")
    assert response.status_code == 200
    assert response.json() == {"message": "DB is alive"}


def test_new_document(client, ks_demo_view_census_blocks_districtrmap):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_FIXTURE_NAME,
        },
    )
    data = response.json()
    assert (
        response.status_code == 201
    ), f"Unexpected result: {response.status_code} {data.get('detail')}"
    document_id = data.get("document_id", None)
    assert document_id
    assert isinstance(uuid.UUID(document_id), uuid.UUID)
    assert data.get("districtr_map_slug") == GERRY_DB_FIXTURE_NAME


def test_new_community_document_from_default_geography(
    client, ks_demo_view_census_blocks_districtrmap
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_FIXTURE_NAME,
            "map_type": "community",
        },
    )
    data = response.json()
    assert response.status_code == 201, data
    assert data.get("map_type") == "community"

    save_response = client.put(
        "/api/assignments",
        json={
            "document_id": data["document_id"],
            "assignments": [
                ["202090441022004", 1],
                ["202090428002008", None],
            ],
            "map_type": "community",
            "last_updated_at": data["updated_at"],
        },
    )
    assert save_response.status_code == 200, save_response.json()

    assignments_response = client.get(f"/api/get_assignments/{data['document_id']}")
    assert assignments_response.status_code == 200
    assert {
        assignment["geo_id"]: assignment["zone"]
        for assignment in assignments_response.json()
    } == {
        "202090441022004": 1,
        "202090428002008": None,
    }


def test_get_document(client, document_id):
    doc_uuid = uuid.UUID(document_id)
    response = client.get(f"/api/document/{doc_uuid}")
    assert response.status_code == 200

    data = response.json()
    assert data.get("document_id") == document_id
    assert data.get("districtr_map_slug") == GERRY_DB_FIXTURE_NAME
    assert data.get("updated_at")
    assert data.get("created_at")


def test_put_assignments(client, document_id):
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [
                ["202090441022004", 1],
                ["202090428002008", 1],
                ["200979691001108", 2],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    assert response.json().get("assignments_inserted") == 3
    updated_at = response.json().get("updated_at")
    assert updated_at is not None


def _plan_hash(plan: dict) -> str:
    """The save-check hash, per its spec (assignments_count_and_hash)."""
    lines = [f"{g}:{'' if z is None else z}" for g, z in sorted(plan.items())]
    return hashlib.sha256("\n".join(lines).encode()).hexdigest()


def test_put_assignments_returns_plan_hash(client, document_id):
    plan = {"202090441022004": 1, "202090428002008": 1, "200979691001108": 2}
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [[g, z] for g, z in plan.items()],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    assert response.json()["assignments_hash"] == _plan_hash(plan)

    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [
                ["202090441022004", 2],
                ["202090428002008", 1],
                ["200979691001109", None],
            ],
            "last_updated_at": response.json()["updated_at"],
        },
    )
    assert response.status_code == 200
    expected = {"202090441022004": 2, "202090428002008": 1, "200979691001109": None}
    assert response.json()["assignments_inserted"] == 3
    assert response.json()["assignments_hash"] == _plan_hash(expected)
    rows = client.get(f"/api/get_assignments/{uuid.UUID(document_id)}").json()
    assert {r["geo_id"]: r["zone"] for r in rows} == expected


# The same plans and digests as hashAssignments' test in the frontend
# (putUpdateAssignmentsAndVerify.test.ts): change both or neither. The second
# plan's ids sort differently by byte and by locale.
HASH_VECTORS = [
    (
        {"b": None, "vtd:01": 3, "a1": 2, "a": 1},
        "5940bf54ee31f2308c3798c6f8914405e299cd0bb429762b62214b89835c6362",
    ),
    (
        {"Z9": 1, "a-1": 2, "a1": None, "a_1": 5, "vtd:A1": 3, "vtd:a1": 4},
        "c35bdbacd754d1521e7bce3a6eb2b21df9ac2e8f04e9888845f7d607e996e23f",
    ),
    ({}, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
]


@pytest.mark.parametrize("plan, digest", HASH_VECTORS)
def test_plan_hash_matches_frontend_vectors(session, document_id, plan, digest):
    assert _plan_hash(plan) == digest
    if not plan:
        # No row hashes like an empty plan.
        assert assignments_count_and_hash(session, document_id) == (0, digest)
    seed_assignments(session, document_id, plan)
    assert assignments_count_and_hash(session, document_id) == (len(plan), digest)


def test_diff_district_assignments(session, document_id):
    stored = {"a": 1, "b": 2, "c": None, "d": 3}
    seed_assignments(session, document_id, stored)
    assert diff_district_assignments(session, document_id, dict(stored)) == ([], set())
    # a moves from 1 to 2, b is dropped, c gets a zone, e is new and unassigned;
    # d keeps zone 3, so zone 3 stays clean.
    changed, dirty_zones = diff_district_assignments(
        session, document_id, {"a": 2, "c": 4, "d": 3, "e": None}
    )
    assert changed == ["a", "b", "c", "e"]
    assert dirty_zones == {1, 2, 4}


@pytest.mark.parametrize(
    "body, detail",
    [
        (
            {"assignments": [["202090441022004", 1], ["202090441022004", 2]]},
            "Duplicate geo_id",
        ),
        ({"assignments": [["202090441022004", "north"]]}, "Invalid zone 'north'"),
        # Outside a 32-bit integer: the view's cast would fail every later read.
        ({"assignments": [["202090441022004", 2**31]]}, "Invalid zone 2147483648"),
    ],
)
def test_put_assignments_rejects_bad_bodies(client, document_id, body, detail):
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "last_updated_at": datetime.now().astimezone().isoformat(),
            **body,
        },
    )
    assert response.status_code == 400
    assert detail in response.json()["detail"]
    assert client.get(f"/api/get_assignments/{document_id}").json() == []


# simple_geos: vtd:…001 = {…001, …005}, vtd:…002 = {…002, …003, …004}, vtd:…003 = {…006}
P1, P2, P3 = "vtd:000010000001", "vtd:000010000002", "vtd:000010000003"
B = {i: f"00001000000000{i}" for i in range(1, 7)}
VALID_SHATTERED = [[P1, 1], [B[2], 1], [B[3], None], [B[4], 2], [P3, 3]]


def _new_simple_geos_plan(client):
    response = client.post(
        "/api/create_document", json={"districtr_map_slug": "simple_geos"}
    )
    assert response.status_code == 201
    return response.json()["document_id"]


def _put(client, document_id, last_updated_at=None, **body):
    return client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "last_updated_at": last_updated_at
            or datetime.now().astimezone().isoformat(),
            **body,
        },
    )


@pytest.mark.parametrize(
    "assignments, problem",
    [
        ([[P1, 1], [B[1], 1], [B[5], 1]], f"{P1} is saved along with its blocks"),
        ([[B[2], 1], [B[3], None]], f"{P2} is missing 1 of its 3 blocks"),
        ([[P1, 1], ["vtd:999", 2]], "aren't in this map (e.g. vtd:999)"),
    ],
)
def test_put_assignments_rejects_broken_shatters(
    client, simple_shatterable_districtr_map, mock_grid_graph_file, assignments, problem
):
    document_id = _new_simple_geos_plan(client)
    response = _put(client, document_id, assignments=assignments)
    assert response.status_code == 422
    assert problem in response.json()["detail"]


def test_put_assignments_shatter_check_on_edits(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    document_id = _new_simple_geos_plan(client)
    response = _put(client, document_id, assignments=VALID_SHATTERED)
    assert response.status_code == 200, response.json()
    saved_at = response.json()["updated_at"]

    # Dropping one block of a shattered parent is refused, and rolls back.
    response = _put(
        client, document_id, saved_at, assignments=VALID_SHATTERED[:3] + [[P3, 3]]
    )
    assert response.status_code == 422
    assert f"{P2} is missing 1 of its 3 blocks" in response.json()["detail"]
    rows = client.get(f"/api/get_assignments/{document_id}").json()
    assert B[4] in {r["geo_id"] for r in rows}

    # Healing (the parent back, its blocks gone) is fine.
    response = _put(
        client,
        document_id,
        saved_at,
        assignments=[[P1, 1], [P2, 2], [P3, 3]],
    )
    assert response.status_code == 200, response.json()

    # So is shattering P1, if every block comes along.
    response = _put(
        client,
        document_id,
        response.json()["updated_at"],
        assignments=[[B[1], 1], [B[5], None], [P2, 2], [P3, 3]],
    )
    assert response.status_code == 200, response.json()


def test_put_assignments_broken_elsewhere_still_saves(
    client, session, simple_shatterable_districtr_map, mock_grid_graph_file
):
    document_id = _new_simple_geos_plan(client)
    # P2 was stored with one of its three blocks missing, before saves checked.
    broken = [[P1, 1], [B[2], 1], [B[3], None]]
    seed_assignments(session, document_id, broken)

    # An edit that leaves P2 alone saves.
    response = _put(client, document_id, assignments=broken + [[P3, 3]])
    assert response.status_code == 200, response.json()

    # An edit to one of P2's blocks is refused until P2 is whole.
    response = _put(
        client,
        document_id,
        response.json()["updated_at"],
        assignments=[[P1, 1], [B[2], 2], [B[3], None], [P3, 3]],
    )
    assert response.status_code == 422
    assert f"{P2} is missing 1 of its 3 blocks" in response.json()["detail"]


def test_put_assignments_conflict(client, document_no_gerrydb_pop):
    document_id = document_no_gerrydb_pop
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [["202090441022004", 1]],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [["202090441022004", 1]],
            "last_updated_at": "1970-01-01T00:00:00.000000Z",
        },
    )
    assert response.status_code == 409
    assert (
        response.json().get("detail")
        == "Document has been updated since the last update"
    )
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [["202090441022004", 1]],
            "last_updated_at": datetime.now().astimezone().isoformat(),
            "overwrite": True,
        },
    )
    assert response.status_code == 200


def test_put_assignments_nulls(client, document_id):
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [
                ["202090441022004", 1],
                ["202090428002008", 1],
                ["200979691001108", None],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    data = response.json()
    assert data.get("assignments_inserted") == 3
    assert data.get("updated_at") is not None


def test_put_assignments_twice(client, document_id):
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [
                ["202090441022004", 0],
                ["200979691001108", 0],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    data = response.json()
    assert data.get("assignments_inserted") == 2
    assert data.get("updated_at") is not None

    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [
                ["202090441022004", 1],
                ["200979691001108", 1],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    assert data.get("assignments_inserted") == 2
    assert data.get("updated_at") is not None
    # Check that the assignments were updated and not insertedpytest -v tests/test_main.py::test_patch_reset_assignments
    doc_uuid = str(uuid.UUID(document_id))
    response = client.get(f"/api/get_assignments/{doc_uuid}")
    assert response.status_code == 200
    data = response.json()
    assert data is not None
    # get_assignments has no ORDER BY, so compare as a mapping.
    assert {r["geo_id"]: r["zone"] for r in data} == {
        "202090441022004": 1,
        "200979691001108": 1,
    }


def test_patch_reset_assignments(client, document_id):
    test_put_assignments(client, document_id)
    response = client.patch(f"/api/assignments/{document_id}/reset")
    assert response.status_code == 200
    assignments = client.get(f"/api/get_assignments/{document_id}")
    assert assignments.status_code == 200
    assert len(assignments.json()) == 0


def test_stress_cleanup_deletes_the_plan(client, session, document_id):
    from stress_test.seed import delete_documents

    test_put_assignments(client, document_id)
    assert delete_documents(session, [document_id]) == 1
    left = session.execute(
        text(
            "SELECT count(*) FROM document.document_assignments WHERE document_id = :doc"
        ),
        {"doc": document_id},
    ).scalar()
    assert left == 0


def test_list_gerydb_views(client, districtr_maps):
    response = client.get("/api/gerrydb/views")
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 4


def test_list_gerydb_views_limit(client, districtr_maps):
    response = client.get("/api/gerrydb/views?limit=0")
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 0


def test_list_gerydb_views_offset(client, districtr_maps):
    response = client.get("/api/gerrydb/views?offset=1")
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 3


def test_list_gerydb_views_offset_and_limit(client, districtr_maps):
    response = client.get("/api/gerrydb/views?offset=1&limit=1")
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 1


@pytest.fixture(name="map_group_two")
def map_group_two_fixture(session: Session):
    create_map_group(session=session, group_name="Map Group Two", slug="map_group_two")
    return "map_group_two"


@pytest.fixture(name="districtr_maps_diff_group")
def districtr_map_diff_group_fixtures(
    session: Session, map_group_two: str, ks_demo_view_census_blocks_districtrmap
):
    for i in range(4):
        create_districtr_map(
            session=session,
            name=f"Districtr map {i}",
            districtr_map_slug=f"districtr_map_{i}",
            gerrydb_table_name=f"districtr_map_{i}",
            parent_layer=GERRY_DB_FIXTURE_NAME,
            group_slug=map_group_two,
        )
    session.commit()


def test_list_gerydb_views_diff_map_group(client, districtr_maps_diff_group):
    response = client.get("/api/gerrydb/views?group=map_group_two")
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 4


@pytest.fixture(name="districtr_maps_soft_deleted")
def districtr_map_soft_deleted_fixture(
    session: Session, ks_demo_view_census_blocks_districtrmap: None
):
    for i in range(2):
        create_districtr_map(
            session=session,
            name=f"Districtr map {i}",
            districtr_map_slug=f"districtr_map_{i}",
            gerrydb_table_name=f"districtr_map_{i}",
            parent_layer=GERRY_DB_FIXTURE_NAME,
            visibility=bool(
                i
            ),  # Should have one hidden (index 0) and one visible (index 1)
            group_slug="states",
        )
    session.commit()


def test_list_gerydb_views_soft_deleted_map(
    client, session, districtr_maps_soft_deleted
):
    response = client.get("/api/gerrydb/views")
    assert response.status_code == 200
    data = response.json()
    # One hidden from `districtr_maps_soft_deleted`
    # One visible from `districtr_maps_soft_deleted`
    assert len(data) == 1

    # Check that the hidden map is there
    stmt = text("SELECT * FROM districtrmap WHERE not visible")
    result = session.execute(stmt).one()
    assert result is not None
    assert not result.visible
    assert data[0]["name"] == "Districtr map 1"


def test_debug_modules_includes_invisible(client, districtr_maps_soft_deleted):
    response = client.get("/_debug/modules")
    assert response.status_code == 200
    data = response.json()
    assert data["count"] == len(data["modules"])

    by_name = {m["name"]: m for m in data["modules"]}
    assert by_name["Districtr map 0"]["visible"] is False
    assert by_name["Districtr map 1"]["visible"] is True
    for module in data["modules"]:
        assert set(module.keys()) == {
            "districtr_map_slug",
            "name",
            "visible",
            "map_type",
            "num_districts",
            "num_districts_modifiable",
            "elections",
            "demographic_columns",
        }


def test_debug_modules_demographic_columns(client, request):
    request.getfixturevalue(GERRY_DB_TOTPOP_FIXTURE_NAME)
    response = client.get("/_debug/modules")
    assert response.status_code == 200
    (module,) = [
        m
        for m in response.json()["modules"]
        if m["name"] == "DistrictMap with TOTPOP view"
    ]
    assert module["elections"] == []
    assert sorted(module["demographic_columns"]) == [
        "amin_pop_20",
        "asian_nhpi_pop_20",
        "bpop_20",
        "hpop_20",
        "white_pop_20",
    ]


def test_debug_modules_election_derivation():
    # No gerrydb fixture carries election columns, so the derivation rules
    # are checked directly against the column-name conventions.
    columns = ["pres_2020_dem", "pres_2020_rep", "total_pop_20", "hpop_20"]
    assert elections_from_columns(columns) == ["pres_2020"]
    assert demographic_columns_from_columns(columns) == ["hpop_20"]


@pytest.fixture(name=GERRY_DB_TOTPOP_FIXTURE_NAME)
def ks_demo_view_census_blocks_summary_stats(session: Session):
    layer = GERRY_DB_TOTPOP_FIXTURE_NAME
    result = subprocess.run(
        args=[
            "ogr2ogr",
            "-f",
            "PostgreSQL",
            OGR2OGR_PG_CONNECTION_STRING,
            FIXTURES_PATH / "gerrydb" / f"{layer}.geojson",
            "-lco",
            "OVERWRITE=yes",
            "-nln",
            f"{GERRY_DB_SCHEMA}.{layer}",
        ],
    )

    upsert_query = text("""
        INSERT INTO gerrydbtable (uuid, name, updated_at)
        VALUES (gen_random_uuid(), :name, now())
        ON CONFLICT (name)
        DO UPDATE SET
            updated_at = now()
    """)

    session.connection().execute(upsert_query, {"name": layer})

    create_districtr_map(
        session=session,
        name="DistrictMap with TOTPOP view",
        parent_layer=layer,
        districtr_map_slug=layer,
        gerrydb_table_name=layer,
    )

    session.commit()

    if result.returncode != 0:
        print(f"ogr2ogr failed. Got {result}")
        raise ValueError(f"ogr2ogr failed with return code {result.returncode}")


@pytest.fixture(name=GERRY_DB_VAP_FIXTURE_NAME)
def ks_demo_view_census_blocks_summary_stats_vap(session: Session):
    layer = GERRY_DB_VAP_FIXTURE_NAME
    result = subprocess.run(
        args=[
            "ogr2ogr",
            "-f",
            "PostgreSQL",
            OGR2OGR_PG_CONNECTION_STRING,
            FIXTURES_PATH / "gerrydb" / f"{layer}.geojson",
            "-lco",
            "OVERWRITE=yes",
            "-nln",
            f"{GERRY_DB_SCHEMA}.{layer}",
        ],
    )

    upsert_query = text("""
        INSERT INTO gerrydbtable (uuid, name, updated_at)
        VALUES (gen_random_uuid(), :name, now())
        ON CONFLICT (name)
        DO UPDATE SET
            updated_at = now()
    """)

    session.connection().execute(upsert_query, {"name": layer})

    create_districtr_map(
        session=session,
        name="DistrictMap with VAP view",
        parent_layer=layer,
        districtr_map_slug=layer,
        gerrydb_table_name=layer,
    )
    session.commit()

    if result.returncode != 0:
        print(f"ogr2ogr failed. Got {result}")
        raise ValueError(f"ogr2ogr failed with return code {result.returncode}")


@pytest.fixture(name=GERRY_DB_ALL_FIXTURE_NAME)
def ks_demo_view_census_blocks_summary_stats_all_stats(session: Session):
    layer = GERRY_DB_ALL_FIXTURE_NAME
    result = subprocess.run(
        args=[
            "ogr2ogr",
            "-f",
            "PostgreSQL",
            OGR2OGR_PG_CONNECTION_STRING,
            FIXTURES_PATH / "gerrydb" / f"{layer}.geojson",
            "-lco",
            "OVERWRITE=yes",
            "-nln",
            f"{GERRY_DB_SCHEMA}.{layer}",
        ],
    )

    upsert_query = text("""
        INSERT INTO gerrydbtable (uuid, name, updated_at)
        VALUES (gen_random_uuid(), :name, now())
        ON CONFLICT (name)
        DO UPDATE SET
            updated_at = now()
    """)

    session.connection().execute(upsert_query, {"name": layer})

    create_districtr_map(
        session=session,
        name="DistrictMap with TOTPOP AND VAP view",
        parent_layer=layer,
        districtr_map_slug=layer,
        gerrydb_table_name=layer,
        num_districts=4,
        num_districts_modifiable=True,
    )
    session.commit()

    if result.returncode != 0:
        print(f"ogr2ogr failed. Got {result}")
        raise ValueError(f"ogr2ogr failed with return code {result.returncode}")


@pytest.fixture(name="ks_demo_all_stats_fixed_num_districts_map")
def ks_demo_all_stats_fixed_num_districts_map_fixture(
    session: Session, ks_demo_view_census_blocks_summary_stats_all_stats
):
    """Map with same layer as all_stats but num_districts_modifiable=False."""
    create_districtr_map(
        session=session,
        name="DistrictMap fixed num districts",
        parent_layer=GERRY_DB_ALL_FIXTURE_NAME,
        districtr_map_slug=GERRY_DB_ALL_STATS_FIXED_NUM_DISTRICTS_SLUG,
        gerrydb_table_name=GERRY_DB_ALL_FIXTURE_NAME,
        num_districts=4,
        num_districts_modifiable=False,
    )
    session.commit()


@pytest.fixture(name="document_id_fixed_num_districts")
def document_id_fixed_num_districts_fixture(
    client, ks_demo_all_stats_fixed_num_districts_map
):
    """Document whose map has num_districts_modifiable=False."""
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_ALL_STATS_FIXED_NUM_DISTRICTS_SLUG,
        },
    )
    return response.json()["document_id"]


def test_change_colors(
    client, document_id_all_stats, ks_demo_view_census_blocks_summary_stats_all_stats
):
    response = client.patch(
        f"/api/document/{document_id_all_stats}/update_colors",
        json=["#FF0001", "#FF0002", "#FF0003", "#FF0004"],
    )

    assert response.status_code == 200
    assert "colors" in response.json()
    assert response.json()["colors"] == ["#FF0001", "#FF0002", "#FF0003", "#FF0004"]


def test_change_colors_error(
    client, document_id_all_stats, ks_demo_view_census_blocks_summary_stats_all_stats
):
    response = client.patch(
        f"/api/document/{document_id_all_stats}/update_colors", json=["#FF0001"]
    )

    assert response.status_code == 400
    assert "detail" in response.json()
    assert (
        response.json()["detail"]
        == "Number of colors provided (1) does not match number of zones (4)"
    )


def test_update_districtrmap_metadata(client, document_id):
    metadata_payload = {
        "name": "Test Map",
        "tags": ["test", "map"],
        "description": "This is a test metadata entry",
        "event_id": "1234",
    }

    response = client.put(
        f"/api/document/{document_id}/metadata", json=metadata_payload
    )

    assert response.status_code == 200


def test_update_districtrmap_metadata_with_bad_metadata(client, document_id):
    response = client.put(
        f"/api/document/{document_id}/metadata",
        json={
            "name": "Test Map",  # Good metadata
            "bad_user": "injecting huge payload",  # Bad metadata
        },
    )
    assert response.status_code == 200

    response = client.get(f"/api/document/{document_id}")
    assert response.status_code == 200
    document = response.json()
    assert "bad_user" not in document["map_metadata"]


def test_group_data(client, session: Session):
    group_slug = "map_group_two"
    create_map_group(session=session, group_name="Map Group Two", slug=group_slug)
    response = client.get(f"/api/group/{group_slug}")
    assert response.json().get("name") == "Map Group Two"


def test_new_document_from_block_assignments(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000002", "2"],
                ["000010000000003", "2"],
                ["000010000000004", "2"],
                ["000010000000005", "1"],
                ["000010000000006", "3"],
            ],
        },
    )
    data = response.json()
    assert (
        response.status_code == 201
    ), f"Unexpected result: {response.status_code} {data.get('detail')}"
    document_id = data.get("document_id", None)
    assert document_id
    assert isinstance(uuid.UUID(document_id), uuid.UUID)
    assert data.get("districtr_map_slug") == "simple_geos"
    # All parent geoids are inferrable
    assert data.get("inserted_assignments") == 3


def test_new_document_from_block_assignments_no_matched_parents(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000002", "2"],
                ["000010000000003", "1"],
                ["000010000000004", "2"],
                ["000010000000005", "2"],
                ["000010000000006", "1"],
            ],
        },
    )
    data = response.json()
    assert (
        response.status_code == 201
    ), f"Unexpected result: {response.status_code} {data.get('detail')}"
    document_id = data.get("document_id", None)
    assert document_id
    assert isinstance(uuid.UUID(document_id), uuid.UUID)
    assert data.get("districtr_map_slug") == "simple_geos"
    # No parent geoids are inferrable
    assert data.get("inserted_assignments") == 6


def test_new_document_from_block_assignments_no_data(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [],
        },
    )
    data = response.json()
    assert (
        response.status_code == 201
    ), f"Unexpected result: {response.status_code} {data.get('detail')}"
    document_id = data.get("document_id", None)
    assert document_id
    assert isinstance(uuid.UUID(document_id), uuid.UUID)
    assert data.get("districtr_map_slug") == "simple_geos"
    # No parent geoids are inferrable
    assert data.get("inserted_assignments") == 0


def test_new_document_from_block_assignments_some_matched_parents(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000002", "2"],
                ["000010000000003", "1"],
                ["000010000000004", "2"],
                ["000010000000005", "1"],
                ["000010000000006", "3"],
            ],
        },
    )
    data = response.json()
    assert (
        response.status_code == 201
    ), f"Unexpected result: {response.status_code} {data.get('detail')}"
    document_id = data.get("document_id", None)
    assert document_id
    assert isinstance(uuid.UUID(document_id), uuid.UUID)
    assert data.get("districtr_map_slug") == "simple_geos"
    # Some parent geoids are inferrable
    assert data.get("inserted_assignments") == 5


def test_new_document_from_block_assignments_some_nulls(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000002", ""],
                ["000010000000003", "1"],
                ["000010000000004", ""],
                ["000010000000005", "1"],
                ["000010000000006", "3"],
            ],
        },
    )
    data = response.json()
    assert (
        response.status_code == 201
    ), f"Unexpected result: {response.status_code} {data.get('detail')}"
    document_id = data.get("document_id", None)
    assert document_id
    assert isinstance(uuid.UUID(document_id), uuid.UUID)
    assert data.get("districtr_map_slug") == "simple_geos"
    # Assigned: 001→1, 003→1, 005→1, 006→3 (002 and 004 empty, skipped).
    # A={001,005} all zone 1 → healed to A. C={006} zone 3 → healed to C.
    # B={002,003,004}: only 003 assigned → 002 and 004 filled as null.
    # Result: A, C, 003, 002(null), 004(null) = 5 rows.
    assert data.get("inserted_assignments") == 5


def test_new_document_from_block_assignments_some_null_geoids(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000002", ""],
                ["", "1"],
                ["", ""],
                ["000010000000005", "1"],
                ["000010000000006", "3"],
            ],
        },
    )
    data = response.json()
    assert (
        response.status_code == 201
    ), f"Unexpected result: {response.status_code} {data.get('detail')}"
    document_id = data.get("document_id", None)
    assert document_id
    assert isinstance(uuid.UUID(document_id), uuid.UUID)
    assert data.get("districtr_map_slug") == "simple_geos"
    # Empty geo_ids (rows 3-4) are skipped. Empty string zone ("") is a valid label
    # remapped to an integer slot, so row 2 is inserted. Healing/fill on the
    # shatterable map produces 5 total rows.
    assert data.get("inserted_assignments") == 5


def test_new_document_from_block_assignments_non_integer_mapping(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    # String zone labels are remapped to integer slots by the backend.
    # "My zone 1" → 1, "My zone 3" → 2 (2 labels, num_districts=3, no error).
    # 001, 003, 005 → zone 1; 006 → zone 2; 002, 004 unassigned.
    # _heal_or_fill: A={001,005} all zone 1 → healed; C={006} sole child zone 2 → healed;
    # B={002,003,004}: 003=zone1, 002+004 missing → filled null.
    # Result: A(1), C(2), 003(1), 002(null), 004(null) = 5 rows.
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "My zone 1"],
                ["000010000000002", ""],
                ["000010000000003", "My zone 1"],
                ["000010000000004", ""],
                ["000010000000005", "My zone 1"],
                ["000010000000006", "My zone 3"],
            ],
        },
    )
    data = response.json()
    assert (
        response.status_code == 201
    ), f"Unexpected result: {response.status_code} {data.get('detail')}"
    assert data.get("inserted_assignments") == 5


def test_zone_label_remapping_returned_and_excludes_numeric(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    # Non-numeric string labels should appear in zone_label_remapping.
    # Numeric labels ("1") must NOT appear — they are parsed directly.
    # Empty string zones are remapped but keyed as "" in the dict.
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "My zone 1"],
                ["000010000000003", "My zone 1"],
                ["000010000000005", "My zone 1"],
                ["000010000000006", "My zone 3"],
            ],
        },
    )
    data = response.json()
    assert response.status_code == 201, data.get("detail")
    remapping = data.get("zone_label_remapping", {})
    assert "My zone 1" in remapping
    assert "My zone 3" in remapping
    assert isinstance(remapping["My zone 1"], int)
    assert isinstance(remapping["My zone 3"], int)
    # Numeric labels must not appear in remapping
    assert "1" not in remapping
    assert "3" not in remapping


def test_zone_label_remapping_returned_and_excludes_numeric_with_out_of_bounds(
    client, simple_shatterable_fixed_districtr_map, mock_grid_graph_file
):
    # On a fixed-districts map: zone "1" is in-bounds (num_districts=3) — must
    # NOT appear in remapping. Zone "5" exceeds num_districts=3, so it gets
    # reassigned — must appear.
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos_fixed",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000003", "1"],
                ["000010000000006", "5"],
            ],
        },
    )
    data = response.json()
    assert response.status_code == 201, data.get("detail")
    remapping = data.get("zone_label_remapping", {})
    assert "5" in remapping
    assert remapping["5"] != 5
    assert "1" not in remapping


def test_out_of_bounds_zone_accepted_on_modifiable_map(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    # On a modifiable map, zone "5" beyond the default num_districts=3 is kept
    # as-is (no remapping) and the document's num_districts grows to match.
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000003", "1"],
                ["000010000000006", "5"],
            ],
        },
    )
    data = response.json()
    assert response.status_code == 201, data.get("detail")
    assert data.get("zone_label_remapping", {}) == {}
    assert data["num_districts"] == 5


def test_zone_label_remapping_excludes_labels_with_no_valid_geoids(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    # A non-numeric label that maps only to unknown geo_ids must not appear
    # in zone_label_remapping — it was remapped but never actually used.
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "Valid label"],
                ["999990000000099", "Ghost label"],  # unknown geo_id, skipped
            ],
        },
    )
    data = response.json()
    assert response.status_code == 201, data.get("detail")
    remapping = data.get("zone_label_remapping", {})
    assert "Valid label" in remapping
    assert "Ghost label" not in remapping


def test_zone_label_remapping_blank_label(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    # Empty string zone labels are included in zone_label_remapping keyed as "".
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000003", ""],
                ["000010000000005", "1"],
                ["000010000000006", "3"],
            ],
        },
    )
    data = response.json()
    assert response.status_code == 201, data.get("detail")
    remapping = data.get("zone_label_remapping", {})
    assert "" in remapping
    assert isinstance(remapping[""], int)


def test_new_document_from_block_assignments_too_many_unique_zones(
    client, simple_shatterable_fixed_districtr_map, mock_grid_graph_file
):
    # 5 distinct zones with num_districts=3 on a fixed map → ValueError → 422.
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos_fixed",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000002", "2"],
                ["000010000000003", "3"],
                ["000010000000004", "4"],
                ["000010000000005", "1"],
                ["000010000000006", "5"],
            ],
        },
    )
    assert response.status_code == 422


def test_fixed_map_without_num_districts_raises(
    client, session, simple_shatterable_districtr_map, mock_grid_graph_file
):
    # A fixed-district map with num_districts=NULL is broken data; uploading
    # assignments to it must fail loudly rather than silently uncapping zones.
    create_districtr_map(
        session,
        name="Broken fixed map",
        districtr_map_slug="simple_geos_broken",
        gerrydb_table_name="simple_geos",
        num_districts=None,
        num_districts_modifiable=False,
        parent_layer="simple_parent_geos",
        child_layer="simple_child_geos",
    )
    session.commit()
    with pytest.raises(RuntimeError, match="num_districts is NULL"):
        client.post(
            "/api/create_document",
            json={
                "districtr_map_slug": "simple_geos_broken",
                "assignments": [["000010000000001", "1"]],
            },
        )


def test_partial_plan_keeps_default_num_districts_on_modifiable_map(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    # A partial plan using fewer zones than the map's default (num_districts=3)
    # must not shrink the document's district count below that default.
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000003", "2"],
            ],
        },
    )
    data = response.json()
    assert response.status_code == 201, data.get("detail")
    assert data["num_districts"] == 3


def test_outlier_zone_label_remapped_on_modifiable_map(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    # A lone accidental label ('196' on a default-3 map) is remapped instead of
    # inflating the district count; the original label is reported so it can be
    # preserved as a district comment.
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000003", "196"],
            ],
        },
    )
    data = response.json()
    assert response.status_code == 201, data.get("detail")
    assert data["num_districts"] == 3
    remapping = data.get("zone_label_remapping", {})
    assert "196" in remapping
    assert remapping["196"] <= 3


def test_many_unique_zones_accepted_on_modifiable_map(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    # 5 distinct zones exceed the modifiable map's default num_districts=3;
    # the upload succeeds and the document's num_districts follows the CSV.
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000002", "2"],
                ["000010000000003", "3"],
                ["000010000000004", "4"],
                ["000010000000005", "1"],
                ["000010000000006", "5"],
            ],
        },
    )
    data = response.json()
    assert response.status_code == 201, data.get("detail")
    assert data["num_districts"] == 5


def test_new_document_from_block_assignments_no_children(
    client, ks_demo_view_census_blocks_districtrmap, mock_grid_graph_file
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "ks_demo_view_census_blocks",
            "assignments": [
                ["202090441022004", "1"],
                ["202090428002008", "1"],
                ["202090443032011", "2"],
                ["200979691001108", "3"],
            ],
        },
    )
    data = response.json()
    assert (
        response.status_code == 201
    ), f"Unexpected result: {response.status_code} {data.get('detail')}"
    document_id = data.get("document_id", None)
    assert document_id
    assert isinstance(uuid.UUID(document_id), uuid.UUID)
    assert data.get("districtr_map_slug") == "ks_demo_view_census_blocks"
    assert data.get("inserted_assignments") == 4


def test_new_document_from_block_assignments_duplicate_blocks_in_input(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000001", "1"],  # Dupe!
                ["000010000000002", "2"],
                ["000010000000003", "1"],
                ["000010000000004", "2"],
                ["000010000000005", "2"],
                ["000010000000006", "1"],
            ],
        },
    )
    data = response.json()
    detail = data.get("detail")
    assert (
        response.status_code == 400
    ), f"Unexpected result: {response.status_code} {detail}"
    assert (
        detail == "Duplicate geoids found in input data. Ensure all geoids are unique"
    )


def test_new_document_from_block_assignments_unknown_geoids_skipped(
    client, simple_shatterable_districtr_map, mock_grid_graph_file
):
    # Block geoids not present in the map graph are returned in skipped_geo_ids
    # rather than causing an error. This covers the case where a CSV contains
    # valid-looking block geoids from a different state or geography.
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "simple_geos",
            "assignments": [
                ["000010000000001", "1"],
                ["000010000000003", "1"],
                ["000010000000005", "1"],
                ["999990000000001", "1"],  # valid block format, not in graph
                ["999990000000002", "2"],  # valid block format, not in graph
            ],
        },
    )
    data = response.json()
    assert (
        response.status_code == 201
    ), f"Unexpected result: {response.status_code} {data.get('detail')}"
    skipped = data.get("skipped_geo_ids", [])
    assert "999990000000001" in skipped
    assert "999990000000002" in skipped
    assert len(skipped) == 2


def test_document_list(
    client, session: Session, document_id_total_vap, document_id_all_stats
):
    public_ids = [
        _public_id_of(client, document_id_all_stats),
        _public_id_of(client, document_id_total_vap),
    ]
    curated = "&".join(f"ids={i}" for i in public_ids)

    # A curated lookup returns exactly the maps named, in that order...
    response = client.get(f"/api/documents/list?{curated}")
    assert response.status_code == 200
    assert [d["public_id"] for d in response.json()] == public_ids
    # ...and pages through them.
    page = client.get(f"/api/documents/list?{curated}&offset=1&limit=1").json()
    assert [d["public_id"] for d in page] == public_ids[1:]

    # Submit the map to a portal: a portal gallery lists its finished
    # submissions (the frozen clone).
    response = client.put(
        f"/api/document/{document_id_total_vap}/metadata",
        json={"name": "Test Map", "tags": ["test"], "draft_status": "ready_to_share"},
    )
    assert response.status_code == 200
    from app.submissions.models import FormConfig

    session.add(
        FormConfig(
            portal_id="test-portal",
            name="Test portal",
            fields=["title", "comment"],
            required_fields=[],
        )
    )
    session.commit()
    response = client.post(
        "/api/submissions",
        json={
            "portal_id": "test-portal",
            "fields": {"title": "Test Comment", "comment": "Some content."},
            "map_ref": document_id_total_vap,
            "turnstile_token": "test_token",
        },
    )
    assert response.status_code == 201, response.json()
    data = client.get("/api/documents/list?portal_id=test-portal").json()
    assert len(data) == 1
    assert "test" in data[0]["map_metadata"]["tags"]


@pytest.mark.parametrize(
    "query",
    [
        "",  # no unfiltered listing
        "ids=1&portal_id=p",  # one mode at a time
        "&".join(f"ids={i}" for i in range(1, 52)),  # curated caps at 50
        "portal_id=p&include_hidden=true",  # hidden maps never list by portal
        "portal_id=p&draft_status=scratch",  # scratch maps are never listed
    ],
)
def test_document_list_rejects_unbounded_queries(client, query):
    assert client.get(f"/api/documents/list?{query}").status_code == 422


def test_document_list_metadata_tags_are_not_a_gallery_mechanism(
    client, document_id_total_vap
):
    # Design decision: a map enters a portal gallery only through a
    # submission. Metadata tags are display-only annotations, and a slug that
    # matches one must not list the map.
    response = client.put(
        f"/api/document/{document_id_total_vap}/metadata",
        json={"tags": ["workshop"], "draft_status": "in_progress"},
    )
    assert response.status_code == 200
    response = client.get("/api/documents/list?portal_id=workshop")
    assert response.status_code == 200
    assert response.json() == []

    # The partial metadata update must not wipe sibling keys (dev's merge
    # semantics, which the draft-status flows depend on).
    response = client.put(
        f"/api/document/{document_id_total_vap}/metadata",
        json={"draft_status": "ready_to_share"},
    )
    assert response.status_code == 200
    listed = client.get(
        f"/api/documents/list?ids={_public_id_of(client, document_id_total_vap)}"
    ).json()
    assert listed[0]["map_metadata"]["tags"] == ["workshop"]
    assert listed[0]["map_metadata"]["draft_status"] == "ready_to_share"


def _public_id_of(client, document_id):
    return client.get(f"/api/document/{document_id}").json()["public_id"]


def test_get_district_unions(client, document_id_total_vap):
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_total_vap,
            "assignments": [
                ["202090441022004", 1],
                ["202090428002008", 1],
                ["200979691001108", 2],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    response = client.get(f"/api/document/{document_id_total_vap}/stats")
    assert response.status_code == 200
    data = response.json()
    assert data.get("type") == "FeatureCollection"
    features = data.get("features", [])
    # 2 assigned zones + 1 unassigned feature (null geometry)
    assert len(features) == 3
    assigned_features = [
        f for f in features if f.get("properties", {}).get("zone") is not None
    ]
    unassigned_features = [
        f for f in features if f.get("properties", {}).get("zone") is None
    ]
    assert len(assigned_features) == 2
    assert len(unassigned_features) == 1
    assert assigned_features[0].get("geometry") is not None
    assert isinstance(assigned_features[0].get("geometry"), dict)
    assert assigned_features[0]["properties"].get("demographic_data")
    assert assigned_features[0]["properties"].get("updated_at")
    assert unassigned_features[0].get("geometry") is None
    assert unassigned_features[0]["properties"].get("demographic_data") is not None
    # update assignments to re-generate stats
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_total_vap,
            "assignments": [
                ["200979691001108", 1],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    response = client.get(f"/api/document/{document_id_total_vap}/stats")
    assert response.status_code == 200
    data = response.json()
    features = data.get("features", [])
    # 1 assigned zone + 1 unassigned feature
    assert len(features) == 2

    # get with public id
    document_info = client.get(f"/api/document/{document_id_total_vap}")
    response = client.get(
        f"/api/document/{document_info.json().get('public_id')}/stats"
    )
    assert response.status_code == 200
    data = response.json()
    features = data.get("features", [])
    assert len(features) == 2


@pytest.fixture
def stats_lock_winner(client, engine, document_id_total_vap, monkeypatch):
    """A cold document plus a stand-in winner holding its rebuild lock."""
    monkeypatch.setattr("app.utils.STATS_LOCK_POLL_SECONDS", 0.05)
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_total_vap,
            "assignments": [["202090441022004", 1]],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    public_id = client.get(f"/api/document/{document_id_total_vap}").json()["public_id"]
    winner = engine.connect()
    winner.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": public_id})
    yield winner
    winner.close()


def test_district_unions_lock_loser_waits_for_winner(
    client, session, document_id_total_vap, stats_lock_winner
):
    """A rebuild-lock loser waits for the winner instead of 504ing at 15s."""
    threading.Timer(0.5, stats_lock_winner.close).start()
    # A blocking pg_advisory_xact_lock would 504 on this.
    session.execute(text("SET LOCAL lock_timeout = '100ms'"))

    start = time.monotonic()
    response = client.get(f"/api/document/{document_id_total_vap}/stats")
    assert response.status_code == 200
    assert time.monotonic() - start >= 0.5, "loser didn't wait for the winner"
    assert len(response.json()["features"]) == 2  # zone 1 + unassigned


def test_district_unions_lock_loser_gives_up_at_deadline(
    client, document_id_total_vap, stats_lock_winner, monkeypatch
):
    """Past the deadline the loser 504s rather than start a duplicate union."""
    monkeypatch.setattr("app.utils.STATS_LOCK_WAIT_SECONDS", 0.2)
    response = client.get(f"/api/document/{document_id_total_vap}/stats")
    assert response.status_code == 504


def test_reading_cached_district_unions_marks_them_read_once_a_day(
    client, session, document_id_total_vap
):
    """A cache-hit read bumps the rows' updated_at when it is over a day old,
    which keeps the plan out of the nightly eviction, and never touches the
    document's updated_at (the save-conflict timestamp)."""
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_total_vap,
            "assignments": [["202090441022004", 1]],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200
    url = f"/api/document/{document_id_total_vap}/stats"
    assert client.get(url).status_code == 200

    def stamps():
        session.expire_all()
        return session.execute(
            text(
                "SELECT (SELECT max(now() - updated_at) FROM document.district_unions "
                "WHERE document_id = :d), "
                "(SELECT updated_at FROM document.document WHERE document_id = :d)"
            ),
            {"d": document_id_total_vap},
        ).one()

    def age_rows(interval):
        session.execute(
            text(
                "UPDATE document.district_unions SET updated_at = now() - "
                f"interval '{interval}' WHERE document_id = :d"
            ),
            {"d": document_id_total_vap},
        )
        session.commit()

    _, doc_updated_at = stamps()

    age_rows("2 hours")  # read today already: left alone
    assert client.get(url).status_code == 200
    assert stamps()[0] >= timedelta(hours=2)

    age_rows("2 days")
    assert client.get(url).status_code == 200
    age, doc_updated_at_after = stamps()
    assert age < timedelta(hours=1)
    assert doc_updated_at_after == doc_updated_at


def test_district_unions_dirty_zone_eviction(client, session, document_id_total_vap):
    """Touching one zone leaves another zone's cached row in place.

    Validates the optimistic-eviction path in PUT /api/assignments: only the
    rows for zones whose membership actually changed (and the unassigned
    aggregate, since it depends on the sum across all zones) get dropped
    from document.district_unions.
    """
    # Seed: two zones, two cached rows.
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_total_vap,
            "assignments": [
                ["202090441022004", 1],
                ["200979691001108", 2],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert response.status_code == 200

    response = client.get(f"/api/document/{document_id_total_vap}/stats")
    assert response.status_code == 200
    initial = {
        f["properties"]["zone"]: f["properties"]["updated_at"]
        for f in response.json()["features"]
        if f["properties"]["zone"] is not None
    }
    assert set(initial.keys()) == {1, 2}

    # Cached rows by zone -> row id. NOW() is frozen for the test, so
    # updated_at can't tell a surviving row from a rebuilt one; the id can.
    def cached_rows():
        return dict(
            session.execute(
                text(
                    "SELECT zone, id FROM document.district_unions "
                    "WHERE document_id = :doc"
                ),
                {"doc": document_id_total_vap},
            ).all()
        )

    rows_before = cached_rows()
    assert set(rows_before) == {1, 2, None}

    # Re-write the SAME mapping. No zone is dirty → no rows should be
    # rebuilt → both cached updated_at timestamps must survive.
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_total_vap,
            "assignments": [
                ["202090441022004", 1],
                ["200979691001108", 2],
            ],
            "last_updated_at": response.json()["features"][0]["properties"][
                "updated_at"
            ],
            "overwrite": True,
        },
    )
    assert response.status_code == 200
    assert cached_rows() == rows_before, "no-op write must not evict any row"
    response = client.get(f"/api/document/{document_id_total_vap}/stats")
    same = {
        f["properties"]["zone"]: f["properties"]["updated_at"]
        for f in response.json()["features"]
        if f["properties"]["zone"] is not None
    }
    assert same == initial, "no-op write must not evict any cached zone"

    # Move a geo_id out of zone 1 into a fresh zone 3. Zone 1 changed, zone
    # 3 is new — both should be (re)built. Zone 2's row should be untouched.
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_total_vap,
            "assignments": [
                ["202090441022004", 3],
                ["200979691001108", 2],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
            "overwrite": True,
        },
    )
    assert response.status_code == 200
    # Zones 1 and 3 changed, and the unassigned row depends on every zone:
    # only zone 2's row is left, and it is the same row.
    assert cached_rows() == {2: rows_before[2]}
    response = client.get(f"/api/document/{document_id_total_vap}/stats")
    after = {
        f["properties"]["zone"]: f["properties"]["updated_at"]
        for f in response.json()["features"]
        if f["properties"]["zone"] is not None
    }
    assert set(after.keys()) == {2, 3}
    assert after[2] == initial[2], "zone 2 was not touched; its cache row must survive"


@pytest.fixture
def evaluation_metric_counter():
    compute_calls = 0

    def _compute(_context):
        nonlocal compute_calls
        compute_calls += 1
        return {"dem": compute_calls, "rep": 0}

    def get_compute_calls():
        return compute_calls

    return _compute, get_compute_calls


@pytest.fixture
def patch_evaluation_metric(monkeypatch, evaluation_metric_counter):
    _compute, get_compute_calls = evaluation_metric_counter
    patched_metrics = (Metric(key="seats", version=1, compute=_compute),)
    monkeypatch.setattr(evaluation_main, "METRICS", patched_metrics)
    monkeypatch.setattr(
        evaluation_main,
        "CURRENT_PAYLOAD_VERSION",
        hash_payload_version(patched_metrics),
    )
    return get_compute_calls


@pytest.fixture
def patch_evaluation_metric_with_failure(monkeypatch, evaluation_metric_counter):
    _compute, get_compute_calls = evaluation_metric_counter
    patched_metrics = (
        Metric(key="seats", version=1, compute=_compute),
        Metric[dict](
            key="broken",
            version=1,
            compute=MagicMock(side_effect=RuntimeError("transient error")),
        ),  # type: ignore[arg-type]
    )
    monkeypatch.setattr(evaluation_main, "METRICS", patched_metrics)
    monkeypatch.setattr(
        evaluation_main,
        "CURRENT_PAYLOAD_VERSION",
        hash_payload_version(patched_metrics),
    )
    return get_compute_calls


def test_get_document_evaluation_uses_cached_row(
    client, assignments_document_id_total_vap, patch_evaluation_metric
):
    get_compute_calls = patch_evaluation_metric
    document_id = assignments_document_id_total_vap

    first = client.get(f"/api/document/{document_id}/evaluation")
    assert first.status_code == 200
    assert first.json()["metrics"] == {"seats": {"dem": 1, "rep": 0}}
    assert get_compute_calls() == 1

    second = client.get(f"/api/document/{document_id}/evaluation")
    assert second.status_code == 200
    assert second.json()["metrics"] == {"seats": {"dem": 1, "rep": 0}}
    assert get_compute_calls() == 1


def test_get_document_evaluation_refreshes_stale_cache(
    client,
    assignments_document_id_total_vap,
    patch_evaluation_metric,
    session: Session,
):
    get_compute_calls = patch_evaluation_metric
    document_id = assignments_document_id_total_vap

    first = client.get(f"/api/document/{document_id}/evaluation")
    assert first.status_code == 200
    assert first.json()["metrics"] == {"seats": {"dem": 1, "rep": 0}}
    assert get_compute_calls() == 1

    cached = session.exec(
        select(Evaluation).where(Evaluation.document_id == document_id)
    ).one()
    cached.payload_version = evaluation_main.CURRENT_PAYLOAD_VERSION + 1
    session.commit()

    second = client.get(f"/api/document/{document_id}/evaluation")
    assert second.status_code == 200
    assert second.json()["metrics"] == {"seats": {"dem": 2, "rep": 0}}
    assert get_compute_calls() == 2

    refreshed = session.exec(
        select(Evaluation).where(Evaluation.document_id == document_id)
    ).one()
    assert refreshed.payload_version == evaluation_main.CURRENT_PAYLOAD_VERSION
    assert refreshed.metrics == {"seats": {"dem": 2, "rep": 0}}


def test_get_document_evaluation_recomputes_after_document_update(
    assignments_document_id_total_vap,
    patch_evaluation_metric,
    session: Session,
):
    get_compute_calls = patch_evaluation_metric
    document_id = assignments_document_id_total_vap
    bt = BackgroundTasks()

    doc = session.exec(
        select(Document).where(Document.document_id == document_id)
    ).one()

    # First call: no cached row → computes and stores.
    result1 = evaluation_main.update_or_select_document_evaluation(bt, session, doc)
    assert result1["metrics"] == {"seats": {"dem": 1, "rep": 0}}
    assert result1["failed"] == []
    assert get_compute_calls() == 1

    # Backdate the evaluation to simulate the document being updated after caching.
    ev = session.exec(
        select(Evaluation).where(Evaluation.document_id == document_id)
    ).one()
    ev.updated_at = datetime(2020, 1, 1, tzinfo=timezone.utc)
    session.flush()

    # Second call: evaluation is stale → recomputes and updates the row.
    result2 = evaluation_main.update_or_select_document_evaluation(bt, session, doc)
    assert result2["metrics"] == {"seats": {"dem": 2, "rep": 0}}
    assert result2["failed"] == []
    assert get_compute_calls() == 2

    # Cache must record a fresh evaluation timestamp so stale-check matches document.
    # If the existing-row branch only updates metrics/payload_version and omits
    # updated_at, evaluation.updated_at stays behind document.updated_at and every
    # subsequent GET recomputes (wasted work + get_compute_calls keeps growing).
    session.refresh(ev)
    assert ev.updated_at is not None
    assert doc.updated_at is not None
    assert ev.updated_at >= doc.updated_at

    # Third call: evaluation is fresh → uses cache, no recompute.
    result3 = evaluation_main.update_or_select_document_evaluation(bt, session, doc)
    assert result3["metrics"] == {"seats": {"dem": 2, "rep": 0}}
    assert result3["failed"] == []
    assert get_compute_calls() == 2


def test_compute_metrics_returns_empty_payload_for_unassigned_document(monkeypatch):
    """compute_metrics returns {} when no districts are assigned.

    Covers two real cases: a plan with zero assignments (district_stats is an
    empty list) and a plan whose district_stats contains only the unassigned
    row (zone=None). Both collapse to num_nonempty_districts == 0 and should
    short-circuit to {} rather than returning a dict of empty per-metric dicts.
    """

    class _EmptyContext:
        num_nonempty_districts = 0

        def __init__(self, **_):
            pass

    monkeypatch.setattr(evaluation_main, "DocumentEvaluationContext", _EmptyContext)
    envelope = evaluation_main.compute_metrics(
        background_tasks=None, session=None, document_id="stub"
    )  # type: ignore
    assert envelope["metrics"] == {}
    assert envelope["payload_version"] == CURRENT_PAYLOAD_VERSION
    assert envelope["failed"] == []


def test_failed_metric_produces_partial_payload_version(
    client,
    assignments_document_id_total_vap,
    patch_evaluation_metric_with_failure,
    session: Session,
):
    """A transient metric failure stores a partial payload_version so the next
    request detects staleness and recomputes rather than serving an incomplete
    cached result.
    """
    get_compute_calls = patch_evaluation_metric_with_failure
    document_id = assignments_document_id_total_vap
    client.get(f"/api/document/{document_id}/evaluation")
    assert get_compute_calls() == 1

    ev = session.exec(
        select(Evaluation).where(Evaluation.document_id == document_id)
    ).one()
    assert ev.payload_version != CURRENT_PAYLOAD_VERSION
    assert "seats" in ev.metrics
    assert "broken" not in ev.metrics

    # Next request must recompute because the stored version is partial.
    client.get(f"/api/document/{document_id}/evaluation")
    assert get_compute_calls() == 2


# --- Variable num_districts / metadata backend tests ---


def test_create_document_num_districts_from_map(
    client, document_id_all_stats, ks_demo_view_census_blocks_summary_stats_all_stats
):
    """create_document stores num_districts from DistrictrMap (all_stats has 4)."""
    response = client.get(f"/api/document/{document_id_all_stats}")
    assert response.status_code == 200
    data = response.json()
    assert data.get("num_districts") == 4


def test_create_document_copy_inherits_num_districts(
    client,
    document_id_all_stats,
    ks_demo_view_census_blocks_summary_stats_all_stats,
):
    """copy_from_doc inherits num_districts from source document."""
    # Set source document num_districts to 6 via PUT assignments + metadata
    r = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_all_stats,
            "assignments": [["202090441022004", 1]],
            "last_updated_at": datetime.now().astimezone().isoformat(),
            "metadata": {"num_districts": 6, "color_scheme": None},
        },
    )
    assert r.status_code == 200

    # Create new doc via copy
    r2 = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_ALL_FIXTURE_NAME,
            "copy_from_doc": document_id_all_stats,
        },
    )
    assert r2.status_code == 201
    copy_id = r2.json()["document_id"]

    doc = client.get(f"/api/document/{copy_id}").json()
    assert doc.get("num_districts") == 6


def test_create_document_default_document_type(
    client, ks_demo_view_census_blocks_districtrmap
):
    """create_document without document_type defaults to "district"."""
    response = client.post(
        "/api/create_document",
        json={"districtr_map_slug": GERRY_DB_FIXTURE_NAME},
    )
    assert response.status_code == 201
    data = response.json()
    assert data.get("document_type") == "district"
    doc = client.get(f"/api/document/{data['document_id']}").json()
    assert doc.get("document_type") == "district"


def test_create_document_with_document_type_coi(
    client, ks_demo_view_census_blocks_districtrmap
):
    """create_document with document_type "coi" stores and returns it."""
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_FIXTURE_NAME,
            "document_type": "coi",
        },
    )
    assert response.status_code == 201
    data = response.json()
    assert data.get("document_type") == "coi"
    doc = client.get(f"/api/document/{data['document_id']}").json()
    assert doc.get("document_type") == "coi"


def test_create_document_copy_inherits_document_type(
    client,
    document_id_all_stats,
    ks_demo_view_census_blocks_summary_stats_all_stats,
):
    """copy_from_doc inherits document_type from source document."""
    # Set source document to coi via creating a new doc with document_type coi
    # (we use existing fixture and cannot change its type, so create a coi doc then copy from it)
    r = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_ALL_FIXTURE_NAME,
            "document_type": "coi",
        },
    )
    assert r.status_code == 201
    coi_doc_id = r.json()["document_id"]
    doc = client.get(f"/api/document/{coi_doc_id}").json()
    assert doc.get("document_type") == "coi"

    # Copy the coi document
    r2 = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_ALL_FIXTURE_NAME,
            "copy_from_doc": coi_doc_id,
        },
    )
    assert r2.status_code == 201
    copy_id = r2.json()["document_id"]
    copied = client.get(f"/api/document/{copy_id}").json()
    assert copied.get("document_type") == "coi"


def test_put_assignments_with_metadata_num_districts_and_color_scheme(
    client, document_id_all_stats, ks_demo_view_census_blocks_summary_stats_all_stats
):
    """PUT /assignments with metadata updates document num_districts and color_scheme."""
    colors = ["#FF0001", "#FF0002", "#FF0003", "#FF0004", "#FF0005", "#FF0006"]
    r = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_all_stats,
            "assignments": [
                ["202090441022004", 1],
                ["202090428002008", 2],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
            "metadata": {"num_districts": 6, "color_scheme": colors},
        },
    )
    assert r.status_code == 200

    doc = client.get(f"/api/document/{document_id_all_stats}").json()
    assert doc.get("num_districts") == 6
    assert doc.get("color_scheme") == colors


def test_put_assignments_with_zone_aliases(
    client, document_id_all_stats, ks_demo_view_census_blocks_summary_stats_all_stats
):
    """District labels and panel order go into map_metadata without clobbering
    other fields."""
    r = client.put(
        f"/api/document/{document_id_all_stats}/metadata", json={"name": "My plan"}
    )
    assert r.status_code == 200
    base = {
        "document_id": document_id_all_stats,
        "assignments": [["202090441022004", 1]],
        "last_updated_at": datetime.now().astimezone().isoformat(),
    }
    r = client.put(
        "/api/assignments",
        json={
            **base,
            "metadata": {
                "zone_aliases": {"1": " North <b>Shore</b> ", "2": "  "},
                "zone_order": [2, 1],
            },
        },
    )
    assert r.status_code == 200
    meta = client.get(f"/api/document/{document_id_all_stats}").json()["map_metadata"]
    assert meta["zone_aliases"] == {"1": "North Shore"}
    assert meta["zone_order"] == [2, 1]
    assert meta["name"] == "My plan"

    # A save with zone_aliases null (what the client sends for "none loaded"), or
    # without them, leaves them alone; so does the metadata endpoint.
    r = client.put(
        "/api/assignments",
        json={
            **base,
            "metadata": {
                "color_scheme": None,
                "zone_aliases": None,
                "zone_order": None,
            },
        },
    )
    assert r.status_code == 200
    r = client.put("/api/assignments", json=base)
    assert r.status_code == 200
    r = client.put(
        f"/api/document/{document_id_all_stats}/metadata",
        json={"name": "Renamed", "zone_aliases": {"1": "Stale"}, "zone_order": [1, 2]},
    )
    assert r.status_code == 200
    meta = client.get(f"/api/document/{document_id_all_stats}").json()["map_metadata"]
    assert meta["zone_aliases"] == {"1": "North Shore"}
    assert meta["zone_order"] == [2, 1]
    assert meta["name"] == "Renamed"

    r = client.put(
        "/api/assignments",
        json={**base, "metadata": {"zone_aliases": {}, "zone_order": []}},
    )
    assert r.status_code == 200
    meta = client.get(f"/api/document/{document_id_all_stats}").json()["map_metadata"]
    assert meta["zone_aliases"] == {}
    assert meta["zone_order"] == []


@pytest.mark.parametrize(
    "metadata",
    [
        # Keys: district numbers only, in canonical form, never int() on a huge one.
        {"zone_aliases": {"x": "A"}},
        {"zone_aliases": {"0": "A"}},
        {"zone_aliases": {"03": "A"}},
        {"zone_aliases": {"1234567": "A"}},
        {"zone_aliases": {"9" * 5000: "A"}},
        {"zone_aliases": {"²": "A"}},
        {"zone_aliases": {str(n): f"D{n}" for n in range(1, 540)}},
        # Keys within the plan's 4 districts.
        {"zone_aliases": {"5": "Five"}},
        # Unique labels, after sanitizing and case-insensitively, defaults included.
        {"zone_aliases": {"1": "North", "2": " NORTH "}},
        {"zone_aliases": {"1": "3"}},
        # Order: distinct district numbers within the plan.
        {"zone_order": [2, 2, 1]},
        {"zone_order": [0, 1]},
        {"zone_order": [1, 5]},
        {"zone_order": ["x"]},
        # The count this request sets is the one that counts.
        {"num_districts": 2, "zone_order": [3, 1, 2]},
    ],
)
def test_put_assignments_rejects_bad_zone_labels(
    client,
    document_id_all_stats,
    ks_demo_view_census_blocks_summary_stats_all_stats,
    metadata,
):
    """Bad district labels or panel order are a 422 with a JSON detail, and
    nothing is written."""
    r = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_all_stats,
            "assignments": [["202090441022004", 1]],
            "last_updated_at": datetime.now().astimezone().isoformat(),
            "metadata": metadata,
        },
    )
    assert r.status_code == 422, r.text
    assert r.json()["detail"]
    meta = client.get(f"/api/document/{document_id_all_stats}").json()["map_metadata"]
    assert not (meta or {}).get("zone_aliases")
    assert not (meta or {}).get("zone_order")


@pytest.mark.parametrize(
    "metadata",
    [
        {"zone_order": [1, -1]},
        {"zone_order": list(range(1, 540))},
        {"zone_order": [1, 5]},
        {"zone_aliases": {"1": "North", "2": "north"}},
        {"zone_aliases": {"1": "3"}},
        {"zone_aliases": {"5": "Five"}},
    ],
)
def test_create_document_rejects_bad_zone_labels(
    client, ks_demo_view_census_blocks_summary_stats_all_stats, metadata
):
    """A copy sends the source's labels and order; they get a save's checks."""
    r = client.post(
        "/api/create_document",
        json={"districtr_map_slug": GERRY_DB_ALL_FIXTURE_NAME, "metadata": metadata},
    )
    assert r.status_code == 422, r.text


def test_create_document_keeps_good_zone_labels(
    client, ks_demo_view_census_blocks_summary_stats_all_stats
):
    r = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_ALL_FIXTURE_NAME,
            "metadata": {"zone_aliases": {"1": "North"}, "zone_order": [2, 1]},
        },
    )
    assert r.status_code == 201, r.text
    doc = client.get(f"/api/document/{r.json()['document_id']}").json()
    assert doc["map_metadata"]["zone_aliases"] == {"1": "North"}
    assert doc["map_metadata"]["zone_order"] == [2, 1]


def test_put_assignments_zone_labels_follow_the_new_district_count(
    client, document_id_all_stats, ks_demo_view_census_blocks_summary_stats_all_stats
):
    """A request that raises the count may label and order the new districts."""
    r = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_all_stats,
            "assignments": [["202090441022004", 1]],
            "last_updated_at": datetime.now().astimezone().isoformat(),
            "metadata": {
                "num_districts": 5,
                "zone_aliases": {"5": "Five", "1": "5x"},
                "zone_order": [5, 1, 2, 3, 4],
            },
        },
    )
    assert r.status_code == 200, r.text
    meta = client.get(f"/api/document/{document_id_all_stats}").json()["map_metadata"]
    assert meta["zone_aliases"] == {"5": "Five", "1": "5x"}
    assert meta["zone_order"] == [5, 1, 2, 3, 4]


def test_put_assignments_metadata_num_districts_validation(
    client, document_id_all_stats, ks_demo_view_census_blocks_summary_stats_all_stats
):
    """PUT /assignments metadata num_districts must be in [2, 538]."""
    base = {
        "document_id": document_id_all_stats,
        "assignments": [["202090441022004", 1]],
        "last_updated_at": datetime.now().astimezone().isoformat(),
    }
    r1 = client.put(
        "/api/assignments",
        json={**base, "metadata": {"num_districts": 1, "color_scheme": None}},
    )
    assert r1.status_code == 400
    assert "at least 2" in r1.json().get("detail", "")

    r2 = client.put(
        "/api/assignments",
        json={**base, "metadata": {"num_districts": 539, "color_scheme": None}},
    )
    assert r2.status_code == 400
    assert "538" in r2.json().get("detail", "")

    # Refused before the label check, which loops over every district.
    r3 = client.put(
        "/api/assignments",
        json={**base, "metadata": {"num_districts": 10**12, "zone_aliases": {}}},
    )
    assert r3.status_code == 400

    for n in (2, 538):
        r = client.put(
            "/api/assignments",
            json={
                **base,
                "overwrite": True,
                "metadata": {"num_districts": n, "color_scheme": None},
            },
        )
        assert r.status_code == 200, f"num_districts={n} should succeed"
        base["last_updated_at"] = r.json()["updated_at"]


def test_update_colors_uses_document_num_districts(
    client, document_id_all_stats, ks_demo_view_census_blocks_summary_stats_all_stats
):
    """PATCH update_colors uses document num_districts when set (overrides map default)."""
    # Set document num_districts to 5
    client.put(
        "/api/assignments",
        json={
            "document_id": document_id_all_stats,
            "assignments": [["202090441022004", 1]],
            "last_updated_at": datetime.now().astimezone().isoformat(),
            "metadata": {"num_districts": 5, "color_scheme": None},
        },
    )

    five = ["#A00001", "#A00002", "#A00003", "#A00004", "#A00005"]
    r_ok = client.patch(
        f"/api/document/{document_id_all_stats}/update_colors", json=five
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["colors"] == five

    r_bad = client.patch(
        f"/api/document/{document_id_all_stats}/update_colors",
        json=["#B00001", "#B00002", "#B00003", "#B00004"],
    )
    assert r_bad.status_code == 400
    assert "does not match number of zones (5)" in r_bad.json().get("detail", "")


def test_put_num_districts_endpoint(
    client, document_id_all_stats, ks_demo_view_census_blocks_summary_stats_all_stats
):
    """PUT /document/{id}/num_districts updates document num_districts."""
    r = client.put(
        f"/api/document/{document_id_all_stats}/num_districts?num_districts=5"
    )
    assert r.status_code == 200
    assert r.json()["num_districts"] == 5

    doc = client.get(f"/api/document/{document_id_all_stats}").json()
    assert doc.get("num_districts") == 5

    r_bad = client.put(
        f"/api/document/{document_id_all_stats}/num_districts?num_districts=0"
    )
    assert r_bad.status_code == 400
    assert "at least" in r_bad.json().get("detail", "").lower()


def test_put_num_districts_forbidden_when_not_modifiable(
    client, document_id_fixed_num_districts
):
    """PUT /document/{id}/num_districts returns 403 when map has num_districts_modifiable=False."""
    r = client.put(
        f"/api/document/{document_id_fixed_num_districts}/num_districts?num_districts=5"
    )
    assert r.status_code == 403
    assert "not modifiable" in r.json().get("detail", "").lower()


def test_put_assignments_metadata_num_districts_forbidden_when_not_modifiable(
    client, document_id_fixed_num_districts
):
    """PUT /assignments with metadata.num_districts returns 403 when map has num_districts_modifiable=False."""
    r = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_fixed_num_districts,
            "assignments": [["202090441022004", 1]],
            "last_updated_at": datetime.now().astimezone().isoformat(),
            "metadata": {"num_districts": 6, "color_scheme": None},
        },
    )
    assert r.status_code == 403
    assert "not modifiable" in r.json().get("detail", "").lower()


def test_get_document_returns_num_districts_modifiable(
    client, document_id_all_stats, document_id_fixed_num_districts
):
    """GET /document returns num_districts_modifiable from map (true or false)."""
    doc_modifiable = client.get(f"/api/document/{document_id_all_stats}").json()
    assert doc_modifiable.get("num_districts_modifiable") is True

    doc_fixed = client.get(f"/api/document/{document_id_fixed_num_districts}").json()
    assert doc_fixed.get("num_districts_modifiable") is False


def test_copy_document_duplicates_assignments(
    client,
    document_id_all_stats,
    ks_demo_view_census_blocks_summary_stats_all_stats,
):
    """Creating a document via copy_from_doc duplicates assignments (UUID fix)."""
    client.put(
        "/api/assignments",
        json={
            "document_id": document_id_all_stats,
            "assignments": [
                ["202090441022004", 1],
                ["202090428002008", 1],
                ["200979691001108", 2],
            ],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )

    r = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_ALL_FIXTURE_NAME,
            "copy_from_doc": document_id_all_stats,
        },
    )
    assert r.status_code == 201
    copy_id = r.json()["document_id"]

    orig = client.get(f"/api/get_assignments/{document_id_all_stats}").json()
    copied = client.get(f"/api/get_assignments/{copy_id}").json()
    assert len(copied) == len(orig) == 3
    orig_map = {(a["geo_id"], a["zone"]) for a in orig}
    copied_map = {(a["geo_id"], a["zone"]) for a in copied}
    assert orig_map == copied_map


def test_saves_and_copies_do_not_publish_stats(
    client, document_id_all_stats, monkeypatch
):
    """Stats publish overnight or on a public read (ADR 0067), not on save or copy."""
    published = []
    monkeypatch.setattr(
        "app.main.publish_district_stats_to_s3",
        lambda *args, **kwargs: published.append(kwargs),
    )
    r = client.put(
        "/api/assignments",
        json={
            "document_id": document_id_all_stats,
            "assignments": [["202090441022004", 1], ["200979691001108", 2]],
            "last_updated_at": datetime.now().astimezone().isoformat(),
        },
    )
    assert r.status_code == 200
    r = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_ALL_FIXTURE_NAME,
            "copy_from_doc": document_id_all_stats,
        },
    )
    assert r.status_code == 201
    assert published == []


def test_create_document_with_metadata_no_copy(
    client, ks_demo_view_census_blocks_districtrmap
):
    """
    Calling create_document with metadata but no copy_from_doc must not crash.

    Previously this hit `assert copied_document is not None` because
    the metadata branch unconditionally assumed a copy operation.
    """
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_FIXTURE_NAME,
            "metadata": {"name": "My Fresh Map", "draft_status": "scratch"},
        },
    )
    data = response.json()
    assert response.status_code == 201, data
    assert data.get("document_id")
    doc = client.get(f"/api/document/{data['document_id']}").json()
    assert doc["map_metadata"]["name"] == "My Fresh Map"


def test_put_assignments_with_no_assignments_returns_valid_updated_at(
    client, document_id: str
):
    """
    Regression: PUT /api/assignments with metadata but empty assignments must
    still return a valid updated_at timestamp. Previously updated_at was only
    set when assignments were non-empty, returning null and causing
    "Invalid Date" on the frontend.
    """
    document_info = client.get(f"/api/document/{document_id}").json()

    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [],
            "metadata": {"color_scheme": ["#000000", "#FFFFFF"]},
            "last_updated_at": document_info["updated_at"],
        },
    )
    assert response.status_code == 200, response.json()
    updated_at = response.json()["updated_at"]
    assert updated_at is not None, "updated_at must not be null"
    # Verify it's a parseable datetime
    datetime.fromisoformat(updated_at)


def test_put_assignments_rejects_truly_empty_request(client, document_id: str):
    """PUT /api/assignments with no assignments, metadata, or comments returns 400."""
    document_info = client.get(f"/api/document/{document_id}").json()

    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [],
            "last_updated_at": document_info["updated_at"],
        },
    )
    assert response.status_code == 400
    assert "No changes provided" in response.json()["detail"]


def test_put_assignments_with_only_assignments_returns_valid_updated_at(
    client, document_id: str
):
    """Baseline: a normal save with assignments returns a valid updated_at."""
    document_info = client.get(f"/api/document/{document_id}").json()

    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [["202090441022004", 1]],
            "last_updated_at": document_info["updated_at"],
        },
    )
    assert response.status_code == 200, response.json()
    updated_at = response.json()["updated_at"]
    assert updated_at is not None, "updated_at must not be null"
    datetime.fromisoformat(updated_at)


def test_put_empty_assignments_deletes_existing(client, document_id: str):
    """
    Sending assignments=[] after a save with data must DELETE existing assignments on the server.

    Note: Needed for community mode since the data model is a HashMap<Zone, Set<string>> and
    removing a community will clear it's assignments.
    """
    document_info = client.get(f"/api/document/{document_id}").json()

    # First save: insert an assignment
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [["202090441022004", 1]],
            "last_updated_at": document_info["updated_at"],
        },
    )
    assert response.status_code == 200
    first_updated_at = response.json()["updated_at"]

    # Verify assignment exists
    assignments = client.get(f"/api/get_assignments/{document_id}").json()
    assert len(assignments) == 1

    # Second save: empty assignments with metadata (simulates user deleting everything)
    response = client.put(
        "/api/assignments",
        json={
            "document_id": document_id,
            "assignments": [],
            "metadata": {"color_scheme": ["#000000"]},
            "last_updated_at": first_updated_at,
        },
    )
    assert response.status_code == 200

    # Verify assignments were deleted
    assignments = client.get(f"/api/get_assignments/{document_id}").json()
    assert (
        len(assignments) == 0
    ), f"Expected 0 assignments after empty save, got {len(assignments)}"


def test_extent_filter_scopes_stats_unassigned_and_extent(
    client, session, ks_demo_view_census_total_vap_blocks_districtrmap, monkeypatch
):
    """extent_filter is set at creation, stored on document.document, and scopes
    /stats totals, /unassigned and the extent. Fixture total_vap_20 by county:
    20209=29, 20169=18, 20097=9, four others 0 (56 total)."""
    filtered = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
            "extent_filter": {"layer": "county", "ids": ["20209"]},
        },
    )
    assert filtered.status_code == 201
    assert filtered.json()["extent_filter"] == {"layer": "county", "ids": ["20209"]}
    filtered_id = filtered.json()["document_id"]
    county_extent = filtered.json()["extent"]

    unfiltered = client.post(
        "/api/create_document",
        json={"districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME},
    )
    unfiltered_id = unfiltered.json()["document_id"]
    assert unfiltered.json()["extent_filter"] is None

    # Round-trips on GET; county plans default to 2 districts and zoom to
    # the filtered county, which spans ~0.1 degrees vs ~6 for the fixture.
    doc = client.get(f"/api/document/{filtered_id}").json()
    assert doc["extent_filter"] == {"layer": "county", "ids": ["20209"]}
    assert doc["num_districts"] == 2
    x_min, y_min, x_max, y_max = doc["extent"]
    assert 0 < x_max - x_min < 0.5 and 0 < y_max - y_min < 0.5
    assert county_extent == doc["extent"]  # create response zooms the same way

    def unassigned_vap(document_id):
        response = client.put(
            "/api/assignments",
            json={
                "document_id": document_id,
                "assignments": [["202090441022004", 1]],  # 22 VAP, in 20209
                "last_updated_at": datetime.now().astimezone().isoformat(),
            },
        )
        assert response.status_code == 200
        response = client.get(f"/api/document/{document_id}/stats")
        assert response.status_code == 200
        unassigned = next(
            f for f in response.json()["features"] if f["properties"]["zone"] is None
        )
        return unassigned["properties"]["demographic_data"]["total_vap_20"]

    assert unassigned_vap(filtered_id) == 29 - 22
    assert unassigned_vap(unfiltered_id) == 56 - 22

    # Evaluation completeness counts only the plan's units (2 of the 10 blocks),
    # or a fully drawn county plan would read "incomplete".
    from app.evaluation.context import DocumentEvaluationContext

    def num_parent_units(document_id):
        return DocumentEvaluationContext(
            background_tasks=BackgroundTasks(), session=session, document_id=document_id
        ).num_parent_units

    assert num_parent_units(filtered_id) == 2
    assert num_parent_units(unfiltered_id) == 10

    # Completeness check: /unassigned only owes the filtered counties.
    # Force the graph-less singleton fallback; grouping is tested elsewhere.
    import fastapi
    import app.main as main_module

    def _raise(_name):
        raise fastapi.HTTPException(status_code=404, detail="Graph unavailable")

    monkeypatch.setattr(main_module, "get_graph", _raise)
    for document_id, in_filter_only in ((filtered_id, True), (unfiltered_id, False)):
        response = client.get(f"/api/document/{document_id}/unassigned")
        assert response.status_code == 200
        geo_ids = [g for component in response.json()["components"] for g in component]
        assert geo_ids, "expected unassigned units"
        outside = [g for g in geo_ids if not g.startswith("20209")]
        assert (not outside) == in_filter_only

    # "Make a copy" and sync-conflict forks send only copy_from_doc: the copy
    # keeps the source's filter and its (edited) district count.
    response = client.put(f"/api/document/{filtered_id}/num_districts?num_districts=4")
    assert response.status_code == 200
    copy = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
            "copy_from_doc": filtered_id,
        },
    )
    assert copy.status_code == 201
    assert copy.json()["extent_filter"] == {"layer": "county", "ids": ["20209"]}
    assert copy.json()["num_districts"] == 4
    assert copy.json()["extent"] == county_extent


@pytest.mark.parametrize(
    "extent_filter",
    [
        {"layer": "county", "ids": ["2020"]},
        {"layer": "county", "ids": ["abcde"]},
        {"layer": "county", "ids": ["40001"]},
        {"layer": "county", "ids": ["20209"] * 301},
        {"layer": "county", "ids": []},
        {"layer": "county"},
        {"layer": "city", "ids": ["20209"]},
        {"ids": ["20209"]},
    ],
    ids=[
        "short",
        "non-numeric",
        "other-state",
        "too-many",
        "empty-ids",
        "missing-ids",
        "unknown-layer",
        "missing-layer",
    ],
)
def test_extent_filter_rejects_bad_values(
    client, ks_demo_view_census_total_vap_blocks_districtrmap, session, extent_filter
):
    """Malformed, oversized, or out-of-state filters are rejected at creation
    (they'd otherwise 500 /stats or break the map's match filters)."""
    session.execute(
        text(
            "UPDATE districtrmap SET statefps = ARRAY['20'] WHERE districtr_map_slug = :slug"
        ),
        {"slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME},
    )
    session.commit()
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
            "extent_filter": extent_filter,
        },
    )
    assert response.status_code == 422


def test_extent_filter_dedupes(
    client, ks_demo_view_census_total_vap_blocks_districtrmap
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
            "extent_filter": {"layer": "county", "ids": ["20209", "20097", "20209"]},
        },
    )
    assert response.status_code == 201
    assert response.json()["extent_filter"] == {
        "layer": "county",
        "ids": ["20097", "20209"],
    }


def test_extent_filter_names_come_with_the_plan(
    client, ks_demo_view_census_total_vap_blocks_districtrmap, monkeypatch
):
    """The create and GET responses name the plan's areas in the order of its
    ids; an id without a name stands in for itself."""
    from app.evaluation.context import COUNTY_CONTEXT

    monkeypatch.setattr(COUNTY_CONTEXT, "_name_cache", {"20209": "Wyandotte County"})
    created = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
            "extent_filter": {"layer": "county", "ids": ["20209", "20097"]},
        },
    )
    assert created.status_code == 201, created.json()
    assert created.json()["extent_filter_names"] == ["20097", "Wyandotte County"]
    doc = client.get(f"/api/document/{created.json()['document_id']}").json()
    assert doc["extent_filter_names"] == ["20097", "Wyandotte County"]

    whole = client.post(
        "/api/create_document",
        json={"districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME},
    )
    assert whole.json()["extent_filter_names"] is None


def test_get_counties(client, monkeypatch):
    from app.evaluation.context import COUNTY_CONTEXT

    monkeypatch.setattr(
        COUNTY_CONTEXT,
        "_name_cache",
        {
            "20097": "Kingman County",
            "20209": "Wyandotte County",
            "40001": "Adair County",
        },
    )
    response = client.get("/api/counties", params={"statefps": ["20"]})
    assert response.status_code == 200
    assert response.json() == [
        {"geoid": "20097", "name": "Kingman County"},
        {"geoid": "20209", "name": "Wyandotte County"},
    ]

    response = client.get("/api/counties", params={"statefps": ["20", "40"]})
    assert [c["geoid"] for c in response.json()] == ["20097", "20209", "40001"]

    response = client.get("/api/counties")
    assert response.status_code == 422


def test_extent_filter_copy_keeps_the_source_filter(
    client, ks_demo_view_census_total_vap_blocks_districtrmap
):
    """A copy carries every source assignment, so it keeps the source's filter:
    a request naming another filter is refused, an equal one is accepted."""
    county_filter = {"layer": "county", "ids": ["20209"]}
    source = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
            "extent_filter": county_filter,
        },
    )
    assert source.status_code == 201
    source_id = source.json()["document_id"]
    statewide = client.post(
        "/api/create_document",
        json={"districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME},
    )
    statewide_id = statewide.json()["document_id"]

    def copy(copy_from_doc, extent_filter):
        return client.post(
            "/api/create_document",
            json={
                "districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
                "copy_from_doc": copy_from_doc,
                "extent_filter": extent_filter,
            },
        )

    assert copy(source_id, {"layer": "county", "ids": ["20097"]}).status_code == 422
    assert (
        copy(source_id, {"layer": "county", "ids": ["20209", "20097"]}).status_code
        == 422
    )
    assert copy(statewide_id, county_filter).status_code == 422

    same = copy(source_id, county_filter)
    assert same.status_code == 201
    assert same.json()["extent_filter"] == county_filter


@pytest.mark.parametrize(
    "payload",
    [{"map_type": "community"}, {"document_type": "coi"}],
    ids=["map-type", "document-type"],
)
def test_extent_filter_rejected_on_community_maps(
    client, ks_demo_view_census_total_vap_blocks_districtrmap, payload
):
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
            "extent_filter": {"layer": "county", "ids": ["20209"]},
            **payload,
        },
    )
    assert response.status_code == 422
    assert "community map" in response.json()["detail"]


@pytest.mark.parametrize("statefps", [None, ["20"]], ids=["no-statefps", "statefps"])
def test_extent_filter_rejects_counties_without_units(
    client, session, ks_demo_view_census_total_vap_blocks_districtrmap, statefps
):
    """Every id must name a county with units in the module's parent layer,
    whether or not the module lists its states."""
    session.execute(
        text(
            "UPDATE districtrmap SET statefps = :statefps WHERE districtr_map_slug = :slug"
        ),
        {"statefps": statefps, "slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME},
    )
    session.commit()

    def create(ids):
        return client.post(
            "/api/create_document",
            json={
                "districtr_map_slug": GERRY_DB_TOTAL_VAP_FIXTURE_NAME,
                "extent_filter": {"layer": "county", "ids": ids},
            },
        )

    response = create(["20209", "20999"])
    assert response.status_code == 422
    assert "20999" in response.json()["detail"]
    assert "20209" not in response.json()["detail"]
    if statefps is None:
        # Without statefps, a county of another state fails the same check.
        assert create(["40001"]).status_code == 422
    assert create(["20209"]).status_code == 201


def test_extent_filter_upload_skips_units_outside_the_counties(
    client, grid_shatterable_districtr_map, mock_grid_graph_file, monkeypatch
):
    """An upload into a county plan stores only the plan's units and reports
    the rest in skipped_geo_ids. A partial precinct inside the county still
    gets its unlisted blocks filled with a NULL zone.

    Grid counties: VTDs (0,0) and (0,1) lie in county 00000, VTD (0,2) and the
    blocks in rows 0-1, cols 4-7 in county 00001."""
    import app.main as main_module
    import app.utils as utils_module
    from tests.conftest import _block_geoid, _vtd_geoid

    # The grid layers carry no geometry, so the plan's zoom box is stubbed.
    monkeypatch.setattr(main_module, "extent_filter_bbox", lambda *_: None)
    monkeypatch.setattr(utils_module, "extent_filter_bbox", lambda *_: None)

    outside = [_vtd_geoid(0, 2), _block_geoid(0, 4)]
    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "grid_shatterable",
            "extent_filter": {"layer": "county", "ids": ["00000"]},
            "assignments": [
                [_block_geoid(0, 0), "1"],
                [_vtd_geoid(0, 1), "1"],
                [outside[0], "2"],
                [outside[1], "2"],
            ],
        },
    )
    data = response.json()
    assert response.status_code == 201, data
    assert data["skipped_geo_ids"] == outside

    rows = client.get(f"/api/get_assignments/{data['document_id']}").json()
    assert {r["geo_id"]: r["zone"] for r in rows} == {
        _block_geoid(0, 0): 1,
        _block_geoid(0, 1): None,
        _block_geoid(1, 0): None,
        _block_geoid(1, 1): None,
        _vtd_geoid(0, 1): 1,
    }


def test_extent_filter_save_refuses_units_outside_the_counties(
    client, grid_shatterable_districtr_map, mock_grid_graph_file, monkeypatch
):
    """A save into a county plan is refused when it adds a unit outside the
    plan's counties, and nothing is written. Grid counties as in the upload
    test above."""
    import app.main as main_module
    import app.utils as utils_module
    from tests.conftest import _vtd_geoid

    # The grid layers carry no geometry, so the plan's zoom box is stubbed.
    monkeypatch.setattr(main_module, "extent_filter_bbox", lambda *_: None)
    monkeypatch.setattr(utils_module, "extent_filter_bbox", lambda *_: None)

    response = client.post(
        "/api/create_document",
        json={
            "districtr_map_slug": "grid_shatterable",
            "extent_filter": {"layer": "county", "ids": ["00000"]},
        },
    )
    assert response.status_code == 201, response.json()
    document_id = response.json()["document_id"]
    inside, outside = _vtd_geoid(0, 1), _vtd_geoid(0, 2)

    response = _put(client, document_id, assignments=[[inside, 1], [outside, 2]])
    assert response.status_code == 422
    assert outside in response.json()["detail"]
    assert inside not in response.json()["detail"]
    assert client.get(f"/api/get_assignments/{document_id}").json() == []

    response = _put(client, document_id, assignments=[[inside, 1]])
    assert response.status_code == 200, response.json()
