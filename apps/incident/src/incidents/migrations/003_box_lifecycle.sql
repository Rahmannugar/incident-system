ALTER TABLE incidents.investigations DROP CONSTRAINT investigation_state;
ALTER TABLE incidents.investigations ADD CONSTRAINT investigation_state
    CHECK (status IN ('queued','running','awaiting_box','awaiting_evidence','failed'));
ALTER TABLE incidents.investigation_attempts DROP CONSTRAINT investigation_attempts_status_check;
ALTER TABLE incidents.investigation_attempts ADD CONSTRAINT investigation_attempts_status_check
    CHECK (status IN ('active','coordination_completed','box_probe_completed','failed','abandoned'));

-- A reservation is committed before provider creation. Its slot survives worker
-- lease expiry until deletion is confirmed, including an uncertain create result.
CREATE TABLE incidents.investigation_boxes (
    investigation_id uuid NOT NULL,
    attempt_no integer NOT NULL,
    claim_token uuid NOT NULL UNIQUE REFERENCES incidents.investigation_attempts(claim_token),
    name text NOT NULL UNIQUE,
    label text NOT NULL UNIQUE,
    box_id text UNIQUE,
    state text NOT NULL CHECK (state IN ('reserved','creating','created','cleanup_required','deleted')),
    probe_result jsonb,
    cleanup_error text CHECK (cleanup_error IN ('create_uncertain','delete_failed','probe_failed','worker_stopped')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    PRIMARY KEY (investigation_id,attempt_no),
    FOREIGN KEY (investigation_id,attempt_no) REFERENCES incidents.investigation_attempts(investigation_id,attempt_no),
    CHECK (state <> 'created' OR box_id IS NOT NULL),
    CHECK ((state='deleted' AND deleted_at IS NOT NULL) OR (state<>'deleted' AND deleted_at IS NULL))
);
CREATE INDEX investigation_boxes_cleanup ON incidents.investigation_boxes(updated_at)
    WHERE state<>'deleted';

---- create above / drop below ----
DROP TABLE incidents.investigation_boxes;
UPDATE incidents.investigations SET status='awaiting_box' WHERE status='awaiting_evidence';
UPDATE incidents.investigation_attempts SET status='coordination_completed' WHERE status='box_probe_completed';
ALTER TABLE incidents.investigations DROP CONSTRAINT investigation_state;
ALTER TABLE incidents.investigations ADD CONSTRAINT investigation_state
    CHECK (status IN ('queued','running','awaiting_box','failed'));
ALTER TABLE incidents.investigation_attempts DROP CONSTRAINT investigation_attempts_status_check;
ALTER TABLE incidents.investigation_attempts ADD CONSTRAINT investigation_attempts_status_check
    CHECK (status IN ('active','coordination_completed','failed','abandoned'));
