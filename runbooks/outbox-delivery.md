# Delayed final-order notification

Compare Order's pending outbox count, oldest age, collection health and publisher
heartbeat within the incident window. Read publisher logs for claims, publication
results, retries and exhausted attempts. Use the maximum backlog across publishers;
each publisher observes the same service-owned queue.

Follow event/order IDs into Notification logs. QStash publication acceptance is not
consumer completion; distinguish an unpublished event from a failed/retried email
consumer. An absent heartbeat or failed collection means backlog measurements may
be stale, not zero.

Record the timeline through publication and delivery recovery. Do not infer the
cause from backlog alone. Investigation is read-only; no database writes or replay.
