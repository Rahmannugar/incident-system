ALTER TABLE incidents.investigations DROP CONSTRAINT investigations_status_check;
ALTER TABLE incidents.investigations
    ADD COLUMN attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
    ADD COLUMN claim_token uuid,
    ADD COLUMN lease_until timestamptz,
    ADD COLUMN run_deadline timestamptz,
    ADD COLUMN available_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN error_code text,
    ADD COLUMN traceparent text,
    ADD CONSTRAINT investigation_state CHECK (status IN ('queued','running','awaiting_box','failed')),
    ADD CONSTRAINT investigation_claim CHECK (
        (status='running' AND claim_token IS NOT NULL AND lease_until IS NOT NULL AND run_deadline IS NOT NULL)
        OR (status<>'running' AND claim_token IS NULL AND lease_until IS NULL AND run_deadline IS NULL)
    );

CREATE TABLE incidents.investigation_outbox (
    job_id uuid PRIMARY KEY REFERENCES incidents.investigations(id),
    incident_id uuid NOT NULL REFERENCES incidents.incidents(id),
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz,
    qstash_message_id text,
    claim_token uuid,
    claim_until timestamptz,
    publish_attempts integer NOT NULL DEFAULT 0 CHECK (publish_attempts BETWEEN 0 AND 8),
    available_at timestamptz NOT NULL DEFAULT now(),
    exhausted_at timestamptz,
    last_error_code text
);
CREATE INDEX investigation_outbox_pending ON incidents.investigation_outbox(available_at,created_at)
    WHERE published_at IS NULL AND exhausted_at IS NULL;

CREATE TABLE incidents.investigation_inbox (
    job_id uuid PRIMARY KEY REFERENCES incidents.investigation_outbox(job_id),
    payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
    received_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE incidents.investigation_attempts (
    investigation_id uuid NOT NULL REFERENCES incidents.investigations(id),
    attempt_no integer NOT NULL CHECK (attempt_no BETWEEN 1 AND 3),
    claim_token uuid NOT NULL UNIQUE,
    status text NOT NULL CHECK (status IN ('active','coordination_completed','failed','abandoned')),
    error_code text,
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    PRIMARY KEY (investigation_id,attempt_no),
    CHECK ((status='active' AND finished_at IS NULL) OR (status<>'active' AND finished_at IS NOT NULL))
);
CREATE UNIQUE INDEX investigation_one_active_attempt ON incidents.investigation_attempts(investigation_id)
    WHERE status='active';

-- The trigger makes investigation intent/outbox insertion indivisible even when
-- another service-owned insertion path is introduced. NOTIFY follows the commit.
CREATE FUNCTION incidents.enqueue_investigation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO incidents.investigation_outbox(job_id,incident_id,payload)
    VALUES (NEW.id,NEW.incident_id,jsonb_strip_nulls(jsonb_build_object(
        'id',NEW.id,'type','investigation.requested','version',1,
        'incident_id',NEW.incident_id,'investigation_id',NEW.id,
        'occurred_at',to_char(NEW.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'traceparent',NEW.traceparent
    )));
    PERFORM pg_notify('incident_outbox','');
    RETURN NEW;
END;
$$;
CREATE TRIGGER investigation_dispatch AFTER INSERT ON incidents.investigations
    FOR EACH ROW EXECUTE FUNCTION incidents.enqueue_investigation();

-- Existing queued records retain their durable dispatch intent.
INSERT INTO incidents.investigation_outbox(job_id,incident_id,payload)
SELECT id,incident_id,jsonb_strip_nulls(jsonb_build_object(
    'id',id,'type','investigation.requested','version',1,
    'incident_id',incident_id,'investigation_id',id,
    'occurred_at',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'traceparent',traceparent
)) FROM incidents.investigations WHERE status='queued';

---- create above / drop below ----
DROP TRIGGER investigation_dispatch ON incidents.investigations;
DROP FUNCTION incidents.enqueue_investigation();
DROP TABLE incidents.investigation_attempts;
DROP TABLE incidents.investigation_inbox;
DROP TABLE incidents.investigation_outbox;
UPDATE incidents.investigations SET status='queued',claim_token=NULL,lease_until=NULL,run_deadline=NULL;
ALTER TABLE incidents.investigations DROP CONSTRAINT investigation_claim,DROP CONSTRAINT investigation_state;
ALTER TABLE incidents.investigations DROP COLUMN attempt_count,DROP COLUMN claim_token,DROP COLUMN lease_until,
    DROP COLUMN run_deadline,DROP COLUMN available_at,DROP COLUMN error_code,DROP COLUMN traceparent;
ALTER TABLE incidents.investigations ADD CONSTRAINT investigations_status_check CHECK (status='queued');
