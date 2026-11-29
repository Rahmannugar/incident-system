/** Types generated for queries found in "apps/incident/src/evidence/evidence.sql" */
import { PreparedQuery } from '@pgtyped/runtime';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type stringArray = (string)[];

/** 'IssueEvidenceCredential' parameters type */
export interface IIssueEvidenceCredentialParams {
  attempt: number;
  hash: string;
  incidentId: string;
  investigationId: string;
  token: string;
  ttlSeconds: number;
}

/** 'IssueEvidenceCredential' return type */
export interface IIssueEvidenceCredentialResult {
  activity_source: string;
  attempt_no: number;
  expires_at: Date;
  incident_id: string;
  investigation_id: string;
  services: stringArray;
  window_end: Date;
  window_start: Date;
}

/** 'IssueEvidenceCredential' query type */
export interface IIssueEvidenceCredentialQuery {
  params: IIssueEvidenceCredentialParams;
  result: IIssueEvidenceCredentialResult;
}

const issueEvidenceCredentialIR: any = {"usedParamSet":{"hash":true,"ttlSeconds":true,"investigationId":true,"incidentId":true,"token":true,"attempt":true},"params":[{"name":"hash","required":true,"transform":{"type":"scalar"},"locs":[{"a":174,"b":179}]},{"name":"ttlSeconds","required":true,"transform":{"type":"scalar"},"locs":[{"a":568,"b":579}]},{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":814,"b":830}]},{"name":"incidentId","required":true,"transform":{"type":"scalar"},"locs":[{"a":850,"b":861}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":881,"b":887}]},{"name":"attempt","required":true,"transform":{"type":"scalar"},"locs":[{"a":909,"b":917}]}],"statement":"INSERT INTO incidents.evidence_credentials(token_hash,claim_token,investigation_id,incident_id,attempt_no,services,activity_source,window_start,window_end,expires_at)\nSELECT :hash!,v.claim_token,v.id,v.incident_id,v.attempt_count,\n       CASE WHEN i.source_kind='grafana' AND 'gateway'=ANY(i.services)\n            THEN ARRAY(SELECT DISTINCT service FROM unnest(i.services || ARRAY['identity','order','inventory','payment']::text[]) AS service ORDER BY service)\n            ELSE i.services END,\n       i.activity_source,i.window_start,i.window_end,\n       LEAST(now()+(:ttlSeconds!::integer * interval '1 second'),v.run_deadline)\nFROM incidents.investigations v JOIN incidents.incidents i ON i.id=v.incident_id\nJOIN incidents.investigation_attempts a ON a.claim_token=v.claim_token AND a.status='active'\nWHERE v.id=:investigationId! AND v.incident_id=:incidentId! AND v.claim_token=:token! AND v.attempt_count=:attempt!\n  AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()\nON CONFLICT (claim_token) DO UPDATE SET token_hash=EXCLUDED.token_hash,\n    services=EXCLUDED.services,expires_at=EXCLUDED.expires_at,created_at=now(),revoked_at=NULL\nRETURNING investigation_id,incident_id,attempt_no,services,activity_source,window_start,window_end,expires_at"};

/**
 * Query generated from SQL:
 * ```
 * INSERT INTO incidents.evidence_credentials(token_hash,claim_token,investigation_id,incident_id,attempt_no,services,activity_source,window_start,window_end,expires_at)
 * SELECT :hash!,v.claim_token,v.id,v.incident_id,v.attempt_count,
 *        CASE WHEN i.source_kind='grafana' AND 'gateway'=ANY(i.services)
 *             THEN ARRAY(SELECT DISTINCT service FROM unnest(i.services || ARRAY['identity','order','inventory','payment']::text[]) AS service ORDER BY service)
 *             ELSE i.services END,
 *        i.activity_source,i.window_start,i.window_end,
 *        LEAST(now()+(:ttlSeconds!::integer * interval '1 second'),v.run_deadline)
 * FROM incidents.investigations v JOIN incidents.incidents i ON i.id=v.incident_id
 * JOIN incidents.investigation_attempts a ON a.claim_token=v.claim_token AND a.status='active'
 * WHERE v.id=:investigationId! AND v.incident_id=:incidentId! AND v.claim_token=:token! AND v.attempt_count=:attempt!
 *   AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
 * ON CONFLICT (claim_token) DO UPDATE SET token_hash=EXCLUDED.token_hash,
 *     services=EXCLUDED.services,expires_at=EXCLUDED.expires_at,created_at=now(),revoked_at=NULL
 * RETURNING investigation_id,incident_id,attempt_no,services,activity_source,window_start,window_end,expires_at
 * ```
 */
export const issueEvidenceCredential = new PreparedQuery<IIssueEvidenceCredentialParams,IIssueEvidenceCredentialResult>(issueEvidenceCredentialIR);


/** 'AuthenticateEvidenceCredential' parameters type */
export interface IAuthenticateEvidenceCredentialParams {
  hash: string;
  investigationId: string;
}

/** 'AuthenticateEvidenceCredential' return type */
export interface IAuthenticateEvidenceCredentialResult {
  activity_source: string;
  attempt_no: number;
  incident_id: string;
  investigation_id: string;
  services: stringArray;
  window_end: Date;
  window_start: Date;
}

/** 'AuthenticateEvidenceCredential' query type */
export interface IAuthenticateEvidenceCredentialQuery {
  params: IAuthenticateEvidenceCredentialParams;
  result: IAuthenticateEvidenceCredentialResult;
}

const authenticateEvidenceCredentialIR: any = {"usedParamSet":{"hash":true,"investigationId":true},"params":[{"name":"hash","required":true,"transform":{"type":"scalar"},"locs":[{"a":319,"b":324}]},{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":349,"b":365}]}],"statement":"SELECT c.investigation_id,c.incident_id,c.attempt_no,c.services,c.activity_source,c.window_start,c.window_end\nFROM incidents.evidence_credentials c\nJOIN incidents.investigations v ON v.id=c.investigation_id\nJOIN incidents.investigation_attempts a ON a.claim_token=c.claim_token AND a.status='active'\nWHERE c.token_hash=:hash! AND c.investigation_id=:investigationId! AND c.expires_at>now() AND c.revoked_at IS NULL\n  AND v.status='running' AND v.claim_token=c.claim_token AND v.attempt_count=c.attempt_no\n  AND v.lease_until>now() AND v.run_deadline>now()"};

/**
 * Query generated from SQL:
 * ```
 * SELECT c.investigation_id,c.incident_id,c.attempt_no,c.services,c.activity_source,c.window_start,c.window_end
 * FROM incidents.evidence_credentials c
 * JOIN incidents.investigations v ON v.id=c.investigation_id
 * JOIN incidents.investigation_attempts a ON a.claim_token=c.claim_token AND a.status='active'
 * WHERE c.token_hash=:hash! AND c.investigation_id=:investigationId! AND c.expires_at>now() AND c.revoked_at IS NULL
 *   AND v.status='running' AND v.claim_token=c.claim_token AND v.attempt_count=c.attempt_no
 *   AND v.lease_until>now() AND v.run_deadline>now()
 * ```
 */
export const authenticateEvidenceCredential = new PreparedQuery<IAuthenticateEvidenceCredentialParams,IAuthenticateEvidenceCredentialResult>(authenticateEvidenceCredentialIR);


/** 'RevokeEvidenceCredential' parameters type */
export interface IRevokeEvidenceCredentialParams {
  investigationId: string;
  token: string;
}

/** 'RevokeEvidenceCredential' return type */
export type IRevokeEvidenceCredentialResult = void;

/** 'RevokeEvidenceCredential' query type */
export interface IRevokeEvidenceCredentialQuery {
  params: IRevokeEvidenceCredentialParams;
  result: IRevokeEvidenceCredentialResult;
}

const revokeEvidenceCredentialIR: any = {"usedParamSet":{"investigationId":true,"token":true},"params":[{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":103,"b":119}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":137,"b":143}]}],"statement":"UPDATE incidents.evidence_credentials SET revoked_at=COALESCE(revoked_at,now())\nWHERE investigation_id=:investigationId! AND claim_token=:token!"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.evidence_credentials SET revoked_at=COALESCE(revoked_at,now())
 * WHERE investigation_id=:investigationId! AND claim_token=:token!
 * ```
 */
export const revokeEvidenceCredential = new PreparedQuery<IRevokeEvidenceCredentialParams,IRevokeEvidenceCredentialResult>(revokeEvidenceCredentialIR);


/** 'RecordEvidenceResult' parameters type */
export interface IRecordEvidenceResultParams {
  investigationId: string;
  result: Json;
  token: string;
}

/** 'RecordEvidenceResult' return type */
export interface IRecordEvidenceResultResult {
  claim_token: string;
}

/** 'RecordEvidenceResult' query type */
export interface IRecordEvidenceResultQuery {
  params: IRecordEvidenceResultParams;
  result: IRecordEvidenceResultResult;
}

const recordEvidenceResultIR: any = {"usedParamSet":{"result":true,"investigationId":true,"token":true},"params":[{"name":"result","required":true,"transform":{"type":"scalar"},"locs":[{"a":59,"b":66}]},{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":149,"b":165}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":185,"b":191}]}],"statement":"UPDATE incidents.investigation_boxes b SET evidence_result=:result!::jsonb,updated_at=now()\nFROM incidents.investigations v\nWHERE b.investigation_id=:investigationId! AND b.claim_token=:token! AND b.state='created'\n  AND v.id=b.investigation_id AND v.claim_token=b.claim_token AND v.status='running'\n  AND v.lease_until>now() AND v.run_deadline>now()\nRETURNING b.claim_token"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigation_boxes b SET evidence_result=:result!::jsonb,updated_at=now()
 * FROM incidents.investigations v
 * WHERE b.investigation_id=:investigationId! AND b.claim_token=:token! AND b.state='created'
 *   AND v.id=b.investigation_id AND v.claim_token=b.claim_token AND v.status='running'
 *   AND v.lease_until>now() AND v.run_deadline>now()
 * RETURNING b.claim_token
 * ```
 */
export const recordEvidenceResult = new PreparedQuery<IRecordEvidenceResultParams,IRecordEvidenceResultResult>(recordEvidenceResultIR);


