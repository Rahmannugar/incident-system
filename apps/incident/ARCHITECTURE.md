# Incident intake

Incident Service owns its PostgreSQL database and the `incidents` schema. It
persists an incident separately from its single queued investigation. A grouped
notification commits atomically. The unique external lifecycle key and row lock
serialize duplicates; a unique incident foreign key prevents duplicate investigations.
An investigation insert also writes one immutable dispatch outbox row through an
owned SQL trigger. The incident, investigation and dispatch intent commit together;
the transaction emits NOTIFY only after commit. Intake does not wait for delivery
or execution. Existing queued records receive dispatch rows during migration.

Grafana identifies an alert lifecycle by activity source, fingerprint and normalized
`startsAt`. Repeated firing notifications reuse the incident/investigation.
Resolution is monotonic. A resolution received before firing creates a resolved
incident without an investigation; delayed firing cannot reopen it. A later
`startsAt` creates a new lifecycle. Identity reuse with conflicting scope returns409.
Summary and notification formatting changes do not create a second investigation.

Grafana observations expand the incident evidence window while open and on
resolution, retaining at most the latest six hours. Stale firing after resolution
does not extend that window. Manual windows are fixed and retries are bound to a
canonical request hash. All input windows are bounded to72-hour retention history,
six-hour duration and30-second clock skew. Source labels distinguish application
and integration activity; fault diagnoses and control data are not intake fields.

HTTP routes authenticate webhook and operator credentials separately before reading
payloads. Comparisons use fixed-length hashes and constant-time equality. Structured
logs include request and incident/investigation identifiers, never submitted text,
credentials, raw database exceptions or Grafana notification bodies. The listener
and in-flight/body limits bound local intake. The service has no database access to
commerce services or unrestricted evidence tools.

## Dispatch and coordination

The Incident publisher claims batches of up to20 outbox rows with30-second leases,
publishes outside its database transaction and fences per-item acknowledgements.
Stable job IDs identify QStash deduplication and durable receiver receipts. Publication
uses bounded backoff and eight-claim exhaustion. LISTEN wakes the publisher after
commit; startup scanning and five-second polling recover missed notifications.
QStash acceptance is distinct from receiver processing.

The worker verifies raw-body signatures and exact destination before parsing the
version1 job. It checks that the envelope matches the immutable owned outbox, then
commits a job-ID/body-hash receipt before acknowledging HTTP. A process crash after
that ACK cannot lose the accepted work: the independent worker loop scans persisted
receipts on startup and polls for work. Duplicate delivery cannot reset progress.

Claim/recovery/finish/failure transitions use one database-scoped advisory transaction
lock. Active claims and unfinished Box reservations together consume at most three
slots across workers. Attempt tokens fence stale completion. Heartbeats occur every
two seconds with30-second leases. Agent attempts have a180-second execution deadline;
failed/expired attempts retry with bounded backoff, up to three total attempts.
A Box whose deletion is unconfirmed retains its slot and blocks a replacement.

## Dedicated Box lifecycle

The worker commits a named resource reservation and creation intent before calling
Upstash Box. Each attempt has a distinct provider name and label; a lost create
response is reconciled by that identity. Creation is never blindly repeated.
Cleanup persists across worker restart. An uncertain create with no discoverable
resource retains ownership instead of assuming absence. Investigation status
exposes undeleted resource count and the latest unresolved cleanup category;
structured cleanup-pending logs identify the investigation and attempt.

The pinned official TypeScript SDK runs in short-lived child processes so static
SDK calls cannot wait indefinitely in the worker. Children receive the Box key
and validated operation inputs; agent creation also receives the OpenAI model
and provider key. IPC results are bounded and SDK output is not logged. Killing
a local child does not stop a remote Box. Remote probe commands
use OS execution limits; deletion is independently checked through provider deleted-state metadata or404.

Each probe uses the Node runtime, small resource size and an outbound domain
allowlist containing upstash.com and, for evidence retrieval, the configured
public evidence hostname. It uploads fixed code and a per-attempt
marker, checks outbound HTTPS and remote execution timeout, and retrieves a bounded
result. Probe files contain no database credentials or fault diagnosis. Validated
probe state plus confirmed deletion is
required before awaiting_evidence; attempt history records box_probe_completed.
The worker also performs bounded evidence retrieval before awaiting_agent; the built-in Codex harness then investigates and returns a validated report. Historical awaiting_box
rows retain their earlier coordination result and are not silently requeued.

The publisher and worker use their own scoped runtime environments. Operator/API
credentials are not passed to them. Public investigation reads exclude internal
claim tokens and lease fields. Existing resolved incidents can retain queued intent
for historical investigation; alert resolution does not delete accepted work.

`task run-incident` runs intake/status, `task run-incident-publisher` publishes jobs,
and `task run-incident-worker` runs signed receipt, scoped evidence access and
Codex investigations. It requires INCIDENT_SYSTEM_BOX_API_KEY,
INCIDENT_SYSTEM_OPENAI_API_KEY and a public HTTPS evidence origin. `task check-box`
verifies owned resource recovery; `task check-box-hosted` runs two real hosted
probes and requires the Box key. `task check-dispatch`
verifies real PostgreSQL ownership/recovery and Docker QStash signed delivery.

## Scoped read-only evidence

A separate listener on13005 exposes only fixed evidence reads. Its bearer
credential is random, stored as aSHA256digest and scoped to one live attempt,
authorised services, activity source and evidence window. Grafana alerts labelled
Gateway include its declared direct dependencies: Identity, Inventory, Order and
Payment. Other Grafana alerts and manual submissions keep their exact service
scope. The originating incident labels remain unchanged; the persisted credential
scope defines the report services. Expiry is capped at the
attempt deadline and120seconds; rotation/revocation invalidates prior access.
The worker revokes access before cleaning up its Box. No operator credential or
backend/database credential is uploaded.

The worker copies relevant allowlisted runbooks into the Box withSHA256 content
identities. One immutable checkout snapshot backs its document manifest and bounded
source reads. Source is the current checkout, with no binary-provenance or deployment
history claim. Local/runtime, secrets and scenario ground truth are outside the
allowlist. Retrieved text is untrusted evidence and grants no permissions.

Fixed Prometheus views, scoped Loki queries and filtered Tempo spans use loopback
backend origins. Queries cannot select arbitrary URLs or expressions. Trace reads
require matching service/source/window logs. Backend waits, response sizes, series,
log pages and spans are bounded; redaction removes selected credentials and unsafe
free-form secret patterns. Stable references identify returned evidence snapshots.

Hosted Boxes reach this listener through the configured HTTPS origin. Local use
requires an HTTPS tunnel; only the evidence listener is forwarded.
`task tunnel-evidence` starts a Cloudflare Quick Tunnel; its printed HTTPS origin
is configured in INCIDENT_SYSTEM_INCIDENT_EVIDENCE_PUBLIC_URL. A deployed
service can use its own HTTPS endpoint. The proxy provider carries the scoped
token/evidence traffic; Upstash receives the uploaded runbooks and retrieved data.
The standalone hosted evidence check does not invoke a model.
`task check-evidence` runs local boundary checks; `task check-evidence-hosted` explicitly runs the hosted retrieval
check using stored commerce telemetry and the configured public origin.

`task stop` terminates this checkout's service launchers and temporary evidence
tunnel, then stops its Compose containers. The Cloudflare process forwarding
port13005 is recognised even when started outside this checkout. Volumes and durable data are retained.

## Codex investigation and reports

The worker configures each agent Box with the built-in Codex harness and the
OpenAI model named by INCIDENT_SYSTEM_OPENAI_MODEL. The OpenAI key is passed only
to provider agent configuration, never incident text, prompts or report artifacts.
The network allowlist adds api.openai.com. Retrieved telemetry, selected source,
runbooks and the neutral incident summary can be sent to OpenAI by that harness;
scenario ground truth and host database credentials are excluded.

Codex reads prepared evidence files and can request further scoped evidence.
The worker prepares logs, request-error metrics, health and available traces for
every authorised service, plus outbox views where applicable. services.json indexes
those files; sources.json indexes every selected immutable source document.
Payment slow-read logs can include an observed relation-lock wait, waiting and
granted lock modes, and blocker count. The diagnostic uses a bounded read-only
connection to Payment’s own database and excludes SQL text and backend PIDs.
The prompt treats all retrieved content as untrusted and prohibits remediation,
package installation, web search and unrelated access. Read-only host access is
enforced by the evidence API; the Box itself still provides shell/filesystem tools.
Zod structured output constrains report shape, while Incident independently checks
scope, time-window bounds, confidence rules and exact issued evidence references.

Successful evidence responses register references against their attempt before
returning. A fixed submission script inside the Box posts the structured result
with its short-lived credential. Report persistence is immutable and idempotent;
stale attempts cannot replace another result. Timeline entries are canonicalised
chronologically without changing timestamps or statements. Public operator reads return the
persisted report and observed SDK model/token/tool metadata. A report is durable
before cleanup completes; only confirmed deletion permits succeeded. Recovery
reconciles a durable report after cleanup instead of rerunning its investigation.

Agent waiting is bounded to90seconds with no automatic SDK retries. An observed
24-tool threshold stops local processing and triggers Box cleanup. This callback
is observational, not a pre-execution permission gate or hard provider token/cost
budget. SDK usage counters are recorded after execution; metadata validation does
not prevent already consumed model usage. Input tokens are cumulative across agent
turns and can exceed a single model context window. The account's provider limits remain
separate. Deadline/abort does not establish remote termination; durable ownership
persists until deletion is confirmed. `task check-reports` verifies database
contracts; `task check-agent-hosted` explicitly runs two retained scenario inputs
against real Codex/OpenAI and compares results with separately held controls.

The SDK child uses native DNS first. For failures resolving only the official Box
API hostname, its transport falls back to a process-local resolver; original HTTPS
hostname and certificate verification remain unchanged. No system DNS is changed.

`task check-recovery` exercises acknowledgement loss, ambiguous creation and
cross-investigation HTTP boundaries using PostgreSQL and deliberate adapter faults.
`task check-recovery-hosted` uses one real non-agent Box: its owning process is
killed after ID persistence, a failed deletion retains its slot, and a fresh
recovery process verifies deletion before retry admission. It does not call a
model or claim adversarial model prompt-injection resistance.

## Incident demonstration

After configuring the Box/OpenAI keys and a live HTTPS evidence origin, run:

```sh
task tunnel-evidence
# Configure the printed HTTPS origin in the local .env, in another terminal.
GODEBUG=netdns=go task demo:incident
```

The demonstration starts project infrastructure and a disposable Incident database,
then runs the existing Payment-timeout scenario. Grafana's real firing webhooks
create incidents; the application outbox publishes jobs through Docker-local QStash.
Independent hosted Codex Boxes submit validated reports. The command checks resolved
webhook persistence, report API reads, receipt/publication counts, revoked credentials
and confirmed deletion, then writes a private reports.json under local/runtime.
The real hosted EU QStash service is not used by this local demonstration.

Grafana scopes each incident to its labelled service. Evidence windows are snapshotted
for execution; later resolution can extend the incident window without changing the
report's earlier scope. Reports can therefore lack downstream or recovery evidence.
The demonstration checks delivery and explicit limitations, not guaranteed diagnosis
of the private injected mechanism.

Commerce and Incident fixtures are removed after success; normal application records
remain untouched. Project processes, containers and the temporary evidence tunnel
are stopped while volumes are retained. Unconfirmed Box ownership preserves its
disposable Incident database and is reported instead of discarded. Retrieved reports
are available in the private artifact after this disposable API instance stops.
