import json
import stat
import sys
import xml.etree.ElementTree as ET

import geopandas as gpd
import numpy as np
import pytest
import shapely
from shapely.geometry import Point, box

from ensembles import package

SVG_NS = "{http://www.w3.org/2000/svg}"


def test_distribution_of_an_integer_series_has_one_bucket_per_integer():
    result = package.distribution(np.array([2, 2, 3, 5]))

    assert result["kind"] == "integer"
    assert result["edges"] == [2, 3, 4, 5, 6]
    assert result["counts"] == [2, 1, 0, 1]
    assert (result["min"], result["max"], result["median"]) == (2, 5, 2.5)
    assert "quantiles" not in result


def test_distribution_of_a_continuous_series_has_equal_width_buckets_and_quantiles():
    values = np.linspace(0.0, 1.0, 401)

    result = package.distribution(values)

    assert result["kind"] == "continuous"
    assert len(result["edges"]) == package.CONTINUOUS_BUCKETS + 1
    assert result["edges"][0] == 0.0 and result["edges"][-1] == 1.0
    assert len(result["counts"]) == package.CONTINUOUS_BUCKETS
    assert sum(result["counts"]) == 401
    assert result["counts"][-1] >= 1  # the last bucket includes max
    assert len(result["quantiles"]) == 201
    assert result["quantiles"][0] == 0.0
    assert result["quantiles"][100] == 0.5
    assert result["quantiles"][-1] == 1.0
    assert result["median"] == 0.5


def test_distribution_of_a_constant_float_series_is_one_discrete_value():
    result = package.distribution(np.full(5, 0.25))

    assert result["kind"] == "discrete"
    assert result["edges"] == [0.25]
    assert result["counts"] == [5]


def test_distribution_excludes_and_counts_non_finite_values():
    result = package.distribution(np.array([0.1, np.nan, 0.3]))

    assert sum(result["counts"]) == 2
    assert result["n_missing"] == 1


def test_distribution_stores_few_valued_float_series_as_exact_values():
    values = np.array([-0.0565, 0.0685, 0.0685, 0.1935, 0.0685, -0.0565])
    dist = package.distribution(values)
    assert dist["kind"] == "discrete"
    assert dist["edges"] == [-0.0565, 0.0685, 0.1935]
    assert dist["counts"] == [2, 3, 1]
    assert "quantiles" not in dist
    assert dist["median"] == 0.0685


def test_distribution_keeps_many_valued_float_series_continuous():
    dist = package.distribution(np.linspace(0, 1, 500))
    assert dist["kind"] == "continuous"
    assert len(dist["counts"]) == package.CONTINUOUS_BUCKETS


def test_ftv_elections_takes_the_two_latest_presidential_and_senate_contests():
    elections = ["ag_18", "gov_18", "pres_16", "pres_20", "pres_24", "sen_16", "sen_20"]

    assert package.ftv_elections(elections) == [
        "pres_24",
        "pres_20",
        "sen_20",
        "sen_16",
    ]
    assert package.ftv_elections(["pres_20", "pres_24", "sen_20"]) is None


def test_ftv_summary_counts_plans_passing_three_of_four_elections():
    # 8 districts: threshold max(0.07, 1/8) = 0.125. Plan 0 passes all four,
    # plan 1 three (one value sits exactly on the threshold), plan 2 two,
    # plan 3 none.
    disproportionality = {
        "pres_24": np.array([0.0, 0.125, 0.0, 0.3]),
        "pres_20": np.array([0.1, -0.1, 0.2, -0.3]),
        "sen_20": np.array([-0.1, 0.05, -0.2, 0.3]),
        "sen_16": np.array([0.05, 0.2, 0.1, 0.3]),
        "gov_18": np.array([0.5, 0.5, 0.5, 0.5]),
    }
    elections = ["gov_18", "pres_20", "pres_24", "sen_16", "sen_20"]

    result = package.ftv_summary(disproportionality, elections, num_dists=8)

    assert result == {
        "elections": ["pres_24", "pres_20", "sen_20", "sen_16"],
        "threshold": 0.125,
        "share_passing": 0.5,
    }


def test_ftv_threshold_is_at_least_seven_percent():
    shares = {e: np.array([0.0]) for e in ("pres_20", "pres_24", "sen_18", "sen_20")}

    result = package.ftv_summary(shares, sorted(shares), num_dists=20)

    assert result["threshold"] == 0.07


def _parse_svg(svg):
    root = ET.fromstring(svg)
    return root, root.findall(f".//{SVG_NS}path")


def test_thumbnail_svg_draws_one_coloured_path_per_district():
    districts = [box(0, 0, 1000, 1000), box(1000, 0, 2000, 1000)]

    svg = package.thumbnail_svg(districts, (0, 0, 2000, 1000))

    root, paths = _parse_svg(svg)
    assert root.get("viewBox") == f"0 0 {package.THUMB_VIEWBOX_WIDTH} 500"
    assert [p.get("data-district") for p in paths] == ["1", "2"]
    assert [p.get("fill") for p in paths] == list(package.ZONE_COLORS[:2])
    assert root.find(f"{SVG_NS}g").get("stroke") == "#fff"
    assert "<text" not in svg
    # y points down: the bottom edge (y = 0 in map units) sits at the viewBox's bottom
    assert paths[0].get("d").startswith("M") and " 500" in paths[0].get("d")


def test_load_coverage_draws_in_longitude_and_latitude(tmp_path):
    # Two units between the same parallels and meridians, sixty degrees north.
    gdf = gpd.GeoDataFrame(
        {"path": ["west", "east"]},
        geometry=[box(-106, 59, -105, 61), box(-105, 59, -104, 61)],
        crs="EPSG:4269",
    )
    gpkg = tmp_path / "zz_districtr_vtd_view_v2.gpkg"
    gdf.to_file(gpkg, layer=package._gpkg_layer_name(gpkg), driver="GPKG")

    east, west = package.load_coverage(gpkg, np.array(["east", "west"]))

    half = np.cos(np.radians(60))
    assert np.allclose(west.bounds, (-106 * half, 59, -105 * half, 61))
    assert np.allclose(east.bounds, (-105 * half, 59, -104 * half, 61))
    assert np.isclose(west.area, west.envelope.area)


def test_thumbnail_svg_simplifies_until_it_fits():
    circle = Point(0, 0).buffer(1000, quad_segs=500)
    halves = [
        circle.intersection(box(-1000, -1000, 0, 1000)),
        circle.intersection(box(0, -1000, 1000, 1000)),
    ]
    bounds = tuple(shapely.total_bounds(np.array(halves)))

    svg = package.thumbnail_svg(halves, bounds, max_bytes=2_000)

    assert len(svg.encode()) <= 2_000
    assert len(_parse_svg(svg)[1]) == 2


def test_upload_targets_key_every_file_under_the_module(tmp_path):
    (tmp_path / "recom_b" / "thumbs").mkdir(parents=True)
    (tmp_path / "index.json").write_text("{}")
    (tmp_path / "recom_b" / "thumbs" / "000.svg").write_text("<svg/>")

    targets = package.upload_targets(tmp_path, "co")

    assert [key for _, key in targets] == [
        "ensembles/co/index.json",
        "ensembles/co/recom_b/thumbs/000.svg",
    ]
    assert package.content_type(targets[1][0]) == "image/svg+xml"


def test_upload_targets_leave_alias_indexes_out(tmp_path):
    (tmp_path / "index.json").write_text("{}")
    (tmp_path / package.ALIASES_DIRNAME / "other").mkdir(parents=True)
    (tmp_path / package.ALIASES_DIRNAME / "other" / "index.json").write_text("{}")
    keys = [key for _, key in package.upload_targets(tmp_path, "base")]
    assert keys == ["ensembles/base/index.json"]


def test_alias_index_points_every_preset_at_the_base_package():
    index = {
        "module_slug": "co_congressional_districts_v2",
        "histograms": True,
        "presets": [
            {
                "key": "unweighted",
                "label": "No surcharge",
                "default": True,
                "n_plans": 3,
            }
        ],
    }
    alias = package.alias_index(
        index, "co_custom_districts_v2", "co_congressional_districts_v2"
    )
    assert alias["module_slug"] == "co_custom_districts_v2"
    assert alias["histograms"] is True
    assert alias["presets"][0]["package"] == "co_congressional_districts_v2"
    assert alias["presets"][0]["key"] == "unweighted"
    assert "package" not in index["presets"][0]


def _graph_npz(path, node_ids, pairs, weights):
    np.savez(
        path,
        node_ids=np.array(node_ids),
        has_weighted_edges=np.bool_(True),
        we_keys=np.array(pairs, dtype=np.int32).reshape(-1, 2),
        we_vals=np.array(weights, dtype=np.int32),
    )
    return path


def test_block_adjacencies_sum_block_edges_across_cut_vtd_pairs(tmp_path):
    # Path a-b-c with 3 and 5 block adjacencies between neighbours; the graph
    # lists VTDs in a different order from the chain.
    graph = _graph_npz(
        tmp_path / "graph.npz", ["c", "a", "b"], [[1, 2], [2, 0]], [3, 5]
    )
    adjacencies = package.BlockAdjacencies(np.array(["a", "b", "c"]), graph)
    assignments = np.array([[0, 0, 0], [0, 1, 1], [0, 0, 1], [0, 1, 0]], dtype=np.uint8)

    assert adjacencies.cut(assignments).tolist() == [0, 3, 5, 8]
    assert adjacencies.cut(assignments[3]) == 8


def test_block_adjacencies_refuse_a_graph_without_weights(tmp_path):
    graph = tmp_path / "graph.npz"
    np.savez(
        graph,
        node_ids=np.array(["a"]),
        has_weighted_edges=np.bool_(False),
        we_keys=np.empty((0, 2), dtype=np.int32),
        we_vals=np.empty(0, dtype=np.int32),
    )
    with pytest.raises(ValueError, match="no block-edge weights"):
        package.BlockAdjacencies(np.array(["a"]), graph)


FACTS = {
    "n_districts": 4,
    "elections": ["pres_20", "sen_20", "gov_18"],
    # Democratic two-party shares 0.6, 0.5 and 0.95.
    "statewide_dem": [600, 500, 950],
    "statewide_rep": [400, 500, 50],
}


def test_mean_disproportionality_averages_seat_share_minus_vote_share():
    dem_seats = np.array([[4, 2, 4], [2, 2, 4], [0, 1, 4]], dtype=np.int8)

    result = package.mean_disproportionality(FACTS, dem_seats)

    # gov_18 is left out: the smaller party holds 5% of its two-party vote.
    assert result["elections"] == ["pres_20", "sen_20"]
    expected = [
        (1.0 - 0.6 + 0.5 - 0.5) / 2,
        (0.5 - 0.6 + 0.5 - 0.5) / 2,
        (0.0 - 0.6 + 0.25 - 0.5) / 2,
    ]
    assert result["values"] == pytest.approx(expected)
    step, offset = result["lattice"]
    assert step == pytest.approx(1 / 8)
    assert ((result["values"] - offset) / step) == pytest.approx([6, 4, 1])


def test_shared_edges_centre_one_bin_on_each_lattice_value():
    edges = package.shared_edges([np.array([3, 5]), np.array([4, 7])], (1, 0))

    assert edges.tolist() == [2.5, 3.5, 4.5, 5.5, 6.5, 7.5]


def test_shared_edges_widen_bins_past_the_bin_limit():
    values = np.arange(0, 3 * package.MAX_BINS)

    edges = package.shared_edges([values], (1, 0))

    assert len(edges) - 1 == package.MAX_BINS
    assert edges[0] == -0.5 and edges[1] - edges[0] == 3
    assert edges[-1] >= values.max() + 0.5


def test_shared_edges_follow_an_offset_lattice():
    edges = package.shared_edges([np.array([-0.3, -0.05, 0.2])], (0.25, -0.05))

    assert edges == pytest.approx([-0.425, -0.175, 0.075, 0.325])


def test_shared_edges_of_a_continuous_series_span_every_series():
    edges = package.shared_edges([np.array([0.2, 0.3]), np.array([0.1, 0.25])], None)

    assert len(edges) == package.MAX_BINS + 1
    assert edges[0] == pytest.approx(0.1) and edges[-1] == pytest.approx(0.3)


def test_histograms_count_every_preset_on_the_same_bins():
    by_preset = {
        "first": {"county_splits": (np.array([3, 3, 4]), (1, 0))},
        "second": {"county_splits": (np.array([5, 6]), (1, 0))},
    }

    result = package.histograms(by_preset, {"county_splits": {"unit_type": "x"}})

    metric = result["metrics"]["county_splits"]
    assert result["presets"] == ["first", "second"]
    assert metric["edges"] == [2.5, 3.5, 4.5, 5.5, 6.5]
    assert metric["step"] == 1
    assert metric["counts"] == {"first": [2, 1, 0, 0], "second": [0, 0, 1, 1]}
    assert metric["unit_type"] == "x"


def test_preset_label_names_the_favored_line():
    assert package.preset_label({"county": 0.5, "cousub": 0.3}) == (
        "County boundary focused"
    )
    assert package.preset_label({"county": 0.3, "cousub": 0.5}) == (
        "Subdivision boundary focused"
    )
    assert package.preset_label({"county": 0.5, "cousub": 0.5}) == (
        "County and subdivision boundary focused"
    )
    assert package.preset_label({}) == "No boundary focus"


def test_preset_description_names_the_larger_weight_first():
    assert package.preset_description({"county": 0.5, "cousub": 0.3}) == (
        "prefers district boundaries that follow county lines most, "
        "and county subdivision lines to a smaller degree"
    )
    assert package.preset_description({"county": 0.3, "cousub": 0.5}).startswith(
        "prefers district boundaries that follow county subdivision lines most"
    )
    assert package.preset_description({"county": 0.5}) == (
        "prefers district boundaries that follow county lines"
    )
    assert package.preset_description({}) == "has no preference for either kind of line"


def test_encode_assignment_writes_one_character_per_unit():
    assert package.encode_assignment(np.array([1, 2, 8, 52])) == "128d"


# ── A whole run folder ────────────────────────────────────────────────────────

# Four unit squares in a row, a|b|c|d, split into two districts of two units.
UNITS = ["vtd:a", "vtd:b", "vtd:c", "vtd:d"]
PAIRS = [[0, 1], [1, 2], [2, 3]]
BLOCK_WEIGHTS = [2, 3, 4]
# The only two-district plans of contiguous pairs alternate between ab|cd and
# its relabelling; the chain below also visits a|bcd-like states to vary scores.
PLANS = np.array(
    [
        [1, 1, 2, 2],
        [1, 2, 2, 2],
        [1, 1, 1, 2],
        [1, 1, 2, 2],
        [2, 2, 1, 1],
        [1, 2, 2, 2],
    ],
    dtype=np.uint8,
)


REGION_WEIGHTS = {"first": {"county": 0.5, "cousub": 0.3}, "second": {}}


def _write_run(tmp_path, configs=("first", "second"), segmented=False):
    """A run folder with one six-plan chain per configuration, in one segment
    or in two segments of three plans."""
    chains = tmp_path / "chains"
    (chains / "inputs").mkdir(parents=True)
    (chains / "configs.json").write_text(
        json.dumps(
            {
                key: {"label": key.title(), "region_weights": REGION_WEIGHTS[key]}
                for key in configs
            }
        )
    )
    nodes = [{"id": unit, "start_0": int(zone)} for unit, zone in zip(UNITS, PLANS[0])]
    (chains / "inputs" / "zz.graph.json").write_text(json.dumps({"nodes": nodes}))
    n = len(PLANS)
    vtd_cut = np.array(
        [(plan[:-1] != plan[1:]).sum() for plan in PLANS], dtype=np.int32
    )
    series = {
        "cut_edges": vtd_cut,
        "county_splits": np.array([0, 1, 1, 0, 0, 1], dtype=np.int32),
        "polsby_popper_mean": np.linspace(0.2, 0.4, n).astype(np.float32),
        "polsby_popper_min": np.linspace(0.1, 0.3, n).astype(np.float32),
        "dem_seats": np.array(
            [[1, 1], [2, 1], [1, 0], [1, 1], [1, 1], [2, 2]], dtype=np.int8
        ),
        "rep_seats": np.array(
            [[1, 1], [0, 1], [1, 2], [1, 1], [1, 1], [0, 0]], dtype=np.int8
        ),
    }
    # (file stem, plans of the segment, random plans, consecutive plans)
    segments = (
        [
            ("start0", range(0, 3), [1], [1, 2]),
            ("start0.seg1", range(3, 6), [4], [3, 4]),
        ]
        if segmented
        else [("start0", range(0, n), [1, 4], [2, 3])]
    )
    for key in configs:
        folder = chains / "runs" / "zz" / key
        folder.mkdir(parents=True)
        for index, (stem, rows, at_random, consecutive) in enumerate(segments):
            rows = list(rows)
            np.savez(
                folder / f"{stem}.npz",
                elections=np.array(["pres_20", "sen_20"]),
                **{name: values[rows] for name, values in series.items()},
            )
            kept = {
                "node_ids": np.array(UNITS),
                "random_plan_numbers": np.array(at_random),
                "random_plans": PLANS[at_random],
                "consecutive_plan_numbers": np.array(consecutive),
                "consecutive_plans": PLANS[consecutive],
            }
            if segmented:
                kept["last_plan"] = PLANS[rows[-1]]
            np.savez(folder / f"{stem}.plans.npz", **kept)
            chain_config = {
                "n_steps": len(rows) + (index > 0),
                "rng_seed": 1 + 1000 * index,
                "graph_json": "inputs/zz.graph.json",
                "assignment_col": "segment_start" if index else "start_0",
            }
            facts = {
                "state": "zz",
                "config": key,
                "label": key.title(),
                "start": 0,
                "n_plans": len(rows),
                "n_districts": 2,
                "elections": ["pres_20", "sen_20"],
                "statewide_dem": [600, 500],
                "statewide_rep": [400, 500],
                "series": {},
                "kept_plans": {},
                "rustrecom_config": chain_config,
            }
            (folder / f"{stem}.json").write_text(json.dumps(facts))
    gpkg = tmp_path / "zz_vtd.gpkg"
    gpd.GeoDataFrame(
        {"path": UNITS},
        geometry=[box(-105 + 0.1 * i, 39, -104.9 + 0.1 * i, 39.1) for i in range(4)],
        crs="EPSG:4326",
    ).to_file(gpkg, layer="zz_vtd", driver="GPKG")
    graph = _graph_npz(tmp_path / "graph.npz", UNITS, PAIRS, BLOCK_WEIGHTS)
    block_cut = np.array(
        [
            sum(w for (a, b), w in zip(PAIRS, BLOCK_WEIGHTS) if plan[a] != plan[b])
            for plan in PLANS
        ],
        dtype=np.int32,
    )
    return chains, gpkg, graph, block_cut


CHAIN_STUB = """#!{python}
import json, sys
config = json.load(open(sys.argv[sys.argv.index("--config") + 1]))
plans = {plans}
def cut(plan):
    return sum(a != b for a, b in zip(plan, plan[1:]))
graph = json.load(open(config["graph_json"]))
at = plans.index([node[config["assignment_col"]] for node in graph["nodes"]])
print(json.dumps({{"init": {{"num_cut_edges": cut(plans[at])}}}}))
for plan in plans[at + 1:at + config["n_steps"]]:
    zones = [z - 1 for z in plan]
    nodes = [[i for i, z in enumerate(zones) if z == d] for d in (0, 1)]
    print(json.dumps({{"step": {{"dists": [0, 1], "nodes": nodes, "num_cut_edges": cut(plan) + {offset}}}}}))
"""


def _chain_stub(tmp_path, offset=0):
    """A stand-in for the chain program that replays ``PLANS`` from the plan
    in the graph file's assignment column."""
    stub = tmp_path / "chain-stub"
    stub.write_text(
        CHAIN_STUB.format(python=sys.executable, plans=PLANS.tolist(), offset=offset)
    )
    stub.chmod(stub.stat().st_mode | stat.S_IXUSR)
    return stub


def test_block_cut_edge_series_counts_every_plan_of_the_repeated_chain(tmp_path):
    chains, _, graph, block_cut = _write_run(tmp_path)

    series = package.block_cut_edge_series(
        chains, "zz", "first", 0, graph, _chain_stub(tmp_path)
    )

    assert series.tolist() == block_cut.tolist()


def test_block_cut_edge_series_stops_when_the_repeat_departs_from_the_chain(tmp_path):
    chains, _, graph, _ = _write_run(tmp_path)

    with pytest.raises(ValueError, match="cut edges between VTDs"):
        package.block_cut_edge_series(
            chains, "zz", "first", 0, graph, _chain_stub(tmp_path, offset=1)
        )


def test_load_chain_joins_the_segments_of_a_chain(tmp_path):
    chains, _, _, _ = _write_run(tmp_path, segmented=True)
    whole, _, _, _ = _write_run(tmp_path / "whole")

    chain = package.load_chain(chains, "zz", "first", 0)
    one = package.load_chain(whole, "zz", "first", 0)

    assert chain["facts"]["n_plans"] == 6 and len(chain["segments"]) == 2
    for name, values in one["series"].items():
        assert chain["series"][name].tolist() == values.tolist()
    assert chain["plans"]["random_plan_numbers"].tolist() == [1, 4]
    assert chain["plans"]["random_plans"].tolist() == PLANS[[1, 4]].tolist()
    assert chain["plans"]["consecutive_plan_numbers"].tolist() == [3, 4]
    assert package.load_chain(chains, "zz", "first", 0, 1)["facts"]["n_plans"] == 3
    assert package.common_segments(chains, "zz", 0) == 2


def test_load_chain_thins_the_stored_random_plans(tmp_path, monkeypatch):
    chains, _, _, _ = _write_run(tmp_path, segmented=True)
    monkeypatch.setattr(package, "SAMPLE_PLANS", 1)

    plans = package.load_chain(chains, "zz", "first", 0)["plans"]

    assert plans["random_plan_numbers"].tolist() == [1]
    assert plans["random_plans"].tolist() == PLANS[[1]].tolist()


def test_block_cut_edge_series_repeats_every_segment(tmp_path):
    chains, _, graph, block_cut = _write_run(tmp_path, segmented=True)

    series = package.block_cut_edge_series(
        chains, "zz", "first", 0, graph, _chain_stub(tmp_path)
    )

    assert series.tolist() == block_cut.tolist()


def test_block_cut_edge_series_refuses_a_segment_ending_on_another_plan(tmp_path):
    chains, _, graph, _ = _write_run(tmp_path, segmented=True)
    stored = chains / "runs" / "zz" / "first" / "start0.plans.npz"
    kept = dict(np.load(stored))
    kept["last_plan"] = PLANS[4]
    np.savez(stored, **kept)

    with pytest.raises(ValueError, match="ends on another plan"):
        package.block_cut_edge_series(
            chains, "zz", "first", 0, graph, _chain_stub(tmp_path)
        )


def test_write_package_joins_a_segmented_chain(tmp_path, monkeypatch):
    chains, gpkg, graph, block_cut = _write_run(tmp_path, segmented=True)
    out = tmp_path / "package"
    monkeypatch.setitem(package.COUNTY_NOTES, "zz", "What a county is here.")

    package.write_package(
        chains,
        "zz",
        0,
        "zz_module",
        gpkg,
        graph,
        {"first": block_cut, "second": block_cut},
        out,
    )

    index = json.loads((out / "index.json").read_text())
    assert index["presets"][0]["n_plans"] == 6
    index = json.loads((out / "index.json").read_text())
    assert index["county_note"] == "What a county is here."
    segment = json.loads((out / "first" / "segment.json").read_text())
    assert segment == {"start": 3, "steps": [{"plan": 3}, {"plan": 4}]}
    sample = json.loads((out / "first" / "sample.json").read_text())
    assert sample["plans"] == [1, 4]
    manifest = json.loads((out / "first" / "manifest.json").read_text())
    assert manifest["chain"]["n_plans"] == 6
    assert manifest["segments"] == [
        {"plans": 3, "rng_seed": 1},
        {"plans": 3, "rng_seed": 1001},
    ]


def test_write_package_writes_every_file_the_app_reads(tmp_path):
    chains, gpkg, graph, block_cut = _write_run(tmp_path)
    out = tmp_path / "package"

    package.write_package(
        chains,
        "zz",
        0,
        "zz_module",
        gpkg,
        graph,
        {"first": block_cut, "second": block_cut},
        out,
    )

    index = json.loads((out / "index.json").read_text())
    assert index["module_slug"] == "zz_module" and index["histograms"] is True
    assert [(p["key"], p["label"], p["default"]) for p in index["presets"]] == [
        ("first", "County boundary focused", True),
        ("second", "No boundary focus", False),
    ]
    assert index["presets"][0]["n_plans"] == 6
    assert index["presets"][0]["region_weights"] == {"county": 0.5, "cousub": 0.3}
    assert (
        index["presets"][1]["description"]
        == "has no preference for either kind of line"
    )
    assert "county_note" not in index
    assert index["presets"][0]["analysis"] == {"sample": 2, "geometry": True}

    histograms = json.loads((out / "histograms.json").read_text())
    assert set(histograms["metrics"]) == {
        "mean_disproportionality",
        "county_splits",
        "polsby_popper_mean",
        "cut_edges",
    }
    assert histograms["metrics"]["mean_disproportionality"]["elections"] == [
        "pres_20",
        "sen_20",
    ]
    assert histograms["metrics"]["cut_edges"]["unit_type"] == "block"
    for metric in histograms["metrics"].values():
        assert len(metric["edges"]) == len(metric["counts"]["first"]) + 1
        assert sum(metric["counts"]["first"]) == 6

    summary = json.loads((out / "first" / "summary.json").read_text())
    assert summary["n_plans"] == 6 and summary["num_dists"] == 2
    assert summary["cut_edges"]["unit_type"] == "block"
    assert summary["cut_edges"]["min"] == int(block_cut.min())
    assert summary["seats"]["pres_20"]["edges"] == [1, 2, 3]
    assert summary["mean_disproportionality"]["elections"] == ["pres_20", "sen_20"]
    assert set(summary["polsby_popper"]) == {"mean", "min"}

    segment = json.loads((out / "first" / "segment.json").read_text())
    assert segment == {"start": 2, "steps": [{"plan": 2}, {"plan": 3}]}
    thumbs = sorted(p.name for p in (out / "first" / "thumbs").iterdir())
    assert thumbs == ["000.svg", "001.svg"]
    assert len(_parse_svg((out / "first" / "thumbs" / "000.svg").read_text())[1]) == 2

    sample = json.loads((out / "first" / "sample.json").read_text())
    assert sample["plans"] == [1, 4]
    assert sample["assignments"] == ["1222", "2211"]
    assert sample["values"]["cut_edges"] == block_cut[[1, 4]].tolist()
    assert sample["values"]["county_splits"] == [1, 0]
    assert sample["values"]["mean_disproportionality"] == pytest.approx(
        [(1.0 - 0.6 + 0.5 - 0.5) / 2, (0.5 - 0.6 + 0.5 - 0.5) / 2]
    )

    geometry = json.loads((out / "first" / "geometry.json").read_text())
    assert geometry["width"] == package.THUMB_VIEWBOX_WIDTH
    assert len(geometry["paths"]) == 4 and all(geometry["paths"])

    manifest = json.loads((out / "first" / "manifest.json").read_text())
    assert manifest["segment"] == {"start": 2, "length": 2}
    assert manifest["chain"]["config"] == "first"
    assert "kept_plans" not in manifest["chain"]
    assert manifest["segments"] == [{"plans": 6, "rng_seed": 1}]


def test_write_package_refuses_stored_plans_that_disagree_with_the_cut_edge_series(
    tmp_path,
):
    chains, gpkg, graph, block_cut = _write_run(tmp_path, configs=("first",))

    with pytest.raises(ValueError, match="disagree"):
        package.write_package(
            chains,
            "zz",
            0,
            "zz_module",
            gpkg,
            graph,
            {"first": block_cut + 1},
            tmp_path / "out",
        )
