"""Build the app's static package from finished chains of an ensemble-chains run.

The chains are generated outside this repo. A run folder holds ``configs.json``
(the chain configurations), ``inputs/<state>.graph.json`` (the units, their
adjacency and the starting plans) and, per state and configuration, one chain
per starting plan: ``runs/<state>/<config>/start<i>.npz`` (per-plan series),
``start<i>.plans.npz`` (stored plans) and ``start<i>.json`` (facts). A chain
is made in segments of equal length, each starting from the last plan of the
one before; the files of segment k > 0 are named ``start<i>.seg<k>.npz`` and
so on. The package takes one starting plan's chain from every configuration,
joined over the segments all of them have finished; each configuration becomes
one preset.

Layout under the output folder:

- ``index.json`` — module slug and one preset per configuration.
- ``histograms.json`` — the panel's metrics on bins every preset shares, so
  their histograms can be drawn over each other.
- ``<preset>/summary.json`` — distributions of the series the chains recorded.
- ``<preset>/segment.json`` and ``thumbs/NNN.svg`` — the last segment's stored
  run of consecutive plans, one district map per plan.
- ``<preset>/sample.json`` — stored random plans from the whole chain: plan
  numbers, the panel's metrics and every assignment.
- ``<preset>/geometry.json`` — unit outlines a sampled assignment is drawn with.
- ``<preset>/manifest.json`` — the chain's facts.

District ids are the app's 1-based zone numbers. Partisan numbers take the
Democratic point of view, as the app's evaluation does.
"""

import json
import logging
import math
import os
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import geopandas as gpd
import numpy as np
import shapely

from transforms.graph import _gpkg_layer_name

logger = logging.getLogger(__name__)

PACKAGE_VERSION = 2
PACKAGE_DIRNAME = "package"
CONTINUOUS_BUCKETS = 100
QUANTILES = np.linspace(0.0, 1.0, 201)
SIGNIFICANT_DIGITS = 6
# A float series taking at most this many distinct values is stored as those
# exact values with counts (``kind: discrete``) rather than as equal-width
# buckets: a seat share minus a fixed vote share, say, lands on a handful of
# points, and bucket centres would misstate them.
DISCRETE_MAX_VALUES = 32
# An election whose smaller party holds less than this share of the two-party
# vote is left out of the mean disproportionality.
MIN_PARTY_SHARE = 0.10
# Most bins a shared histogram is drawn with; wider ranges get wider bins.
MAX_BINS = 40
# Assignments are stored one character per unit: the character whose code is
# this plus the zone number (``decodeAssignment`` in the app).
ZONE_CHAR_OFFSET = 48
MAX_ZONE = 126 - ZONE_CHAR_OFFSET
# Every segment of a chain stores this many random plans; the package keeps
# about as many for the whole chain, spread evenly over the stored ones, so
# ``sample.json`` does not grow with the chain.
SAMPLE_PLANS = 1000

# Freedom to Vote Act (S.2747) proportionality test, as the app's evaluation panel
# applies it (app/src/app/utils/elections.ts, EvalPanel/PartisanSection.tsx).
FTV_MIN_THRESHOLD = 0.07
FTV_REQUIRED_PASSES = 3
FTV_FLOAT_TOLERANCE = 1e-9

THUMB_VIEWBOX_WIDTH = 1000
THUMB_MAX_BYTES = 10_000
# Simplification tolerance of the unit outlines, in viewBox units; a thumbnail is
# drawn a quarter of the viewBox wide, so two units is under a pixel.
GEOMETRY_TOLERANCE = 2
# The app's zone palette (app/src/app/constants/colors.ts, colorScheme); zone k takes
# entry (k - 1) modulo its length.
ZONE_COLORS = (
    "#0099cd",
    "#ffca5d",
    "#00cd99",
    "#99cd00",
    "#cd0099",
    "#aa44ef",
    "#8dd3c7",
    "#bebada",
    "#fb8072",
    "#80b1d3",
    "#fdb462",
    "#b3de69",
    "#fccde5",
    "#bc80bd",
    "#ccebc5",
    "#ffed6f",
    "#ffffb3",
    "#a6cee3",
    "#1f78b4",
    "#b2df8a",
    "#33a02c",
    "#fb9a99",
    "#e31a1c",
    "#fdbf6f",
    "#ff7f00",
    "#cab2d6",
    "#6a3d9a",
    "#b15928",
    "#64ffda",
    "#00B8D4",
    "#A1887F",
    "#76FF03",
    "#DCE775",
    "#B388FF",
    "#FF80AB",
    "#D81B60",
    "#26A69A",
    "#FFEA00",
    "#6200EA",
)

# Alias indexes are written under the package folder but published under their
# own module slug, so the base upload leaves this folder out.
ALIASES_DIRNAME = "aliases"


def _round(x: float) -> float:
    return float(f"{float(x):.{SIGNIFICANT_DIGITS}g}")


def _rounded(values) -> list[float]:
    return [_round(v) for v in values]


def _write_json(path: Path, data: dict, indent: int | None = None) -> None:
    separators = None if indent else (",", ":")
    path.write_text(json.dumps(data, indent=indent, separators=separators))


def _segment_file(folder: Path, start: int, segment: int, kind: str) -> Path:
    name = f"start{start}" if segment == 0 else f"start{start}.seg{segment}"
    return folder / f"{name}.{kind}"


def finished_segments(chains_dir: Path, state: str, config: str, start: int) -> int:
    """How many segments of a chain are finished, counted from segment 0."""
    folder = chains_dir / "runs" / state / config
    count = 0
    while _segment_file(folder, start, count, "json").exists():
        count += 1
    return count


def common_segments(chains_dir: Path, state: str, start: int) -> int:
    """The segments that chain ``start`` of every configuration has finished."""
    configs = json.loads((chains_dir / "configs.json").read_text())
    return min(finished_segments(chains_dir, state, key, start) for key in configs)


def load_chain(
    chains_dir: Path, state: str, config: str, start: int, segments: int | None = None
) -> dict:
    """A chain's first ``segments`` segments (every finished one when None) as
    one chain: the facts of segment 0 with ``n_plans`` of the whole, every
    segment's facts, the joined per-plan series, and the stored plans.

    The random plans are thinned to about ``SAMPLE_PLANS`` over the whole
    chain; the consecutive plans are the last segment's.
    """
    folder = chains_dir / "runs" / state / config
    count = finished_segments(chains_dir, state, config, start)
    if segments is not None:
        if segments > count:
            raise ValueError(
                f"{folder}: start {start} has {count} segments, not {segments}"
            )
        count = segments
    if count == 0:
        raise FileNotFoundError(f"{folder}: no finished chain from start {start}")
    facts = [
        json.loads(_segment_file(folder, start, k, "json").read_text())
        for k in range(count)
    ]
    series = [np.load(_segment_file(folder, start, k, "npz")) for k in range(count)]
    plans = [
        np.load(_segment_file(folder, start, k, "plans.npz")) for k in range(count)
    ]
    numbers = np.concatenate([p["random_plan_numbers"] for p in plans])
    keep = np.unique(
        np.linspace(0, len(numbers) - 1, min(len(numbers), SAMPLE_PLANS)).round()
    ).astype(np.int64)
    return {
        "facts": {**facts[0], "n_plans": sum(f["n_plans"] for f in facts)},
        "segments": facts,
        "series": {
            name: np.concatenate([part[name] for part in series])
            for name in series[0].files
            if name != "elections"
        },
        "plans": {
            "node_ids": plans[0]["node_ids"],
            "random_plan_numbers": numbers[keep],
            "random_plans": np.concatenate([p["random_plans"] for p in plans])[keep],
            "consecutive_plan_numbers": plans[-1]["consecutive_plan_numbers"],
            "consecutive_plans": plans[-1]["consecutive_plans"],
        },
        "last_plans": [
            p["last_plan"] if "last_plan" in p.files else None for p in plans
        ],
    }


# ── Cut edges between blocks ──────────────────────────────────────────────────


class BlockAdjacencies:
    """The block adjacencies between every pair of adjacent VTDs, from the
    combined graph's ``weighted_edges`` (``transforms/graph.py``). A block edge
    is cut exactly when its two VTDs sit in different districts, so the weight
    sum over cut VTD pairs is the count the app reports for a shatterable
    module (``block_cut_edges`` in backend/app/evaluation). ``left`` and
    ``right`` are column indices into ``node_ids``."""

    def __init__(self, node_ids: np.ndarray, graph_npz: str | Path):
        graph = np.load(graph_npz, allow_pickle=False)
        if not bool(graph["has_weighted_edges"]):
            raise ValueError(f"{graph_npz} carries no block-edge weights")
        graph_ids = graph["node_ids"]
        column = {node: i for i, node in enumerate(node_ids.tolist())}
        keys = graph["we_keys"]
        try:
            self.left = np.array([column[graph_ids[a]] for a in keys[:, 0]])
            self.right = np.array([column[graph_ids[b]] for b in keys[:, 1]])
        except KeyError as missing:
            raise ValueError(f"Graph VTD {missing} is not a chain unit") from None
        self.weights = graph["we_vals"].astype(np.int64)

    def cut(self, assignments: np.ndarray) -> np.ndarray:
        """Cut edges of each plan (rows) or of one plan."""
        separated = assignments[..., self.left] != assignments[..., self.right]
        return separated @ self.weights


def block_cut_edge_series(
    chains_dir: Path,
    state: str,
    config: str,
    start: int,
    graph_npz: str | Path,
    rustrecom: str | Path,
    segments: int | None = None,
) -> np.ndarray:
    """Every plan's cut edges counted between blocks, from a repeat of the chain.

    A chain records its cut edges between VTDs and stores few of its plans. The
    chain program repeats a segment plan for plan from the same starting plan
    and seed, so the plans are regenerated here, segment after segment, and
    counted over the combined graph's block adjacencies. The repeat's own count
    between VTDs must equal the recorded one at every plan, and its last plan
    of a segment the stored one.
    """
    chain = load_chain(chains_dir, state, config, start, segments)
    recorded = chain["series"]["cut_edges"]
    graph_json = chains_dir / "inputs" / f"{state}.graph.json"
    document = json.loads(graph_json.read_text())
    nodes = document["nodes"]
    node_ids = np.array([node["id"] for node in nodes])
    if node_ids.tolist() != chain["plans"]["node_ids"].tolist():
        raise ValueError(f"{graph_json} lists other units than the chain's plans")
    adjacencies = BlockAdjacencies(node_ids, graph_npz)
    assign = np.array([node[f"start_{start}"] for node in nodes], dtype=np.int64)
    first_zone = int(assign.min())
    assign -= first_zone
    series = np.empty(chain["facts"]["n_plans"], np.int32)

    def check(plan: int, reported: int) -> None:
        if reported != recorded[plan]:
            raise ValueError(
                f"plan {plan}: the repeat counts {reported} cut edges between VTDs, "
                f"the recorded chain {recorded[plan]}"
            )

    done = 0
    for segment, (facts, last_plan) in enumerate(
        zip(chain["segments"], chain["last_plans"])
    ):
        n = facts["n_plans"]
        config_doc = {
            **facts["rustrecom_config"],
            "graph_json": str(graph_json.resolve()),
        }
        temporary = []
        if segment:
            # A later segment starts from the plan the repeat has reached.
            for node, zone in zip(nodes, assign.tolist()):
                node[config_doc["assignment_col"]] = zone + first_zone
            with tempfile.NamedTemporaryFile(
                "w", suffix=".graph.json", delete=False
            ) as g:
                json.dump(document, g)
            temporary.append(g.name)
            config_doc["graph_json"] = g.name
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
            json.dump(config_doc, f)
        temporary.append(f.name)
        process = subprocess.Popen(
            [str(rustrecom), "chain", "--config", f.name],
            stdout=subprocess.PIPE,
            bufsize=1 << 20,
        )
        # The chain program reports its starting plan first. That is plan 0 of
        # segment 0, and the last plan of the segment before for a later one.
        i = done - 1
        try:
            for line in process.stdout:
                if line.startswith(b'{"step"'):
                    step = json.loads(line)["step"]
                    i += 1
                    first, second = step["dists"]
                    assign[step["nodes"][0]] = first
                    assign[step["nodes"][1]] = second
                    check(i, step["num_cut_edges"])
                    series[i] = adjacencies.cut(assign)
                elif line.startswith(b'{"init"'):
                    reported = json.loads(line)["init"]["num_cut_edges"]
                    if segment == 0:
                        i = 0
                        check(0, reported)
                        series[0] = adjacencies.cut(assign)
                    else:
                        check(done - 1, reported)
        finally:
            if process.poll() is None and i + 1 != done + n:
                process.kill()
            code = process.wait()
            for path in temporary:
                os.unlink(path)
        if code != 0 or i + 1 != done + n:
            raise RuntimeError(
                f"Segment {segment} ended with exit code {code} after "
                f"{i + 1 - done} of {n} plans"
            )
        if last_plan is not None and not np.array_equal(last_plan, assign + first_zone):
            raise ValueError(
                f"segment {segment}: the repeat ends on another plan than the stored one"
            )
        done += n
    return series


# ── Distributions ─────────────────────────────────────────────────────────────


def distribution(values: np.ndarray) -> dict:
    """Bucket counts and order statistics of one per-plan series.

    Integer-dtype series get one bucket per integer from min to max: bucket ``i``
    counts plans whose value is ``edges[i]`` (``edges[i + 1] = edges[i] + 1``).
    A float series with at most ``DISCRETE_MAX_VALUES`` distinct values is
    ``discrete``: ``edges`` lists those values in order and ``counts[i]`` the plans
    at ``edges[i]``. Other series get ``CONTINUOUS_BUCKETS`` equal-width buckets
    over min..max, each half-open except the last, which includes max, plus
    ``quantiles`` at ``QUANTILES`` (linear interpolation). Non-finite values are
    excluded and counted in ``n_missing``.
    """
    values = np.asarray(values)
    finite = values[np.isfinite(values)] if values.dtype.kind == "f" else values
    if finite.size == 0:
        raise ValueError("Series has no finite values")
    lo, hi = finite.min(), finite.max()
    result: dict = {}
    if np.issubdtype(values.dtype, np.integer):
        result["kind"] = "integer"
        result["edges"] = list(range(int(lo), int(hi) + 2))
        result["counts"] = np.bincount(finite - lo).tolist()
        result["median"] = _round(np.median(finite))
        result["min"] = int(lo)
        result["max"] = int(hi)
    elif len(distinct := np.unique(finite)) <= DISCRETE_MAX_VALUES:
        result["kind"] = "discrete"
        result["edges"] = _rounded(distinct)
        result["counts"] = [int((finite == v).sum()) for v in distinct]
        result["median"] = _round(np.median(finite))
        result["min"] = _round(lo)
        result["max"] = _round(hi)
    else:
        result["kind"] = "continuous"
        if lo == hi:
            edges = np.array([lo, hi])
            counts = np.array([finite.size])
        else:
            edges = np.linspace(lo, hi, CONTINUOUS_BUCKETS + 1)
            counts, _ = np.histogram(finite, bins=edges)
        result["edges"] = _rounded(edges)
        result["counts"] = counts.tolist()
        result["median"] = _round(np.median(finite))
        result["min"] = _round(lo)
        result["max"] = _round(hi)
        result["quantiles"] = _rounded(np.quantile(finite, QUANTILES))
    if finite.size != values.size:
        result["n_missing"] = int(values.size - finite.size)
    return result


def ftv_elections(elections: list[str]) -> list[str] | None:
    """The two most recent ``pres_*`` and two most recent ``sen_*`` elections, or
    ``None`` when either pair is incomplete (``selectFtvElections`` in the app)."""

    def year(key: str) -> int:
        return 2000 + int(key.split("_")[-1])

    def top_two(office: str) -> list[str]:
        keys = [e for e in elections if e.split("_")[0] == office]
        return sorted(keys, key=year, reverse=True)[:2]

    pres, sen = top_two("pres"), top_two("sen")
    if len(pres) < 2 or len(sen) < 2:
        return None
    return [*pres, *sen]


def ftv_summary(
    disproportionality: dict[str, np.ndarray], elections: list[str], num_dists: int
) -> dict | None:
    """Share of plans with ``|disproportionality| <= threshold`` in at least
    ``FTV_REQUIRED_PASSES`` of the FTV elections."""
    keys = ftv_elections(elections)
    if keys is None:
        return None
    threshold = max(FTV_MIN_THRESHOLD, 1 / num_dists)
    passes = sum(
        (np.abs(disproportionality[k]) <= threshold + FTV_FLOAT_TOLERANCE).astype(int)
        for k in keys
    )
    return {
        "elections": keys,
        "threshold": _round(threshold),
        "share_passing": _round(np.mean(passes >= FTV_REQUIRED_PASSES)),
    }


# ── Series ────────────────────────────────────────────────────────────────────


def dem_vote_shares(facts: dict) -> np.ndarray:
    dem = np.array(facts["statewide_dem"], float)
    rep = np.array(facts["statewide_rep"], float)
    return dem / (dem + rep)


def mean_disproportionality(facts: dict, dem_seats: np.ndarray) -> dict:
    """One number per plan: the mean over elections of Democratic seat share
    minus Democratic two-party vote share. Elections where either party is
    below ``MIN_PARTY_SHARE`` are left out. Every value is ``offset`` plus a
    whole multiple of ``step``."""
    share = dem_vote_shares(facts)
    kept = np.minimum(share, 1 - share) >= MIN_PARTY_SHARE
    k, n_elections = facts["n_districts"], int(kept.sum())
    seats = dem_seats[:, kept].astype(np.int64).sum(axis=1)
    offset = -float(share[kept].mean())
    step = 1 / (k * n_elections)
    return {
        "values": seats * step + offset,
        "elections": [e for e, keep in zip(facts["elections"], kept) if keep],
        "lattice": (step, offset),
    }


def panel_series(chain: dict, block_cut_edges: np.ndarray) -> dict:
    """The series the panel charts, as ``{name: (values, lattice)}``; a lattice
    is ``(step, offset)`` when every value is offset plus a whole multiple of
    step, and None for a continuous series."""
    series = chain["series"]
    disproportionality = mean_disproportionality(chain["facts"], series["dem_seats"])
    return {
        "mean_disproportionality": (
            disproportionality["values"],
            disproportionality["lattice"],
        ),
        "county_splits": (series["county_splits"], (1, 0)),
        "polsby_popper_mean": (series["polsby_popper_mean"].astype(np.float64), None),
        "cut_edges": (block_cut_edges, (1, 0)),
    }


def shared_edges(series: list[np.ndarray], lattice: tuple | None) -> np.ndarray:
    """Bin edges covering every series. On a lattice each bin spans a whole
    number of lattice values and its edges fall halfway between two of them."""
    lo, hi = min(s.min() for s in series), max(s.max() for s in series)
    if lattice is None:
        return np.linspace(lo, hi if hi > lo else lo + 1e-9, MAX_BINS + 1)
    step, offset = lattice
    first, last = round((lo - offset) / step), round((hi - offset) / step)
    width = max(1, math.ceil((last - first + 1) / MAX_BINS))
    return (np.arange(first, last + width + 1, width) - 0.5) * step + offset


def histograms(by_preset: dict[str, dict], extras: dict[str, dict]) -> dict:
    """``histograms.json``: per metric the shared ``edges`` and each preset's
    ``counts``; ``step`` is the lattice step of a metric that has one."""
    presets = list(by_preset)
    metrics = {}
    for name in next(iter(by_preset.values())):
        lattice = by_preset[presets[0]][name][1]
        edges = shared_edges([by_preset[p][name][0] for p in presets], lattice)
        metrics[name] = {
            "edges": [float(f"{edge:.9g}") for edge in edges],
            "step": None if lattice is None else float(f"{lattice[0]:.9g}"),
            "counts": {
                p: np.histogram(by_preset[p][name][0], bins=edges)[0].tolist()
                for p in presets
            },
            **extras.get(name, {}),
        }
    return {"presets": presets, "metrics": metrics}


def summary(chain: dict, block_cut_edges: np.ndarray) -> dict:
    """``summary.json`` with the distributions the chain's series support."""
    facts, series = chain["facts"], chain["series"]
    elections, k = facts["elections"], facts["n_districts"]
    dem_seats = series["dem_seats"]
    shares = dem_vote_shares(facts)
    per_election = {
        e: dem_seats[:, i].astype(np.int64) / k - shares[i]
        for i, e in enumerate(elections)
    }
    aggregate = mean_disproportionality(facts, dem_seats)
    out = {
        "n_plans": facts["n_plans"],
        "num_dists": k,
        "elections": elections,
        "seats": {
            e: distribution(dem_seats[:, i].astype(np.int64))
            for i, e in enumerate(elections)
        },
        "disproportionality": {e: distribution(v) for e, v in per_election.items()},
        "mean_disproportionality": {
            **distribution(aggregate["values"]),
            "elections": aggregate["elections"],
        },
        "county_splits": distribution(series["county_splits"]),
        "cut_edges": {**distribution(block_cut_edges), "unit_type": "block"},
        "polsby_popper": {
            # Stored as float32; bucketed as float64 so every numpy version
            # places a value on a bucket edge the same way.
            "mean": distribution(series["polsby_popper_mean"].astype(np.float64)),
            "min": distribution(series["polsby_popper_min"].astype(np.float64)),
        },
    }
    ftv = ftv_summary(per_election, elections, k)
    if ftv is not None:
        out["ftv"] = ftv
    return out


COUNTY_NOTES = {
    "ct": (
        "Connecticut has no county governments. “County” here means one of the "
        "state's eight historical counties, the county units of the 2020 Census."
    ),
}
"""Per state, what "county" means where the word needs explaining."""


def preset_label(region_weights: dict) -> str:
    """A configuration's name in a reader's words: the kind of line its region
    weights favor most."""
    county = region_weights.get("county", 0)
    cousub = region_weights.get("cousub", 0)
    if not county and not cousub:
        return "No boundary focus"
    if county == cousub:
        return "County and subdivision boundary focused"
    return (
        "County boundary focused" if county > cousub else "Subdivision boundary focused"
    )


def preset_description(region_weights: dict) -> str:
    """What a configuration's region weights favor, in a reader's words: the
    end of a sentence that starts with the collection's name."""
    county = region_weights.get("county", 0)
    cousub = region_weights.get("cousub", 0)
    if not county and not cousub:
        return "has no preference for either kind of line"
    if county == cousub:
        return "prefers county lines and county subdivision lines equally"
    first, second = (
        ("county lines", "county subdivision lines")
        if county > cousub
        else ("county subdivision lines", "county lines")
    )
    if not min(county, cousub):
        return f"prefers district boundaries that follow {first}"
    return (
        f"prefers district boundaries that follow {first} most, "
        f"and {second} to a smaller degree"
    )


def encode_assignment(zones: np.ndarray) -> str:
    return (zones.astype(np.uint8) + ZONE_CHAR_OFFSET).tobytes().decode("ascii")


def sample(chain: dict, series: dict, adjacencies: BlockAdjacencies) -> dict:
    """``sample.json``: the stored random plans with the panel's metrics."""
    plans = chain["plans"]
    numbers, assignments = plans["random_plan_numbers"], plans["random_plans"]
    if int(assignments.max()) > MAX_ZONE:
        raise ValueError(f"A zone number above {MAX_ZONE} has no character")
    if not np.array_equal(
        adjacencies.cut(assignments), series["cut_edges"][0][numbers]
    ):
        raise ValueError("Stored plans and the block cut-edge series disagree")
    return {
        "plans": numbers.tolist(),
        "values": {
            name: _rounded(values[numbers])
            if lattice != (1, 0)
            else values[numbers].tolist()
            for name, (values, lattice) in series.items()
        },
        "assignments": [encode_assignment(row) for row in assignments],
    }


# ── Maps ──────────────────────────────────────────────────────────────────────


def load_coverage(vtd_gpkg: str | Path, node_ids: np.ndarray) -> np.ndarray:
    """VTD polygons for drawing, in ``node_ids`` order: longitude and latitude,
    with longitude shrunk by the cosine of the state's middle latitude so that
    distances east-west and north-south are drawn at one scale there. Meridians
    and parallels stay straight and at right angles, so a border that follows
    them is drawn straight."""
    gdf = gpd.read_file(vtd_gpkg, layer=_gpkg_layer_name(vtd_gpkg))
    gdf = gdf[["path", "geometry"]].set_index("path")
    coverage = gdf.to_crs("EPSG:4326").loc[node_ids].geometry.to_numpy()
    _, south, _, north = shapely.total_bounds(coverage)
    shrink = float(np.cos(np.radians((south + north) / 2)))
    return shapely.transform(coverage, lambda xy: xy * [shrink, 1.0])


class DistrictDissolver:
    """Dissolves VTD polygons into districts, reusing the union of any district whose
    VTD set is unchanged since an earlier plan (consecutive chain steps redraw two)."""

    def __init__(self, coverage: np.ndarray):
        self.coverage = coverage
        self._cache: dict[bytes, shapely.Geometry] = {}

    def districts(self, assignment: np.ndarray, num_dists: int) -> list:
        out = []
        for k in range(num_dists):
            mask = assignment == k
            key = np.packbits(mask).tobytes()
            if key not in self._cache:
                self._cache[key] = shapely.coverage_union_all(self.coverage[mask])
            out.append(self._cache[key])
        if len(self._cache) > 4 * num_dists:
            keep = {np.packbits(assignment == k).tobytes() for k in range(num_dists)}
            self._cache = {k: v for k, v in self._cache.items() if k in keep}
        return out


def thumbnail_svg(
    districts: list,
    bounds: tuple[float, float, float, float],
    max_bytes: int = THUMB_MAX_BYTES,
) -> str:
    """An SVG map of ``districts`` (zone k = ``districts[k - 1]``) filled with the zone
    palette and separated by thin white borders, fitted to ``bounds``.

    Districts are simplified together as a coverage (no gaps or overlaps appear),
    starting at one viewBox unit of tolerance and coarsening until the file fits in
    ``max_bytes``."""
    minx, miny, maxx, maxy = bounds
    scale = THUMB_VIEWBOX_WIDTH / (maxx - minx)
    height = round((maxy - miny) * scale)
    tolerance = 1 / scale
    while True:
        simplified = shapely.coverage_simplify(np.array(districts), tolerance)
        paths = [
            f'<path data-district="{zone}" fill="{ZONE_COLORS[(zone - 1) % len(ZONE_COLORS)]}"'
            ' vector-effect="non-scaling-stroke"'
            f' d="{_path_data(geom, minx, maxy, scale)}"/>'
            for zone, geom in enumerate(simplified, start=1)
        ]
        svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" '
            f'viewBox="0 0 {THUMB_VIEWBOX_WIDTH} {height}">'
            '<g stroke="#fff" stroke-width="1" stroke-linejoin="round" '
            'fill-rule="evenodd">' + "".join(paths) + "</g></svg>"
        )
        if len(svg.encode()) <= max_bytes:
            return svg
        if tolerance > maxx - minx:
            raise ValueError(f"Districts cannot be drawn in {max_bytes} bytes")
        tolerance *= 1.5


def _path_data(geom, minx: float, maxy: float, scale: float) -> str:
    """SVG path data for a (multi)polygon in integer viewBox units, y pointing down."""
    parts = []
    for polygon in getattr(geom, "geoms", [geom]):
        if polygon.is_empty:
            continue
        for ring in [polygon.exterior, *polygon.interiors]:
            xy = np.asarray(ring.coords)[:-1]
            pts = np.rint(
                np.column_stack([(xy[:, 0] - minx) * scale, (maxy - xy[:, 1]) * scale])
            ).astype(int)
            keep = np.ones(len(pts), dtype=bool)
            keep[1:] = np.any(pts[1:] != pts[:-1], axis=1)
            pts = pts[keep]
            if len(pts) < 3:
                continue
            coords = " ".join(f"{x} {y}" for x, y in pts[1:])
            parts.append(f"M{pts[0][0]} {pts[0][1]}L{coords}Z")
    return "".join(parts)


def unit_geometry(coverage: np.ndarray) -> dict:
    """``{"width", "height", "paths"}``: the thumbnails' viewBox and one SVG path
    per unit of ``coverage`` (in its order), simplified together as a coverage so
    neighbours keep a shared edge. A unit too small to draw gets an empty path."""
    minx, miny, maxx, maxy = shapely.total_bounds(coverage)
    scale = THUMB_VIEWBOX_WIDTH / (maxx - minx)
    simplified = shapely.coverage_simplify(
        np.asarray(coverage), GEOMETRY_TOLERANCE / scale
    )
    return {
        "width": THUMB_VIEWBOX_WIDTH,
        "height": round((maxy - miny) * scale),
        "paths": [_path_data(g, minx, maxy, scale) for g in simplified],
    }


# ── Package ───────────────────────────────────────────────────────────────────


def write_package(
    chains_dir: str | Path,
    state: str,
    start: int,
    module_slug: str,
    vtd_gpkg: str | Path,
    graph_npz: str | Path,
    block_cut_edges: dict[str, np.ndarray],
    out: str | Path,
    default_preset: str | None = None,
) -> Path:
    """Write the package for ``state`` from chain ``start`` of every configuration.

    ``block_cut_edges`` holds each configuration's ``block_cut_edge_series``.
    """
    chains_dir, out = Path(chains_dir), Path(out)
    configs = json.loads((chains_dir / "configs.json").read_text())
    generated_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    coverage = bounds = geometry = adjacencies = None
    by_preset, entries, elections = {}, [], None

    segments = common_segments(chains_dir, state, start)
    for key, config in configs.items():
        chain = load_chain(chains_dir, state, key, start, segments)
        facts, plans = chain["facts"], chain["plans"]
        cut_edges = block_cut_edges[key]
        if len(cut_edges) != facts["n_plans"]:
            raise ValueError(f"{key}: the block cut-edge series has another length")
        if coverage is None:
            coverage = load_coverage(vtd_gpkg, plans["node_ids"])
            bounds = tuple(shapely.total_bounds(coverage))
            geometry = unit_geometry(coverage)
            adjacencies = BlockAdjacencies(plans["node_ids"], graph_npz)
        series = panel_series(chain, cut_edges)
        by_preset[key] = series
        elections = mean_disproportionality(facts, chain["series"]["dem_seats"])[
            "elections"
        ]

        folder = out / key
        (folder / "thumbs").mkdir(parents=True, exist_ok=True)
        _write_json(folder / "summary.json", summary(chain, cut_edges))
        numbers = plans["consecutive_plan_numbers"]
        _write_json(
            folder / "segment.json",
            {"start": int(numbers[0]), "steps": [{"plan": int(i)} for i in numbers]},
        )
        consecutive = plans["consecutive_plans"].astype(np.int64) - 1
        dissolver = DistrictDissolver(coverage)
        for i, assignment in enumerate(consecutive):
            districts = dissolver.districts(assignment, facts["n_districts"])
            (folder / "thumbs" / f"{i:03d}.svg").write_text(
                thumbnail_svg(districts, bounds)
            )
        chain_sample = sample(chain, series, adjacencies)
        _write_json(folder / "sample.json", chain_sample)
        _write_json(folder / "geometry.json", geometry)
        _write_json(
            folder / "manifest.json",
            {
                "package_version": PACKAGE_VERSION,
                "generated_at": generated_at,
                "segment": {"start": int(numbers[0]), "length": len(numbers)},
                "sample": {"plans": len(chain_sample["plans"])},
                "cut_edges_unit_type": "block",
                "chain": {
                    k: v for k, v in facts.items() if k not in ("series", "kept_plans")
                },
                "segments": [
                    {
                        "plans": f["n_plans"],
                        "rng_seed": f["rustrecom_config"]["rng_seed"],
                    }
                    for f in chain["segments"]
                ],
            },
            indent=1,
        )
        region_weights = config.get("region_weights", {})
        entries.append(
            {
                "key": key,
                "label": preset_label(region_weights),
                "description": preset_description(region_weights),
                "region_weights": region_weights,
                "default": key == (default_preset or next(iter(configs))),
                "n_plans": facts["n_plans"],
                "generated_at": generated_at,
                "analysis": {"sample": len(chain_sample["plans"]), "geometry": True},
            }
        )
        logger.info("Wrote %s", folder)

    extras = {
        "mean_disproportionality": {"elections": elections},
        "cut_edges": {"unit_type": "block"},
    }
    _write_json(out / "histograms.json", histograms(by_preset, extras))
    index = {"module_slug": module_slug, "histograms": True, "presets": entries}
    if state in COUNTY_NOTES:
        index["county_note"] = COUNTY_NOTES[state]
    _write_json(out / "index.json", index, indent=1)
    return out


# ── Publishing ────────────────────────────────────────────────────────────────


def alias_index(index: dict, alias_slug: str, base_slug: str) -> dict:
    """``index.json`` for a module that reads another module's package: the same
    presets, each naming the ``package`` folder to read from. The app's CDN
    client fetches a preset's files from ``ensembles/<package>/`` when that
    field is present. A custom-districts module shares its base module's
    ensemble this way; the app's own district-count gate keeps plans of other
    sizes out of the comparison."""
    return {
        **index,
        "module_slug": alias_slug,
        "presets": [{**preset, "package": base_slug} for preset in index["presets"]],
    }


def upload_targets(package_dir: str | Path, module_slug: str) -> list[tuple[Path, str]]:
    """(local file, S3 key) for every file in ``package_dir``, keyed
    ``ensembles/<module_slug>/<relative path>``."""
    package_dir = Path(package_dir)
    return [
        (path, f"ensembles/{module_slug}/{path.relative_to(package_dir).as_posix()}")
        for path in sorted(package_dir.rglob("*"))
        if path.is_file() and path.relative_to(package_dir).parts[0] != ALIASES_DIRNAME
    ]


def content_type(path: Path) -> str:
    return {".json": "application/json", ".svg": "image/svg+xml"}.get(
        path.suffix, "application/octet-stream"
    )
