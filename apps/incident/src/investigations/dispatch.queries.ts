/** Types generated for queries found in "apps/incident/src/investigations/dispatch.sql" */
import { PreparedQuery } from '@pgtyped/runtime';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type NumberOrString = number | string;

/** 'ExhaustDispatchClaims' parameters type */
export type IExhaustDispatchClaimsParams = void;

/** 'ExhaustDispatchClaims' return type */
export type IExhaustDispatchClaimsResult = void;

/** 'ExhaustDispatchClaims' query type */
export interface IExhaustDispatchClaimsQuery {
  params: IExhaustDispatchClaimsParams;
  result: IExhaustDispatchClaimsResult;
}

const exhaustDispatchClaimsIR: any = {"usedParamSet":{},"params":[],"statement":"UPDATE incidents.investigation_outbox\nSET exhausted_at=now(),claim_token=NULL,claim_until=NULL,last_error_code='publish_attempts_exhausted'\nWHERE published_at IS NULL AND exhausted_at IS NULL AND publish_attempts>=8\n  AND (claim_until IS NULL OR claim_until<=now())"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigation_outbox
 * SET exhausted_at=now(),claim_token=NULL,claim_until=NULL,last_error_code='publish_attempts_exhausted'
 * WHERE published_at IS NULL AND exhausted_at IS NULL AND publish_attempts>=8
 *   AND (claim_until IS NULL OR claim_until<=now())
 * ```
 */
export const exhaustDispatchClaims = new PreparedQuery<IExhaustDispatchClaimsParams,IExhaustDispatchClaimsResult>(exhaustDispatchClaimsIR);


/** 'ClaimDispatchBatch' parameters type */
export interface IClaimDispatchBatchParams {
  batchSize: NumberOrString;
  claimToken: string;
}

/** 'ClaimDispatchBatch' return type */
export interface IClaimDispatchBatchResult {
  incident_id: string;
  job_id: string;
  payload: Json;
  publish_attempts: number;
}

/** 'ClaimDispatchBatch' query type */
export interface IClaimDispatchBatchQuery {
  params: IClaimDispatchBatchParams;
  result: IClaimDispatchBatchResult;
}

const claimDispatchBatchIR: any = {"usedParamSet":{"batchSize":true,"claimToken":true},"params":[{"name":"batchSize","required":true,"transform":{"type":"scalar"},"locs":[{"a":281,"b":291}]},{"name":"claimToken","required":true,"transform":{"type":"scalar"},"locs":[{"a":354,"b":365}]}],"statement":"WITH pending AS (\n  SELECT job_id FROM incidents.investigation_outbox\n  WHERE published_at IS NULL AND exhausted_at IS NULL AND available_at<=now()\n    AND publish_attempts<8 AND (claim_until IS NULL OR claim_until<=now())\n  ORDER BY created_at,job_id FOR UPDATE SKIP LOCKED LIMIT :batchSize!\n)\nUPDATE incidents.investigation_outbox AS o\nSET claim_token=:claimToken!,claim_until=now()+interval '30 seconds',publish_attempts=publish_attempts+1\nFROM pending WHERE o.job_id=pending.job_id\nRETURNING o.job_id,o.incident_id,o.payload,o.publish_attempts"};

/**
 * Query generated from SQL:
 * ```
 * WITH pending AS (
 *   SELECT job_id FROM incidents.investigation_outbox
 *   WHERE published_at IS NULL AND exhausted_at IS NULL AND available_at<=now()
 *     AND publish_attempts<8 AND (claim_until IS NULL OR claim_until<=now())
 *   ORDER BY created_at,job_id FOR UPDATE SKIP LOCKED LIMIT :batchSize!
 * )
 * UPDATE incidents.investigation_outbox AS o
 * SET claim_token=:claimToken!,claim_until=now()+interval '30 seconds',publish_attempts=publish_attempts+1
 * FROM pending WHERE o.job_id=pending.job_id
 * RETURNING o.job_id,o.incident_id,o.payload,o.publish_attempts
 * ```
 */
export const claimDispatchBatch = new PreparedQuery<IClaimDispatchBatchParams,IClaimDispatchBatchResult>(claimDispatchBatchIR);


/** 'FinishDispatchBatch' parameters type */
export interface IFinishDispatchBatchParams {
  claimToken: string;
  results: Json;
}

/** 'FinishDispatchBatch' return type */
export interface IFinishDispatchBatchResult {
  exhausted_at: Date | null;
  job_id: string;
  published_at: Date | null;
}

/** 'FinishDispatchBatch' query type */
export interface IFinishDispatchBatchQuery {
  params: IFinishDispatchBatchParams;
  result: IFinishDispatchBatchResult;
}

const finishDispatchBatchIR: any = {"usedParamSet":{"results":true,"claimToken":true},"params":[{"name":"results","required":true,"transform":{"type":"scalar"},"locs":[{"a":53,"b":61}]},{"name":"claimToken","required":true,"transform":{"type":"scalar"},"locs":[{"a":680,"b":691}]}],"statement":"WITH results AS (\n  SELECT * FROM jsonb_to_recordset(:results!::jsonb) AS r(job_id uuid,message_id text,error_code text)\n)\nUPDATE incidents.investigation_outbox AS o\nSET published_at=CASE WHEN r.message_id IS NOT NULL THEN now() ELSE NULL END,\n    qstash_message_id=r.message_id,claim_token=NULL,claim_until=NULL,last_error_code=r.error_code,\n    available_at=CASE WHEN r.message_id IS NOT NULL THEN available_at\n      ELSE now()+least(300,power(2,publish_attempts))*interval '1 second' END,\n    exhausted_at=CASE WHEN r.message_id IS NULL AND (publish_attempts>=8 OR r.error_code='invalid_event') THEN now() ELSE NULL END\nFROM results r WHERE o.job_id=r.job_id AND o.claim_token=:claimToken! AND o.published_at IS NULL\nRETURNING o.job_id,o.published_at,o.exhausted_at"};

/**
 * Query generated from SQL:
 * ```
 * WITH results AS (
 *   SELECT * FROM jsonb_to_recordset(:results!::jsonb) AS r(job_id uuid,message_id text,error_code text)
 * )
 * UPDATE incidents.investigation_outbox AS o
 * SET published_at=CASE WHEN r.message_id IS NOT NULL THEN now() ELSE NULL END,
 *     qstash_message_id=r.message_id,claim_token=NULL,claim_until=NULL,last_error_code=r.error_code,
 *     available_at=CASE WHEN r.message_id IS NOT NULL THEN available_at
 *       ELSE now()+least(300,power(2,publish_attempts))*interval '1 second' END,
 *     exhausted_at=CASE WHEN r.message_id IS NULL AND (publish_attempts>=8 OR r.error_code='invalid_event') THEN now() ELSE NULL END
 * FROM results r WHERE o.job_id=r.job_id AND o.claim_token=:claimToken! AND o.published_at IS NULL
 * RETURNING o.job_id,o.published_at,o.exhausted_at
 * ```
 */
export const finishDispatchBatch = new PreparedQuery<IFinishDispatchBatchParams,IFinishDispatchBatchResult>(finishDispatchBatchIR);


/** 'DispatchMetrics' parameters type */
export type IDispatchMetricsParams = void;

/** 'DispatchMetrics' return type */
export interface IDispatchMetricsResult {
  exhausted: string | null;
  oldest_seconds: number | null;
  pending: string | null;
}

/** 'DispatchMetrics' query type */
export interface IDispatchMetricsQuery {
  params: IDispatchMetricsParams;
  result: IDispatchMetricsResult;
}

const dispatchMetricsIR: any = {"usedParamSet":{},"params":[],"statement":"SELECT count(*) FILTER (WHERE exhausted_at IS NULL)::bigint AS pending,\n       count(*) FILTER (WHERE exhausted_at IS NOT NULL)::bigint AS exhausted,\n       coalesce(extract(epoch FROM (now()-min(created_at) FILTER (WHERE exhausted_at IS NULL))),0)::double precision AS oldest_seconds\nFROM incidents.investigation_outbox WHERE published_at IS NULL"};

/**
 * Query generated from SQL:
 * ```
 * SELECT count(*) FILTER (WHERE exhausted_at IS NULL)::bigint AS pending,
 *        count(*) FILTER (WHERE exhausted_at IS NOT NULL)::bigint AS exhausted,
 *        coalesce(extract(epoch FROM (now()-min(created_at) FILTER (WHERE exhausted_at IS NULL))),0)::double precision AS oldest_seconds
 * FROM incidents.investigation_outbox WHERE published_at IS NULL
 * ```
 */
export const dispatchMetrics = new PreparedQuery<IDispatchMetricsParams,IDispatchMetricsResult>(dispatchMetricsIR);


