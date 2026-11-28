/** Types generated for queries found in "apps/incident/src/investigations/box.sql" */
import { PreparedQuery } from '@pgtyped/runtime';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** 'ReserveBox' parameters type */
export interface IReserveBoxParams {
  attempt: number;
  investigationId: string;
  label: string;
  name: string;
  token: string;
}

/** 'ReserveBox' return type */
export interface IReserveBoxResult {
  attempt_no: number;
  box_id: string | null;
  claim_token: string;
  investigation_id: string;
  label: string;
  name: string;
  state: string;
}

/** 'ReserveBox' query type */
export interface IReserveBoxQuery {
  params: IReserveBoxParams;
  result: IReserveBoxResult;
}

const reserveBoxIR: any = {"usedParamSet":{"name":true,"label":true,"investigationId":true,"token":true,"attempt":true},"params":[{"name":"name","required":true,"transform":{"type":"scalar"},"locs":[{"a":142,"b":147}]},{"name":"label","required":true,"transform":{"type":"scalar"},"locs":[{"a":149,"b":155}]},{"name":"investigationId","required":true,"transform":{"type":"scalar"},"locs":[{"a":211,"b":227}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":247,"b":253}]},{"name":"attempt","required":true,"transform":{"type":"scalar"},"locs":[{"a":275,"b":283}]}],"statement":"INSERT INTO incidents.investigation_boxes(investigation_id,attempt_no,claim_token,name,label,state)\nSELECT v.id,v.attempt_count,v.claim_token,:name!,:label!,'reserved'\nFROM incidents.investigations v\nWHERE v.id=:investigationId! AND v.claim_token=:token! AND v.attempt_count=:attempt!\n  AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()\nON CONFLICT (claim_token) DO UPDATE SET claim_token=EXCLUDED.claim_token\nRETURNING investigation_id,attempt_no,claim_token,name,label,box_id,state"};

/**
 * Query generated from SQL:
 * ```
 * INSERT INTO incidents.investigation_boxes(investigation_id,attempt_no,claim_token,name,label,state)
 * SELECT v.id,v.attempt_count,v.claim_token,:name!,:label!,'reserved'
 * FROM incidents.investigations v
 * WHERE v.id=:investigationId! AND v.claim_token=:token! AND v.attempt_count=:attempt!
 *   AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
 * ON CONFLICT (claim_token) DO UPDATE SET claim_token=EXCLUDED.claim_token
 * RETURNING investigation_id,attempt_no,claim_token,name,label,box_id,state
 * ```
 */
export const reserveBox = new PreparedQuery<IReserveBoxParams,IReserveBoxResult>(reserveBoxIR);


/** 'BeginBoxCreate' parameters type */
export interface IBeginBoxCreateParams {
  token: string;
}

/** 'BeginBoxCreate' return type */
export interface IBeginBoxCreateResult {
  claim_token: string;
}

/** 'BeginBoxCreate' query type */
export interface IBeginBoxCreateQuery {
  params: IBeginBoxCreateParams;
  result: IBeginBoxCreateResult;
}

const beginBoxCreateIR: any = {"usedParamSet":{"token":true},"params":[{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":129,"b":135}]}],"statement":"UPDATE incidents.investigation_boxes b SET state='creating',updated_at=now()\nFROM incidents.investigations v\nWHERE b.claim_token=:token! AND b.state='reserved' AND v.id=b.investigation_id\n  AND v.claim_token=b.claim_token AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()\nRETURNING b.claim_token"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigation_boxes b SET state='creating',updated_at=now()
 * FROM incidents.investigations v
 * WHERE b.claim_token=:token! AND b.state='reserved' AND v.id=b.investigation_id
 *   AND v.claim_token=b.claim_token AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
 * RETURNING b.claim_token
 * ```
 */
export const beginBoxCreate = new PreparedQuery<IBeginBoxCreateParams,IBeginBoxCreateResult>(beginBoxCreateIR);


/** 'RecordCreatedBox' parameters type */
export interface IRecordCreatedBoxParams {
  boxId: string;
  token: string;
}

/** 'RecordCreatedBox' return type */
export interface IRecordCreatedBoxResult {
  claim_token: string;
}

/** 'RecordCreatedBox' query type */
export interface IRecordCreatedBoxQuery {
  params: IRecordCreatedBoxParams;
  result: IRecordCreatedBoxResult;
}

const recordCreatedBoxIR: any = {"usedParamSet":{"boxId":true,"token":true},"params":[{"name":"boxId","required":true,"transform":{"type":"scalar"},"locs":[{"a":48,"b":54},{"a":221,"b":227}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":126,"b":132}]}],"statement":"UPDATE incidents.investigation_boxes SET box_id=:boxId!,state='created',cleanup_error=NULL,updated_at=now()\nWHERE claim_token=:token! AND state IN ('creating','created','cleanup_required')\n  AND (box_id IS NULL OR box_id=:boxId!)\nRETURNING claim_token"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigation_boxes SET box_id=:boxId!,state='created',cleanup_error=NULL,updated_at=now()
 * WHERE claim_token=:token! AND state IN ('creating','created','cleanup_required')
 *   AND (box_id IS NULL OR box_id=:boxId!)
 * RETURNING claim_token
 * ```
 */
export const recordCreatedBox = new PreparedQuery<IRecordCreatedBoxParams,IRecordCreatedBoxResult>(recordCreatedBoxIR);


/** 'RecordBoxProbe' parameters type */
export interface IRecordBoxProbeParams {
  result: Json;
  token: string;
}

/** 'RecordBoxProbe' return type */
export interface IRecordBoxProbeResult {
  claim_token: string;
}

/** 'RecordBoxProbe' query type */
export interface IRecordBoxProbeQuery {
  params: IRecordBoxProbeParams;
  result: IRecordBoxProbeResult;
}

const recordBoxProbeIR: any = {"usedParamSet":{"result":true,"token":true},"params":[{"name":"result","required":true,"transform":{"type":"scalar"},"locs":[{"a":56,"b":63}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":141,"b":147}]}],"statement":"UPDATE incidents.investigation_boxes b SET probe_result=:result!::jsonb,updated_at=now()\nFROM incidents.investigations v\nWHERE b.claim_token=:token! AND b.state='created' AND v.id=b.investigation_id\n  AND v.claim_token=b.claim_token AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()\nRETURNING b.claim_token"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigation_boxes b SET probe_result=:result!::jsonb,updated_at=now()
 * FROM incidents.investigations v
 * WHERE b.claim_token=:token! AND b.state='created' AND v.id=b.investigation_id
 *   AND v.claim_token=b.claim_token AND v.status='running' AND v.lease_until>now() AND v.run_deadline>now()
 * RETURNING b.claim_token
 * ```
 */
export const recordBoxProbe = new PreparedQuery<IRecordBoxProbeParams,IRecordBoxProbeResult>(recordBoxProbeIR);


/** 'MarkBoxDeleted' parameters type */
export interface IMarkBoxDeletedParams {
  token: string;
}

/** 'MarkBoxDeleted' return type */
export interface IMarkBoxDeletedResult {
  claim_token: string;
}

/** 'MarkBoxDeleted' query type */
export interface IMarkBoxDeletedQuery {
  params: IMarkBoxDeletedParams;
  result: IMarkBoxDeletedResult;
}

const markBoxDeletedIR: any = {"usedParamSet":{"token":true},"params":[{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":149,"b":155}]}],"statement":"UPDATE incidents.investigation_boxes SET state='deleted',cleanup_error=NULL,deleted_at=coalesce(deleted_at,now()),updated_at=now()\nWHERE claim_token=:token!\nRETURNING claim_token"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigation_boxes SET state='deleted',cleanup_error=NULL,deleted_at=coalesce(deleted_at,now()),updated_at=now()
 * WHERE claim_token=:token!
 * RETURNING claim_token
 * ```
 */
export const markBoxDeleted = new PreparedQuery<IMarkBoxDeletedParams,IMarkBoxDeletedResult>(markBoxDeletedIR);


/** 'MarkBoxCleanupError' parameters type */
export interface IMarkBoxCleanupErrorParams {
  code: string;
  token: string;
}

/** 'MarkBoxCleanupError' return type */
export interface IMarkBoxCleanupErrorResult {
  claim_token: string;
}

/** 'MarkBoxCleanupError' query type */
export interface IMarkBoxCleanupErrorQuery {
  params: IMarkBoxCleanupErrorParams;
  result: IMarkBoxCleanupErrorResult;
}

const markBoxCleanupErrorIR: any = {"usedParamSet":{"code":true,"token":true},"params":[{"name":"code","required":true,"transform":{"type":"scalar"},"locs":[{"a":80,"b":85}]},{"name":"token","required":true,"transform":{"type":"scalar"},"locs":[{"a":122,"b":128}]}],"statement":"UPDATE incidents.investigation_boxes SET state='cleanup_required',cleanup_error=:code!,updated_at=now()\nWHERE claim_token=:token! AND state IN ('creating','created','cleanup_required')\nRETURNING claim_token"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.investigation_boxes SET state='cleanup_required',cleanup_error=:code!,updated_at=now()
 * WHERE claim_token=:token! AND state IN ('creating','created','cleanup_required')
 * RETURNING claim_token
 * ```
 */
export const markBoxCleanupError = new PreparedQuery<IMarkBoxCleanupErrorParams,IMarkBoxCleanupErrorResult>(markBoxCleanupErrorIR);


/** 'PendingBoxCleanup' parameters type */
export type IPendingBoxCleanupParams = void;

/** 'PendingBoxCleanup' return type */
export interface IPendingBoxCleanupResult {
  attempt_no: number;
  box_id: string | null;
  claim_token: string;
  investigation_id: string;
  label: string;
  name: string;
  state: string;
}

/** 'PendingBoxCleanup' query type */
export interface IPendingBoxCleanupQuery {
  params: IPendingBoxCleanupParams;
  result: IPendingBoxCleanupResult;
}

const pendingBoxCleanupIR: any = {"usedParamSet":{},"params":[],"statement":"SELECT b.investigation_id,b.attempt_no,b.claim_token,b.name,b.label,b.box_id,b.state\nFROM incidents.investigation_boxes b\nJOIN incidents.investigations v ON v.id=b.investigation_id\nWHERE b.state<>'deleted' AND NOT (\n  v.status='running' AND v.claim_token=b.claim_token AND v.lease_until>now() AND v.run_deadline>now()\n)\nORDER BY b.updated_at,b.investigation_id,b.attempt_no LIMIT 20"};

/**
 * Query generated from SQL:
 * ```
 * SELECT b.investigation_id,b.attempt_no,b.claim_token,b.name,b.label,b.box_id,b.state
 * FROM incidents.investigation_boxes b
 * JOIN incidents.investigations v ON v.id=b.investigation_id
 * WHERE b.state<>'deleted' AND NOT (
 *   v.status='running' AND v.claim_token=b.claim_token AND v.lease_until>now() AND v.run_deadline>now()
 * )
 * ORDER BY b.updated_at,b.investigation_id,b.attempt_no LIMIT 20
 * ```
 */
export const pendingBoxCleanup = new PreparedQuery<IPendingBoxCleanupParams,IPendingBoxCleanupResult>(pendingBoxCleanupIR);


