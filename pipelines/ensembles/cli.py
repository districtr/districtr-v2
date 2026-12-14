import gzip
import json
import logging
from pathlib import Path

import click
import numpy as np

from ensembles import package

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


@click.group()
def ensembles() -> None:
    """Package finished ensemble chains for the app."""
    pass


def _cut_edges_file(folder: str | Path, config: str, start: int) -> Path:
    return Path(folder) / f"{config}.start{start}.block_cut_edges.npy"


@ensembles.command("chain-cut-edges")
@click.option(
    "--chains-dir", required=True, help="Folder with configs.json, inputs/ and runs/"
)
@click.option("--state", required=True, help="State folder under runs/, e.g. co")
@click.option(
    "--config", "configs", multiple=True, help="Configuration key [default: all]"
)
@click.option(
    "--start", default=0, show_default=True, help="Starting plan of the chains"
)
@click.option("--graph-npz", required=True, help="Combined block/VTD graph npz")
@click.option(
    "--rustrecom", required=True, help="The chain program the chains ran with"
)
@click.option("--out-dir", "-o", required=True)
def chain_cut_edges(
    chains_dir: str,
    state: str,
    configs: tuple[str, ...],
    start: int,
    graph_npz: str,
    rustrecom: str,
    out_dir: str,
) -> None:
    """Repeat finished chains to count every plan's cut edges between blocks."""
    keys = configs or tuple(json.loads((Path(chains_dir) / "configs.json").read_text()))
    Path(out_dir).mkdir(parents=True, exist_ok=True)
    segments = package.common_segments(Path(chains_dir), state, start)
    for key in keys:
        series = package.block_cut_edge_series(
            Path(chains_dir), state, key, start, graph_npz, rustrecom, segments
        )
        target = _cut_edges_file(out_dir, key, start)
        np.save(target, series)
        logger.info("Wrote %s", target)


@ensembles.command("package")
@click.option(
    "--chains-dir", required=True, help="Folder with configs.json, inputs/ and runs/"
)
@click.option("--state", required=True, help="State folder under runs/, e.g. co")
@click.option(
    "--start", default=0, show_default=True, help="Starting plan of the chains"
)
@click.option(
    "--module-slug", required=True, help="districtr_map_slug the ensemble belongs to"
)
@click.option("--vtd-gpkg", required=True, help="VTD GeoPackage (GerryDB export)")
@click.option("--graph-npz", required=True, help="Combined block/VTD graph npz")
@click.option("--cut-edges-dir", required=True, help="Output folder of chain-cut-edges")
@click.option(
    "--default-preset", default=None, help="[default: the first configuration]"
)
@click.option(
    "--out-dir",
    "-o",
    default=None,
    help="Package folder [default: ../data/ensembles/<module-slug>/package]",
)
def package_cmd(
    chains_dir: str,
    state: str,
    start: int,
    module_slug: str,
    vtd_gpkg: str,
    graph_npz: str,
    cut_edges_dir: str,
    default_preset: str | None,
    out_dir: str | None,
) -> None:
    """Build the app's static package from one chain of every configuration."""
    configs = json.loads((Path(chains_dir) / "configs.json").read_text())
    block_cut_edges = {
        key: np.load(_cut_edges_file(cut_edges_dir, key, start)) for key in configs
    }
    out = (
        Path(out_dir)
        if out_dir
        else Path("../data/ensembles") / module_slug / package.PACKAGE_DIRNAME
    )
    package.write_package(
        chains_dir,
        state,
        start,
        module_slug,
        vtd_gpkg,
        graph_npz,
        block_cut_edges,
        out,
        default_preset,
    )
    logger.info("Wrote %s", out)


@ensembles.command("publish")
@click.option(
    "--module-slug", required=True, help="districtr_map_slug the ensemble belongs to"
)
@click.option(
    "--package-dir",
    default=None,
    help="Package folder [default: ../data/ensembles/<module-slug>/package]",
)
@click.option(
    "--alias",
    "aliases",
    multiple=True,
    help="Another module slug that reads this package (e.g. the custom-districts "
    "module); gets an index.json of its own pointing here. Repeatable.",
)
@click.option("--dry-run", is_flag=True, help="List the uploads without uploading")
def publish(
    module_slug: str, package_dir: str | None, aliases: tuple[str, ...], dry_run: bool
) -> None:
    """Upload a module's package to s3://<S3_BUCKET>/ensembles/<module-slug>/,
    plus an index.json under each --alias slug that points at it."""
    from core.settings import settings

    folder = (
        Path(package_dir)
        if package_dir
        else Path("../data/ensembles") / module_slug / package.PACKAGE_DIRNAME
    )
    if not (folder / "index.json").exists():
        raise click.ClickException(f"{folder} has no index.json; run package first")
    targets = package.upload_targets(folder, module_slug)
    index = json.loads((folder / "index.json").read_text())
    alias_dir = folder / package.ALIASES_DIRNAME
    for alias in aliases:
        alias_path = alias_dir / alias / "index.json"
        alias_path.parent.mkdir(parents=True, exist_ok=True)
        alias_path.write_text(
            json.dumps(package.alias_index(index, alias, module_slug), indent=1)
        )
        targets.append((alias_path, f"ensembles/{alias}/index.json"))
    s3_client = None if dry_run else settings.get_s3_client()
    if not dry_run and s3_client is None:
        raise click.ClickException("S3 client is not initialized")
    for path, key in targets:
        uri = f"s3://{settings.S3_BUCKET}/{key}"
        if dry_run:
            click.echo(f"{uri}\t{path.stat().st_size}")
            continue
        # The CDN serves objects as stored, so every file goes up gzip-encoded:
        # a preset's sampled plans are megabytes of JSON, mostly repeated digits.
        s3_client.put_object(
            Bucket=settings.S3_BUCKET,
            Key=key,
            Body=gzip.compress(path.read_bytes()),
            ContentType=package.content_type(path),
            ContentEncoding="gzip",
        )
        logger.info("Uploaded %s", uri)
    logger.info("%s %d files", "Would upload" if dry_run else "Uploaded", len(targets))
