"""Compute and store each module's `extent_geoid_prefixes` from GerryDB layers.

A module's census blocks come from its block layer: the child layer, or the
parent layer when the child layer holds no census block IDs. The universe of a
state is the block layer of that state's `<abbr>_custom_districts_v2` module.

Memory stays bounded by the module's own blocks: a module whose blocks are
every block of its states is settled by per-state counts alone, and for other
modules the state layers are only counted, in SQL, under the prefixes the
cover examines (see `cover.py`).
"""

import logging
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import (
    String,
    TableClause,
    any_,
    bindparam,
    column,
    exists,
    func,
    literal_column,
    select,
    table,
    update,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.sql.elements import ColumnElement
from sqlmodel import Session, col

from app.constants import GERRY_DB_SCHEMA
from app.geoid_prefixes.cover import (
    MAX_EXTENT_GEOID_PREFIXES,
    STATE_CODE_LENGTH,
    PrefixCover,
    UniverseCounter,
    compute_prefix_cover,
)
from app.models import DistrictrMap

logger = logging.getLogger(__name__)

_BLOCK_ID_PATTERN = "^[0-9]{15}$"

STATE_ABBREVIATIONS: dict[str, str] = {
    "01": "AL",
    "02": "AK",
    "04": "AZ",
    "05": "AR",
    "06": "CA",
    "08": "CO",
    "09": "CT",
    "10": "DE",
    "11": "DC",
    "12": "FL",
    "13": "GA",
    "15": "HI",
    "16": "ID",
    "17": "IL",
    "18": "IN",
    "19": "IA",
    "20": "KS",
    "21": "KY",
    "22": "LA",
    "23": "ME",
    "24": "MD",
    "25": "MA",
    "26": "MI",
    "27": "MN",
    "28": "MS",
    "29": "MO",
    "30": "MT",
    "31": "NE",
    "32": "NV",
    "33": "NH",
    "34": "NJ",
    "35": "NM",
    "36": "NY",
    "37": "NC",
    "38": "ND",
    "39": "OH",
    "40": "OK",
    "41": "OR",
    "42": "PA",
    "44": "RI",
    "45": "SC",
    "46": "SD",
    "47": "TN",
    "48": "TX",
    "49": "UT",
    "50": "VT",
    "51": "VA",
    "53": "WA",
    "54": "WV",
    "55": "WI",
    "56": "WY",
    "72": "PR",
}
"""Two-letter abbreviation by state FIPS code."""


class MissingStateLayerError(LookupError):
    """A state that a module's block IDs start with has no block layer."""


@dataclass(frozen=True)
class ExtentGeoidPrefixesResult:
    districtr_map_slug: str
    block_layer: str | None
    """None when neither of the module's layers holds census block IDs."""
    cover: PrefixCover | None
    """The stored list and its multiple; None when there is no block layer."""


def state_module_slug(state_code: str) -> str:
    """Slug of the module whose block layer is the state's universe."""
    abbreviation = STATE_ABBREVIATIONS.get(state_code)
    if abbreviation is None:
        raise MissingStateLayerError(f"No state has FIPS code {state_code!r}")
    return f"{abbreviation.lower()}_custom_districts_v2"


def _layer(name: str) -> TableClause:
    return table(name, column("path", String), schema=GERRY_DB_SCHEMA)


def _is_block_id(path: ColumnElement) -> ColumnElement[bool]:
    return path.regexp_match(_BLOCK_ID_PATTERN)


def _prefix(path: ColumnElement, length: int) -> ColumnElement[str]:
    # A literal length, so that SELECT and GROUP BY render the same expression.
    return func.left(path, literal_column(str(int(length))))


class _Layers:
    """Lookups shared by every module of one run: which layers hold census
    blocks, each state's block layer, and each state's block count."""

    def __init__(self, session: Session):
        self.session = session
        self._holds_blocks: dict[str, bool] = {}
        self._state_layers: dict[str, str] = {}
        self._state_counts: dict[str, int] = {}

    def holds_blocks(self, name: str) -> bool:
        if name not in self._holds_blocks:
            exists_as_table = self.session.execute(
                select(func.to_regclass(func.format("%I.%I", GERRY_DB_SCHEMA, name)))
            ).scalar()
            path = _layer(name).c.path
            self._holds_blocks[name] = exists_as_table is not None and bool(
                self.session.execute(
                    select(exists().where(_is_block_id(path)))
                ).scalar()
            )
        return self._holds_blocks[name]

    def block_layer(self, districtr_map: DistrictrMap) -> str | None:
        for name in (districtr_map.child_layer, districtr_map.parent_layer):
            if name is not None and self.holds_blocks(name):
                return name
        return None

    def state_layer(self, state_code: str) -> str:
        if state_code not in self._state_layers:
            slug = state_module_slug(state_code)
            state_map = (
                self.session.execute(
                    select(DistrictrMap).where(
                        col(DistrictrMap.districtr_map_slug) == slug
                    )
                )
                .scalars()
                .first()
            )
            if state_map is None:
                raise MissingStateLayerError(
                    f"State {STATE_ABBREVIATIONS[state_code]} (FIPS {state_code}) "
                    f"has no block layer: module {slug} does not exist"
                )
            name = self.block_layer(state_map)
            if name is None:
                raise MissingStateLayerError(
                    f"State {STATE_ABBREVIATIONS[state_code]} (FIPS {state_code}) "
                    f"has no block layer: module {slug} has no census block IDs"
                )
            self._state_layers[state_code] = name
        return self._state_layers[state_code]

    def state_count(self, state_code: str) -> int:
        if state_code not in self._state_counts:
            path = _layer(self.state_layer(state_code)).c.path
            self._state_counts[state_code] = self.session.execute(
                select(func.count()).where(
                    _is_block_id(path),
                    func.left(path, STATE_CODE_LENGTH) == state_code,
                )
            ).scalar_one()
        return self._state_counts[state_code]

    def universe_counter(self) -> UniverseCounter:
        """Counts state blocks under prefixes in SQL, one query per state and
        level; only the counts reach Python."""

        def count(prefixes: Sequence[str]) -> dict[str, int]:
            length = len(prefixes[0])
            if length == STATE_CODE_LENGTH:
                return {p: self.state_count(p) for p in prefixes}
            by_state: dict[str, list[str]] = defaultdict(list)
            for p in prefixes:
                by_state[p[:STATE_CODE_LENGTH]].append(p)
            counts: dict[str, int] = {}
            for state_code, state_prefixes in by_state.items():
                path = _layer(self.state_layer(state_code)).c.path
                prefix = _prefix(path, length)
                rows = self.session.execute(
                    select(prefix, func.count())
                    .where(
                        _is_block_id(path),
                        prefix
                        == any_(
                            bindparam("prefixes", state_prefixes, type_=ARRAY(String))
                        ),
                    )
                    .group_by(prefix)
                )
                counts.update({p: n for p, n in rows})
            return counts

        return count

    def cover(self, block_layer: str) -> PrefixCover:
        """The prefix cover of a block layer's census blocks."""
        path = _layer(block_layer).c.path
        state_code = _prefix(path, STATE_CODE_LENGTH)
        per_state: dict[str, int] = {
            code: n
            for code, n in self.session.execute(
                select(state_code, func.count())
                .where(_is_block_id(path))
                .group_by(state_code)
            )
        }
        module_blocks = sum(per_state.values())
        if len(per_state) <= MAX_EXTENT_GEOID_PREFIXES and all(
            self.state_layer(code) == block_layer or self.state_count(code) == n
            for code, n in per_state.items()
        ):
            # Every block of its states: the state codes are an exact cover.
            return PrefixCover(
                prefixes=sorted(per_state),
                module_blocks=module_blocks,
                covered_blocks=module_blocks,
            )
        block_ids = self.session.execute(
            select(path).where(_is_block_id(path))
        ).scalars()
        return compute_prefix_cover(block_ids, self.universe_counter())


def set_extent_geoid_prefixes(
    session: Session,
    districtr_maps: Sequence[DistrictrMap],
    *,
    dry_run: bool = False,
) -> list[ExtentGeoidPrefixesResult]:
    """Compute each module's prefix cover and store its prefixes.

    Modules on the same block layer share one computation. A module with no
    census block layer gets NULL. With `dry_run`, nothing is written. Raises
    MissingStateLayerError, before any write, when a state the blocks start
    with has no block layer.
    """
    layers = _Layers(session)
    by_layer: dict[str | None, list[DistrictrMap]] = defaultdict(list)
    for districtr_map in districtr_maps:
        by_layer[layers.block_layer(districtr_map)].append(districtr_map)

    covers = {
        name: layers.cover(name) if name is not None else None for name in by_layer
    }

    results: list[ExtentGeoidPrefixesResult] = []
    for name, maps in by_layer.items():
        cover = covers[name]
        if not dry_run:
            session.execute(
                update(DistrictrMap)
                .where(col(DistrictrMap.uuid).in_([m.uuid for m in maps]))
                .values(extent_geoid_prefixes=cover.prefixes if cover else None)
            )
        results += [
            ExtentGeoidPrefixesResult(
                districtr_map_slug=m.districtr_map_slug, block_layer=name, cover=cover
            )
            for m in maps
        ]
    return results


def set_new_map_extent_geoid_prefixes(
    session: Session, districtr_map_uuid: str | UUID
) -> None:
    """The module-creation step after the extent: store the new module's
    prefix cover.

    A state without a block layer yet (its custom-districts module is created
    later) leaves the list NULL with a warning; the importer skips modules
    without a list, and `set-extent-geoid-prefixes` fills it later.
    """
    districtr_map = session.execute(
        select(DistrictrMap).where(col(DistrictrMap.uuid) == districtr_map_uuid)
    ).scalar_one()
    try:
        (result,) = set_extent_geoid_prefixes(session, [districtr_map])
    except MissingStateLayerError as error:
        logger.warning(
            "extent_geoid_prefixes of %s left unset: %s. Run "
            "`set-extent-geoid-prefixes --districtr-map-slug %s` once the "
            "state's block layer exists.",
            districtr_map.districtr_map_slug,
            error,
            districtr_map.districtr_map_slug,
        )
        return
    if result.cover is not None:
        logger.info(
            "extent_geoid_prefixes of %s: %d entries, multiple %.2f",
            result.districtr_map_slug,
            len(result.cover.prefixes),
            result.cover.multiple,
        )
