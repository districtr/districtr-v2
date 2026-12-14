# Pipelines

Where data processing/ELT that can happen outside the API should go. Currently all pipelines are run locally.
This project does not presently necessitate an orchestrator or cloud infra beyond object storage.
Most Input datasets come from the gerrydb project.

Structure:

- `core`: Shared configuration and models. No commands
- `tabular`: Demography and other tabular data handling.
- `tilesets`: CLI for creating tilesets consumed by Districtr v2.

## Quickstart

Using docker:

```sh
docker-compose run pipelines sh
```

From within the `pipelines` service, run commands:

```sh
python cli.py tileset create-gerrydb-tileset ...
python cli.py tabular build-parquet ...
```

## Installation

If running locally, create an environment and install deps:

```bash
uv venv
source .venv/bin/activate # for unix
uv pip install -r requirements.txt
```

To install the package in development mode run the following command from the pipelines directory:

```bash
pip install -e .
```

This will install the package in development mode, which means that any changes you make to the code will be immediately reflected in the installed package.

## Environment

The pipelines CLI requires access to S3 for many commands.

```bash
cp .env.example .env
```

And update the `S3_BUCKET`, `AWS_ACCESS_KEY_ID`, and `AWS_SECRET_ACCESS_KEY` env vars at a minimum.

All files created by the pipelines will be saved to `/tmp` by default. This can be overriden with the `OUT_SCRATCH` env var.

## Adding modules

You can add new modules by creating a click group in a new subdirectory and importing the click group to `./cli.py` and adding `cli.add_command(<my_new_module>)`. This will make your new command group's commands accessible as part of the larger CLI:

```bash
$ python cli.py --help
Usage: cli.py [OPTIONS] COMMAND [ARGS]...

  Main entry point for the districtr-v2 pipelines CLI.

Options:
  --help  Show this message and exit.

Commands:
  tabular  Tabular analysis commands.
  tileset  Tileset commands.
```

## Ensembles

`ensembles` packages finished ensemble chains for the app: sets of
computer-drawn plans the evaluation panel uses as reference distributions for
its metrics. The chains themselves are generated outside this repo. These
commands read a chain run folder and write the static files the frontend
fetches (`app/src/app/utils/api/apiHandlers/getEnsemble.ts` and
`app/src/app/components/EnsembleModal/ensembleTypes.ts` mirror them).

### Input: a chain run folder

```
configs.json                           chain configurations: {key: {label, ...}}
inputs/<state>.graph.json              units, adjacency, starting plans (start_<i>)
runs/<state>/<config>/start<i>.npz     per-plan series of one chain
runs/<state>/<config>/start<i>.plans.npz   stored plans of that chain
runs/<state>/<config>/start<i>.json    facts: plan count, elections, statewide votes,
                                       the chain program's configuration
```

A chain is made in segments of equal length. Each segment starts from the last
plan of the one before it and has its own seed, so a chain is extended by
adding segments. The three files above are segment 0; segment k is
`start<i>.seg<k>.npz`, `.plans.npz` and `.json`. Every segment stores its own
plans, and its `last_plan`. The commands join the segments that the packaged
chain of every configuration has finished.

The series read are `cut_edges`, `county_splits`, `polsby_popper_mean`,
`polsby_popper_min` and `dem_seats` (plans × elections). The stored plans are
`random_plans` with `random_plan_numbers`, and `consecutive_plans` with
`consecutive_plan_numbers`; plan numbers count along the whole chain, and
district labels are the app's 1-based zone numbers.

### Commands

A package takes one starting plan's chain (`--start`, default 0) from every
configuration; each configuration becomes one preset.

```bash
# 1. Cut edges counted between blocks, the unit the app reports for a module
#    with a block layer. A chain records its cut edges between VTDs and stores
#    few of its plans, so the chains are repeated, segment after segment, with
#    the chain program they ran with; a repeat that departs from the recorded
#    chain stops the command.
python cli.py ensembles chain-cut-edges \
    --chains-dir <run folder> --state co \
    --graph-npz ../data/graphs/co_districtr_view_v2.npz \
    --rustrecom <run folder>/build/rustrecom \
    -o ../data/ensembles/co_congressional_districts_v2/chains

# 2. The package.
python cli.py ensembles package \
    --chains-dir <run folder> --state co \
    --module-slug co_congressional_districts_v2 \
    --vtd-gpkg ../data/gerrydb/co_districtr_vtd_view_v2.gpkg \
    --graph-npz ../data/graphs/co_districtr_view_v2.npz \
    --cut-edges-dir ../data/ensembles/co_congressional_districts_v2/chains

# 3. Upload to s3://<S3_BUCKET>/ensembles/<module-slug>/. --alias gives another
#    module (the custom-districts module) an index pointing at this package.
python cli.py ensembles publish \
    --module-slug co_congressional_districts_v2 \
    --alias co_custom_districts_v2 --dry-run
```

On Colorado step 1 takes about seven minutes per chain for every 1,000,000
plans, and step 2 about one minute.

### Package

Under `../data/ensembles/<module-slug>/package/`:

| File | Content |
| --- | --- |
| `index.json` | Module slug and one preset per configuration: `key`, `label` and `description` (what its region weights prefer, in a reader's words), `region_weights`, `default`, `n_plans`, `analysis: {sample, geometry}`; `county_note` for a state whose counties need explaining (Connecticut) |
| `histograms.json` | The panel's four metrics on bins every preset shares: `edges`, `step` (lattice step, or null for a continuous metric) and `counts` per preset |
| `<preset>/summary.json` | Distributions of seats and disproportionality per election, mean disproportionality, split counties, cut edges, and Polsby-Popper mean and minimum; the share of plans passing the Freedom to Vote Act test |
| `<preset>/segment.json`, `thumbs/NNN.svg` | The last segment's stored consecutive plans: their plan numbers and one district map each. Every map in the package is drawn in longitude and latitude, never in a projection used for measuring |
| `<preset>/sample.json` | About 1,000 of the stored random plans, spread over the whole chain: plan numbers, the four metrics, and assignments (one character per unit, code 48 + zone) |
| `<preset>/geometry.json` | Unit outlines as SVG paths, in the assignments' unit order |
| `<preset>/manifest.json` | The chain's facts, and every segment's plan count and seed |

The four charted metrics are `mean_disproportionality`, `county_splits`,
`polsby_popper_mean` and `cut_edges`. Mean disproportionality is one number per
plan: the mean over elections of Democratic seat share minus Democratic share of
the statewide two-party vote, leaving out an election where either party is below
10% of that vote. Every partisan number takes the Democratic point of view.

To serve a package from somewhere other than the CDN (a local copy under
`app/public/`, say), set the frontend's `NEXT_PUBLIC_ENSEMBLE_URL` to the folder
that holds the `<module-slug>/` folders.
