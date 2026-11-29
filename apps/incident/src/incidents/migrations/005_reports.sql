ALTER TABLE incidents.investigations DROP CONSTRAINT investigation_state;
ALTER TABLE incidents.investigations ADD CONSTRAINT investigation_state
    CHECK (status IN ('queued','running','awaiting_box','awaiting_evidence','awaiting_agent','succeeded','failed'));
ALTER TABLE incidents.investigation_attempts DROP CONSTRAINT investigation_attempts_status_check;
ALTER TABLE incidents.investigation_attempts ADD CONSTRAINT investigation_attempts_status_check
    CHECK (status IN ('active','coordination_completed','box_probe_completed','evidence_probe_completed','agent_completed','failed','abandoned'));

CREATE TABLE incidents.evidence_references (
    claim_token uuid NOT NULL REFERENCES incidents.investigation_attempts(claim_token),
    reference_id text NOT NULL CHECK (length(reference_id) BETWEEN 66 AND 300),
    kind text NOT NULL CHECK (kind IN ('prometheus','loki','tempo','document')),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (claim_token,reference_id)
);
CREATE TABLE incidents.investigation_reports (
    investigation_id uuid PRIMARY KEY REFERENCES incidents.investigations(id),
    claim_token uuid NOT NULL UNIQUE REFERENCES incidents.investigation_attempts(claim_token),
    report jsonb NOT NULL CHECK (jsonb_typeof(report)='object' AND octet_length(report::text)<=32768),
    report_hash text NOT NULL CHECK (report_hash ~ '^[0-9a-f]{64}$'),
    model text NOT NULL CHECK (model ~ '^[a-zA-Z0-9._-]{1,80}$'),
    input_tokens integer NOT NULL CHECK (input_tokens BETWEEN 0 AND 500000),
    output_tokens integer NOT NULL CHECK (output_tokens BETWEEN 0 AND 32000),
    tool_calls integer NOT NULL CHECK (tool_calls BETWEEN 0 AND 100),
    created_at timestamptz NOT NULL DEFAULT now()
);

---- create above / drop below ----
DROP TABLE incidents.investigation_reports;
DROP TABLE incidents.evidence_references;
UPDATE incidents.investigations SET status='awaiting_agent' WHERE status='succeeded';
UPDATE incidents.investigation_attempts SET status='evidence_probe_completed' WHERE status='agent_completed';
ALTER TABLE incidents.investigations DROP CONSTRAINT investigation_state;
ALTER TABLE incidents.investigations ADD CONSTRAINT investigation_state
    CHECK (status IN ('queued','running','awaiting_box','awaiting_evidence','awaiting_agent','failed'));
ALTER TABLE incidents.investigation_attempts DROP CONSTRAINT investigation_attempts_status_check;
ALTER TABLE incidents.investigation_attempts ADD CONSTRAINT investigation_attempts_status_check
    CHECK (status IN ('active','coordination_completed','box_probe_completed','evidence_probe_completed','failed','abandoned'));
