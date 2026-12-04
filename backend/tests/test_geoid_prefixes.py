"""Computing and storing districtrmap.extent_geoid_prefixes from GerryDB layers.

The Ellis County, KS block layer stands in for the state of Kansas: it is the
block layer of the `ks_custom_districts_v2` module these tests create.
"""

from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlmodel import Session

import app.geoid_prefixes.main as geoid_prefixes_main
from app.geoid_prefixes.cover import compute_prefix_cover, universe_counter
from app.geoid_prefixes.main import (
    MissingStateLayerError,
    set_extent_geoid_prefixes,
    set_new_map_extent_geoid_prefixes,
)
from app.models import DistrictrMap

STATE_LAYER = "ks_ellis_county_block"


def _add_layer(session: Session, name: str, paths: list[str]) -> None:
    session.execute(text(f"DROP TABLE IF EXISTS gerrydb.{name}"))
    session.execute(text(f"CREATE TABLE gerrydb.{name} (path TEXT PRIMARY KEY)"))
    session.execute(
        text(
            f"INSERT INTO gerrydb.{name} (path) SELECT unnest(CAST(:paths AS text[]))"
        ),
        {"paths": paths},
    )
    session.execute(
        text(
            "INSERT INTO gerrydbtable (uuid, name, updated_at) "
            "VALUES (gen_random_uuid(), :name, now()) "
            "ON CONFLICT (name) DO UPDATE SET updated_at = now()"
        ),
        {"name": name},
    )


def _add_map(session: Session, slug: str, parent_layer: str) -> DistrictrMap:
    districtr_map = DistrictrMap(
        uuid=str(uuid4()),
        name=slug,
        districtr_map_slug=slug,
        parent_layer=parent_layer,
        visible=True,
        map_type="default",
        num_districts_modifiable=True,
    )
    session.add(districtr_map)
    session.flush()
    return districtr_map


def _stored(session: Session, districtr_map: DistrictrMap) -> list[str] | None:
    return session.execute(
        text("SELECT extent_geoid_prefixes FROM districtrmap WHERE uuid = :uuid"),
        {"uuid": districtr_map.uuid},
    ).scalar_one()


@pytest.fixture
def state_block_ids(session: Session, ks_ellis_county_block_gerrydb) -> list[str]:
    return list(
        session.execute(text(f"SELECT path FROM gerrydb.{STATE_LAYER}")).scalars()
    )


@pytest.fixture
def city_block_ids(state_block_ids: list[str]) -> list[str]:
    """One whole tract, every other block of another, and a non-census unit.

    Every other block keeps 16 prefixes from being exact."""
    tracts = sorted({p[:11] for p in state_block_ids})
    first = [p for p in state_block_ids if p.startswith(tracts[0])]
    second = sorted(p for p in state_block_ids if p.startswith(tracts[1]))[::2]
    return first + second + ["ELLIS_GRAZING"]


@pytest.fixture
def state_map(session: Session, state_block_ids) -> DistrictrMap:
    return _add_map(session, "ks_custom_districts_v2", STATE_LAYER)


def test_partial_module_gets_the_in_memory_cover(
    session: Session, state_map, state_block_ids, city_block_ids, monkeypatch
):
    _add_layer(session, "prefixes_test_city", city_block_ids)
    maps = [
        _add_map(session, "prefixes_test_city_a", "prefixes_test_city"),
        _add_map(session, "prefixes_test_city_b", "prefixes_test_city"),
    ]
    covers_computed: list[str] = []
    cover = geoid_prefixes_main._Layers.cover

    def counting_cover(self, block_layer):
        covers_computed.append(block_layer)
        return cover(self, block_layer)

    monkeypatch.setattr(geoid_prefixes_main._Layers, "cover", counting_cover)

    results = set_extent_geoid_prefixes(session, maps)

    expected = compute_prefix_cover(city_block_ids, universe_counter(state_block_ids))
    assert expected.multiple > 1.0
    assert [r.cover for r in results] == [expected, expected]
    assert [_stored(session, m) for m in maps] == [expected.prefixes] * 2
    # Modules on one block layer share one computation.
    assert covers_computed == ["prefixes_test_city"]


def test_whole_state_modules_are_settled_by_counts(
    session: Session, state_map, state_block_ids, monkeypatch
):
    _add_layer(session, "prefixes_test_state_copy", state_block_ids)
    copy_map = _add_map(session, "prefixes_test_state_copy", "prefixes_test_state_copy")

    def no_id_loading(*args, **kwargs):
        raise AssertionError("a whole-state module loaded its block IDs")

    monkeypatch.setattr(geoid_prefixes_main, "compute_prefix_cover", no_id_loading)

    results = set_extent_geoid_prefixes(session, [state_map, copy_map])

    assert [r.cover.prefixes for r in results] == [["20"], ["20"]]
    assert [r.cover.multiple for r in results] == [1.0, 1.0]
    assert _stored(session, state_map) == ["20"]
    assert _stored(session, copy_map) == ["20"]


def test_missing_state_layer_names_the_state(
    session: Session, ks_ellis_county_block_gerrydb, city_block_ids
):
    _add_layer(session, "prefixes_test_city", city_block_ids)
    city_map = _add_map(session, "prefixes_test_city", "prefixes_test_city")

    with pytest.raises(MissingStateLayerError, match="KS"):
        set_extent_geoid_prefixes(session, [city_map])

    # Module creation goes on and leaves the list unset.
    set_new_map_extent_geoid_prefixes(session, city_map.uuid)
    assert _stored(session, city_map) is None


def test_dry_run_writes_nothing(session: Session, state_map):
    (result,) = set_extent_geoid_prefixes(session, [state_map], dry_run=True)

    assert result.cover.prefixes == ["20"]
    assert _stored(session, state_map) is None


def test_module_without_census_blocks_gets_null(session: Session):
    _add_layer(session, "prefixes_test_vtds", ["vtd:2005100001", "vtd:2005100002"])
    vtd_map = _add_map(session, "prefixes_test_vtds", "prefixes_test_vtds")
    session.execute(
        text(
            "UPDATE districtrmap SET extent_geoid_prefixes = ARRAY['20'] "
            "WHERE uuid = :uuid"
        ),
        {"uuid": vtd_map.uuid},
    )

    (result,) = set_extent_geoid_prefixes(session, [vtd_map])

    assert result.block_layer is None
    assert result.cover is None
    assert _stored(session, vtd_map) is None
