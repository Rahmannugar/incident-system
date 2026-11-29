import {randomUUID} from 'node:crypto';
import type {Pool, PoolClient} from 'pg';
import type {InvestigationJob} from './dispatch.ts';
import {lockCoordinator, reconcileCompletedReports, expireAttempts, recoverInvestigations, countActive, claimInvestigation, insertAttempt, heartbeat, finishInvestigation, finishAttempt, failInvestigation, failAttempt, getJob, insertReceipt, lockReceipt, wakeWorker, readScope} from './coordination.queries.js';

export class CoordinationConflict extends Error {
  constructor() {super('Investigation delivery conflicts with durable job identity');}
}
export interface Claim {
  investigationId: string;
  incidentId: string;
  token: string;
  attempt: number;
  deadline: Date;
  traceparent?: string;
}
export interface InvestigationScope {
  summary:string;
  incidentId: string;
  investigationId: string;
  services: readonly string[];
  source: string;
  window: {start: Date; end: Date};
}
export type FailureCode = 'execution_failed' | 'execution_timeout' | 'worker_stopped';

export class CoordinationRepository {
  constructor(private readonly pool: Pool) {}
  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect(); let discard = false;
    try {await client.query('BEGIN'); const result = await work(client); await client.query('COMMIT'); return result;}
    catch (error) {try {await client.query('ROLLBACK');} catch {discard = true;} throw error;}
    finally {client.release(discard);}
  }
  async receive(job: InvestigationJob, hash: string): Promise<{duplicate: boolean}> {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new CoordinationConflict();
    return this.transaction(async client => {
      const [stored] = await getJob.run({jobId: job.id}, client);
      const payload: unknown = stored?.payload;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new CoordinationConflict();
      const canonical = payload as Record<string, unknown>;
      for (const key of ['id','type','version','incident_id','investigation_id','occurred_at','traceparent'] as const) {
        if (canonical[key] !== job[key]) throw new CoordinationConflict();
      }
      const inserted = await insertReceipt.run({jobId: job.id, hash}, client);
      const [receipt] = await lockReceipt.run({jobId: job.id}, client);
      if (!receipt || receipt.payload_hash !== hash) throw new CoordinationConflict();
      if (inserted.length) await wakeWorker.run(undefined, client);
      return {duplicate: inserted.length === 0};
    });
  }
  async claim(deadlineSeconds = 10): Promise<Claim | undefined> {
    if (!Number.isInteger(deadlineSeconds) || deadlineSeconds < 10 || deadlineSeconds > 300) throw new Error('Worker deadline must be between10 and300 seconds');
    return this.transaction(async client => {
      // Every process uses this database-scoped lock before changing slot ownership.
      // Reclaiming expired attempts and counting live claims are one transaction.
      await lockCoordinator.run(undefined, client);
      // A durable report is final evidence of completed reasoning. Reconcile it
      // only after its Box deletion is confirmed, before expiry can assign retry.
      await reconcileCompletedReports.run(undefined, client);
      await expireAttempts.run(undefined, client);
      await recoverInvestigations.run(undefined, client);
      const [count] = await countActive.run(undefined, client);
      if (!count || count.active === null) throw new Error('Coordinator active count is unavailable');
      if (count.active >= 3) return undefined;
      const token = randomUUID();
      const [row] = await claimInvestigation.run({token, deadlineSeconds}, client);
      if (!row) return undefined;
      if (!row.claim_token || !row.run_deadline) throw new Error('Claim ownership is incomplete');
      await insertAttempt.run({investigationId: row.id, attempt: row.attempt_count, token}, client);
      return {investigationId: row.id, incidentId: row.incident_id, token, attempt: row.attempt_count, deadline: row.run_deadline, ...(row.traceparent ? {traceparent: row.traceparent} : {})};
    });
  }
  async heartbeat(claim: Claim): Promise<boolean> {
    return (await heartbeat.run({investigationId: claim.investigationId, token: claim.token}, this.pool)).length === 1;
  }
  async finish(claim: Claim, kind: 'coordination' | 'box' | 'evidence' | 'agent' = 'coordination'): Promise<boolean> {
    return this.transaction(async client => {
      await lockCoordinator.run(undefined, client);
      const rows = await finishInvestigation.run({investigationId: claim.investigationId, token: claim.token, box: kind !== 'coordination', evidence: kind === 'evidence' || kind === 'agent', agent: kind === 'agent'}, client);
      if (!rows.length) return false;
      if (!(await finishAttempt.run({investigationId: claim.investigationId, token: claim.token, box: kind !== 'coordination', evidence: kind === 'evidence' || kind === 'agent', agent: kind === 'agent'}, client)).length) throw new Error('Owned investigation attempt is missing');
      return true;
    });
  }
  async fail(claim: Claim, code: FailureCode): Promise<boolean> {
    if (!['execution_failed','execution_timeout','worker_stopped'].includes(code)) throw new Error('Unsupported worker failure category');
    return this.transaction(async client => {
      await lockCoordinator.run(undefined, client);
      const rows = await failInvestigation.run({investigationId: claim.investigationId, token: claim.token, code}, client);
      if (!rows.length) return false;
      if (!(await failAttempt.run({investigationId: claim.investigationId, token: claim.token, code}, client)).length) throw new Error('Owned investigation attempt is missing');
      return true;
    });
  }
  async readScope(claim: Claim): Promise<InvestigationScope> {
    const [row] = await readScope.run({investigationId: claim.investigationId, token: claim.token}, this.pool);
    if (!row || row.id !== claim.incidentId) throw new Error('Investigation claim is no longer active');
    return {summary:row.summary,incidentId: row.id, investigationId: row.investigation_id, services: [...row.services], source: row.activity_source, window: {start: row.window_start, end: row.window_end}};
  }
}
