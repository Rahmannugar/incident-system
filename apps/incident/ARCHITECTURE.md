# Incident intake

Incident Service owns its PostgreSQL database and the `incidents` schema. It
persists an incident separately from its single queued investigation. A grouped
notification commits atomically. The unique external lifecycle key and row lock
serialize duplicates; a unique incident foreign key prevents duplicate investigations.
No investigation is executed or dispatched by intake.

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
