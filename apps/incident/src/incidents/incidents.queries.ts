/** Types generated for queries found in "apps/incident/src/incidents/incidents.sql" */
import { PreparedQuery } from '@pgtyped/runtime';

export type DateOrString = Date | string;

export type NumberOrString = number | string;

export type stringArray = (string)[];

/** 'InsertIncident' parameters type */
export interface IInsertIncidentParams {
  activitySource: string;
  externalKey: string;
  id: string;
  requestHash: string;
  resolvedAt?: DateOrString | null | void;
  services: stringArray;
  sourceKind: string;
  status: string;
  summary: string;
  traceId?: string | null | void;
  windowEnd: DateOrString;
  windowStart: DateOrString;
}

/** 'InsertIncident' return type */
export interface IInsertIncidentResult {
  id: string;
}

/** 'InsertIncident' query type */
export interface IInsertIncidentQuery {
  params: IInsertIncidentParams;
  result: IInsertIncidentResult;
}

const insertIncidentIR: any = {"usedParamSet":{"id":true,"sourceKind":true,"externalKey":true,"requestHash":true,"summary":true,"services":true,"activitySource":true,"windowStart":true,"windowEnd":true,"traceId":true,"status":true,"resolvedAt":true},"params":[{"name":"id","required":true,"transform":{"type":"scalar"},"locs":[{"a":168,"b":171}]},{"name":"sourceKind","required":true,"transform":{"type":"scalar"},"locs":[{"a":173,"b":184}]},{"name":"externalKey","required":true,"transform":{"type":"scalar"},"locs":[{"a":186,"b":198}]},{"name":"requestHash","required":true,"transform":{"type":"scalar"},"locs":[{"a":200,"b":212}]},{"name":"summary","required":true,"transform":{"type":"scalar"},"locs":[{"a":214,"b":222}]},{"name":"services","required":true,"transform":{"type":"scalar"},"locs":[{"a":224,"b":233}]},{"name":"activitySource","required":true,"transform":{"type":"scalar"},"locs":[{"a":235,"b":250}]},{"name":"windowStart","required":true,"transform":{"type":"scalar"},"locs":[{"a":252,"b":264}]},{"name":"windowEnd","required":true,"transform":{"type":"scalar"},"locs":[{"a":266,"b":276}]},{"name":"traceId","required":false,"transform":{"type":"scalar"},"locs":[{"a":278,"b":285}]},{"name":"status","required":true,"transform":{"type":"scalar"},"locs":[{"a":287,"b":294}]},{"name":"resolvedAt","required":false,"transform":{"type":"scalar"},"locs":[{"a":296,"b":306}]}],"statement":"INSERT INTO incidents.incidents (id,source_kind,external_key,request_hash,summary,services,activity_source,window_start,window_end,trace_id,status,resolved_at)\nVALUES (:id!,:sourceKind!,:externalKey!,:requestHash!,:summary!,:services!,:activitySource!,:windowStart!,:windowEnd!,:traceId,:status!,:resolvedAt)\nON CONFLICT (external_key) DO NOTHING RETURNING id"};

/**
 * Query generated from SQL:
 * ```
 * INSERT INTO incidents.incidents (id,source_kind,external_key,request_hash,summary,services,activity_source,window_start,window_end,trace_id,status,resolved_at)
 * VALUES (:id!,:sourceKind!,:externalKey!,:requestHash!,:summary!,:services!,:activitySource!,:windowStart!,:windowEnd!,:traceId,:status!,:resolvedAt)
 * ON CONFLICT (external_key) DO NOTHING RETURNING id
 * ```
 */
export const insertIncident = new PreparedQuery<IInsertIncidentParams,IInsertIncidentResult>(insertIncidentIR);


/** 'LockIncident' parameters type */
export interface ILockIncidentParams {
  externalKey: string;
}

/** 'LockIncident' return type */
export interface ILockIncidentResult {
  activity_source: string;
  created_at: Date;
  external_key: string;
  id: string;
  last_seen_at: Date;
  request_hash: string;
  resolved_at: Date | null;
  services: stringArray;
  source_kind: string;
  status: string;
  summary: string;
  trace_id: string | null;
  window_end: Date;
  window_start: Date;
}

/** 'LockIncident' query type */
export interface ILockIncidentQuery {
  params: ILockIncidentParams;
  result: ILockIncidentResult;
}

const lockIncidentIR: any = {"usedParamSet":{"externalKey":true},"params":[{"name":"externalKey","required":true,"transform":{"type":"scalar"},"locs":[{"a":53,"b":65}]}],"statement":"SELECT * FROM incidents.incidents WHERE external_key=:externalKey! FOR UPDATE"};

/**
 * Query generated from SQL:
 * ```
 * SELECT * FROM incidents.incidents WHERE external_key=:externalKey! FOR UPDATE
 * ```
 */
export const lockIncident = new PreparedQuery<ILockIncidentParams,ILockIncidentResult>(lockIncidentIR);


/** 'ResolveIncident' parameters type */
export interface IResolveIncidentParams {
  id: string;
  resolvedAt: DateOrString;
}

/** 'ResolveIncident' return type */
export type IResolveIncidentResult = void;

/** 'ResolveIncident' query type */
export interface IResolveIncidentQuery {
  params: IResolveIncidentParams;
  result: IResolveIncidentResult;
}

const resolveIncidentIR: any = {"usedParamSet":{"resolvedAt":true,"id":true},"params":[{"name":"resolvedAt","required":true,"transform":{"type":"scalar"},"locs":[{"a":83,"b":94}]},{"name":"id","required":true,"transform":{"type":"scalar"},"locs":[{"a":126,"b":129}]}],"statement":"UPDATE incidents.incidents SET status='resolved', resolved_at=coalesce(resolved_at,:resolvedAt!), last_seen_at=now() WHERE id=:id!"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.incidents SET status='resolved', resolved_at=coalesce(resolved_at,:resolvedAt!), last_seen_at=now() WHERE id=:id!
 * ```
 */
export const resolveIncident = new PreparedQuery<IResolveIncidentParams,IResolveIncidentResult>(resolveIncidentIR);


/** 'TouchIncident' parameters type */
export interface ITouchIncidentParams {
  id: string;
}

/** 'TouchIncident' return type */
export type ITouchIncidentResult = void;

/** 'TouchIncident' query type */
export interface ITouchIncidentQuery {
  params: ITouchIncidentParams;
  result: ITouchIncidentResult;
}

const touchIncidentIR: any = {"usedParamSet":{"id":true},"params":[{"name":"id","required":true,"transform":{"type":"scalar"},"locs":[{"a":59,"b":62}]}],"statement":"UPDATE incidents.incidents SET last_seen_at=now() WHERE id=:id!"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.incidents SET last_seen_at=now() WHERE id=:id!
 * ```
 */
export const touchIncident = new PreparedQuery<ITouchIncidentParams,ITouchIncidentResult>(touchIncidentIR);


/** 'InsertInvestigation' parameters type */
export interface IInsertInvestigationParams {
  id: string;
  incidentId: string;
  traceparent?: string | null | void;
}

/** 'InsertInvestigation' return type */
export type IInsertInvestigationResult = void;

/** 'InsertInvestigation' query type */
export interface IInsertInvestigationQuery {
  params: IInsertInvestigationParams;
  result: IInsertInvestigationResult;
}

const insertInvestigationIR: any = {"usedParamSet":{"id":true,"incidentId":true,"traceparent":true},"params":[{"name":"id","required":true,"transform":{"type":"scalar"},"locs":[{"a":74,"b":77}]},{"name":"incidentId","required":true,"transform":{"type":"scalar"},"locs":[{"a":79,"b":90}]},{"name":"traceparent","required":false,"transform":{"type":"scalar"},"locs":[{"a":92,"b":103}]}],"statement":"INSERT INTO incidents.investigations (id,incident_id,traceparent) VALUES (:id!,:incidentId!,:traceparent) ON CONFLICT (incident_id) DO NOTHING"};

/**
 * Query generated from SQL:
 * ```
 * INSERT INTO incidents.investigations (id,incident_id,traceparent) VALUES (:id!,:incidentId!,:traceparent) ON CONFLICT (incident_id) DO NOTHING
 * ```
 */
export const insertInvestigation = new PreparedQuery<IInsertInvestigationParams,IInsertInvestigationResult>(insertInvestigationIR);


/** 'GetInvestigationForIncident' parameters type */
export interface IGetInvestigationForIncidentParams {
  incidentId: string;
}

/** 'GetInvestigationForIncident' return type */
export interface IGetInvestigationForIncidentResult {
  attempt_count: number;
  available_at: Date;
  claim_token: string | null;
  created_at: Date;
  error_code: string | null;
  id: string;
  incident_id: string;
  lease_until: Date | null;
  run_deadline: Date | null;
  status: string;
  traceparent: string | null;
}

/** 'GetInvestigationForIncident' query type */
export interface IGetInvestigationForIncidentQuery {
  params: IGetInvestigationForIncidentParams;
  result: IGetInvestigationForIncidentResult;
}

const getInvestigationForIncidentIR: any = {"usedParamSet":{"incidentId":true},"params":[{"name":"incidentId","required":true,"transform":{"type":"scalar"},"locs":[{"a":57,"b":68}]}],"statement":"SELECT * FROM incidents.investigations WHERE incident_id=:incidentId!"};

/**
 * Query generated from SQL:
 * ```
 * SELECT * FROM incidents.investigations WHERE incident_id=:incidentId!
 * ```
 */
export const getInvestigationForIncident = new PreparedQuery<IGetInvestigationForIncidentParams,IGetInvestigationForIncidentResult>(getInvestigationForIncidentIR);


/** 'GetIncident' parameters type */
export interface IGetIncidentParams {
  id: string;
}

/** 'GetIncident' return type */
export interface IGetIncidentResult {
  activity_source: string;
  created_at: Date;
  external_key: string;
  id: string;
  investigation_id: string;
  last_seen_at: Date;
  request_hash: string;
  resolved_at: Date | null;
  services: stringArray;
  source_kind: string;
  status: string;
  summary: string;
  trace_id: string | null;
  window_end: Date;
  window_start: Date;
}

/** 'GetIncident' query type */
export interface IGetIncidentQuery {
  params: IGetIncidentParams;
  result: IGetIncidentResult;
}

const getIncidentIR: any = {"usedParamSet":{"id":true},"params":[{"name":"id","required":true,"transform":{"type":"scalar"},"locs":[{"a":133,"b":136}]}],"statement":"SELECT i.*,v.id AS investigation_id FROM incidents.incidents i LEFT JOIN incidents.investigations v ON v.incident_id=i.id WHERE i.id=:id!"};

/**
 * Query generated from SQL:
 * ```
 * SELECT i.*,v.id AS investigation_id FROM incidents.incidents i LEFT JOIN incidents.investigations v ON v.incident_id=i.id WHERE i.id=:id!
 * ```
 */
export const getIncident = new PreparedQuery<IGetIncidentParams,IGetIncidentResult>(getIncidentIR);


/** 'GetInvestigation' parameters type */
export interface IGetInvestigationParams {
  id: string;
}

/** 'GetInvestigation' return type */
export interface IGetInvestigationResult {
  attempt_count: number;
  available_at: Date;
  claim_token: string | null;
  cleanup_error: string | null;
  cleanup_pending: number | null;
  created_at: Date;
  error_code: string | null;
  id: string;
  incident_id: string;
  lease_until: Date | null;
  run_deadline: Date | null;
  status: string;
  traceparent: string | null;
}

/** 'GetInvestigation' query type */
export interface IGetInvestigationQuery {
  params: IGetInvestigationParams;
  result: IGetInvestigationResult;
}

const getInvestigationIR: any = {"usedParamSet":{"id":true},"params":[{"name":"id","required":true,"transform":{"type":"scalar"},"locs":[{"a":369,"b":372}]}],"statement":"SELECT v.*,\n       (SELECT count(*)::int FROM incidents.investigation_boxes b WHERE b.investigation_id=v.id AND b.state<>'deleted') AS cleanup_pending,\n       (SELECT b.cleanup_error FROM incidents.investigation_boxes b WHERE b.investigation_id=v.id AND b.state<>'deleted' ORDER BY b.updated_at DESC LIMIT 1) AS cleanup_error\nFROM incidents.investigations v WHERE v.id=:id!"};

/**
 * Query generated from SQL:
 * ```
 * SELECT v.*,
 *        (SELECT count(*)::int FROM incidents.investigation_boxes b WHERE b.investigation_id=v.id AND b.state<>'deleted') AS cleanup_pending,
 *        (SELECT b.cleanup_error FROM incidents.investigation_boxes b WHERE b.investigation_id=v.id AND b.state<>'deleted' ORDER BY b.updated_at DESC LIMIT 1) AS cleanup_error
 * FROM incidents.investigations v WHERE v.id=:id!
 * ```
 */
export const getInvestigation = new PreparedQuery<IGetInvestigationParams,IGetInvestigationResult>(getInvestigationIR);


/** 'ListIncidents' parameters type */
export interface IListIncidentsParams {
  limit: NumberOrString;
}

/** 'ListIncidents' return type */
export interface IListIncidentsResult {
  activity_source: string;
  created_at: Date;
  external_key: string;
  id: string;
  investigation_id: string;
  last_seen_at: Date;
  request_hash: string;
  resolved_at: Date | null;
  services: stringArray;
  source_kind: string;
  status: string;
  summary: string;
  trace_id: string | null;
  window_end: Date;
  window_start: Date;
}

/** 'ListIncidents' query type */
export interface IListIncidentsQuery {
  params: IListIncidentsParams;
  result: IListIncidentsResult;
}

const listIncidentsIR: any = {"usedParamSet":{"limit":true},"params":[{"name":"limit","required":true,"transform":{"type":"scalar"},"locs":[{"a":165,"b":171}]}],"statement":"SELECT i.*,v.id AS investigation_id FROM incidents.incidents i LEFT JOIN incidents.investigations v ON v.incident_id=i.id ORDER BY i.created_at DESC,i.id DESC LIMIT :limit!"};

/**
 * Query generated from SQL:
 * ```
 * SELECT i.*,v.id AS investigation_id FROM incidents.incidents i LEFT JOIN incidents.investigations v ON v.incident_id=i.id ORDER BY i.created_at DESC,i.id DESC LIMIT :limit!
 * ```
 */
export const listIncidents = new PreparedQuery<IListIncidentsParams,IListIncidentsResult>(listIncidentsIR);


/** 'ObserveWindow' parameters type */
export interface IObserveWindowParams {
  id: string;
  windowEnd: DateOrString;
  windowStart: DateOrString;
}

/** 'ObserveWindow' return type */
export type IObserveWindowResult = void;

/** 'ObserveWindow' query type */
export interface IObserveWindowQuery {
  params: IObserveWindowParams;
  result: IObserveWindowResult;
}

const observeWindowIR: any = {"usedParamSet":{"windowStart":true,"windowEnd":true,"id":true},"params":[{"name":"windowStart","required":true,"transform":{"type":"scalar"},"locs":[{"a":72,"b":84}]},{"name":"windowEnd","required":true,"transform":{"type":"scalar"},"locs":[{"a":107,"b":117},{"a":176,"b":186}]},{"name":"id","required":true,"transform":{"type":"scalar"},"locs":[{"a":198,"b":201}]}],"statement":"UPDATE incidents.incidents\nSET window_start=greatest(least(window_start,:windowStart!),greatest(window_end,:windowEnd!)-interval '6 hours'),\n    window_end=greatest(window_end,:windowEnd!)\nWHERE id=:id!"};

/**
 * Query generated from SQL:
 * ```
 * UPDATE incidents.incidents
 * SET window_start=greatest(least(window_start,:windowStart!),greatest(window_end,:windowEnd!)-interval '6 hours'),
 *     window_end=greatest(window_end,:windowEnd!)
 * WHERE id=:id!
 * ```
 */
export const observeWindow = new PreparedQuery<IObserveWindowParams,IObserveWindowResult>(observeWindowIR);


