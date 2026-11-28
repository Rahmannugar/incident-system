/* @name ReserveBox */
INSERT INTO incidents.investigation_boxes(investigation_id,attempt_no,claim_token,name,label,state)
SELECT v.id,v.attempt_count,v.claim_token,:name!,:label!,'reserved'
FROM incidents.investigations v
WHERE v.id=:investigationId! AND v.claim_token=:token! AND v.attempt_count=:attempt!
  AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
ON CONFLICT (claim_token) DO UPDATE SET claim_token=EXCLUDED.claim_token
RETURNING investigation_id,attempt_no,claim_token,name,label,box_id,state;

/* @name BeginBoxCreate */
UPDATE incidents.investigation_boxes b SET state='creating',updated_at=now()
FROM incidents.investigations v
WHERE b.claim_token=:token! AND b.state='reserved' AND v.id=b.investigation_id
  AND v.claim_token=b.claim_token AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
RETURNING b.claim_token;

/* @name RecordCreatedBox */
UPDATE incidents.investigation_boxes SET box_id=:boxId!,state='created',cleanup_error=NULL,updated_at=now()
WHERE claim_token=:token! AND state IN ('creating','created','cleanup_required')
  AND (box_id IS NULL OR box_id=:boxId!)
RETURNING claim_token;

/* @name RecordBoxProbe */
UPDATE incidents.investigation_boxes b SET probe_result=:result!::jsonb,updated_at=now()
FROM incidents.investigations v
WHERE b.claim_token=:token! AND b.state='created' AND v.id=b.investigation_id
  AND v.claim_token=b.claim_token AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
RETURNING b.claim_token;

/* @name MarkBoxDeleted */
UPDATE incidents.investigation_boxes SET state='deleted',cleanup_error=NULL,deleted_at=coalesce(deleted_at,now()),updated_at=now()
WHERE claim_token=:token!
RETURNING claim_token;

/* @name MarkBoxCleanupError */
UPDATE incidents.investigation_boxes SET state='cleanup_required',cleanup_error=:code!,updated_at=now()
WHERE claim_token=:token! AND state IN ('creating','created','cleanup_required')
RETURNING claim_token;

/* @name PendingBoxCleanup */
SELECT b.investigation_id,b.attempt_no,b.claim_token,b.name,b.label,b.box_id,b.state
FROM incidents.investigation_boxes b
JOIN incidents.investigations v ON v.id=b.investigation_id
WHERE b.state<>'deleted' AND NOT (
  v.status='running' AND v.claim_token=b.claim_token AND v.lease_until>now() AND v.run_deadline>now()
)
ORDER BY b.updated_at,b.investigation_id,b.attempt_no LIMIT 20;
