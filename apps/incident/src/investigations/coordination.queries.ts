/** Types generated for queries found in "apps/incident/src/investigations/coordination.sql" */
import { PreparedQuery } from '@pgtyped/runtime';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type stringArray = (string)[];

/** 'LockCoordinator' parameters type */
export type ILockCoordinatorParams = void;

/** 'LockCoordinator' return type */
export interface ILockCoordinatorResult {
  pg_advisory_xact_lock: undefined | null;
}

/** 'LockCoordinator' query type */
export interface ILockCoordinatorQuery {
  params: ILockCoordinatorParams;
  result: ILockCoordinatorResult;
}

const lockCoordinatorIR: any = {"usedParamSet":{},"params":[],"statement":"SELECT pg_advisory_xact_lock(70438100)"};

/**
 * Query generated from SQL:
 * ```
 * SELECT pg_advisory_xact_lock(70438100)
 * ```
 */
export const lockCoordinator = new PreparedQuery<ILockCoordinatorParams,ILockCoordinatorResult>(lockCoordinatorIR);


/** 'ReconcileCompletedReports' parameters type */
export type IReconcileCompletedReportsParams = void;

/** 'ReconcileCompletedReports' return type */
export interface IReconcileCompletedReportsResult {
  investigation_id: string;
}

/** 'ReconcileCompletedReports' query type */
export interface IReconcileCompletedReportsQuery {
  params: IReconcileCompletedReportsParams;
  result: IReconcileCompletedReportsResult;
}

const reconcileCompletedReportsIR: any = {"usedParamSet":{},"params":[],"statement":"WITH completed AS (\n    UPDATE incidents.investigations v\n    SET status='succeeded',claim_token=NULL,lease_until=NULL,run_deadline=NULL,error_code=NULL\n    FROM incidents.investigation_reports r\n    JOIN incidents.investigation_boxes b ON b.claim_token=r.claim_token AND b.investigation_id=r.investigation_id\n    WHERE v.id=r.investigation_id AND v.status<>'succeeded'\n      AND (v.status<>'running' OR v.lease_until<=now() OR v.run_deadline<=now())\n      AND (v.claim_token IS NULL OR v.claim_token=r.claim_token)\n      AND b.state='deleted' AND b.probe_result IS NOT NULL AND b.evidence_result IS NOT NULL\n    RETURNING v.id,r.claim_token\n)\nUPDATE incidents.investigation_attempts a\nSET status='agent_completed',error_code=NULL,finished_at=coalesce(a.finished_at,now())\nFROM completed c WHERE a.claim_token=c.claim_token AND a.investigation_id=c.id\nRETURNING a.investigation_id"};

/**
 * Query generated from SQL:
 * ```
 * WITH completed AS (
 *     UPDATE incidents.investigations v
 *     SET status='succeeded',claim_token=NULL,lease_until=NULL,run_deadline=NULL,error_code=NULL
 *     FROM incidents.investigation_reports r
 *     JOIN incidents.investigation_boxes b ON b.claim_token=r.claim_token AND b.investigation_id=r.investigation_id
 *     WHERE v.id=r.investigation_id AND v.status<>'succeeded'
 *       AND (v.status<>'running' OR v.lease_until<=now() OR v.run_deadline<=now())
 *       AND (v.claim_token IS NULL OR v.claim_token=r.claim_token)
 *       AND b.state='deleted' AND b.probe_result IS NOT NULL AND b.evidence_result IS NOT NULL
 *     RETURNING v.id,r.claim_token
 * )
 * UPDATE incidents.investigation_attempts a
 * SET status='agent_completed',error_code=NULL,finished_at=coalesce(a.finished_at,now())
 * FROM completed c WHERE a.claim_token=c.claim_token AND a.investigation_id=c.id
 * RETURNING a.investigation_id
 * ```
 */
export const reconcileCompletedReports = new PreparedQuery<IReconcileCompletedReportsParams,IReconcileCompletedReportsResult>(reconcileCompletedReportsIR);


/** 'ExpireAttempts' parameters type */
export type IExpireAttemptsParams = void;

/** 'ExpireAttempts' return type */
export type IExpireAttemptsResult = void;

/** 'ExpireAttempts' query type */
export interface IExpireAttemptsQuery {
  params: IExpireAttemptsParams;
  result: IExpireAttemptsResult;
}

const expireAttemptsIR: any = {"usedParamSet":{},"params":[],"statement":"UPDATE incidents.investigation_attempts a\nSET status='abandoned',error_code='attempt_expired',finished_at=now()\nFROM incidents.investigations v\nWHERE a.investigation_id=v.id AND a.claim_token=v.claim_token AND a.status='active'\n  AND v.status='running' AND (v.lease_until<=now() OR v.run_deadline<=now())"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigation_attempts a
 * SET status='abandoned',error_code='attempt_expired',finished_at=now()
 * FROM incidents.investigations v
 * WHERE a.investigation_id=v.id AND a.claim_token=v.claim_token AND a.status='active'
 *   AND v.status='running' AND (v.lease_until<=now() OR v.run_deadline<=now())
 * ```
 */
export const expireAttempts = new PreparedQuery<IExpireAttemptsParams,IExpireAttemptsResult>(expireAttemptsIR);


/** 'RecoverInvestigations' parameters type */
export type IRecoverInvestigationsParams = void;

/** 'RecoverInvestigations' return type */
export type IRecoverInvestigationsResult = void;

/** 'RecoverInvestigations' query type */
export interface IRecoverInvestigationsQuery {
  params: IRecoverInvestigationsParams;
  result: IRecoverInvestigationsResult;
}

const recoverInvestigationsIR: any = {"usedParamSet":{},"params":[],"statement":"UPDATE incidents.investigations\nSET status=CASE WHEN attempt_count>=3 THEN 'failed' ELSE 'queued' END,\n    error_code='attempt_expired',claim_token=NULL,lease_until=NULL,run_deadline=NULL,\n    available_at=now()+ (power(2,attempt_count) * interval '1 second')\nWHERE status='running' AND (lease_until<=now() OR run_deadline<=now())"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigations
 * SET status=CASE WHEN attempt_count>=3 THEN 'failed' ELSE 'queued' END,
 *     error_code='attempt_expired',claim_token=NULL,lease_until=NULL,run_deadline=NULL,
 *     available_at=now()+ (power(2,attempt_count) * interval '1 second')
 * WHERE status='running' AND (lease_until<=now() OR run_deadline<=now())
 * ```
 */
export const recoverInvestigations = new PreparedQuery<IRecoverInvestigationsParams,IRecoverInvestigationsResult>(recoverInvestigationsIR);


/** 'CountActive' parameters type */
export type ICountActiveParams = void;

/** 'CountActive' return type */
export interface ICountActiveResult {
  active: number | null;
}

/** 'CountActive' query type */
export interface ICountActiveQuery {
  params: ICountActiveParams;
  result: ICountActiveResult;
}

const countActiveIR: any = {"usedParamSet":{},"params":[],"statement":"SELECT count(*)::int AS active FROM (\n    SELECT id FROM incidents.investigations WHERE status='running'\n    UNION\n    SELECT investigation_id FROM incidents.investigation_boxes WHERE state<>'deleted'\n) slots"};

/**
 * Query generated from SQL:
 * ```
 * SELECT count(*)::int AS active FROM (
 *     SELECT id FROM incidents.investigations WHERE status='running'
 *     UNION
 *     SELECT investigation_id FROM incidents.investigation_boxes WHERE state<>'deleted'
 * ) slots
 * ```
 */
export const countActive = new PreparedQuery<ICountActiveParams,ICountActiveResult>(countActiveIR);


/** 'ClaimInvestigation' parameters type */
export interface IClaimInvestigationParams {
  deadlineSeconds: number;
  token: string;
}

/** 'ClaimInvestigation' return type */
export interface IClaimInvestigationResult {
  attempt_count: number;
  claim_token: string | null;
  id: string;
  incident_id: string;
  run_deadline: Date | null;
  traceparent: string | null;
}

/** 'ClaimInvestigation' query type */
export interface IClaimInvestigationQuery {
  params: IClaimInvestigationParams;
  result: IClaimInvestigationResult;
}

const claimInvestigationIR: any = {"usedParamSet":{"token":true,"deadlineSeconds":true},"params":[{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":591,"b":597}]},{"name":"deadlineSeconds","required":true,"transform":{"type":"scalar"},"locs":[{"a":664,"b":680}]}],"statement":"WITH candidate AS (\n    SELECT v.id FROM incidents.investigations v\n    JOIN incidents.investigation_inbox i ON i.job_id=v.id\n    WHERE v.status='queued' AND v.attempt_count<3 AND v.available_at<=now()\n      AND NOT EXISTS (SELECT 1 FROM incidents.investigation_boxes b WHERE b.investigation_id=v.id AND b.state<>'deleted')\n      AND NOT EXISTS (SELECT 1 FROM incidents.investigation_reports r WHERE r.investigation_id=v.id)\n    ORDER BY v.created_at,v.id LIMIT 1 FOR UPDATE OF v SKIP LOCKED\n)\nUPDATE incidents.investigations v\nSET status='running',attempt_count=attempt_count+1,claim_token=:token!,\n    lease_until=now()+interval '30 seconds',run_deadline=now()+(:deadlineSeconds!::integer * interval '1 second'),error_code=NULL\nFROM candidate c WHERE v.id=c.id\nRETURNING v.id,v.incident_id,v.attempt_count,v.claim_token,v.run_deadline,v.traceparent"};

/**
 * Query generated from SQL:
 * ```
 * WITH candidate AS (
 *     SELECT v.id FROM incidents.investigations v
 *     JOIN incidents.investigation_inbox i ON i.job_id=v.id
 *     WHERE v.status='queued' AND v.attempt_count<3 AND v.available_at<=now()
 *       AND NOT EXISTS (SELECT 1 FROM incidents.investigation_boxes b WHERE b.investigation_id=v.id AND b.state<>'deleted')
 *       AND NOT EXISTS (SELECT 1 FROM incidents.investigation_reports r WHERE r.investigation_id=v.id)
 *     ORDER BY v.created_at,v.id LIMIT 1 FOR UPDATE OF v SKIP LOCKED
 * )
 * UPDATE incidents.investigations v
 * SET status='running',attempt_count=attempt_count+1,claim_token=:token!,
 *     lease_until=now()+interval '30 seconds',run_deadline=now()+(:deadlineSeconds!::integer * interval '1 second'),error_code=NULL
 * FROM candidate c WHERE v.id=c.id
 * RETURNING v.id,v.incident_id,v.attempt_count,v.claim_token,v.run_deadline,v.traceparent
 * ```
 */
export const claimInvestigation = new PreparedQuery<IClaimInvestigationParams,IClaimInvestigationResult>(claimInvestigationIR);


/** 'InsertAttempt' parameters type */
export interface IInsertAttemptParams {
  attempt: number;
  investigationId: string;
  token: string;
}

/** 'InsertAttempt' return type */
export type IInsertAttemptResult = void;

/** 'InsertAttempt' query type */
export interface IInsertAttemptQuery {
  params: IInsertAttemptParams;
  result: IInsertAttemptResult;
}

const insertAttemptIR: any = {"usedParamSet":{"investigationId":true,"attempt":true,"token":true},"params":[{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":101,"b":117}]},{"name":"attempt","required":true,"transform":{"type":"scalar"},"locs":[{"a":119,"b":127}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":129,"b":135}]}],"statement":"INSERT INTO incidents.investigation_attempts(investigation_id,attempt_no,claim_token,status)\nVALUES (:investigationId!,:attempt!,:token!,'active')"};

/**
 * Query generated from SQL:
 * ```
 * INSERT INTO incidents.investigation_attempts(investigation_id,attempt_no,claim_token,status)
 * VALUES (:investigationId!,:attempt!,:token!,'active')
 * ```
 */
export const insertAttempt = new PreparedQuery<IInsertAttemptParams,IInsertAttemptResult>(insertAttemptIR);


/** 'Heartbeat' parameters type */
export interface IHeartbeatParams {
  investigationId: string;
  token: string;
}

/** 'Heartbeat' return type */
export interface IHeartbeatResult {
  id: string;
}

/** 'Heartbeat' query type */
export interface IHeartbeatQuery {
  params: IHeartbeatParams;
  result: IHeartbeatResult;
}

const heartbeatIR: any = {"usedParamSet":{"investigationId":true,"token":true},"params":[{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":85,"b":101}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":140,"b":146}]}],"statement":"UPDATE incidents.investigations SET lease_until=now()+interval '30 seconds'\nWHERE id=:investigationId! AND status='running' AND claim_token=:token!\n  AND lease_until>now() AND run_deadline>now()\nRETURNING id"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigations SET lease_until=now()+interval '30 seconds'
 * WHERE id=:investigationId! AND status='running' AND claim_token=:token!
 *   AND lease_until>now() AND run_deadline>now()
 * RETURNING id
 * ```
 */
export const heartbeat = new PreparedQuery<IHeartbeatParams,IHeartbeatResult>(heartbeatIR);


/** 'FinishInvestigation' parameters type */
export interface IFinishInvestigationParams {
  agent: boolean;
  box: boolean;
  evidence: boolean;
  investigationId: string;
  token: string;
}

/** 'FinishInvestigation' return type */
export interface IFinishInvestigationResult {
  id: string;
}

/** 'FinishInvestigation' query type */
export interface IFinishInvestigationQuery {
  params: IFinishInvestigationParams;
  result: IFinishInvestigationResult;
}

const finishInvestigationIR: any = {"usedParamSet":{"agent":true,"evidence":true,"box":true,"investigationId":true,"token":true},"params":[{"name":"agent","required":true,"transform":{"type":"scalar"},"locs":[{"a":53,"b":59},{"a":689,"b":695}]},{"name":"evidence","required":true,"transform":{"type":"scalar"},"locs":[{"a":92,"b":101},{"a":619,"b":628}]},{"name":"box","required":true,"transform":{"type":"scalar"},"locs":[{"a":139,"b":143},{"a":401,"b":405}]},{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":280,"b":296},{"a":533,"b":549},{"a":799,"b":815}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":335,"b":341},{"a":502,"b":508},{"a":835,"b":841}]}],"statement":"UPDATE incidents.investigations\nSET status=CASE WHEN :agent!::boolean THEN 'succeeded' WHEN :evidence!::boolean THEN 'awaiting_agent' WHEN :box!::boolean THEN 'awaiting_evidence' ELSE 'awaiting_box' END,claim_token=NULL,lease_until=NULL,run_deadline=NULL,error_code=NULL\nWHERE id=:investigationId! AND status='running' AND claim_token=:token!\n  AND lease_until>now() AND run_deadline>now()\n  AND (NOT :box!::boolean OR EXISTS (\n    SELECT 1 FROM incidents.investigation_boxes b\n    WHERE b.claim_token=:token! AND b.investigation_id=:investigationId!\n      AND b.state='deleted' AND b.probe_result IS NOT NULL AND (NOT :evidence!::boolean OR b.evidence_result IS NOT NULL)\n  ))\n  AND (NOT :agent!::boolean OR EXISTS (\n    SELECT 1 FROM incidents.investigation_reports r\n    WHERE r.investigation_id=:investigationId! AND r.claim_token=:token!\n  ))\nRETURNING id"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigations
 * SET status=CASE WHEN :agent!::boolean THEN 'succeeded' WHEN :evidence!::boolean THEN 'awaiting_agent' WHEN :box!::boolean THEN 'awaiting_evidence' ELSE 'awaiting_box' END,claim_token=NULL,lease_until=NULL,run_deadline=NULL,error_code=NULL
 * WHERE id=:investigationId! AND status='running' AND claim_token=:token!
 *   AND lease_until>now() AND run_deadline>now()
 *   AND (NOT :box!::boolean OR EXISTS (
 *     SELECT 1 FROM incidents.investigation_boxes b
 *     WHERE b.claim_token=:token! AND b.investigation_id=:investigationId!
 *       AND b.state='deleted' AND b.probe_result IS NOT NULL AND (NOT :evidence!::boolean OR b.evidence_result IS NOT NULL)
 *   ))
 *   AND (NOT :agent!::boolean OR EXISTS (
 *     SELECT 1 FROM incidents.investigation_reports r
 *     WHERE r.investigation_id=:investigationId! AND r.claim_token=:token!
 *   ))
 * RETURNING id
 * ```
 */
export const finishInvestigation = new PreparedQuery<IFinishInvestigationParams,IFinishInvestigationResult>(finishInvestigationIR);


/** 'FinishAttempt' parameters type */
export interface IFinishAttemptParams {
  agent: boolean;
  box: boolean;
  evidence: boolean;
  investigationId: string;
  token: string;
}

/** 'FinishAttempt' return type */
export interface IFinishAttemptResult {
  investigation_id: string;
}

/** 'FinishAttempt' query type */
export interface IFinishAttemptQuery {
  params: IFinishAttemptParams;
  result: IFinishAttemptResult;
}

const finishAttemptIR: any = {"usedParamSet":{"agent":true,"evidence":true,"box":true,"investigationId":true,"token":true},"params":[{"name":"agent","required":true,"transform":{"type":"scalar"},"locs":[{"a":61,"b":67}]},{"name":"evidence","required":true,"transform":{"type":"scalar"},"locs":[{"a":106,"b":115}]},{"name":"box","required":true,"transform":{"type":"scalar"},"locs":[{"a":163,"b":167}]},{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":280,"b":296}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":314,"b":320}]}],"statement":"UPDATE incidents.investigation_attempts SET status=CASE WHEN :agent!::boolean THEN 'agent_completed' WHEN :evidence!::boolean THEN 'evidence_probe_completed' WHEN :box!::boolean THEN 'box_probe_completed' ELSE 'coordination_completed' END,finished_at=now()\nWHERE investigation_id=:investigationId! AND claim_token=:token! AND status='active'\nRETURNING investigation_id"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigation_attempts SET status=CASE WHEN :agent!::boolean THEN 'agent_completed' WHEN :evidence!::boolean THEN 'evidence_probe_completed' WHEN :box!::boolean THEN 'box_probe_completed' ELSE 'coordination_completed' END,finished_at=now()
 * WHERE investigation_id=:investigationId! AND claim_token=:token! AND status='active'
 * RETURNING investigation_id
 * ```
 */
export const finishAttempt = new PreparedQuery<IFinishAttemptParams,IFinishAttemptResult>(finishAttemptIR);


/** 'FailInvestigation' parameters type */
export interface IFailInvestigationParams {
  code: string;
  investigationId: string;
  token: string;
}

/** 'FailInvestigation' return type */
export interface IFailInvestigationResult {
  id: string;
}

/** 'FailInvestigation' query type */
export interface IFailInvestigationQuery {
  params: IFailInvestigationParams;
  result: IFailInvestigationResult;
}

const failInvestigationIR: any = {"usedParamSet":{"code":true,"investigationId":true,"token":true},"params":[{"name":"code","required":true,"transform":{"type":"scalar"},"locs":[{"a":170,"b":175}]},{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":255,"b":271}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":310,"b":316}]}],"statement":"UPDATE incidents.investigations\nSET status=CASE WHEN attempt_count>=3 THEN 'failed' ELSE 'queued' END,\n    claim_token=NULL,lease_until=NULL,run_deadline=NULL,error_code=:code!,\n    available_at=now()+(power(2,attempt_count)*interval '1 second')\nWHERE id=:investigationId! AND status='running' AND claim_token=:token! AND lease_until>now()\nRETURNING id"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigations
 * SET status=CASE WHEN attempt_count>=3 THEN 'failed' ELSE 'queued' END,
 *     claim_token=NULL,lease_until=NULL,run_deadline=NULL,error_code=:code!,
 *     available_at=now()+(power(2,attempt_count)*interval '1 second')
 * WHERE id=:investigationId! AND status='running' AND claim_token=:token! AND lease_until>now()
 * RETURNING id
 * ```
 */
export const failInvestigation = new PreparedQuery<IFailInvestigationParams,IFailInvestigationResult>(failInvestigationIR);


/** 'FailAttempt' parameters type */
export interface IFailAttemptParams {
  code: string;
  investigationId: string;
  token: string;
}

/** 'FailAttempt' return type */
export interface IFailAttemptResult {
  investigation_id: string;
}

/** 'FailAttempt' query type */
export interface IFailAttemptQuery {
  params: IFailAttemptParams;
  result: IFailAttemptResult;
}

const failAttemptIR: any = {"usedParamSet":{"code":true,"investigationId":true,"token":true},"params":[{"name":"code","required":true,"transform":{"type":"scalar"},"locs":[{"a":71,"b":76}]},{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":119,"b":135}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":153,"b":159}]}],"statement":"UPDATE incidents.investigation_attempts SET status='failed',error_code=:code!,finished_at=now()\nWHERE investigation_id=:investigationId! AND claim_token=:token! AND status='active'\nRETURNING investigation_id"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigation_attempts SET status='failed',error_code=:code!,finished_at=now()
 * WHERE investigation_id=:investigationId! AND claim_token=:token! AND status='active'
 * RETURNING investigation_id
 * ```
 */
export const failAttempt = new PreparedQuery<IFailAttemptParams,IFailAttemptResult>(failAttemptIR);


/** 'GetJob' parameters type */
export interface IGetJobParams {
  jobId: string;
}

/** 'GetJob' return type */
export interface IGetJobResult {
  payload: Json;
}

/** 'GetJob' query type */
export interface IGetJobQuery {
  params: IGetJobParams;
  result: IGetJobResult;
}

const getJobIR: any = {"usedParamSet":{"jobId":true},"params":[{"name":"jobId","required":true,"transform":{"type":"scalar"},"locs":[{"a":64,"b":70}]}],"statement":"SELECT payload FROM incidents.investigation_outbox WHERE job_id=:jobId!"};

/**
 * Query generated from SQL:
 * ```
 * SELECT payload FROM incidents.investigation_outbox WHERE job_id=:jobId!
 * ```
 */
export const getJob = new PreparedQuery<IGetJobParams,IGetJobResult>(getJobIR);


/** 'InsertReceipt' parameters type */
export interface IInsertReceiptParams {
  hash: string;
  jobId: string;
}

/** 'InsertReceipt' return type */
export interface IInsertReceiptResult {
  job_id: string;
}

/** 'InsertReceipt' query type */
export interface IInsertReceiptQuery {
  params: IInsertReceiptParams;
  result: IInsertReceiptResult;
}

const insertReceiptIR: any = {"usedParamSet":{"jobId":true,"hash":true},"params":[{"name":"jobId","required":true,"transform":{"type":"scalar"},"locs":[{"a":71,"b":77}]},{"name":"hash","required":true,"transform":{"type":"scalar"},"locs":[{"a":79,"b":84}]}],"statement":"INSERT INTO incidents.investigation_inbox(job_id,payload_hash)\nVALUES (:jobId!,:hash!) ON CONFLICT (job_id) DO NOTHING RETURNING job_id"};

/**
 * Query generated from SQL:
 * ```
 * INSERT INTO incidents.investigation_inbox(job_id,payload_hash)
 * VALUES (:jobId!,:hash!) ON CONFLICT (job_id) DO NOTHING RETURNING job_id
 * ```
 */
export const insertReceipt = new PreparedQuery<IInsertReceiptParams,IInsertReceiptResult>(insertReceiptIR);


/** 'LockReceipt' parameters type */
export interface ILockReceiptParams {
  jobId: string;
}

/** 'LockReceipt' return type */
export interface ILockReceiptResult {
  payload_hash: string;
}

/** 'LockReceipt' query type */
export interface ILockReceiptQuery {
  params: ILockReceiptParams;
  result: ILockReceiptResult;
}

const lockReceiptIR: any = {"usedParamSet":{"jobId":true},"params":[{"name":"jobId","required":true,"transform":{"type":"scalar"},"locs":[{"a":68,"b":74}]}],"statement":"SELECT payload_hash FROM incidents.investigation_inbox WHERE job_id=:jobId! FOR UPDATE"};

/**
 * Query generated from SQL:
 * ```
 * SELECT payload_hash FROM incidents.investigation_inbox WHERE job_id=:jobId! FOR UPDATE
 * ```
 */
export const lockReceipt = new PreparedQuery<ILockReceiptParams,ILockReceiptResult>(lockReceiptIR);


/** 'WakeWorker' parameters type */
export type IWakeWorkerParams = void;

/** 'WakeWorker' return type */
export interface IWakeWorkerResult {
  pg_notify: undefined | null;
}

/** 'WakeWorker' query type */
export interface IWakeWorkerQuery {
  params: IWakeWorkerParams;
  result: IWakeWorkerResult;
}

const wakeWorkerIR: any = {"usedParamSet":{},"params":[],"statement":"SELECT pg_notify('incident_jobs','')"};

/**
 * Query generated from SQL:
 * ```
 * SELECT pg_notify('incident_jobs','')
 * ```
 */
export const wakeWorker = new PreparedQuery<IWakeWorkerParams,IWakeWorkerResult>(wakeWorkerIR);


/** 'ReadScope' parameters type */
export interface IReadScopeParams {
  investigationId: string;
  token: string;
}

/** 'ReadScope' return type */
export interface IReadScopeResult {
  activity_source: string;
  id: string;
  investigation_id: string;
  services: stringArray;
  summary: string;
  window_end: Date;
  window_start: Date;
}

/** 'ReadScope' query type */
export interface IReadScopeQuery {
  params: IReadScopeParams;
  result: IReadScopeResult;
}

const readScopeIR: any = {"usedParamSet":{"investigationId":true,"token":true},"params":[{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":196,"b":212}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":255,"b":261}]}],"statement":"SELECT i.id,i.summary,i.services,i.activity_source,i.window_start,i.window_end,v.id AS investigation_id\nFROM incidents.incidents i JOIN incidents.investigations v ON v.incident_id=i.id\nWHERE v.id=:investigationId! AND v.status='running' AND v.claim_token=:token!\n  AND v.lease_until>now() AND v.run_deadline>now()"};

/**
 * Query generated from SQL:
 * ```
 * SELECT i.id,i.summary,i.services,i.activity_source,i.window_start,i.window_end,v.id AS investigation_id
 * FROM incidents.incidents i JOIN incidents.investigations v ON v.incident_id=i.id
 * WHERE v.id=:investigationId! AND v.status='running' AND v.claim_token=:token!
 *   AND v.lease_until>now() AND v.run_deadline>now()
 * ```
 */
export const readScope = new PreparedQuery<IReadScopeParams,IReadScopeResult>(readScopeIR);


