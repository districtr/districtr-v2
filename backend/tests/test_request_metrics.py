import itertools
import json
import logging
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

from fastapi import Request
from fastapi.testclient import TestClient
from uvicorn.logging import DefaultFormatter

import app.main as main
from app.core.config import Environment

PROBE = "/_metric_probe/{item_id}"
CRASH = "/_metric_crash"


def _crash():
    raise RuntimeError("boom")


def test_request_metric_line_names_the_route_template(monkeypatch, capsys):
    """The per-request EMF line carries the path template, not the raw path:
    a raw path would mint one CloudWatch metric per document id. It also
    carries what CloudWatch needs to extract it (namespace, ms timestamp)."""
    monkeypatch.setattr(main, "EMIT_REQUEST_METRICS", True)
    monkeypatch.setattr(main.settings, "ENVIRONMENT", Environment.production)
    # Each request reads monotonic twice, 0.25 s apart: 250 ms.
    fake_time = SimpleNamespace(
        monotonic=itertools.count(0, 0.25).__next__, time=lambda: 1_700_000_000.123
    )
    monkeypatch.setattr(main, "time", fake_time)
    main.app.add_api_route(PROBE, lambda item_id: {"ok": True})
    main.app.add_api_route(CRASH, _crash)
    try:
        client = TestClient(main.app, raise_server_exceptions=False)
        assert client.get("/_metric_probe/0a1b2c3d").status_code == 200
        assert client.get("/no/such/route").status_code == 404
        assert client.delete("/_metric_probe/x").status_code == 405
        client.request("BREW", "/no/such/route")
        assert client.get(CRASH).status_code == 500
    finally:
        main.app.router.routes[:] = [
            r
            for r in main.app.router.routes
            if getattr(r, "path", None) not in (PROBE, CRASH)
        ]

    out = capsys.readouterr().out.splitlines()
    lines = [json.loads(line) for line in out if line.startswith('{"_aws"')]
    probe, missing, wrong_method, brew, crash = lines
    assert probe["Route"] == "GET /_metric_probe/{item_id}"
    assert probe["Status"] == 200
    assert probe["Latency"] == 250.0
    aws = probe["_aws"]
    assert aws["Timestamp"] == 1_700_000_000_123
    metrics = aws["CloudWatchMetrics"][0]
    assert metrics["Namespace"] == "Districtr/production"
    assert metrics["Dimensions"] == [["Route"]]
    assert metrics["Metrics"] == [{"Name": "Latency", "Unit": "Milliseconds"}]
    assert (missing["Route"], missing["Status"]) == ("GET unmatched", 404)
    # A method the route doesn't accept, or a made-up one, can't mint metrics.
    assert wrong_method["Route"] == "OTHER /_metric_probe/{item_id}"
    assert brew["Route"] == "OTHER unmatched"
    # An unhandled exception still gets its line, as the 500 it's sent as.
    assert (crash["Route"], crash["Status"]) == ("GET /_metric_crash", 500)


def test_error_lines_start_with_error_for_the_alarm():
    """infra/monitoring.ts alarms on log events matching %^ERROR%. That holds
    only while the app's logging and uvicorn's both put the level first."""
    backend = Path(__file__).resolve().parents[1]
    app_log = subprocess.run(
        [
            sys.executable,
            "-c",
            "import app.main, logging; logging.getLogger('app.x').error('boom')",
        ],
        cwd=backend,
        capture_output=True,
        text=True,
        check=True,
    )
    assert "ERROR:app.x:boom" in app_log.stderr.splitlines()

    uvicorn_fmt = DefaultFormatter("%(levelprefix)s %(message)s", use_colors=False)
    record = logging.LogRecord("uvicorn.error", logging.ERROR, "", 0, "x", None, None)
    assert uvicorn_fmt.format(record).startswith("ERROR:")


def test_log_path_cannot_start_a_log_event():
    """Paths reach WARNING lines; a newline or a 16 KB line would let the
    client choose the start of the next log event, which the alarm reads."""
    scope = {"type": "http", "headers": [], "query_string": b""}
    for path in ["/a\nERROR:x", "/a\x0bERROR:x", "/a\u2028ERROR:x", "/" + "!" * 20000]:
        logged = main.log_path(Request({**scope, "path": path}))
        assert len(logged) <= 2000
        assert logged.isprintable() and logged.isascii()
