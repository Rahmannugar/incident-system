# Incident System

An AI incident investigation system built with Go and TypeScript microservices. Grafana alerts trigger parallel agents in [Upstash Box](https://upstash.com/docs/box/overall/quickstart?utm_source=abdulrahmon-adenuga) to analyze application logs, metrics, traces and runbooks and produce evidence-backed reports.

The microservices implement a commerce workflow that generates real requests and operational failures. Each investigation runs in its own Upstash Box, where the agent examines scoped evidence and submits a structured report with findings, a timeline, confidence, limitations and suggested human follow-up.

## Articles

- [Building a Parallel Incident Investigation System with Upstash Box — DEV.to](https://dev.to/rahmannugar/building-a-parallel-incident-investigation-system-with-upstash-box-5e8f)
- [Running Parallel Incident Investigations with Upstash Box — Medium](https://medium.com/@Rahmannugar/running-parallel-incident-investigations-with-upstash-box-2b2701788217)
- [Designing an Incident Investigation System for a Microservices Architecture with Upstash Box and QStash — LinkedIn](https://www.linkedin.com/pulse/designing-incident-investigation-system-microservices-adenuga-stv6f/)

## How it works

- **[QStash](https://upstash.com/docs/qstash?utm_source=abdulrahmon-adenuga)** delivers payment and order events, plus investigation jobs. Business changes and outbox records commit together; publishers batch deliveries and use PostgreSQL LISTEN/NOTIFY with polling recovery. Consumers verify signatures and persist idempotency.
- **[Upstash Box](https://upstash.com/docs/box/overall/quickstart?utm_source=abdulrahmon-adenuga)** isolates each investigation. Workers share three execution slots and provision one dedicated Box per investigation. Each agent uses the configured model, copied runbooks and temporary access to bounded, read-only evidence.

Gateway coordinates short gRPC calls. Creating an order automatically reserves its item in Inventory before storing the pending order; customers do not make a separate reservation request. Orders remain pending while customers pay. Provider webhooks drive settlement, inventory commitment or release, and final order notifications. Inventory uses [Upstash Redis](https://upstash.com/docs/redis/overall/getstarted?utm_source=abdulrahmon-adenuga) for stock and expiring reservations. Payment, refund and email providers are simulated.

OpenTelemetry exports logs, metrics and traces to Loki, Prometheus and Tempo. Grafana sends alert webhooks to Incident Service, which stores incidents, coordinates workers and exposes status and reports through an authenticated API. Reports are validated and persisted; completed investigations also require confirmed Box deletion.

Gateway, Order and Inventory use Go. Identity, Payment, Notification and Incident Service use TypeScript on Node.js. PostgreSQL 18 provides service-owned databases and non-superuser roles; queries use sqlc or pgtyped. Local development runs QStash in Docker and uses hosted Upstash Redis, Box and a configured AI provider.

## Run the investigation demo

With `.env` configured, start the evidence tunnel in a separate terminal:

```sh
task tunnel-evidence
```

Set `INCIDENT_SYSTEM_INCIDENT_EVIDENCE_PUBLIC_URL` in `.env` to the printed `https://…trycloudflare.com` origin. Then run:

```sh
GODEBUG=netdns=go task demo:incident
task demo:report
```

The demo starts the local stack, introduces a temporary payment timeout, waits for Grafana alerts and runs the Box investigations. `task demo:report` displays the latest saved reports without restarting services or inspecting the database. The JSON remains at `local/runtime/demonstrations/<run-id>/reports.json`.

Afterward, the demo resets the fault, removes disposable fixtures and stops project processes, containers and the temporary tunnel. Normal records and volumes remain. Start a new tunnel and update its origin for another run.

`task scenario:all` exercises the payment-timeout and delayed-outbox scenarios and their telemetry/reset behavior; it does not run AI investigations. Use `task demo:incident` for the complete Grafana-to-report workflow.

## Setup

Install Node.js 22, Go 1.27.3 or newer, Task, Docker with Compose, and cloudflared. Start Docker and create private configuration:

```sh
cp .env.example .env
```

Set database passwords and service credentials, distinct Incident operator and Grafana webhook tokens, `INCIDENT_SYSTEM_INVENTORY_REDIS_URL` (TLS Redis URL), `INCIDENT_SYSTEM_BOX_API_KEY`, and the model/provider settings documented in `.env.example`. Keep `.env` private.

```sh
task install
task db-up
task provision
task migrate
task generate
task build
task check
```

Use `task --list` for service and verification commands, and `task stop` to stop project runtime while preserving volumes.

## API and evidence

See the [Gateway API](API.md), [Incident API](apps/incident/API.md), [incident architecture](apps/incident/ARCHITECTURE.md) and [observability architecture](infra/observability/ARCHITECTURE.md).

Learn more about [Upstash](https://upstash.com/?utm_source=abdulrahmon-adenuga) and its products.
