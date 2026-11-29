/* @name LockCoordinator */
SELECT pg_advisory_xact_lock(70438100);

/* @name ReconcileCompletedReports */
WITH completed AS (
    UPDATE incidents.investigations v
    SET status='succeeded',claim_token=NULL,lease_until=NULL,run_deadline=NULL,error_code=NULL
    FROM incidents.investigation_reports r
    JOIN incidents.investigation_boxes b ON b.claim_token=r.claim_token AND b.investigation_id=r.investigation_id
    WHERE v.id=r.investigation_id AND v.status<>'succeeded'
      AND (v.status<>'running' OR v.lease_until<=now() OR v.run_deadline<=now())
      AND (v.claim_token IS NULL OR v.claim_token=r.claim_token)
      AND b.state='deleted' AND b.probe_result IS NOT NULL AND b.evidence_result IS NOT NULL
    RETURNING v.id,r.claim_token
)
UPDATE incidents.investigation_attempts a
SET status='agent_completed',error_code=NULL,finished_at=coalesce(a.finished_at,now())
FROM completed c WHERE a.claim_token=c.claim_token AND a.investigation_id=c.id
RETURNING a.investigation_id;

/* @name ExpireAttempts */
UPDATE incidents.investigation_attempts a
SET status='abandoned',error_code='attempt_expired',finished_at=now()
FROM incidents.investigations v
WHERE a.investigation_id=v.id AND a.claim_token=v.claim_token AND a.status='active'
  AND v.status='running' AND (v.lease_until<=now() OR v.run_deadline<=now());

/* @name RecoverInvestigations */
UPDATE incidents.investigations
SET status=CASE WHEN attempt_count>=3 THEN 'failed' ELSE 'queued' END,
    error_code='attempt_expired',claim_token=NULL,lease_until=NULL,run_deadline=NULL,
    available_at=now()+ (power(2,attempt_count) * interval '1 second')
WHERE status='running' AND (lease_until<=now() OR run_deadline<=now());

/* @name CountActive */
SELECT count(*)::int AS active FROM (
    SELECT id FROM incidents.investigations WHERE status='running'
    UNION
    SELECT investigation_id FROM incidents.investigation_boxes WHERE state<>'deleted'
) slots;

/* @name ClaimInvestigation */
WITH candidate AS (
    SELECT v.id FROM incidents.investigations v
    JOIN incidents.investigation_inbox i ON i.job_id=v.id
    WHERE v.status='queued' AND v.attempt_count<3 AND v.available_at<=now()
      AND NOT EXISTS (SELECT 1 FROM incidents.investigation_boxes b WHERE b.investigation_id=v.id AND b.state<>'deleted')
      AND NOT EXISTS (SELECT 1 FROM incidents.investigation_reports r WHERE r.investigation_id=v.id)
    ORDER BY v.created_at,v.id LIMIT 1 FOR UPDATE OF v SKIP LOCKED
)
UPDATE incidents.investigations v
SET status='running',attempt_count=attempt_count+1,claim_token=:token!,
    lease_until=now()+interval '30 seconds',run_deadline=now()+(:deadlineSeconds!::integer * interval '1 second'),error_code=NULL
FROM candidate c WHERE v.id=c.id
RETURNING v.id,v.incident_id,v.attempt_count,v.claim_token,v.run_deadline,v.traceparent;

/* @name InsertAttempt */
INSERT INTO incidents.investigation_attempts(investigation_id,attempt_no,claim_token,status)
VALUES (:investigationId!,:attempt!,:token!,'active');

/* @name Heartbeat */
UPDATE incidents.investigations SET lease_until=now()+interval '30 seconds'
WHERE id=:investigationId! AND status='running' AND claim_token=:token!
  AND lease_until>now() AND run_deadline>now()
RETURNING id;

/* @name FinishInvestigation */
UPDATE incidents.investigations
SET status=CASE WHEN :agent!::boolean THEN 'succeeded' WHEN :evidence!::boolean THEN 'awaiting_agent' WHEN :box!::boolean THEN 'awaiting_evidence' ELSE 'awaiting_box' END,claim_token=NULL,lease_until=NULL,run_deadline=NULL,error_code=NULL
WHERE id=:investigationId! AND status='running' AND claim_token=:token!
  AND lease_until>now() AND run_deadline>now()
  AND (NOT :box!::boolean OR EXISTS (
    SELECT 1 FROM incidents.investigation_boxes b
    WHERE b.claim_token=:token! AND b.investigation_id=:investigationId!
      AND b.state='deleted' AND b.probe_result IS NOT NULL AND (NOT :evidence!::boolean OR b.evidence_result IS NOT NULL)
  ))
  AND (NOT :agent!::boolean OR EXISTS (
    SELECT 1 FROM incidents.investigation_reports r
    WHERE r.investigation_id=:investigationId! AND r.claim_token=:token!
  ))
RETURNING id;

/* @name FinishAttempt */
UPDATE incidents.investigation_attempts SET status=CASE WHEN :agent!::boolean THEN 'agent_completed' WHEN :evidence!::boolean THEN 'evidence_probe_completed' WHEN :box!::boolean THEN 'box_probe_completed' ELSE 'coordination_completed' END,finished_at=now()
WHERE investigation_id=:investigationId! AND claim_token=:token! AND status='active'
RETURNING investigation_id;

/* @name FailInvestigation */
UPDATE incidents.investigations
SET status=CASE WHEN attempt_count>=3 THEN 'failed' ELSE 'queued' END,
    claim_token=NULL,lease_until=NULL,run_deadline=NULL,error_code=:code!,
    available_at=now()+(power(2,attempt_count)*interval '1 second')
WHERE id=:investigationId! AND status='running' AND claim_token=:token! AND lease_until>now()
RETURNING id;

/* @name FailAttempt */
UPDATE incidents.investigation_attempts SET status='failed',error_code=:code!,finished_at=now()
WHERE investigation_id=:investigationId! AND claim_token=:token! AND status='active'
RETURNING investigation_id;

/* @name GetJob */
SELECT payload FROM incidents.investigation_outbox WHERE job_id=:jobId!;

/* @name InsertReceipt */
INSERT INTO incidents.investigation_inbox(job_id,payload_hash)
VALUES (:jobId!,:hash!) ON CONFLICT (job_id) DO NOTHING RETURNING job_id;

/* @name LockReceipt */
SELECT payload_hash FROM incidents.investigation_inbox WHERE job_id=:jobId! FOR UPDATE;

/* @name WakeWorker */
SELECT pg_notify('incident_jobs','');

/* @name ReadScope */
SELECT i.id,i.summary,i.services,i.activity_source,i.window_start,i.window_end,v.id AS investigation_id
FROM incidents.incidents i JOIN incidents.investigations v ON v.incident_id=i.id
WHERE v.id=:investigationId! AND v.status='running' AND v.claim_token=:token!
  AND v.lease_until>now() AND v.run_deadline>now();
