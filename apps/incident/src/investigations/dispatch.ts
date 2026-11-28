import type {Pool} from 'pg';
import {validTraceparent} from '../../../../packages/telemetry/ts/telemetry.ts';
import {uuidPattern} from '../incidents/incidents.types.ts';
import {claimDispatchBatch,exhaustDispatchClaims,finishDispatchBatch,dispatchMetrics} from './dispatch.queries.js';

export interface InvestigationJob {
  id:string; type:'investigation.requested'; version:1; incident_id:string;
  investigation_id:string; occurred_at:string; traceparent?:string;
}
export function parseInvestigationJob(raw:string):InvestigationJob|undefined {
  let input:unknown;
  try{input=JSON.parse(raw);}catch{return undefined;}
  if(!input||typeof input!=='object'||Array.isArray(input))return undefined;
  const row=input as Record<string,unknown>;
  if(Object.keys(row).some(key=>!['id','type','version','incident_id','investigation_id','occurred_at','traceparent'].includes(key))
    ||row.type!=='investigation.requested'||row.version!==1
    ||typeof row.id!=='string'||!uuidPattern.test(row.id)||row.id!==row.investigation_id
    ||typeof row.incident_id!=='string'||!uuidPattern.test(row.incident_id)
    ||typeof row.occurred_at!=='string'||row.occurred_at.length>64||!Number.isFinite(Date.parse(row.occurred_at))
    ||row.traceparent!==undefined&&!validTraceparent(row.traceparent))return undefined;
  return {id:row.id,type:'investigation.requested',version:1,incident_id:row.incident_id,investigation_id:row.id,occurred_at:row.occurred_at,...(typeof row.traceparent==='string'?{traceparent:row.traceparent}:{})};
}
export type DispatchResult={job_id:string;message_id:string|null;error_code:string|null};
export class DispatchRepository {
  constructor(private readonly pool:Pool){}
  async claim(token:string,size=20){
    if(!Number.isInteger(size)||size<1||size>20)throw new Error('Dispatch batch size must be between1 and20');
    await exhaustDispatchClaims.run(undefined,this.pool);
    return claimDispatchBatch.run({claimToken:token,batchSize:size},this.pool);
  }
  finish(token:string,results:DispatchResult[]){
    // Only the current lease can acknowledge each item, including partial batches.
    return finishDispatchBatch.run({claimToken:token,results:JSON.stringify(results)},this.pool);
  }
  async metrics(){
    const [row]=await dispatchMetrics.run(undefined,this.pool);
    if(!row)throw new Error('Dispatch snapshot unavailable');
    return {pending:Number(row.pending),exhausted:Number(row.exhausted),oldest_seconds:row.oldest_seconds??0};
  }
}
