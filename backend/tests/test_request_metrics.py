import json

from fastapi.testclient import TestClient

import app.main as main


def test_request_metric_line_names_the_route_template(monkeypatch, capsys):
    """The per-request EMF line carries the path template, not the raw path:
    a raw path would mint one CloudWatch metric per document id."""
    monkeypatch.setattr(main, "EMIT_REQUEST_METRICS", True)
    main.app.add_api_route("/_metric_probe/{item_id}", lambda item_id: {"ok": True})
    try:
        client = TestClient(main.app)
        assert client.get("/_metric_probe/0a1b2c3d").status_code == 200
        assert client.get("/no/such/route").status_code == 404
        client.request("BREW", "/_metric_probe/x")
    finally:
        main.app.router.routes.pop()

    out = capsys.readouterr().out.splitlines()
    probe, missing, odd = [
        json.loads(line) for line in out if line.startswith('{"_aws"')
    ]
    assert probe["Route"] == "GET /_metric_probe/{item_id}"
    assert probe["Status"] == 200
    assert probe["Latency"] >= 0
    metrics = probe["_aws"]["CloudWatchMetrics"][0]
    assert metrics["Dimensions"] == [["Route"]]
    assert metrics["Metrics"] == [{"Name": "Latency", "Unit": "Milliseconds"}]
    assert missing["Route"] == "GET unmatched"
    assert missing["Status"] == 404
    assert odd["Route"] == "OTHER /_metric_probe/{item_id}"
