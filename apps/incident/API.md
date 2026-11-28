# Incident API

Incident Service listens on loopback port3003. Operator routes require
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

Read the persisted investigation status. Accepted investigations are `queued`;
this endpoint does not claim that investigation execution occurred.
GET /investigations/{id}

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
