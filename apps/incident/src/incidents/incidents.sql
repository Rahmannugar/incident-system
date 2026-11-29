/* @name InsertIncident */
INSERT INTO incidents.incidents (id,source_kind,external_key,request_hash,summary,services,activity_source,window_start,window_end,trace_id,status,resolved_at)
VALUES (:id!,:sourceKind!,:externalKey!,:requestHash!,:summary!,:services!,:activitySource!,:windowStart!,:windowEnd!,:traceId,:status!,:resolvedAt)
ON CONFLICT (external_key) DO NOTHING RETURNING id;

/* @name LockIncident */
SELECT * FROM incidents.incidents WHERE external_key=:externalKey! FOR UPDATE;

/* @name ResolveIncident */
UPDATE incidents.incidents SET status='resolved', resolved_at=coalesce(resolved_at,:resolvedAt!), last_seen_at=now() WHERE id=:id!;

/* @name TouchIncident */
UPDATE incidents.incidents SET last_seen_at=now() WHERE id=:id!;

/* @name InsertInvestigation */
INSERT INTO incidents.investigations (id,incident_id,traceparent) VALUES (:id!,:incidentId!,:traceparent) ON CONFLICT (incident_id) DO NOTHING;

/* @name GetInvestigationForIncident */
SELECT * FROM incidents.investigations WHERE incident_id=:incidentId!;

/* @name GetIncident */
SELECT i.*,v.id AS investigation_id FROM incidents.incidents i LEFT JOIN incidents.investigations v ON v.incident_id=i.id WHERE i.id=:id!;

/* @name GetInvestigation */
SELECT v.*,
       (SELECT count(*)::int FROM incidents.investigation_boxes b WHERE b.investigation_id=v.id AND b.state<>'deleted') AS cleanup_pending,
       (SELECT b.cleanup_error FROM incidents.investigation_boxes b WHERE b.investigation_id=v.id AND b.state<>'deleted' ORDER BY b.updated_at DESC LIMIT 1) AS cleanup_error
FROM incidents.investigations v WHERE v.id=:id!;

/* @name ListIncidents */
SELECT i.*,v.id AS investigation_id FROM incidents.incidents i LEFT JOIN incidents.investigations v ON v.incident_id=i.id ORDER BY i.created_at DESC,i.id DESC LIMIT :limit!;

/* @name ObserveWindow */
UPDATE incidents.incidents
SET window_start=greatest(least(window_start,:windowStart!),greatest(window_end,:windowEnd!)-interval '6 hours'),
    window_end=greatest(window_end,:windowEnd!)
WHERE id=:id!;
