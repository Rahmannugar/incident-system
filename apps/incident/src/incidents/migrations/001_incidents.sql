CREATE SCHEMA incidents;
CREATE TABLE incidents.incidents (
    id uuid PRIMARY KEY,
    source_kind text NOT NULL CHECK (source_kind IN ('manual','grafana')),
    external_key text NOT NULL UNIQUE,
    request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 500),
    services text[] NOT NULL CHECK (cardinality(services) BETWEEN 1 AND 6 AND services <@ ARRAY['gateway','identity','order','inventory','payment','notification']::text[]),
    activity_source text NOT NULL CHECK (activity_source IN ('application','integration')),
    window_start timestamptz NOT NULL,
    window_end timestamptz NOT NULL,
    trace_id text CHECK (trace_id ~ '^[0-9a-f]{32}$'),
    status text NOT NULL CHECK (status IN ('open','resolved')),
    resolved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    CHECK (window_end > window_start AND window_end <= window_start + interval '6 hours'),
    CHECK ((status='open' AND resolved_at IS NULL) OR (status='resolved' AND resolved_at IS NOT NULL))
);
CREATE TABLE incidents.investigations (
    id uuid PRIMARY KEY,
    incident_id uuid NOT NULL UNIQUE REFERENCES incidents.incidents(id),
    status text NOT NULL DEFAULT 'queued' CHECK (status='queued'),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX incidents_created ON incidents.incidents(created_at DESC,id DESC);

---- create above / drop below ----
DROP TABLE incidents.investigations;
DROP TABLE incidents.incidents;
DROP SCHEMA incidents;
