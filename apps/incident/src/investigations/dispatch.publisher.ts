import {randomUUID} from 'node:crypto';
import {Client,type PoolConfig} from 'pg';
import {outboxAttempt,outboxResult} from '../../../../packages/telemetry/ts/metrics.ts';
import {producerSpan,SpanStatusCode} from '../../../../packages/telemetry/ts/telemetry.ts';
import {DispatchRepository,parseInvestigationJob,type DispatchResult} from './dispatch.ts';
import {log} from '../logger.ts';

export interface DispatchPublisherConfig {baseURL:string;token:string;destination:string}
async function boundedResponse(response:Response){
  if(!response.body)throw new Error('Empty publication response');
  const reader=response.body.getReader();const parts:Uint8Array[]=[];let size=0;
  try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536)throw new Error('Publication response too large');parts.push(part.value);}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
}
export class DispatchPublisher {
  constructor(private readonly repository:DispatchRepository,private readonly config:DispatchPublisherConfig){}
  async runBatch(signal:AbortSignal):Promise<number>{
    if(signal.aborted)return 0;
    const token=randomUUID(),rows=await this.repository.claim(token);
    if(!rows.length)return 0;
    const spans=new Map<string,ReturnType<typeof producerSpan>>();
    try{
      const results:DispatchResult[]=[],sent:typeof rows=[],messages:{destination:string;body:string;headers:Record<string,string>}[]=[];
      for(const row of rows){
        outboxAttempt(row.publish_attempts>1);
        const body=JSON.stringify(row.payload),job=parseInvestigationJob(body);
        if(!job||job.id!==row.job_id||job.incident_id!==row.incident_id||Buffer.byteLength(body)>32768){results.push({job_id:row.job_id,message_id:null,error_code:'invalid_event'});continue;}
        spans.set(row.job_id,producerSpan('investigation.publish',job.traceparent));
        messages.push({destination:this.config.destination,body,headers:{'Content-Type':'application/json','Upstash-Deduplication-Id':row.job_id,'Upstash-Retries':'2','Upstash-Timeout':'10s'}});sent.push(row);
      }
      if(sent.length){
        try{
          // Publishing occurs outside database transactions. Response loss retries
          // the same immutable job; durable receipts protect the eventual effect.
          const response=await fetch(this.config.baseURL+'/v2/batch',{method:'POST',headers:{Authorization:`Bearer ${this.config.token}`,'Content-Type':'application/json'},body:JSON.stringify(messages),redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
          if(!response.ok&&response.status!==400)throw new Error('Publication rejected');
          const parsed=await boundedResponse(response);
          if(!Array.isArray(parsed)||parsed.length!==sent.length)throw new Error('Invalid batch publication response');
          for(let index=0;index<sent.length;index++){
            const row=sent[index];if(!row)throw new Error('Invalid batch publication response');
            const value:unknown=parsed[index];
            const record=value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
            const messageID=record&&!record.error&&typeof record.messageId==='string'&&record.messageId.length>0&&record.messageId.length<=256?record.messageId:null;
            results.push({job_id:row.job_id,message_id:messageID,error_code:messageID?null:'qstash_rejected'});
          }
        }catch{
          for(const row of sent)if(!results.some(result=>result.job_id===row.job_id))results.push({job_id:row.job_id,message_id:null,error_code:signal.aborted?'publish_interrupted':'publish_unconfirmed'});
        }
      }
      const finished=await this.repository.finish(token,results);
      for(const row of finished)outboxResult(row.published_at?'published':row.exhausted_at?'exhausted':'retry');
      for(const row of results)if(!row.message_id)spans.get(row.job_id)?.setStatus({code:SpanStatusCode.ERROR,message:'publish_unconfirmed'});
      log('info','outbox.batch',{message:'Investigation dispatch batch acknowledged; publication is separate from execution',claimed:rows.length,acknowledged:finished.length,published:finished.filter(row=>row.published_at!==null).length,exhausted:finished.filter(row=>row.exhausted_at!==null).length});
      return rows.length;
    }catch(error){for(const span of spans.values())span.setStatus({code:SpanStatusCode.ERROR,message:'publish_unconfirmed'});throw error;}
    finally{for(const span of spans.values())span.end();}
  }
  async run(signal:AbortSignal,database:PoolConfig){
    let listener:Client|undefined,wake:(()=>void)|undefined,dirty=true;
    const notify=()=>{dirty=true;wake?.();};
    const listen=async()=>{
      if(listener)return;
      const client=new Client(database);listener=client;
      client.on('notification',message=>{if(message.channel==='incident_outbox')notify();});
      client.on('error',()=>{if(listener===client){listener=undefined;notify();}void client.end().catch(()=>{});});
      client.on('end',()=>{if(listener===client){listener=undefined;notify();}});
      try{await client.connect();await client.query('LISTEN incident_outbox');}
      catch{if(listener===client)listener=undefined;await client.end().catch(()=>{});log('warn','outbox.listener_unavailable',{message:'Investigation notification listener is unavailable; polling continues'});}
    };
    const wait=()=>new Promise<void>(resolve=>{
      const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',finish);wake=undefined;resolve();};
      const timer=setTimeout(finish,5000);wake=finish;signal.addEventListener('abort',finish,{once:true});if(dirty||signal.aborted)finish();
    });
    log('info','outbox.started',{message:'Investigation dispatch publisher started'});
    try{while(!signal.aborted){dirty=false;await listen();try{if(await this.runBatch(signal)===20)dirty=true;}catch{if(!signal.aborted)log('warn','outbox.batch_unconfirmed',{message:'Investigation dispatch batch not confirmed; durable leases and polling retain recovery'});}if(!dirty)await wait();}}
    finally{await listener?.end().catch(()=>{});log('info','outbox.stopped',{message:'Investigation dispatch publisher stopped'});}
  }
}
