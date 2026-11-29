import {setTimeout as delay} from 'node:timers/promises';
import {inSpan, SpanKind} from '../../../../packages/telemetry/ts/telemetry.ts';
import {log} from '../logger.ts';
import {CoordinationRepository, type Claim, type InvestigationScope} from './coordination.ts';

// The coordination adapter only checks that a durable claim has bounded owned scope.
// It does not provision a Box, query external evidence, diagnose or create a report.
export type Executor = (scope: InvestigationScope, signal: AbortSignal, claim: Claim) => Promise<void>;
export interface WorkerOptions {kind?: 'coordination' | 'box' | 'evidence' | 'agent'; deadlineSeconds?: number;}
export const coordinationProbe: Executor = async (scope, signal) => {
  signal.throwIfAborted();
  if (!scope.services.length || scope.window.end <= scope.window.start || scope.window.end.getTime() - scope.window.start.getTime() > 6*3600000) throw new Error('Invalid bounded investigation scope');
};

async function coordinate(repository: CoordinationRepository, executor: Executor, claim: Claim, stopping: AbortSignal, kind: 'coordination' | 'box' | 'evidence' | 'agent') {
  const controller = new AbortController();
  const stop = () => controller.abort();
  stopping.addEventListener('abort', stop, {once: true});
  if (stopping.aborted) stop();
  const timer = setTimeout(stop, Math.max(0, claim.deadline.getTime() - Date.now()));
  const keepLease = async () => {
    while (!controller.signal.aborted) {
      try {await delay(2000, undefined, {signal: controller.signal});} catch {return;}
      if (controller.signal.aborted) return;
      try {if (!await repository.heartbeat(claim)) controller.abort();}
      catch {controller.abort();}
    }
  };
  const heartbeat = keepLease();
  try {
    await inSpan('investigation.coordinate', SpanKind.CONSUMER, claim.traceparent ?? null, async () => {
      const scope = await repository.readScope(claim);
      controller.signal.throwIfAborted();
      await executor(scope, controller.signal, claim);
      controller.signal.throwIfAborted();
      const applied = await repository.finish(claim, kind);
      log(applied ? 'info' : 'warn', applied ? kind === 'agent' ? 'investigation.succeeded' : kind === 'evidence' ? 'investigation.awaiting_agent' : kind === 'box' ? 'investigation.awaiting_evidence' : 'investigation.awaiting_box' : 'investigation.claim_lost', {message: applied ? kind === 'agent' ? 'Agent report persisted and Box deletion confirmed; investigation completed' : kind === 'evidence' ? 'Scoped Box evidence retrieval completed and resource deleted; investigation is awaiting an agent' : kind === 'box' ? 'Box lifecycle probe completed and resource deleted; investigation is awaiting evidence access' : 'Coordination probe completed; investigation is awaiting a Box' : 'Investigation claim no longer belongs to this worker', investigation_id: claim.investigationId, incident_id: claim.incidentId, attempt: claim.attempt});
    });
  } catch {
    const code = stopping.aborted ? 'worker_stopped' : Date.now() >= claim.deadline.getTime() ? 'execution_timeout' : 'execution_failed';
    try {await repository.fail(claim, code);} catch { /* Durable lease expiry recovers an unavailable database. */ }
    log('warn', 'investigation.attempt_incomplete', {message: 'Investigation attempt did not complete; durable ownership determines retry', investigation_id: claim.investigationId, incident_id: claim.incidentId, attempt: claim.attempt, error_code: code});
  } finally {
    clearTimeout(timer); controller.abort();
    stopping.removeEventListener('abort', stop);
    await heartbeat;
  }
}

export async function runWorker(repository: CoordinationRepository, executor: Executor, signal: AbortSignal, options: WorkerOptions = {}): Promise<void> {
  const kind=options.kind ?? 'coordination',deadlineSeconds=options.deadlineSeconds ?? (kind === 'agent' ? 180 : kind !== 'coordination' ? 120 : 10);
  if(!Number.isInteger(deadlineSeconds)||deadlineSeconds<10||deadlineSeconds>300)throw new Error('Worker deadline must be between10 and300 seconds');
  const active = new Set<Promise<void>>();
  try {
    while (!signal.aborted) {
      let claim: Claim | undefined;
      try {if (active.size < 3) claim = await repository.claim(deadlineSeconds);}
      catch {log('warn', 'investigation.claim_unavailable', {message: 'Investigation claim storage is unavailable; polling will retry'});}
      if (claim) {
        const task = coordinate(repository, executor, claim, signal, kind);
        active.add(task); void task.finally(() => active.delete(task));
        continue;
      }
      try {await delay(250, undefined, {signal});} catch {break;}
    }
  } finally {
    // Executors cooperate with cancellation. Awaiting them prevents this process
    // from releasing a claim while its local executor is still working.
    await Promise.allSettled(active);
  }
}
