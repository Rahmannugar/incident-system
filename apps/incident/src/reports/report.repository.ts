import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {lockCoordinator} from '../investigations/coordination.queries.js';
import {lockReportOwner,recordEvidenceReferences,knownEvidenceReferences,ownedBoxReady,insertReport,lockStoredReport,readReport} from './report.queries.js';
import {validateReport,type InvestigationReport,type ReportScope} from './report.types.ts';

export interface IssuedEvidenceReference {id:string;kind:'prometheus'|'loki'|'tempo'|'document';sha256:string}
export interface ReportExecutionMetadata {model:string;usage:{input_tokens:number;output_tokens:number;tool_calls:number}}
export interface ReportRead extends ReportExecutionMetadata {report:InvestigationReport;createdAt:Date;attempt:number}
export class ReportConflict extends Error {
  readonly status=409;
  readonly code='report_conflict';
  constructor(){super('Report ownership or immutable submission conflicts');}
}
function metadata(value:ReportExecutionMetadata):ReportExecutionMetadata {
  if(!value||Object.keys(value).length!==2||typeof value.model!=='string'||!/^[a-zA-Z0-9._-]{1,80}$/.test(value.model)||/^(?:sk-|box_|sig_|eyJ)/.test(value.model)||!value.usage||Object.keys(value.usage).length!==3)throw new ReportConflict();
  for(const [key,max]of [['input_tokens',2147483647],['output_tokens',32000],['tool_calls',100]] as const){const count=value.usage[key];if(!Number.isInteger(count)||count<0||count>max)throw new ReportConflict();}
  return {model:value.model,usage:{input_tokens:value.usage.input_tokens,output_tokens:value.usage.output_tokens,tool_calls:value.usage.tool_calls}};
}
function references(values:readonly IssuedEvidenceReference[]):IssuedEvidenceReference[] {
  if(!Array.isArray(values)||values.length>32)throw new ReportConflict();
  return values.map(value=>{
    if(!value||Object.keys(value).length!==3||!['prometheus','loki','tempo','document'].includes(value.kind)||!/^[a-f0-9]{64}$/.test(value.sha256)||typeof value.id!=='string'||value.id.length>300)throw new ReportConflict();
    const prefix=value.kind==='document'?`sha256:${value.sha256}:`:`${value.kind}:${value.sha256}`;
    if(value.kind==='document'?!value.id.startsWith(prefix)||!/^[-a-zA-Z0-9_./]+$/.test(value.id.slice(prefix.length)):value.id!==prefix)throw new ReportConflict();
    return {id:value.id,kind:value.kind,sha256:value.sha256};
  });
}
export class ReportRepository {
  constructor(private readonly pool:Pool){}
  private async transaction<T>(work:(client:PoolClient)=>Promise<T>):Promise<T>{
    const client=await this.pool.connect();let discard=false;
    try{
      await client.query('BEGIN');
      // Match claim recovery/finalization lock order, so reference issuance and
      // submission cannot race an attempt replacement into accepting stale work.
      await lockCoordinator.run(undefined,client);
      const result=await work(client);await client.query('COMMIT');return result;
    }catch(error){try{await client.query('ROLLBACK');}catch{discard=true;}throw error;}
    finally{client.release(discard);}
  }
  private async owner(scope:ReportScope,client:PoolClient){
    const [row]=await lockReportOwner.run({investigationId:scope.investigationId,incidentId:scope.incidentId,attempt:scope.attempt},client);
    if(!row?.claim_token||row.services.length!==scope.services.length||row.services.some(service=>!scope.services.includes(service))||row.window_start.getTime()!==scope.window.start.getTime()||row.window_end.getTime()!==scope.window.end.getTime())throw new ReportConflict();
    return row.claim_token;
  }
  async recordReferences(scope:ReportScope,values:readonly IssuedEvidenceReference[]):Promise<void>{
    const safe=references(values);
    if(!safe.length)return;
    await this.transaction(async client=>{
      await this.owner(scope,client);
      await recordEvidenceReferences.run({investigationId:scope.investigationId,incidentId:scope.incidentId,attempt:scope.attempt,references:JSON.stringify(safe)},client);
    });
  }
  async knownRefs(scope:ReportScope):Promise<Set<string>>{
    const rows=await knownEvidenceReferences.run({investigationId:scope.investigationId,incidentId:scope.incidentId,attempt:scope.attempt},this.pool);
    return new Set(rows.map(row=>row.reference_id));
  }
  async submit(scope:ReportScope,value:unknown,execution:ReportExecutionMetadata):Promise<{duplicate:boolean}>{
    const provenance=metadata(execution);
    return this.transaction(async client=>{
      const token=await this.owner(scope,client);
      if(!(await ownedBoxReady.run({investigationId:scope.investigationId,token},client)).length)throw new ReportConflict();
      const rows=await knownEvidenceReferences.run({investigationId:scope.investigationId,incidentId:scope.incidentId,attempt:scope.attempt},client);
      const report=validateReport(value,scope,new Set(rows.map(row=>row.reference_id)));
      const hash=createHash('sha256').update(JSON.stringify({report,...provenance})).digest('hex');
      const inserted=await insertReport.run({investigationId:scope.investigationId,token,report:JSON.stringify(report),hash,model:provenance.model,inputTokens:provenance.usage.input_tokens,outputTokens:provenance.usage.output_tokens,toolCalls:provenance.usage.tool_calls},client);
      const [stored]=await lockStoredReport.run({investigationId:scope.investigationId},client);
      if(!stored||stored.claim_token!==token||stored.report_hash!==hash)throw new ReportConflict();
      // Receipt means the immutable report is durable. Worker finalization still
      // requires confirmed Box deletion before marking the investigation succeeded.
      return {duplicate:inserted.length===0};
    });
  }
  async read(investigationId:string):Promise<ReportRead|undefined>{
    const [row]=await readReport.run({investigationId},this.pool);if(!row)return undefined;
    return {report:row.report as unknown as InvestigationReport,model:row.model,usage:{input_tokens:row.input_tokens,output_tokens:row.output_tokens,tool_calls:row.tool_calls},createdAt:row.created_at,attempt:row.attempt_no};
  }
}
