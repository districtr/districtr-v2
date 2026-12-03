"""The prefix-cover generator, as a pure function (no database)."""

import random
from itertools import combinations, product

import pytest

from app.geoid_prefixes.cover import (
    compute_prefix_cover,
    is_block_id,
    universe_counter,
)


def _blocks(stem: str, count: int) -> list[str]:
    """`count` block IDs under `stem`."""
    return [f"{stem}{i:0{15 - len(stem)}d}" for i in range(count)]


def _brute_force(
    module: list[str], universe: list[str], max_entries: int
) -> tuple[int, int] | None:
    """(fewest extra blocks, fewest entries reaching it) over every list of at
    most `max_entries` prefixes of the module's IDs; None when none covers."""
    nodes = sorted({b[:n] for b in module for n in range(2, 16)})
    best: tuple[int, int] | None = None
    for size in range(1, max_entries + 1):
        for prefixes in combinations(nodes, size):
            if all(b.startswith(prefixes) for b in module):
                extra = sum(u.startswith(prefixes) for u in universe) - len(module)
                if best is None or extra < best[0]:
                    best = (extra, size)
    return best


# Two tracts in one county, and one in another state; three binary digits of
# block number under each keep the tree small enough to enumerate.
_STEMS = ("470370101001", "470370102001", "181650204002")
_UNIVERSE = [
    stem + "".join(bits) for stem in _STEMS for bits in product("01", repeat=3)
]


@pytest.mark.parametrize("seed", range(20))
@pytest.mark.parametrize("max_entries", [1, 2, 3])
def test_matches_brute_force(seed: int, max_entries: int):
    rng = random.Random(seed)
    module = sorted(rng.sample(_UNIVERSE, rng.randint(1, 10)))
    expected = _brute_force(module, _UNIVERSE, max_entries)

    if expected is None:
        with pytest.raises(ValueError, match="cannot cover"):
            compute_prefix_cover(module, universe_counter(_UNIVERSE), max_entries)
        return

    cover = compute_prefix_cover(module, universe_counter(_UNIVERSE), max_entries)
    prefixes = tuple(cover.prefixes)
    assert all(b.startswith(prefixes) for b in module)
    assert cover.module_blocks == len(module)
    assert cover.covered_blocks == sum(u.startswith(prefixes) for u in _UNIVERSE)
    assert (cover.covered_blocks - cover.module_blocks, len(prefixes)) == expected


def test_whole_state_is_its_state_code():
    state = _blocks("2005107", 30) + _blocks("2005108", 30) + _blocks("2016701", 30)
    universe = state + _blocks("4703701", 30)

    cover = compute_prefix_cover(state, universe_counter(universe))

    assert cover.prefixes == ["20"]
    assert cover.module_blocks == cover.covered_blocks == 90
    assert cover.multiple == 1.0


def test_whole_county_is_its_county_code():
    counties = {code: _blocks(code + "01", 25) for code in ("47031", "47035", "47037")}
    universe = [b for blocks in counties.values() for b in blocks]

    cover = compute_prefix_cover(counties["47037"], universe_counter(universe))

    assert cover.prefixes == ["47037"]
    assert cover.multiple == 1.0


def test_non_census_ids_are_skipped():
    county = _blocks("4703701", 20)
    universe = county + _blocks("4703901", 20)
    named_units = [
        "ALAMO_GRAZING",
        "47037010100",
        "4703701010010000",
        "4703701010O1001",
    ]

    with_named = compute_prefix_cover(county + named_units, universe_counter(universe))
    without = compute_prefix_cover(county, universe_counter(universe + named_units))

    assert with_named == without
    assert with_named.module_blocks == 20
    assert not any(is_block_id(u) for u in named_units)


def test_module_without_census_ids_is_an_error():
    with pytest.raises(ValueError, match="no census block IDs"):
        compute_prefix_cover(["ALAMO_GRAZING"], universe_counter([]))


def test_stops_at_the_fewest_entries_once_exact():
    tracts = {t: _blocks(f"47037{t}01", 12) for t in ("01", "02", "03", "04")}
    universe = [b for blocks in tracts.values() for b in blocks]
    module = tracts["01"] + tracts["02"] + tracts["03"]

    cover = compute_prefix_cover(module, universe_counter(universe), max_entries=16)

    assert cover.prefixes == ["4703701", "4703702", "4703703"]
    assert cover.multiple == 1.0


def test_exact_nodes_are_never_counted_below():
    """A whole county is settled at its county code: the universe is counted
    at most down to 5-digit prefixes, whatever the depth of the blocks."""
    counties = {code: _blocks(code + "01", 25) for code in ("47031", "47035", "47037")}
    counter = universe_counter(b for blocks in counties.values() for b in blocks)
    requested: list[int] = []

    def recording_counter(prefixes):
        requested.append(len(prefixes[0]))
        return counter(prefixes)

    compute_prefix_cover(counties["47037"], recording_counter)

    assert requested == [2, 3, 4, 5]


def test_a_tie_down_a_single_child_chain_takes_the_longest_prefix():
    # Two blocks in each of five tracts; the universe adds a third block per
    # tract. Two entries cannot separate five tracts, so every prefix from
    # "47" to "470370" admits the same five extra blocks; the list takes the
    # longest, where the tracts branch.
    module = [b for t in range(5) for b in _blocks(f"470370{t}0001", 2)]
    universe = [b for t in range(5) for b in _blocks(f"470370{t}0001", 3)]

    cover = compute_prefix_cover(module, universe_counter(universe), max_entries=2)

    assert cover.prefixes == ["470370"]
    assert cover.covered_blocks == 15
    assert cover.multiple == 1.5
