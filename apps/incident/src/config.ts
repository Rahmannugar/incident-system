import type { PoolConfig } from 'pg';
import { qstashConnection, qstashSigningKeys, qstashURL } from '../../../packages/qstash/config.ts';

export class ConfigurationError extends Error {}
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new ConfigurationError(`${name} is required`);
  return value;
}
function integer(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name] ?? String(fallback);
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) throw new ConfigurationError(`${name} is outside its allowed range`);
  return value;
}
function address(name: string, fallback: string): string {
  const value = process.env[name] ?? fallback;
  try {
    const url = new URL(`http://${value}`);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !/^\d+$/.test(value.slice(value.lastIndexOf(':') + 1)) || url.pathname !== '/' || url.search || url.username || url.password) throw new Error();
  } catch { throw new ConfigurationError(`${name} must contain a loopback host and valid port`); }
  return value;
}
export function incidentDatabaseConfig(): PoolConfig {
  const mode = process.env.INCIDENT_SYSTEM_DATABASE_SSL_MODE ?? 'disable';
  if (!['disable', 'require'].includes(mode)) throw new ConfigurationError('INCIDENT_SYSTEM_DATABASE_SSL_MODE must be disable or require');
  return {host: process.env.INCIDENT_SYSTEM_DATABASE_HOST ?? '127.0.0.1', port: integer('INCIDENT_SYSTEM_DATABASE_PORT', 55432, 1, 65535), database: process.env.INCIDENT_SYSTEM_INCIDENT_DATABASE_NAME ?? 'incident_system_incident', user: process.env.INCIDENT_SYSTEM_INCIDENT_DATABASE_USER ?? 'incident_system_incident', password: required('INCIDENT_SYSTEM_INCIDENT_DATABASE_PASSWORD'), ssl: mode === 'require', connectionTimeoutMillis: 2000, statement_timeout: 2000, max: 5};
}
export function incidentDatabaseUrl(): string {
  const config = incidentDatabaseConfig();
  const host = config.host ?? '127.0.0.1';
  const url = new URL(`postgresql://${host.includes(':') ? `[${host}]` : host}:${config.port}`);
  url.username = config.user ?? '';
  url.password = required('INCIDENT_SYSTEM_INCIDENT_DATABASE_PASSWORD');
  url.pathname = `/${encodeURIComponent(config.database ?? '')}`;
  url.searchParams.set('sslmode', config.ssl ? 'require' : 'disable');
  return url.toString();
}
export function incidentConfig() {
  const endpoint = new URL(`http://${address('INCIDENT_SYSTEM_INCIDENT_HTTP_ADDRESS', '127.0.0.1:13003')}`);
  const webhookToken = required('INCIDENT_SYSTEM_INCIDENT_WEBHOOK_TOKEN');
  const apiToken = required('INCIDENT_SYSTEM_INCIDENT_API_TOKEN');
  if (webhookToken.length < 32 || apiToken.length < 32 || webhookToken === apiToken) throw new ConfigurationError('Incident API and webhook tokens must be distinct and at least32 characters');
  return {database: incidentDatabaseConfig(), host: endpoint.hostname.replace(/^\[|\]$/g, ''), port: Number(endpoint.port || 80), webhookToken, apiToken};
}

function workerDestination() {
  return qstashURL('INCIDENT_SYSTEM_INCIDENT_WORKER_CALLBACK_BASE_URL',undefined,{allowDockerHost:(process.env.INCIDENT_SYSTEM_QSTASH_MODE??'hosted')==='local'}).origin+'/jobs/investigation';
}
export function incidentDispatchConfig() {
  return {database:incidentDatabaseConfig(),...qstashConnection(),destination:workerDestination()};
}
export function incidentWorkerConfig() {
  const endpoint=new URL('http://'+address('INCIDENT_SYSTEM_INCIDENT_WORKER_HTTP_ADDRESS','127.0.0.1:3004'));
  return {database:incidentDatabaseConfig(),host:endpoint.hostname.replace(/^\[|\]$/g,''),port:Number(endpoint.port||80),destination:workerDestination(),keys:qstashSigningKeys()};
}

export function incidentBoxConfig():{apiKey:string} {
  const apiKey=required('INCIDENT_SYSTEM_BOX_API_KEY');
  if(apiKey.trim()!==apiKey||apiKey.length<16)throw new ConfigurationError('INCIDENT_SYSTEM_BOX_API_KEY is invalid');
  return {apiKey};
}

export function incidentEvidenceConfig(){
  const endpoint=new URL('http://'+address('INCIDENT_SYSTEM_INCIDENT_EVIDENCE_HTTP_ADDRESS','127.0.0.1:13005'));
  const publicURL=required('INCIDENT_SYSTEM_INCIDENT_EVIDENCE_PUBLIC_URL');
  const origin=new URL(publicURL);
  if(origin.protocol!=='https:'||origin.username||origin.password||origin.port||origin.pathname!=='/'||origin.search||origin.hash||!origin.hostname.includes('.')||/^[\d.]+$/.test(origin.hostname)||origin.hostname.endsWith('.localhost'))throw new ConfigurationError('Evidence public URL must be a public HTTPS origin');
  return {host:endpoint.hostname.replace(/^\[|\]$/g,''),port:Number(endpoint.port||80),origin:origin.origin,backends:{prometheus:'http://127.0.0.1:19090',loki:'http://127.0.0.1:13100',tempo:'http://127.0.0.1:13200'}};
}

export function incidentAgentConfig(){
  const apiKey=required('INCIDENT_SYSTEM_OPENAI_API_KEY'),model=process.env.INCIDENT_SYSTEM_OPENAI_MODEL??'openai/gpt-5.4-mini';
  if(apiKey.trim()!==apiKey||apiKey.length<16||!/^openai\/[a-zA-Z0-9._-]{1,80}$/.test(model))throw new ConfigurationError('OpenAI agent configuration is invalid');
  return {apiKey,model};
}
