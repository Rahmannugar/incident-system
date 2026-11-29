/* @name LockReportOwner */
SELECT v.id AS investigation_id,v.incident_id,v.attempt_count AS attempt_no,v.claim_token,
       c.services,c.window_start,c.window_end
FROM incidents.investigations v
JOIN incidents.investigation_attempts a ON a.claim_token=v.claim_token AND a.status='active'
JOIN incidents.evidence_credentials c ON c.claim_token=v.claim_token
WHERE v.id=:investigationId! AND v.incident_id=:incidentId! AND v.attempt_count=:attempt!
  AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
  AND c.expires_at>now() AND c.revoked_at IS NULL
FOR UPDATE OF v;

/* @name RecordEvidenceReferences */
INSERT INTO incidents.evidence_references(claim_token,reference_id,kind,sha256)
SELECT v.claim_token,r.id,r.kind,r.sha256
FROM incidents.investigations v
JOIN incidents.investigation_attempts a ON a.claim_token=v.claim_token AND a.status='active'
JOIN incidents.evidence_credentials c ON c.claim_token=v.claim_token
CROSS JOIN jsonb_to_recordset(:references!::jsonb) AS r(id text,kind text,sha256 text)
WHERE v.id=:investigationId! AND v.incident_id=:incidentId! AND v.attempt_count=:attempt!
  AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
  AND c.expires_at>now() AND c.revoked_at IS NULL
ON CONFLICT (claim_token,reference_id) DO NOTHING;

/* @name KnownEvidenceReferences */
SELECT r.reference_id
FROM incidents.evidence_references r
JOIN incidents.investigation_attempts a ON a.claim_token=r.claim_token AND a.status='active'
JOIN incidents.investigations v ON v.claim_token=a.claim_token
WHERE v.id=:investigationId! AND v.incident_id=:incidentId! AND v.attempt_count=:attempt!
  AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now();

/* @name OwnedBoxReady */
SELECT b.claim_token FROM incidents.investigation_boxes b
JOIN incidents.investigations v ON v.claim_token=b.claim_token
WHERE v.id=:investigationId! AND b.claim_token=:token! AND b.state='created'
  AND b.probe_result IS NOT NULL AND b.evidence_result IS NOT NULL;

/* @name InsertReport */
INSERT INTO incidents.investigation_reports(investigation_id,claim_token,report,report_hash,model,input_tokens,output_tokens,tool_calls)
VALUES (:investigationId!,:token!,:report!::jsonb,:hash!,:model!,:inputTokens!,:outputTokens!,:toolCalls!)
ON CONFLICT (investigation_id) DO NOTHING
RETURNING investigation_id;

/* @name LockStoredReport */
SELECT claim_token,report_hash FROM incidents.investigation_reports
WHERE investigation_id=:investigationId! FOR UPDATE;

/* @name ReadReport */
SELECT r.report,r.model,r.input_tokens,r.output_tokens,r.tool_calls,r.created_at,a.attempt_no
FROM incidents.investigation_reports r
JOIN incidents.investigation_attempts a ON a.claim_token=r.claim_token
WHERE r.investigation_id=:investigationId!;
