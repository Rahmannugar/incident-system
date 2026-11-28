import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Scenario = 'payment-timeout' | 'outbox-delay';
export type ScenarioSelection = Scenario | 'all';
export function selectedScenario(value = process.env.INCIDENT_SYSTEM_SCENARIO): ScenarioSelection | undefined {
  if (value === undefined) return undefined;
  if (value !== 'payment-timeout' && value !== 'outbox-delay' && value !== 'all') throw new Error('Choose payment-timeout, outbox-delay or all');
  return value;
}

// Only symptom descriptions are suitable incident inputs. The control/cause and
// reset observations are written separately and never enter the application logs.
export function beginScenario(scenario: Scenario, traceID: string) {
  const started = new Date().toISOString();
  const directory = resolve('local/runtime/scenarios', randomUUID());
  mkdirSync(directory, {recursive: true, mode: 0o700});
  const write = (name: string, value: object) => writeFileSync(join(directory, name), JSON.stringify(value, null, 2)+'\n', {mode: 0o600});
  const control = scenario === 'payment-timeout' ? 'Temporary exclusive lock on payments.attempts in the disposable Payment database' : 'Delay publication eligibility of real final-order outbox events in the disposable Order database';
  const groundTruth = {scenario, started_at: started, control, expected_reset: scenario === 'payment-timeout' ? 'Rollback the lock transaction; authenticated payment reads return 200' : 'Release publication eligibility; pending events drain and mock emails complete'};
  write('ground-truth.json', {...groundTruth, status: 'verification_incomplete'});
  return {
    finish() {
      const ended = new Date().toISOString();
      write('incident-input.json', {
        summary: scenario === 'payment-timeout' ? 'Payment retrieval requests returned server errors' : 'Final-order notifications were delayed',
        services: scenario === 'payment-timeout' ? ['gateway', 'payment'] : ['order', 'notification'],
        window: {start: started, end: ended}, trace_id: traceID, source: 'integration',
      });
      write('ground-truth.json', {...groundTruth, status: 'reset_verified', ended_at: ended});
      console.log(JSON.stringify({event: 'scenario.reset_verified', scenario, started_at: started, ended_at: ended, incident_input: join(directory, 'incident-input.json')}));
    },
  };
}

async function main() {
  const scenario = selectedScenario(process.argv[2]);
  if (!scenario || process.argv.length !== 3) throw new Error('Usage: scenarios.ts payment-timeout|outbox-delay|all');
  const child = spawn(process.execPath, ['--test', 'dist/apps/gateway/test/settlement.integration.test.js'], {
    stdio: 'inherit', env: {...process.env, INCIDENT_SYSTEM_SCENARIO: scenario, INCIDENT_SYSTEM_VERIFY_OBSERVABILITY: 'true', INCIDENT_SYSTEM_VERIFY_ALERTING: 'true'},
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => child.kill(signal));
  await new Promise<void>((resolve, reject) => {child.once('error', reject); child.once('close', code => {process.exitCode = code ?? 1; resolve();});});
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch(() => {console.error('Scenario command failed; choose payment-timeout, outbox-delay or all after building the services'); process.exitCode = 1;});
}
