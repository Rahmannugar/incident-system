import {createHash, randomUUID} from 'node:crypto';

export const serviceNames = ['gateway','identity','order','inventory','payment','notification'] as const;
export type ServiceName = typeof serviceNames[number];
export class IncidentFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {super(message);}
}
export interface Intake {
  kind: 'manual' | 'grafana'; externalKey: string; hash: string; summary: string;
  services: ServiceName[]; source: 'application' | 'integration';
  start: Date; end: Date; traceId: string | null; resolvedAt: Date | null;
}
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function invalid(): never {throw new IncidentFailure(400,'invalid_request','Invalid incident scope or payload');}
export function object(value: unknown): Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string,unknown>;
}
function text(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\u0000-\u001f]/.test(value)) return invalid();
  return value.trim();
}
function date(value: unknown): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) return invalid();
  return new Date(value);
}
function scope(value: unknown): ServiceName[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 6 || value.some(item => !serviceNames.includes(item as ServiceName))) return invalid();
  const unique = [...new Set(value as ServiceName[])].sort();
  if (unique.length !== value.length) return invalid();
  return unique;
}
function window(start: Date, end: Date, now: number) {
  if (start.getTime() < now - 72*3600000 || end.getTime() > now+30000 || end <= start || end.getTime()-start.getTime()>6*3600000) return invalid();
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function manualIntake(input: unknown, key?: string, now = Date.now()): Intake {
  const row = object(input), range = object(row.window);
  if (Object.keys(row).some(name=>!['summary','services','window','trace_id','source'].includes(name)) || Object.keys(range).some(name=>!['start','end'].includes(name))) return invalid();
  const summary = text(row.summary,500), services = scope(row.services), start = date(range.start), end = date(range.end);
  window(start,end,now);
  if (row.trace_id !== undefined && (typeof row.trace_id !== 'string' || !/^[0-9a-f]{32}$/.test(row.trace_id) || /^0+$/.test(row.trace_id))) return invalid();
  if (key !== undefined && !uuidPattern.test(key)) return invalid();
  if(row.source !== undefined && row.source !== 'application' && row.source !== 'integration')return invalid();
  const source = row.source === 'integration' ? 'integration' : 'application';
  const traceId = typeof row.trace_id === 'string' ? row.trace_id : null;
  return {kind:'manual',externalKey:`manual:${key?.toLowerCase() ?? randomUUID()}`,hash:hash({summary,services,start,end,traceId,source}),summary,services,source,start,end,traceId,resolvedAt:null};
}
export function grafanaIntake(input: unknown, now = Date.now()): Intake[] {
  const envelope = object(input);
  if (!Array.isArray(envelope.alerts) || envelope.alerts.length<1 || envelope.alerts.length>20 || (envelope.truncatedAlerts !== undefined && envelope.truncatedAlerts !== 0)) return invalid();
  return envelope.alerts.map(value=>{
    const alert = object(value), labels = object(alert.labels), annotations = alert.annotations === undefined ? {} : object(alert.annotations);
    if (alert.status !== 'firing' && alert.status !== 'resolved') return invalid();
    if (typeof alert.fingerprint !== 'string' || !/^[a-f0-9]{16,64}$/i.test(alert.fingerprint)) return invalid();
    const services = scope([labels.service_name]);
    if (labels.source !== 'application' && labels.source !== 'integration') return invalid();
    const began = date(alert.startsAt);
    if (began.getTime()<now-72*3600000 || began.getTime()>now+30000) return invalid();
    const resolvedAt = alert.status === 'resolved' ? date(alert.endsAt) : null;
    if (resolvedAt && (resolvedAt < began || resolvedAt.getTime()>now+30000)) return invalid();
    const end = new Date(resolvedAt ? resolvedAt.getTime() : now);
    const start = new Date(Math.max(began.getTime()-5*60000,end.getTime()-6*3600000));
    window(start,end,now);
    const summary = text(annotations.summary ?? labels.alertname,500);
    return {kind:'grafana',externalKey:`grafana:${labels.source}:${alert.fingerprint.toLowerCase()}:${began.toISOString()}`,hash:hash({services,source:labels.source}),summary,services,source:labels.source,start,end,traceId:null,resolvedAt};
  });
}
