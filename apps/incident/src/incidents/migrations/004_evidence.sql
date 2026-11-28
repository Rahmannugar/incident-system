ALTER TABLE incidents.investigations DROP CONSTRAINT investigation_state;
ALTER TABLE incidents.investigations ADD CONSTRAINT investigation_state
    CHECK (status IN ('queued','running','awaiting_box','awaiting_evidence','awaiting_agent','failed'));
ALTER TABLE incidents.investigation_attempts DROP CONSTRAINT investigation_attempts_status_check;
ALTER TABLE incidents.investigation_attempts ADD CONSTRAINT investigation_attempts_status_check
    CHECK (status IN ('active','coordination_completed','box_probe_completed','evidence_probe_completed','failed','abandoned'));
ALTER TABLE incidents.investigation_boxes ADD COLUMN evidence_result jsonb;

-- Only a digest is stored. Scope is snapshotted from the owned incident when the
-- live worker claim issues its short-lived, read-only evidence credential.
CREATE TABLE incidents.evidence_credentials (
    token_hash text PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
    claim_token uuid NOT NULL UNIQUE REFERENCES incidents.investigation_attempts(claim_token),
    investigation_id uuid NOT NULL REFERENCES incidents.investigations(id),
    incident_id uuid NOT NULL REFERENCES incidents.incidents(id),
    attempt_no integer NOT NULL CHECK (attempt_no BETWEEN 1 AND 3),
    services text[] NOT NULL CHECK (cardinality(services) BETWEEN 1 AND 6 AND services <@ ARRAY['gateway','identity','order','inventory','payment','notification']::text[]),
    activity_source text NOT NULL CHECK (activity_source IN ('application','integration')),
    window_start timestamptz NOT NULL,
    window_end timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (window_end>window_start AND window_end<=window_start+interval '6 hours'),
    CHECK (expires_at>created_at AND expires_at<=created_at+interval '120 seconds'),
    FOREIGN KEY (investigation_id,attempt_no) REFERENCES incidents.investigation_attempts(investigation_id,attempt_no)
);

---- create above / drop below ----
DROP TABLE incidents.evidence_credentials;
ALTER TABLE incidents.investigation_boxes DROP COLUMN evidence_result;
UPDATE incidents.investigations SET status='awaiting_evidence' WHERE status='awaiting_agent';
UPDATE incidents.investigation_attempts SET status='box_probe_completed' WHERE status='evidence_probe_completed';
ALTER TABLE incidents.investigations DROP CONSTRAINT investigation_state;
ALTER TABLE incidents.investigations ADD CONSTRAINT investigation_state
    CHECK (status IN ('queued','running','awaiting_box','awaiting_evidence','failed'));
ALTER TABLE incidents.investigation_attempts DROP CONSTRAINT investigation_attempts_status_check;
ALTER TABLE incidents.investigation_attempts ADD CONSTRAINT investigation_attempts_status_check
    CHECK (status IN ('active','coordination_completed','box_probe_completed','failed','abandoned'));
