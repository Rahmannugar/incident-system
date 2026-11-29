/** Types generated for queries found in "apps/incident/src/reports/report.sql" */
import { PreparedQuery } from '@pgtyped/runtime';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type stringArray = (string)[];

/** 'LockReportOwner' parameters type */
export interface ILockReportOwnerParams {
  attempt: number;
  incidentId: string;
  investigationId: string;
}

/** 'LockReportOwner' return type */
export interface ILockReportOwnerResult {
  attempt_no: number;
  claim_token: string | null;
  incident_id: string;
  investigation_id: string;
  services: stringArray;
  window_end: Date;
  window_start: Date;
}

/** 'LockReportOwner' query type */
export interface ILockReportOwnerQuery {
  params: ILockReportOwnerParams;
  result: ILockReportOwnerResult;
}

const lockReportOwnerIR: any = {"usedParamSet":{"investigationId":true,"incidentId":true,"attempt":true},"params":[{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":342,"b":358}]},{"name":"incidentId","required":true,"transform":{"type":"scalar"},"locs":[{"a":378,"b":389}]},{"name":"attempt","required":true,"transform":{"type":"scalar"},"locs":[{"a":411,"b":419}]}],"statement":"SELECT v.id AS investigation_id,v.incident_id,v.attempt_count AS attempt_no,v.claim_token,\n       c.services,c.window_start,c.window_end\nFROM incidents.investigations v\nJOIN incidents.investigation_attempts a ON a.claim_token=v.claim_token AND a.status='active'\nJOIN incidents.evidence_credentials c ON c.claim_token=v.claim_token\nWHERE v.id=:investigationId! AND v.incident_id=:incidentId! AND v.attempt_count=:attempt!\n  AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()\n  AND c.expires_at>now() AND c.revoked_at IS NULL\nFOR UPDATE OF v"};

/**
 * Query generated from SQL:
 * ```
 * SELECT v.id AS investigation_id,v.incident_id,v.attempt_count AS attempt_no,v.claim_token,
 *        c.services,c.window_start,c.window_end
 * FROM incidents.investigations v
 * JOIN incidents.investigation_attempts a ON a.claim_token=v.claim_token AND a.status='active'
 * JOIN incidents.evidence_credentials c ON c.claim_token=v.claim_token
 * WHERE v.id=:investigationId! AND v.incident_id=:incidentId! AND v.attempt_count=:attempt!
 *   AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
 *   AND c.expires_at>now() AND c.revoked_at IS NULL
 * FOR UPDATE OF v
 * ```
 */
export const lockReportOwner = new PreparedQuery<ILockReportOwnerParams,ILockReportOwnerResult>(lockReportOwnerIR);


/** 'RecordEvidenceReferences' parameters type */
export interface IRecordEvidenceReferencesParams {
  attempt: number;
  incidentId: string;
  investigationId: string;
  references: Json;
}

/** 'RecordEvidenceReferences' return type */
export type IRecordEvidenceReferencesResult = void;

/** 'RecordEvidenceReferences' query type */
export interface IRecordEvidenceReferencesQuery {
  params: IRecordEvidenceReferencesParams;
  result: IRecordEvidenceReferencesResult;
}

const recordEvidenceReferencesIR: any = {"usedParamSet":{"references":true,"investigationId":true,"incidentId":true,"attempt":true},"params":[{"name":"references","required":true,"transform":{"type":"scalar"},"locs":[{"a":346,"b":357}]},{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":414,"b":430}]},{"name":"incidentId","required":true,"transform":{"type":"scalar"},"locs":[{"a":450,"b":461}]},{"name":"attempt","required":true,"transform":{"type":"scalar"},"locs":[{"a":483,"b":491}]}],"statement":"INSERT INTO incidents.evidence_references(claim_token,reference_id,kind,sha256)\nSELECT v.claim_token,r.id,r.kind,r.sha256\nFROM incidents.investigations v\nJOIN incidents.investigation_attempts a ON a.claim_token=v.claim_token AND a.status='active'\nJOIN incidents.evidence_credentials c ON c.claim_token=v.claim_token\nCROSS JOIN jsonb_to_recordset(:references!::jsonb) AS r(id text,kind text,sha256 text)\nWHERE v.id=:investigationId! AND v.incident_id=:incidentId! AND v.attempt_count=:attempt!\n  AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()\n  AND c.expires_at>now() AND c.revoked_at IS NULL\nON CONFLICT (claim_token,reference_id) DO NOTHING"};

/**
 * Query generated from SQL:
 * ```
 * INSERT INTO incidents.evidence_references(claim_token,reference_id,kind,sha256)
 * SELECT v.claim_token,r.id,r.kind,r.sha256
 * FROM incidents.investigations v
 * JOIN incidents.investigation_attempts a ON a.claim_token=v.claim_token AND a.status='active'
 * JOIN incidents.evidence_credentials c ON c.claim_token=v.claim_token
 * CROSS JOIN jsonb_to_recordset(:references!::jsonb) AS r(id text,kind text,sha256 text)
 * WHERE v.id=:investigationId! AND v.incident_id=:incidentId! AND v.attempt_count=:attempt!
 *   AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
 *   AND c.expires_at>now() AND c.revoked_at IS NULL
 * ON CONFLICT (claim_token,reference_id) DO NOTHING
 * ```
 */
export const recordEvidenceReferences = new PreparedQuery<IRecordEvidenceReferencesParams,IRecordEvidenceReferencesResult>(recordEvidenceReferencesIR);


/** 'KnownEvidenceReferences' parameters type */
export interface IKnownEvidenceReferencesParams {
  attempt: number;
  incidentId: string;
  investigationId: string;
}

/** 'KnownEvidenceReferences' return type */
export interface IKnownEvidenceReferencesResult {
  reference_id: string;
}

/** 'KnownEvidenceReferences' query type */
export interface IKnownEvidenceReferencesQuery {
  params: IKnownEvidenceReferencesParams;
  result: IKnownEvidenceReferencesResult;
}

const knownEvidenceReferencesIR: any = {"usedParamSet":{"investigationId":true,"incidentId":true,"attempt":true},"params":[{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":226,"b":242}]},{"name":"incidentId","required":true,"transform":{"type":"scalar"},"locs":[{"a":262,"b":273}]},{"name":"attempt","required":true,"transform":{"type":"scalar"},"locs":[{"a":295,"b":303}]}],"statement":"SELECT r.reference_id\nFROM incidents.evidence_references r\nJOIN incidents.investigation_attempts a ON a.claim_token=r.claim_token AND a.status='active'\nJOIN incidents.investigations v ON v.claim_token=a.claim_token\nWHERE v.id=:investigationId! AND v.incident_id=:incidentId! AND v.attempt_count=:attempt!\n  AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()"};

/**
 * Query generated from SQL:
 * ```
 * SELECT r.reference_id
 * FROM incidents.evidence_references r
 * JOIN incidents.investigation_attempts a ON a.claim_token=r.claim_token AND a.status='active'
 * JOIN incidents.investigations v ON v.claim_token=a.claim_token
 * WHERE v.id=:investigationId! AND v.incident_id=:incidentId! AND v.attempt_count=:attempt!
 *   AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
 * ```
 */
export const knownEvidenceReferences = new PreparedQuery<IKnownEvidenceReferencesParams,IKnownEvidenceReferencesResult>(knownEvidenceReferencesIR);


/** 'OwnedBoxReady' parameters type */
export interface IOwnedBoxReadyParams {
  investigationId: string;
  token: string;
}

/** 'OwnedBoxReady' return type */
export interface IOwnedBoxReadyResult {
  claim_token: string;
}

/** 'OwnedBoxReady' query type */
export interface IOwnedBoxReadyQuery {
  params: IOwnedBoxReadyParams;
  result: IOwnedBoxReadyResult;
}

const ownedBoxReadyIR: any = {"usedParamSet":{"investigationId":true,"token":true},"params":[{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":132,"b":148}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":168,"b":174}]}],"statement":"SELECT b.claim_token FROM incidents.investigation_boxes b\nJOIN incidents.investigations v ON v.claim_token=b.claim_token\nWHERE v.id=:investigationId! AND b.claim_token=:token! AND b.state='created'\n  AND b.probe_result IS NOT NULL AND b.evidence_result IS NOT NULL"};

/**
 * Query generated from SQL:
 * ```
 * SELECT b.claim_token FROM incidents.investigation_boxes b
 * JOIN incidents.investigations v ON v.claim_token=b.claim_token
 * WHERE v.id=:investigationId! AND b.claim_token=:token! AND b.state='created'
 *   AND b.probe_result IS NOT NULL AND b.evidence_result IS NOT NULL
 * ```
 */
export const ownedBoxReady = new PreparedQuery<IOwnedBoxReadyParams,IOwnedBoxReadyResult>(ownedBoxReadyIR);


/** 'InsertReport' parameters type */
export interface IInsertReportParams {
  hash: string;
  inputTokens: number;
  investigationId: string;
  model: string;
  outputTokens: number;
  report: Json;
  token: string;
  toolCalls: number;
}

/** 'InsertReport' return type */
export interface IInsertReportResult {
  investigation_id: string;
}

/** 'InsertReport' query type */
export interface IInsertReportQuery {
  params: IInsertReportParams;
  result: IInsertReportResult;
}

const insertReportIR: any = {"usedParamSet":{"investigationId":true,"token":true,"report":true,"hash":true,"model":true,"inputTokens":true,"outputTokens":true,"toolCalls":true},"params":[{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":145,"b":161}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":163,"b":169}]},{"name":"report","required":true,"transform":{"type":"scalar"},"locs":[{"a":171,"b":178}]},{"name":"hash","required":true,"transform":{"type":"scalar"},"locs":[{"a":187,"b":192}]},{"name":"model","required":true,"transform":{"type":"scalar"},"locs":[{"a":194,"b":200}]},{"name":"inputTokens","required":true,"transform":{"type":"scalar"},"locs":[{"a":202,"b":214}]},{"name":"outputTokens","required":true,"transform":{"type":"scalar"},"locs":[{"a":216,"b":229}]},{"name":"toolCalls","required":true,"transform":{"type":"scalar"},"locs":[{"a":231,"b":241}]}],"statement":"INSERT INTO incidents.investigation_reports(investigation_id,claim_token,report,report_hash,model,input_tokens,output_tokens,tool_calls)\nVALUES (:investigationId!,:token!,:report!::jsonb,:hash!,:model!,:inputTokens!,:outputTokens!,:toolCalls!)\nON CONFLICT (investigation_id) DO NOTHING\nRETURNING investigation_id"};

/**
 * Query generated from SQL:
 * ```
 * INSERT INTO incidents.investigation_reports(investigation_id,claim_token,report,report_hash,model,input_tokens,output_tokens,tool_calls)
 * VALUES (:investigationId!,:token!,:report!::jsonb,:hash!,:model!,:inputTokens!,:outputTokens!,:toolCalls!)
 * ON CONFLICT (investigation_id) DO NOTHING
 * RETURNING investigation_id
 * ```
 */
export const insertReport = new PreparedQuery<IInsertReportParams,IInsertReportResult>(insertReportIR);


/** 'LockStoredReport' parameters type */
export interface ILockStoredReportParams {
  investigationId: string;
}

/** 'LockStoredReport' return type */
export interface ILockStoredReportResult {
  claim_token: string;
  report_hash: string;
}

/** 'LockStoredReport' query type */
export interface ILockStoredReportQuery {
  params: ILockStoredReportParams;
  result: ILockStoredReportResult;
}

const lockStoredReportIR: any = {"usedParamSet":{"investigationId":true},"params":[{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":91,"b":107}]}],"statement":"SELECT claim_token,report_hash FROM incidents.investigation_reports\nWHERE investigation_id=:investigationId! FOR UPDATE"};

/**
 * Query generated from SQL:
 * ```
 * SELECT claim_token,report_hash FROM incidents.investigation_reports
 * WHERE investigation_id=:investigationId! FOR UPDATE
 * ```
 */
export const lockStoredReport = new PreparedQuery<ILockStoredReportParams,ILockStoredReportResult>(lockStoredReportIR);


/** 'ReadReport' parameters type */
export interface IReadReportParams {
  investigationId: string;
}

/** 'ReadReport' return type */
export interface IReadReportResult {
  attempt_no: number;
  created_at: Date;
  input_tokens: number;
  model: string;
  output_tokens: number;
  report: Json;
  tool_calls: number;
}

/** 'ReadReport' query type */
export interface IReadReportQuery {
  params: IReadReportParams;
  result: IReadReportResult;
}

const readReportIR: any = {"usedParamSet":{"investigationId":true},"params":[{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":229,"b":245}]}],"statement":"SELECT r.report,r.model,r.input_tokens,r.output_tokens,r.tool_calls,r.created_at,a.attempt_no\nFROM incidents.investigation_reports r\nJOIN incidents.investigation_attempts a ON a.claim_token=r.claim_token\nWHERE r.investigation_id=:investigationId!"};

/**
 * Query generated from SQL:
 * ```
 * SELECT r.report,r.model,r.input_tokens,r.output_tokens,r.tool_calls,r.created_at,a.attempt_no
 * FROM incidents.investigation_reports r
 * JOIN incidents.investigation_attempts a ON a.claim_token=r.claim_token
 * WHERE r.investigation_id=:investigationId!
 * ```
 */
export const readReport = new PreparedQuery<IReadReportParams,IReadReportResult>(readReportIR);


