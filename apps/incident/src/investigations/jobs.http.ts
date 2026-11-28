import {createHash} from 'node:crypto';
import {createServer,type IncomingMessage} from 'node:http';
import type {Pool} from 'pg';
import {Receiver} from '@upstash/qstash';
import {inSpan,SpanKind,spanError} from '../../../../packages/telemetry/ts/telemetry.ts';
import {recordHTTP} from '../../../../packages/telemetry/ts/metrics.ts';
import {CoordinationConflict} from './coordination.ts';
import {parseInvestigationJob,type InvestigationJob} from './dispatch.ts';
import {log} from '../logger.ts';

export interface JobReceipts {receive(job:InvestigationJob,payloadHash:string):Promise<{duplicate:boolean}>}
async function rawBody(request:IncomingMessage){
  const parts:Buffer[]=[];let size=0;
  for await(const part of request){const chunk=Buffer.isBuffer(part)?part:Buffer.from(String(part));size+=chunk.length;if(size>32768)throw new RangeError('body_too_large');parts.push(chunk);}
  return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts));
}
export function jobServer(repository:JobReceipts,pool:Pool,destination:string,keys:{currentSigningKey:string;nextSigningKey:string}){
  const verifier=new Receiver({...keys,devMode:false});let active=0;
  const server=createServer({maxHeaderSize:8192,requestTimeout:5000,headersTimeout:5000},(request,response)=>{
    const started=Date.now();
    const operation=request.method==='POST'&&request.url==='/jobs/investigation'?'POST /jobs/investigation':request.method==='GET'&&request.url==='/health/live'?'GET /health/live':request.method==='GET'&&request.url==='/health/ready'?'GET /health/ready':'unmatched';
    response.once('finish',()=>recordHTTP(operation,response.statusCode,Date.now()-started));
    void(async()=>{
      response.setHeader('Cache-Control','no-store');
      if(operation==='GET /health/live'){response.writeHead(200);response.end();return;}
      if(operation==='GET /health/ready'){try{await pool.query('SELECT job_id FROM incidents.investigation_inbox LIMIT 0');response.writeHead(200);}catch{response.writeHead(503);}response.end();return;}
      if(operation!=='POST /jobs/investigation'){response.writeHead(404);response.end();return;}
      if(request.headers['content-type']?.split(';')[0]?.trim().toLowerCase()!=='application/json'){response.writeHead(415);response.end();return;}
      if(active>=16){response.setHeader('Retry-After','1');response.writeHead(503);response.end();return;}
      active++;
      try{
        let body:string;
        try{body=await rawBody(request);}catch(error){response.writeHead(error instanceof RangeError?413:400);response.end();return;}
        const signatures=request.headersDistinct['upstash-signature'];
        if(signatures?.length!==1||!signatures[0]||signatures[0].length>8192){response.writeHead(401);response.end();return;}
        try{await verifier.verify({body,signature:signatures[0],url:destination});}catch{response.writeHead(401);response.end();return;}
        const job=parseInvestigationJob(body);if(!job){response.writeHead(400);response.end();return;}
        // ACK follows receipt commit. Execution is a separate durable worker loop,
        // so closing this request cannot abandon an in-memory investigation.
        await inSpan('investigation.receive',SpanKind.CONSUMER,job.traceparent??null,async()=>{
          try{
            const result=await repository.receive(job,createHash('sha256').update(body).digest('hex'));
            log('info','investigation.received',{message:'Investigation job durably accepted for worker coordination',incident_id:job.incident_id,investigation_id:job.investigation_id,event_id:job.id,duplicate:result.duplicate});
            response.writeHead(204);response.end();
          }catch(error){spanError(true);const conflict=error instanceof CoordinationConflict;log(conflict?'warn':'error','investigation.receipt_failed',{message:conflict?'Investigation job conflicts with persisted identity':'Investigation job receipt could not be committed; delivery will retry',incident_id:job.incident_id,investigation_id:job.investigation_id,error_code:conflict?'job_conflict':'storage_unavailable'});if(!conflict)response.setHeader('Retry-After','1');response.writeHead(conflict?409:503);response.end();}
        });
      }finally{active--;}
    })().catch(()=>{if(!response.headersSent)response.writeHead(503);response.end();});
  });
  server.maxConnections=64;server.timeout=5000;return server;
}
