# Payment retrieval errors

Use the incident window and authorised evidence to trace a failed payment read
from Gateway into Payment. Explain the strongest cause supported by the evidence,
including the failure mechanism and affected storage or dependency. A timeout is
an observed outcome; it is not, by itself, the cause.

## Follow the failing request

Match Gateway `payment.get` errors and HTTP 504 responses with Payment logs and
traces using the trace, request and order identifiers. Compare durations and
successful calls around the failure. Successful Order or Identity spans narrow
the failing boundary but do not establish that Payment storage is healthy.
Check the scoped service evidence before concluding that only Gateway symptoms
are available. Use issued references for every observation and causal claim.

## Identify the mechanism

SQLSTATE `57014` means PostgreSQL cancelled a statement. Together with
`DEADLINE_EXCEEDED`, it establishes a database-backed request timeout, not whether
the query was slow, blocked by another transaction or cancelled for another
reason. Look for correlated `database.lock_wait` observations from `payment.get`:

- `wait_event_type=Lock` and `blocking_count>0` establish an observed database
  lock wait with an identified blocker at the sample time.
- `wait_event=relation`, `relation_schema` and `relation_name` locate a relation
  lock wait. `waiting_lock_mode` describes the blocked query's requested mode;
  `blocking_lock_mode` describes the conflicting granted lock. An observed
  `AccessExclusiveLock` on that relation supports an exclusive table-lock cause.
- Tuple or transaction-ID waits can indicate contention around row updates;
  do not label them an exclusive table lock without matching lock evidence.

Combine the wait sample with the same request's later timeout and Gateway error.
A concrete report can name the blocked relation, conflicting mode and resulting
request failure when all are observed. The sample does not identify the operator
or deployment that acquired the lock unless separate evidence establishes that.

If lock evidence is absent, distinguish connection/pool errors, transport failures
and query execution latency using available error categories and spans. An absent
sample does not prove there was no lock. Database cancellation alone must not be
reported as proof of lock contention.

## Explain impact and recovery

Compare healthy activity before and after the error burst. A live heartbeat
shows the process was running, not that payment reads worked. Separate publisher
retries from retrieval failures unless identifiers and timing connect them.
Retrieval errors do not establish a declined payment or change its financial
outcome. State the causal chain, evidence references, contradictory observations
and any remaining unknowns. Investigation is read-only; human follow-up follows
from the identified mechanism rather than replacing an observable diagnosis.
