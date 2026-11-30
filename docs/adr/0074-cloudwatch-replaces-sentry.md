# 74. CloudWatch replaces Sentry

Date: 2026-11-30

## Status

Accepted. Supersedes [0004](0004-sentry-monitoring.md).

## Context

Sentry ([0004](0004-sentry-monitoring.md)) lived in an organization (`mggg-districtr`) that nobody on the current team can sign in to. Its span quota was used up: on 2026-11-30, frontend envelopes came back 429 with `span_usage_exceeded`, so traces from every project in the org were dropped. Errors were probably still accepted, since the error category wasn't limited, but nobody could see them. The frontend and backend traced 100% of requests, and the frontend had no environment filter, so local dev and PR previews reported into the same project. We wanted per-endpoint response times and error alerts that the team can see, from the AWS account we already run.

## Decision

Sentry is removed from both apps, the build and CI: `@sentry/nextjs`, `sentry-sdk`, the `SENTRY_AUTH_TOKEN` build secret, and the `/monitoring` tunnel.

- **Per-endpoint latency:** the backend's `record_request` middleware (`app/main.py`) prints one CloudWatch Embedded Metric Format line per request on deployed stacks. CloudWatch turns it into a `Latency` metric in namespace `Districtr/<environment>` with one `Route` dimension, the method and FastAPI path template (`GET /api/document/{document_id}`). The stress-test dashboard plots p95 per route.
- **Backend errors:** a log metric filter counts lines that start with `ERROR` in the backend log group (`logger.error`/`exception`, and uvicorn's unhandled-exception line) as `BackendErrors`. An alarm emails the existing SNS topic when any appear in a 5-minute window. The nightly stats refresh's ERROR summary ([0067](0067-nightly-district-stats-refresh.md)) now lands there.
- **Browser errors:** not reported. `global-error.tsx` logs to the browser console only.

## Alternatives considered

- **Regain access, or start a new Sentry org.** Keeps browser errors and replays, but stays an outside account with its own quota and seats.
- **CloudWatch RUM** for browser errors. AWS-native, but needs a Cognito identity pool and a client SDK, and is billed per event. Deferred until browser errors are missed.

## Consequences

The route template, never the raw path, is the dimension, because CloudWatch bills each dimension value as its own metric. Route count sets the cost: about $0.30 per route per month, plus log ingestion for every request. The metric is timed inside the app, so time a request waits before the app picks it up is only in the ALB access logs.

Frontend crashes are invisible to the team unless a user reports them. Adding a small backend beacon or RUM would undo that part.

Stack traces are in the backend log group as plain lines, ungrouped. Finding the cause of an alarm means searching that group for `ERROR:`. The filter is anchored to the start of a line because access-log lines carry client-chosen paths.
