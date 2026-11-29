import {traceparent} from '../../../../packages/telemetry/ts/telemetry.ts';
import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {insertIncident,lockIncident,resolveIncident,touchIncident,insertInvestigation,getInvestigationForIncident,getIncident,getInvestigation,listIncidents,observeWindow} from './incidents.queries.js';
import {ReportRepository} from '../reports/report.repository.ts';
import {IncidentFailure,type Intake} from './incidents.types.ts';

export class IncidentRepository {
  constructor(private readonly pool: Pool) {}
  async receive(inputs: Intake[]) {
    const client = await this.pool.connect(); let discard = false;
    try {
      await client.query('BEGIN');
      const results: {incident_id:string;investigation_id:string|null;status:string;duplicate:boolean}[] = [];
      // Serialize the same lifecycle and keep grouped intake atomic. Resolution
      // is monotonic, so delayed firing retries cannot reopen resolved alerts.
      for (const input of [...inputs].sort((a,b)=>a.externalKey.localeCompare(b.externalKey))) {
        const inserted = await insertIncident.run({id:randomUUID(),sourceKind:input.kind,externalKey:input.externalKey,requestHash:input.hash,summary:input.summary,services:input.services,activitySource:input.source,windowStart:input.start,windowEnd:input.end,traceId:input.traceId,status:input.resolvedAt?'resolved':'open',resolvedAt:input.resolvedAt},client);
        const [incident] = await lockIncident.run({externalKey:input.externalKey},client);
        if (!incident) throw new Error('Incident insertion returned no record');
        if (incident.request_hash !== input.hash) throw new IncidentFailure(409,'incident_conflict','Incident identity was reused with different scope');
        if(input.kind==='grafana' && (incident.status==='open'||input.resolvedAt))await observeWindow.run({id:incident.id,windowStart:input.start,windowEnd:input.end},client);
        if (input.resolvedAt) await resolveIncident.run({id:incident.id,resolvedAt:input.resolvedAt},client);
        else await touchIncident.run({id:incident.id},client);
        if (!input.resolvedAt && incident.status==='open') await insertInvestigation.run({id:randomUUID(),incidentId:incident.id,traceparent:traceparent()??null},client);
        const [investigation] = await getInvestigationForIncident.run({incidentId:incident.id},client);
        results.push({incident_id:incident.id,investigation_id:investigation?.id??null,status:input.resolvedAt?'resolved':incident.status,duplicate:inserted.length===0});
      }
      await client.query('COMMIT');
      return results;
    } catch (error) {
      try {await client.query('ROLLBACK');} catch {discard=true;}
      throw error;
    } finally {client.release(discard);}
  }
  report(id:string){return new ReportRepository(this.pool).read(id);}
  async incident(id:string) {const [row]=await getIncident.run({id},this.pool);return row;}
  async investigation(id:string) {const [row]=await getInvestigation.run({id},this.pool);return row;}
  list(limit:number) {return listIncidents.run({limit},this.pool);}
}
