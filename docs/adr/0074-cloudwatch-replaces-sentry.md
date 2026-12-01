# 74. CloudWatch replaces Sentry

Date: 2026-11-30 (PR #873)

## Status

Accepted. Supersedes [0004](0004-sentry-monitoring.md).

## Context

Sentry ([0004](0004-sentry-monitoring.md)) lived in an organization (`mggg-districtr`) that nobody on the current team can sign in to. Its span quota was used up: on 2026-11-30, frontend envelopes came back 429 with `span_usage_exceeded`, so traces from every project in the org were dropped. Errors were probably still accepted, since the error category wasn't limited, but nobody could see them. The frontend and backend traced 100% of requests, and the frontend had no environment filter, so local dev and PR previews reported into the same project. We wanted per-endpoint response times and error alerts that the team can see, from the AWS account we already run.

## Decision

Sentry is removed from both apps, the build and CI: `@sentry/nextjs`, `sentry-sdk`, the `SENTRY_AUTH_TOKEN` build secret, and the `/monitoring` tunnel.

- **Per-endpoint latency:** the backend's `record_request` middleware (`app/main.py`) writes one CloudWatch Embedded Metric Format line to stdout per request on deployed stacks, including requests whose handler raises (recorded as a 500). CloudWatch turns it into a `Latency` metric in namespace `Districtr/<environment>` with one `Route` dimension: the method and FastAPI path template (`GET /api/document/{document_id}`). The status code rides along as a property, not a dimension. The stress-test dashboard plots p95 per route.
- **Backend errors:** a log metric filter counts backend log events that start with `ERROR` (`logger.error`/`exception`, and uvicorn's unhandled-exception line) as `BackendErrors`. An alarm emails the existing SNS topic when any appear in a 5-minute window. The nightly stats refresh's ERROR summary ([0067](0067-nightly-district-stats-refresh.md)) now lands there.
- **uvicorn's access log is off.** The metric line covers each request, and the ALB access logs keep the full URL and client.
- **Browser errors:** not reported. `global-error.tsx` logs to the browser console only.

## Alternatives considered

- **Regain access, or start a new Sentry org.** Keeps browser errors and replays, but stays an outside account with its own quota and seats.
- **Logs Insights over the same lines, with no metric.** No metric cost, but no alarms, and history only as long as log retention.
- **`PutMetricData` from the app (boto3).** A network call and IAM permission per request or batch, for what CloudWatch already extracts from stdout.
- **CloudWatch Application Signals or X-Ray (ADOT).** The closest match to Sentry tracing, but needs an agent sidecar per task.
- **CloudWatch RUM** for browser errors. AWS-native, but needs a Cognito identity pool and a client SDK, and is billed per event. Deferred until browser errors are missed.

## Consequences

The route template, never the raw path, is the dimension, because CloudWatch bills each dimension value as its own metric. A method the matched route doesn't accept, or a non-standard one, is recorded as `OTHER`, so the metric count stays near the number of route templates. Cost is about $0.30 per metric per month, plus log ingestion for every request. The metric is timed inside the app, so time a request waits before the app picks it up is only in the ALB access logs.

PR previews run the dev task definition, so their requests land in `Districtr/qa` and their errors trip the dev alarm.

Frontend crashes are invisible to the team unless a user reports them, and Next server errors sit in the frontend log group with no alarm. Adding a beacon or RUM, plus a frontend filter, would undo that part.

Stack traces are in the backend log group as plain lines, ungrouped. To find an alarm's cause, filter the group with `%^ERROR%`, or run `filter Status >= 500 | stats count() by Route` in Logs Insights to see which routes failed. The filter is anchored to the start of an event because SLOW and DB TIMEOUT lines carry client-chosen paths. That only holds while no log line embeds a client string that can hold a newline, and no client-shaped line can pass 16 KB, where the log driver splits it.
