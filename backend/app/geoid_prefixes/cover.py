"""Prefix covers of a module's census block IDs.

A cover is a list of block-ID prefixes such that every census block of the
module starts with one of them. A prefix also matches the blocks of the
universe (the module's state or states) that lie outside the module: these are
the cover's extra blocks. The multiple is (module blocks + extra blocks) /
module blocks; 1.0 means the cover is exact.

`compute_prefix_cover` returns, among covers of at most `max_entries`
prefixes, one with the fewest extra blocks, and among those one with the
fewest entries. The method is an exact dynamic program over the tree of
prefixes of the module's block IDs:

- A node is a prefix of length 2 (the state code) to 15 (one block).
- extra(p) = universe blocks under p - module blocks under p.
- table(p)[k] = fewest extra blocks that cover the module blocks under p with
  at most k prefixes. Node p either lists itself (one entry, extra(p) extra
  blocks) or covers each of its children separately (entries and extra blocks
  add up over the children).
- An exact node (0 extra blocks) is final: the program lists it and stops
  there. Tables stop at the first exact k and at `max_entries`.

Universe blocks are counted through a `UniverseCounter` callback, level by
level and only for the nodes the program examines, so only counts of the
universe reach the program. Memory grows with the module's own blocks.
"""

import math
import re
from bisect import bisect_left
from collections import defaultdict
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from functools import reduce
from itertools import accumulate

BLOCK_ID_LENGTH = 15
STATE_CODE_LENGTH = 2
MAX_EXTENT_GEOID_PREFIXES = 16

_BLOCK_ID_RE = re.compile(r"[0-9]{15}")
_INF = math.inf

# table[k] for k = 0..len(table) - 1; table[0] is always _INF (zero entries
# cover nothing), values are non-increasing in k, and k beyond the end has the
# last value.
_Table = list[float]

UniverseCounter = Callable[[Sequence[str]], Mapping[str, int]]
"""Maps prefixes, all of one length between 2 and 14, to the number of
universe block IDs that start with each. A prefix with zero blocks may be
left out of the result."""


def is_block_id(geo_id: str) -> bool:
    """True for a census block ID: exactly 15 ASCII digits."""
    return _BLOCK_ID_RE.fullmatch(geo_id) is not None


@dataclass(frozen=True)
class PrefixCover:
    prefixes: list[str]
    """Sorted block-ID prefixes; every module block starts with one of them."""
    module_blocks: int
    """Census blocks of the module."""
    covered_blocks: int
    """Universe blocks matched by the prefixes, the module's blocks included."""

    @property
    def multiple(self) -> float:
        return self.covered_blocks / self.module_blocks


def universe_counter(universe_block_ids: Iterable[str]) -> UniverseCounter:
    """A `UniverseCounter` over block IDs held in memory.

    IDs other than census block IDs are ignored.
    """
    ids = sorted({i for i in universe_block_ids if is_block_id(i)})

    def count(prefixes: Sequence[str]) -> dict[str, int]:
        # ":" sorts right after "9", so [p, p + ":") spans the IDs starting with p.
        return {p: bisect_left(ids, p + ":") - bisect_left(ids, p) for p in prefixes}

    return count


def compute_prefix_cover(
    module_block_ids: Iterable[str],
    count_universe: UniverseCounter,
    max_entries: int = MAX_EXTENT_GEOID_PREFIXES,
) -> PrefixCover:
    """The tightest cover of the module's census blocks with at most
    `max_entries` prefixes, using the fewest entries that reach it.

    IDs other than census block IDs (such as named non-census units) are
    ignored. Raises ValueError when the module has no census block IDs, or
    when it spans more states than `max_entries`.
    """
    if max_entries < 1:
        raise ValueError("max_entries must be at least 1")
    block_ids = sorted({b for b in module_block_ids if is_block_id(b)})
    if not block_ids:
        raise ValueError("The module has no census block IDs")
    return _CoverSolver(block_ids, count_universe, max_entries).solve()


def _convolve(a: _Table, b: _Table, max_entries: int) -> _Table:
    """The table of two disjoint node sets covered together, each with at
    least one entry."""
    n = min(max_entries, len(a) + len(b) - 2)
    out = [_INF] * (n + 1)
    for i in range(1, min(len(a), n)):
        a_i = a[i]
        for j in range(1, min(len(b), n - i + 1)):
            value = a_i + b[j]
            if value < out[i + j]:
                out[i + j] = value
    for k in range(2, n + 1):  # "at most k" entries
        if out[k - 1] < out[k]:
            out[k] = out[k - 1]
    return out


def _at(table: _Table, k: int) -> float:
    return table[min(k, len(table) - 1)]


class _CoverSolver:
    def __init__(
        self,
        block_ids: list[str],
        count_universe: UniverseCounter,
        max_entries: int,
    ):
        self.module_blocks = len(block_ids)
        self.max_entries = max_entries
        self.module_count: dict[str, int] = defaultdict(int)
        children: dict[str, set[str]] = defaultdict(set)
        for block_id in block_ids:
            for n in range(STATE_CODE_LENGTH, BLOCK_ID_LENGTH + 1):
                prefix = block_id[:n]
                self.module_count[prefix] += 1
                if n > STATE_CODE_LENGTH:
                    children[block_id[: n - 1]].add(prefix)
        self.children = {p: sorted(c) for p, c in children.items()}
        self.roots = sorted({b[:STATE_CODE_LENGTH] for b in block_ids})
        self.extra = self._count_extra(count_universe)
        self.tables: dict[str, _Table] = {}

    def _count_extra(self, count_universe: UniverseCounter) -> dict[str, int]:
        """extra(p) for every node the program examines, one level at a time."""
        extra: dict[str, int] = {}
        level = self.roots
        while level:
            if len(level[0]) == BLOCK_ID_LENGTH:
                # A module block is its own exact cover.
                extra.update(dict.fromkeys(level, 0))
                break
            counts = count_universe(level)
            next_level: list[str] = []
            for prefix in level:
                # Clamped at 0: a universe that lacks some module blocks makes
                # the count too small, and the list still covers every module
                # block.
                extra[prefix] = max(
                    counts.get(prefix, 0) - self.module_count[prefix], 0
                )
                if extra[prefix] > 0:
                    next_level.extend(self.children[prefix])
            level = next_level
        return extra

    def _table(self, prefix: str) -> _Table:
        table = self.tables.get(prefix)
        if table is None:
            own = self.extra[prefix]
            if own == 0:
                table = [_INF, 0]
            else:
                split = self._split_table(self.children[prefix])
                table = [_INF] + [min(own, split[k]) for k in range(1, len(split))]
            self.tables[prefix] = table
        return table

    def _split_table(self, nodes: list[str]) -> _Table:
        return reduce(
            lambda a, b: _convolve(a, b, self.max_entries),
            (self._table(node) for node in nodes),
        )

    def _pick(self, prefix: str, k: int) -> list[str]:
        """A cover of the module blocks under `prefix` with at most k entries
        and table(prefix)[k] extra blocks.

        An exact node lists itself, so a whole state or county is its state or
        county code. On a tie, a node with several children lists itself (one
        entry) and a node with one child passes to the child (as many blocks
        matched, by a longer and so more specific prefix).
        """
        own = self.extra[prefix]
        if own == 0:
            return [prefix]
        children = self.children[prefix]
        if len(children) > 1 and _at(self._table(prefix), k) == own:
            return [prefix]
        return self._pick_split(children, k)

    def _pick_split(self, nodes: list[str], k: int) -> list[str]:
        """Covers of each node, together at most k entries, reaching the
        nodes' combined table value at k."""
        tables = [self._table(node) for node in nodes]
        partial = list(
            accumulate(tables, lambda a, b: _convolve(a, b, self.max_entries))
        )
        picked: list[str] = []
        for i in range(len(nodes) - 1, 0, -1):
            rest, own = partial[i - 1], tables[i]
            j = min(
                range(1, min(len(own), k)),
                key=lambda j: _at(rest, k - j) + own[j],
            )
            picked += self._pick(nodes[i], j)
            k -= j
        return picked + self._pick(nodes[0], k)

    def solve(self) -> PrefixCover:
        table = self._split_table(self.roots)
        fewest_extra = _at(table, self.max_entries)
        if fewest_extra == _INF:
            raise ValueError(
                f"The module spans {len(self.roots)} states; "
                f"{self.max_entries} prefixes cannot cover it"
            )
        # The fewest entries that reach the fewest extra blocks.
        entries = next(k for k in range(1, len(table)) if table[k] == fewest_extra)
        prefixes = sorted(self._pick_split(self.roots, entries))
        return PrefixCover(
            prefixes=prefixes,
            module_blocks=self.module_blocks,
            covered_blocks=self.module_blocks + int(fewest_extra),
        )
