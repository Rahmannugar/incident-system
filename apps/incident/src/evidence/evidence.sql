/* @name IssueEvidenceCredential */
INSERT INTO incidents.evidence_credentials(token_hash,claim_token,investigation_id,incident_id,attempt_no,services,activity_source,window_start,window_end,expires_at)
SELECT :hash!,v.claim_token,v.id,v.incident_id,v.attempt_count,
       CASE WHEN i.source_kind='grafana' AND 'gateway'=ANY(i.services)
            THEN ARRAY(SELECT DISTINCT service FROM unnest(i.services || ARRAY['identity','order','inventory','payment']::text[]) AS service ORDER BY service)
            ELSE i.services END,
       i.activity_source,i.window_start,i.window_end,
       LEAST(now()+(:ttlSeconds!::integer * interval '1 second'),v.run_deadline)
FROM incidents.investigations v JOIN incidents.incidents i ON i.id=v.incident_id
JOIN incidents.investigation_attempts a ON a.claim_token=v.claim_token AND a.status='active'
WHERE v.id=:investigationId! AND v.incident_id=:incidentId! AND v.claim_token=:token! AND v.attempt_count=:attempt!
  AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
ON CONFLICT (claim_token) DO UPDATE SET token_hash=EXCLUDED.token_hash,
    services=EXCLUDED.services,expires_at=EXCLUDED.expires_at,created_at=now(),revoked_at=NULL
RETURNING investigation_id,incident_id,attempt_no,services,activity_source,window_start,window_end,expires_at;

/* @name AuthenticateEvidenceCredential */
SELECT c.investigation_id,c.incident_id,c.attempt_no,c.services,c.activity_source,c.window_start,c.window_end
FROM incidents.evidence_credentials c
JOIN incidents.investigations v ON v.id=c.investigation_id
JOIN incidents.investigation_attempts a ON a.claim_token=c.claim_token AND a.status='active'
WHERE c.token_hash=:hash! AND c.investigation_id=:investigationId! AND c.expires_at>now() AND c.revoked_at IS NULL
  AND v.status='running' AND v.claim_token=c.claim_token AND v.attempt_count=c.attempt_no
  AND v.lease_until>now() AND v.run_deadline>now();

/* @name RevokeEvidenceCredential */
UPDATE incidents.evidence_credentials SET revoked_at=COALESCE(revoked_at,now())
WHERE investigation_id=:investigationId! AND claim_token=:token!;

/* @name RecordEvidenceResult */
UPDATE incidents.investigation_boxes b SET evidence_result=:result!::jsonb,updated_at=now()
FROM incidents.investigations v
WHERE b.investigation_id=:investigationId! AND b.claim_token=:token! AND b.state='created'
  AND v.id=b.investigation_id AND v.claim_token=b.claim_token AND v.status='running'
  AND v.lease_until>now() AND v.run_deadline>now()
RETURNING b.claim_token;
