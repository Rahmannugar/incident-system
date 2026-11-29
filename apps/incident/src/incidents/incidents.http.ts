import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import type {Pool} from 'pg';
import {inSpan,SpanKind,spanError} from '../../../../packages/telemetry/ts/telemetry.ts';
import {log} from '../logger.ts';
import {grafanaIntake,manualIntake,IncidentFailure,uuidPattern} from './incidents.types.ts';
import type {IncidentRepository} from './incidents.repository.ts';
import type {IGetIncidentResult} from './incidents.queries.js';

function reply(response:ServerResponse,status:number,value:unknown) {
  if(response.destroyed)return;
  response.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});response.end(JSON.stringify(value));
}
function authorized(request:IncomingMessage,secret:string) {
  if(request.headersDistinct.authorization?.length!==1)return false;
  const value=request.headers.authorization;
  return typeof value==='string' && value.length<=1024 && timingSafeEqual(createHash('sha256').update(value).digest(),createHash('sha256').update(`Bearer ${secret}`).digest());
}
async function body(request:IncomingMessage) {
  if(request.headers['content-type']?.split(';')[0]?.trim().toLowerCase()!=='application/json')throw new IncidentFailure(415,'unsupported_media_type','Content-Type must be application/json');
  const parts:Buffer[]=[];let size=0;
  for await(const part of request){const chunk=Buffer.isBuffer(part)?part:Buffer.from(String(part));size+=chunk.length;if(size>65536)throw new IncidentFailure(413,'body_too_large','Incident request is too large');parts.push(chunk);}
  try{return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;}catch{throw new IncidentFailure(400,'invalid_request','Invalid JSON');}
}
function incident(row:IGetIncidentResult) {
  return {id:row.id,source:row.source_kind,summary:row.summary,services:row.services,activity_source:row.activity_source,window:{start:row.window_start,end:row.window_end},trace_id:row.trace_id,status:row.status,resolved_at:row.resolved_at,investigation_id:row.investigation_id,created_at:row.created_at,last_seen_at:row.last_seen_at};
}
export function incidentServer(repository:IncidentRepository,pool:Pool,tokens:{apiToken:string;webhookToken:string}) {
  let active=0;
  const server=createServer({maxHeaderSize:8192,requestTimeout:5000,headersTimeout:5000},(request,response)=>{
    const requestId=randomUUID(),started=Date.now();
    let path:string;
    try{path=new URL(request.url??'/','http://localhost').pathname;}catch{reply(response,400,{error:{code:'invalid_request',message:'Invalid request target'}});return;}
    const health=request.method==='GET' && ['/health/live','/health/ready'].includes(path);
    const webhook=request.method==='POST' && path==='/webhooks/grafana';
    const operation=health?path:webhook?'grafana.intake':request.method==='POST'&&path==='/incidents'?'incident.submit':request.method==='GET'?'incident.read':'unmatched';
    response.setHeader('X-Request-ID',requestId);
    if(active>=16){reply(response,503,{error:{code:'busy',message:'Incident intake is busy'}});return;}
    active++;
    void inSpan(operation,SpanKind.SERVER,null,async()=>{
      let code=200,errorCode='',failureMessage='';
      try{
        if(health){if(path==='/health/ready')await pool.query('SELECT id FROM incidents.incidents LIMIT 0');reply(response,200,{status:'ok'});return;}
        if(!authorized(request,webhook?tokens.webhookToken:tokens.apiToken))throw new IncidentFailure(401,'unauthorized','A valid service credential is required');
        if(webhook){const results=await repository.receive(grafanaIntake(await body(request)));for(const result of results)log('info',result.status==='resolved'?'incident.resolved':'incident.accepted',{message:'Grafana incident observation committed',incident_id:result.incident_id,...(result.investigation_id?{investigation_id:result.investigation_id}:{}),request_id:requestId,status:result.status,duplicate:result.duplicate});code=202;reply(response,code,{incidents:results});return;}
        if(request.method==='POST' && path==='/incidents'){
          const key=request.headers['idempotency-key'];if(key!==undefined&&typeof key!=='string')throw new IncidentFailure(400,'invalid_request','Invalid Idempotency-Key');
          const [result]=await repository.receive([manualIntake(await body(request),key)]);code=result?.duplicate?200:201;if(result)log('info','incident.accepted',{message:'Manual incident and queued investigation committed',incident_id:result.incident_id,...(result.investigation_id?{investigation_id:result.investigation_id}:{}),request_id:requestId,status:result.status,duplicate:result.duplicate});reply(response,code,result);return;
        }
        if(request.method==='GET' && path==='/incidents'){
          const url=new URL(request.url??'/','http://localhost'),raw=url.searchParams.get('limit')??'20';
          if(!/^\d{1,3}$/.test(raw)||Number(raw)<1||Number(raw)>100||[...url.searchParams.keys()].some(key=>key!=='limit'))throw new IncidentFailure(400,'invalid_request','Limit must be between1 and100');
          const rows=await repository.list(Number(raw));reply(response,200,{incidents:rows.map(incident)});return;
        }
        const report=/^\/investigations\/([^/]+)\/report$/.exec(path);
        if(request.method==='GET'&&report){
          if(!report[1]||!uuidPattern.test(report[1]))throw new IncidentFailure(400,'invalid_request','A valid identifier is required');
          const result=await repository.report(report[1]);
          if(!result)throw new IncidentFailure(404,'not_found','Report not found');
          reply(response,200,result);return;
        }
        const match=/^\/(incidents|investigations)\/([^/]+)$/.exec(path);
        if(request.method==='GET'&&match){
          if(!match[2]||!uuidPattern.test(match[2]))throw new IncidentFailure(400,'invalid_request','A valid identifier is required');
          const row=match[1]==='incidents'?await repository.incident(match[2]):await repository.investigation(match[2]);
          if(!row)throw new IncidentFailure(404,'not_found','Record not found');
          reply(response,200,match[1]==='incidents'?incident(row as IGetIncidentResult):{id:row.id,incident_id:'incident_id' in row?row.incident_id:undefined,status:row.status,attempt_count:'attempt_count' in row?row.attempt_count:undefined,error_code:'error_code' in row?row.error_code:undefined,created_at:row.created_at,cleanup:{pending:'cleanup_pending' in row?row.cleanup_pending:0,error_code:'cleanup_error' in row?row.cleanup_error:null}});return;
        }
        throw new IncidentFailure(404,'not_found','Route not found');
      }catch(error){
        code=error instanceof IncidentFailure?error.status:503;
        errorCode=error instanceof IncidentFailure?error.code:'service_unavailable';
        failureMessage=error instanceof IncidentFailure?error.message:'Incident storage is unavailable';
        reply(response,code,{error:{code:errorCode,message:failureMessage}});
      }finally{
        active--;spanError(code>=400);
        log(code>=500?'error':code>=400?'warn':'info',code>=400?'request.failed':'request.succeeded',{message:failureMessage || 'Incident request completed',...(errorCode?{error_code:errorCode}:{}),operation,request_id:requestId,status:code,duration_ms:Date.now()-started});
      }
    }).catch(()=>{if(!response.headersSent)reply(response,503,{error:{code:'service_unavailable',message:'Incident service is unavailable'}});});
  });
  server.maxConnections=64;server.timeout=5000;
  return server;
}
