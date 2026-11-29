import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { logCapture } from './log-capture.ts';

export type ProcessRole = 'server' | 'publisher' | 'worker';
export type ServiceName = 'identity' | 'gateway' | 'order' | 'inventory' | 'payment' | 'notification' | 'incident';

export function serviceEnvironment(service: ServiceName, overrides: NodeJS.ProcessEnv = {}, role: ProcessRole = 'server'): NodeJS.ProcessEnv {
  const source = {...process.env, ...overrides};
  const env: NodeJS.ProcessEnv = {};
  const shared = new Set(['PATH', 'TZ', 'LANG', 'INCIDENT_SYSTEM_TELEMETRY_ENABLED', 'INCIDENT_SYSTEM_TELEMETRY_OTLP_ENDPOINT', 'INCIDENT_SYSTEM_TELEMETRY_CONSOLE', 'INCIDENT_SYSTEM_TELEMETRY_SOURCE', 'INCIDENT_SYSTEM_TELEMETRY_METRICS_ENDPOINT']);
  if (service !== 'identity' && service !== 'payment' && service !== 'notification' && service !== 'incident') shared.add('GODEBUG');
  if (service === 'gateway' || service === 'payment') shared.add('INCIDENT_SYSTEM_INVENTORY_SERVICE_TOKEN');
  if (service === 'gateway') {
    for (const name of ['INCIDENT_SYSTEM_PAYMENT_SERVICE_TOKEN', 'INCIDENT_SYSTEM_ORDER_SERVICE_TOKEN', 'INCIDENT_SYSTEM_QSTASH_MODE', 'INCIDENT_SYSTEM_CALLBACK_BASE_URL']) shared.add(name);
    if (source.INCIDENT_SYSTEM_QSTASH_MODE !== 'local') {shared.add('INCIDENT_SYSTEM_QSTASH_CURRENT_SIGNING_KEY'); shared.add('INCIDENT_SYSTEM_QSTASH_NEXT_SIGNING_KEY');}
  }
  if (service === 'identity' || service === 'order' || service === 'payment' || service === 'notification' || service === 'incident') {
    for (const name of ['HOST', 'PORT', 'SSL_MODE']) shared.add(`INCIDENT_SYSTEM_DATABASE_${name}`);
  }
  if (role === 'publisher') {
    if (service !== 'payment' && service !== 'order' && service !== 'incident') throw new Error('Unsupported publisher service');
    for (const name of ['INCIDENT_SYSTEM_QSTASH_MODE', 'INCIDENT_SYSTEM_QSTASH_LOCAL_URL', 'INCIDENT_SYSTEM_QSTASH_TOKEN', 'INCIDENT_SYSTEM_QSTASH_URL', 'INCIDENT_SYSTEM_CALLBACK_BASE_URL', `INCIDENT_SYSTEM_${service.toUpperCase()}_DATABASE_NAME`, `INCIDENT_SYSTEM_${service.toUpperCase()}_DATABASE_USER`, `INCIDENT_SYSTEM_${service.toUpperCase()}_DATABASE_PASSWORD`]) shared.add(name);
    if (service === 'order') {shared.add('INCIDENT_SYSTEM_NOTIFICATION_CALLBACK_BASE_URL');shared.delete('INCIDENT_SYSTEM_CALLBACK_BASE_URL');}
    if(service==='incident'){shared.add('INCIDENT_SYSTEM_INCIDENT_WORKER_CALLBACK_BASE_URL');shared.delete('INCIDENT_SYSTEM_CALLBACK_BASE_URL');}
    shared.delete('INCIDENT_SYSTEM_INVENTORY_SERVICE_TOKEN');
    if (source.INCIDENT_SYSTEM_QSTASH_MODE === 'local') {shared.delete('INCIDENT_SYSTEM_QSTASH_TOKEN'); shared.delete('INCIDENT_SYSTEM_QSTASH_URL');}
  }
  if(role==='worker'){
    if(service!=='incident')throw new Error('Unsupported worker service');
    for(const name of ['INCIDENT_SYSTEM_QSTASH_MODE','INCIDENT_SYSTEM_INCIDENT_DATABASE_NAME','INCIDENT_SYSTEM_INCIDENT_DATABASE_USER','INCIDENT_SYSTEM_INCIDENT_DATABASE_PASSWORD','INCIDENT_SYSTEM_INCIDENT_WORKER_HTTP_ADDRESS','INCIDENT_SYSTEM_INCIDENT_WORKER_CALLBACK_BASE_URL','INCIDENT_SYSTEM_BOX_API_KEY','INCIDENT_SYSTEM_OPENAI_API_KEY','INCIDENT_SYSTEM_OPENAI_MODEL','INCIDENT_SYSTEM_INCIDENT_EVIDENCE_HTTP_ADDRESS','INCIDENT_SYSTEM_INCIDENT_EVIDENCE_PUBLIC_URL'])shared.add(name);
    if(source.INCIDENT_SYSTEM_QSTASH_MODE!=='local'){shared.add('INCIDENT_SYSTEM_QSTASH_CURRENT_SIGNING_KEY');shared.add('INCIDENT_SYSTEM_QSTASH_NEXT_SIGNING_KEY');}
  }
  if (service === 'notification') {
    shared.add('INCIDENT_SYSTEM_QSTASH_MODE');
    if (source.INCIDENT_SYSTEM_QSTASH_MODE !== 'local') {shared.add('INCIDENT_SYSTEM_QSTASH_CURRENT_SIGNING_KEY'); shared.add('INCIDENT_SYSTEM_QSTASH_NEXT_SIGNING_KEY');}
  }
  const prefix = `INCIDENT_SYSTEM_${service.toUpperCase()}_`;
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && (shared.has(key) || (role === 'server' && key.startsWith(prefix)))) env[key] = value;
  }
  env.INCIDENT_SYSTEM_PROCESS_ROLE = role;
  return env;
}

function run(service: ServiceName): void {
  const role:ProcessRole = service==='incident' && process.argv[3]==='work' ? 'worker' : (service === 'payment' || service === 'order' || service==='incident') && process.argv[3] === 'publish' ? 'publisher' : 'server';
  const nodeService = service === 'identity' || service === 'payment' || service === 'notification' || service === 'incident';
  const command = nodeService ? process.execPath : resolve(`bin/${service}${role === 'publisher' ? '-publisher' : ''}`);
  const args = nodeService ? [`dist/apps/${service}/src/${service==='incident' && role==='publisher' ? 'dispatch-main' : role==='worker' ? 'worker-main' : role === 'publisher' ? 'publisher' : 'main'}.js`] : role === 'publisher' ? [] : process.argv.slice(3);
  let capture: ReturnType<typeof logCapture> | undefined;
  try {capture = logCapture(service, role, undefined, process.env.INCIDENT_SYSTEM_TELEMETRY_SOURCE === 'integration' ? 'integration' : 'application');} catch {console.error('Structured log capture unavailable');}
  const child = spawn(command, args, {stdio: ['inherit', 'pipe', 'pipe'], env: serviceEnvironment(service, {}, role)});
  for (const [source, target] of [[child.stdout, process.stdout], [child.stderr, process.stderr]] as const) {
    source?.on('data', (chunk: Buffer) => {if (source === child.stdout) capture?.write(chunk); if (!target.write(chunk)) {source.pause(); target.once('drain', () => source.resume());}});
  }
  let stopping = false;
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    child.kill(signal);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  child.once('error', () => { console.error('Unable to start service'); process.exitCode = 1; });
  child.once('close', code => { capture?.close(); process.exitCode = code ?? 1; });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const service = process.argv[2];
  if (service !== 'identity' && service !== 'gateway' && service !== 'order' && service !== 'inventory' && service !== 'payment' && service !== 'notification' && service !== 'incident') throw new Error('Choose identity, gateway, order, inventory, payment, notification, or incident');
  run(service);
}
