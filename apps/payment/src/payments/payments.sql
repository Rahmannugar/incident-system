/* @name FindPayment */
SELECT * FROM payments.attempts WHERE order_id = :orderId!;

/* @name InsertPayment */
INSERT INTO payments.attempts (order_id, amount_minor, currency, reservation_expires_at, request_id, traceparent)
VALUES (:orderId!, :amountMinor!, :currency!, :reservationExpiresAt!, :requestId!, :traceparent)
ON CONFLICT (order_id) DO NOTHING
RETURNING *;

/* @name LockPayment */
SELECT * FROM payments.attempts WHERE id = :paymentId! FOR UPDATE;

/* @name FindProviderEvent */
SELECT payment_id, payload_hash FROM payments.provider_events WHERE event_id = :eventId!;

/* @name RecordProviderEvent */
INSERT INTO payments.provider_events (event_id, payment_id, payload_hash, outcome, applied)
VALUES (:eventId!, :paymentId!, :payloadHash!, :outcome!, :applied!);

/* @name FinalizePayment */
UPDATE payments.attempts
SET status = :outcome!, updated_at = statement_timestamp(), late = reservation_expires_at <= statement_timestamp()
WHERE id = :paymentId! AND status = 'pending'
RETURNING *;

/* @name InsertOutcome */
INSERT INTO payments.outbox (id, payment_id, event_type, payload)
VALUES (:id!, :paymentId!, :eventType!, :payload!::jsonb);

/* @name WakePublisher */
SELECT pg_notify('payment_outbox', '');

/* @name PaymentBackend */
SELECT pg_backend_pid() AS "pid!";

/* @name FindPaymentLockWait */
SELECT activity.wait_event_type, activity.wait_event,
       waiting.mode AS waiting_lock_mode,
       namespace.nspname::text AS relation_schema,
       relation.relname::text AS relation_name,
       cardinality(pg_blocking_pids(activity.pid))::integer AS "blocking_count!",
       blocking.mode AS blocking_lock_mode
FROM pg_stat_activity AS activity
JOIN pg_locks AS waiting ON waiting.pid = activity.pid
    AND waiting.database = (SELECT oid FROM pg_database WHERE datname = current_database())
    AND waiting.locktype = 'relation' AND waiting.mode = 'AccessShareLock' AND NOT waiting.granted
JOIN pg_class AS relation ON relation.oid = waiting.relation
JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
JOIN pg_locks AS blocking ON blocking.pid = ANY(pg_blocking_pids(activity.pid))
    AND blocking.database = waiting.database AND blocking.relation = waiting.relation
    AND blocking.locktype = 'relation' AND blocking.mode = 'AccessExclusiveLock' AND blocking.granted
WHERE activity.pid = :backendPid! AND activity.datname = current_database()
  AND activity.usename = current_user AND activity.state = 'active'
  AND activity.wait_event_type = 'Lock' AND activity.wait_event = 'relation'
  AND namespace.nspname = 'payments'
ORDER BY relation.relname, blocking.mode
LIMIT 1;
