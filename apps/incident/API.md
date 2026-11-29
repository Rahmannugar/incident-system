# Incident API

Incident Service listens on loopback port13003. Operator routes require
`Authorization: Bearer <INCIDENT_SYSTEM_INCIDENT_API_TOKEN>`. Grafana uses the
distinct `INCIDENT_SYSTEM_INCIDENT_WEBHOOK_TOKEN`. Neither credential is a user session.

Accept a grouped Grafana alert notification and return the affected incident IDs.
POST /webhooks/grafana

Submit an incident with `summary`, `services`, `window:{start,end}`, optional
`source` (`application` default or `integration`) and optional `trace_id`.
An optional UUID `Idempotency-Key` binds retries to the same request.
POST /incidents

List up to100 recent incidents; `limit` defaults to20.
GET /incidents?limit=20

Read an incident, observed evidence window and associated investigation ID.
GET /incidents/{id}

Read persisted investigation status, attempt count, error category and cleanup summary.
`cleanup.pending` counts undeleted Box reservations, including active execution;
`cleanup.error_code` records the latest unresolved safe cleanup error or null.
States are `queued`, `running`, `awaiting_box`, `awaiting_evidence`, `awaiting_agent`, `succeeded` and `failed`.
`awaiting_box` records the earlier local coordination probe. `awaiting_evidence`
means a Box lifecycle probe completed and deletion was confirmed. `awaiting_agent`
means scoped evidence retrieval completed and its Box was deleted. These states
do not mean an AI investigation ran or a report exists.
GET /investigations/{id}

Read a persisted version1 report with execution model, observed token/tool counts,
attempt and creation time. A report can be durable while cleanup is still pending;
`succeeded` requires confirmed Box deletion as well. Missing report returns404.
GET /investigations/{id}/report

Check whether the HTTP process responds.
GET /health/live

Check whether Incident Service can access its owned schema.
GET /health/ready

Grafana intake returns202 with `incidents`. Manual intake returns201 on first
creation or200 for an idempotent retry. Invalid scope/window/payload returns400,
invalid authentication401, conflicting identity409 and storage unavailability503.
Bodies are limited to64KiB; Grafana groups contain at most20 alerts with no
truncation. Service scope is limited to Gateway, Identity, Order, Inventory,
Payment and Notification. Input summaries are untrusted data.

The Incident worker listens separately on loopback port3004. Accept a signed
QStash investigation job, committing its durable receipt before returning204.
POST /jobs/investigation

This worker route requires the raw-body QStash signature for its exact configured
destination. Operator and Grafana bearer credentials do not authorize job delivery.
A204 acknowledges receipt, not completed coordination or investigation. Replay of
the same job is safe; conflicting job identity/body returns409, invalid signatures
401 and unavailable receipt storage503. Worker health uses the same live/ready paths.

The evidence listener uses loopback port13005 and an investigation-specific bearer
token. Tokens expire within120seconds, require a live owned attempt and are revoked
after use. Operator, Grafana and QStash credentials do not grant evidence access.

Read fixed metric views for a scoped service and optional narrower time window.
`kind`: request_errors, request_latency, outbox_depth or outbox_age.
GET /investigations/{id}/evidence/metrics?service=payment&kind=request_errors

Read bounded structured logs. `limit` is1–100; `cursor` continues the same window.
GET /investigations/{id}/evidence/logs?service=payment&limit=50

Read scoped spans after matching logs establish trace source/window ownership.
GET /investigations/{id}/evidence/traces/{traceId}

Read historical collection/heartbeat measurements for a scoped service.
GET /investigations/{id}/evidence/health?service=payment

Read document paths, content hashes and source/deployment availability.
GET /investigations/{id}/evidence/manifest

Read an exact allowlisted document from the attempt's checkout snapshot.
GET /investigations/{id}/evidence/source?path=runbooks/payment-timeouts.md

Evidence responses mark content untrusted and are limited to32KiB. Metric/log
queries accept ISO `start` and `end` together, within the authorised window.
Arbitrary backend queries, URLs and filesystem paths are rejected. Missing/expired
credentials return401, forbidden scope403, unavailable documents/traces404,
invalid queries400 and oversized evidence413.

Submit a structured report using the live attempt's scoped evidence credential.
The body contains `report`, raw provider `model` and observed `usage` counters.
First acceptance returns201, identical replay200, invalid report400 and conflicting
or stale ownership409. Reports cite only references issued to that attempt.
POST /investigations/{id}/report
