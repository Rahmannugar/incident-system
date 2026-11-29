import {createServer,type ServerResponse,type IncomingMessage} from 'node:http';
import {uuidPattern} from '../incidents/incidents.types.ts';
import type {EvidenceAccess,EvidenceScope} from './evidence.access.ts';
import {EvidenceBackendError,type EvidenceBackend} from './evidence.backend.ts';
import {ReportRepository,ReportConflict,type IssuedEvidenceReference} from '../reports/report.repository.ts';
import {ReportValidationError} from '../reports/report.types.ts';

export interface EvidenceCatalogReader {
  manifest(scope:EvidenceScope):unknown|Promise<unknown>;
  source(scope:EvidenceScope,input:{path:string}):unknown|Promise<unknown>;
}
class EvidenceRequestError extends Error {
  constructor(readonly status:number,readonly code:string){super(code);}
}
const reject=(status=400,code='invalid_request'):never=>{throw new EvidenceRequestError(status,code);};
const kinds=['request_errors','request_latency','outbox_depth','outbox_age'] as const;
function query(url:URL,names:readonly string[]):URLSearchParams {
  for(const key of url.searchParams.keys())if(!names.includes(key)||url.searchParams.getAll(key).length!==1)reject();
  return url.searchParams;
}
function service(scope:EvidenceScope,params:URLSearchParams):string {
  const name=params.get('service');if(!name||!scope.services.includes(name))return reject(403,'scope_forbidden');return name;
}
function date(value:string):Date {
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value))return reject();
  const result=new Date(value);if(!Number.isFinite(result.getTime()))return reject();return result;
}
function window(scope:EvidenceScope,params:URLSearchParams):{start:Date;end:Date} {
  const first=params.get('start'),last=params.get('end');
  if((first===null)!==(last===null))return reject();
  const start=first===null?scope.window.start:date(first),end=last===null?scope.window.end:date(last);
  if(start<scope.window.start||end>scope.window.end||end<=start||end.getTime()-start.getTime()>6*3600000)return reject(403,'scope_forbidden');
  return {start,end};
}
function respond(response:ServerResponse,status:number,body:unknown):void {
  const serialized=JSON.stringify(body);
  if(Buffer.byteLength(serialized)>32768)throw new EvidenceRequestError(413,'evidence_too_large');
  response.setHeader('Content-Type','application/json; charset=utf-8');response.writeHead(status);response.end(serialized);
}
function fail(response:ServerResponse,status:number,code:string):void {
  if(response.headersSent){response.destroy();return;}
  respond(response,status,{error:{code,message:status===401?'A valid scoped evidence credential is required':status===403?'Evidence request is outside the investigation scope':status===404?'Evidence is not available':status===413?'Evidence exceeds the response limit':status===503?'Evidence access is unavailable':'Evidence request could not be completed'}});
}

async function submission(request:IncomingMessage):Promise<{report:unknown;model:string;usage:{input_tokens:number;output_tokens:number;tool_calls:number}}>{
  if(!request.headers['content-type']?.startsWith('application/json'))return reject();
  const chunks:Buffer[]=[];let bytes=0;
  for await(const chunk of request){const value=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);bytes+=value.length;if(bytes>32768)return reject(413,'report_too_large');chunks.push(value);}
  let value:unknown;try{value=JSON.parse(Buffer.concat(chunks).toString());}catch{return reject();}
  if(!value||typeof value!=='object'||Array.isArray(value))return reject();
  const row=value as Record<string,unknown>,usage=row.usage;
  if(Object.keys(row).length!==3||!Object.hasOwn(row,'report')||typeof row.model!=='string'||!usage||typeof usage!=='object'||Array.isArray(usage))return reject();
  const counts=usage as Record<string,unknown>;
  if(Object.keys(counts).length!==3||typeof counts.input_tokens!=='number'||typeof counts.output_tokens!=='number'||typeof counts.tool_calls!=='number')return reject();
  return {report:row.report,model:row.model,usage:{input_tokens:counts.input_tokens,output_tokens:counts.output_tokens,tool_calls:counts.tool_calls}};
}
function issuedReferences(value:unknown):IssuedEvidenceReference[]{
  if(!value||typeof value!=='object'||Array.isArray(value))return [];
  const row=value as Record<string,unknown>,refs:IssuedEvidenceReference[]=[];
  if(Array.isArray(row.references))for(const entry of row.references){if(!entry||typeof entry!=='object')continue;const ref=entry as Record<string,unknown>;if(typeof ref.id==='string'&&typeof ref.sha256==='string'&&['prometheus','loki','tempo'].includes(String(ref.backend)))refs.push({id:ref.id,kind:ref.backend as 'prometheus'|'loki'|'tempo',sha256:ref.sha256});}
  const docs=Array.isArray(row.documents)?row.documents:[row];
  for(const entry of docs){if(!entry||typeof entry!=='object')continue;const doc=entry as Record<string,unknown>;if(typeof doc.ref==='string'&&typeof doc.sha256==='string')refs.push({id:doc.ref,kind:'document',sha256:doc.sha256});}
  return refs;
}

export function evidenceServer(access:EvidenceAccess,backend:EvidenceBackend,catalog:EvidenceCatalogReader,reports?:ReportRepository){
  let active=0;
  const server=createServer({maxHeaderSize:8192,headersTimeout:5000,requestTimeout:5000},(request,response)=>{
    response.setHeader('Cache-Control','no-store');response.setHeader('X-Content-Type-Options','nosniff');
    void(async()=>{
      if(request.method==='GET'&&request.url==='/health/live'){respond(response,200,{status:'ok'});return;}
      const reportRequest=request.method==='POST'&&/^\/investigations\/[^/]+\/report(?:\?|$)/.test(request.url??'');
      if(request.method!=='GET'&&!reportRequest){fail(response,405,'method_not_allowed');return;}
      if(!request.url||Buffer.byteLength(request.url)>8192){fail(response,414,'invalid_request');return;}
      if(!reportRequest&&(request.headers['transfer-encoding']||Number(request.headers['content-length']??'0')!==0)){fail(response,400,'invalid_request');return;}
      if(active>=20){response.setHeader('Retry-After','1');fail(response,503,'evidence_busy');return;}
      active++;
      try{
        const url=new URL(request.url,'http://evidence.invalid');
        const route=/^\/investigations\/([^/]+)\/(?:evidence\/(metrics|logs|health|manifest|source|traces\/([a-f0-9]{32}))|report)$/.exec(url.pathname);
        if(!route||!route[1]||!uuidPattern.test(route[1]))return reject(404,'not_found');
        const headers=request.headersDistinct.authorization;
        const authorization=headers?.length===1?headers[0]:undefined;
        const token=authorization&&/^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization)?.[1];
        if(!token)return reject(401,'unauthorized');
        const scope=await access.authenticate(route[1],token);
        if(!scope)return reject(401,'unauthorized');
        if(route[2]===undefined){
          if(!reportRequest||!reports)return reject(405,'method_not_allowed');
          query(url,[]);
          const body=await submission(request);
          if(JSON.stringify(body.report).includes(token))return reject(400,'invalid_report');
          const result=await reports.submit(scope,body.report,{model:body.model,usage:body.usage});
          respond(response,result.duplicate?200:201,{accepted:true,duplicate:result.duplicate});return;
        }
        let result:unknown;
        if(route[2]==='metrics'){
          const params=query(url,['service','kind','start','end']);
          const kind=params.get('kind');if(!kinds.includes(kind as typeof kinds[number]))return reject();
          result=await backend.metrics(scope,{service:service(scope,params),kind:kind as typeof kinds[number],...window(scope,params)});
        }else if(route[2]==='logs'){
          const params=query(url,['service','start','end','limit','cursor']),range=window(scope,params);
          const raw=params.get('limit')??'50';if(!/^\d{1,3}$/.test(raw)||Number(raw)<1||Number(raw)>100)return reject();
          const cursor=params.get('cursor');if(cursor!==null&&(!/^\d{1,20}:\d{1,3}$/.test(cursor)||Number(cursor.split(':')[1])>199))return reject();
          if(cursor!==null){const value=BigInt(cursor.split(':')[0]!);if(value<BigInt(range.start.getTime())*1000000n||value>BigInt(range.end.getTime())*1000000n)return reject(403,'scope_forbidden');}
          result=await backend.logs(scope,{service:service(scope,params),...range,limit:Number(raw),...(cursor===null?{}:{cursor})});
        }else if(route[2]==='health'){
          const params=query(url,['service']);result=await backend.health(scope,{service:service(scope,params)});
        }else if(route[2]==='manifest'){
          query(url,[]);result=await catalog.manifest(scope);
        }else if(route[2]==='source'){
          const params=query(url,['path']),path=params.get('path');
          if(!path||path.length>200||!/^[a-zA-Z0-9._/-]+$/.test(path)||path.startsWith('/')||path.split('/').some(part=>part==='..'||part==='.'||part===''))return reject();
          result=await catalog.source(scope,{path});if(result===undefined)return reject(404,'not_found');
        }else{
          const params=query(url,['service']),name=params.get('service'),traceId=route[3];
          if(!traceId||/^0+$/.test(traceId))return reject();
          if(name!==null&&!scope.services.includes(name))return reject(403,'scope_forbidden');
          result=await backend.trace(scope,{traceId,...(name===null?{}:{service:name})});
        }
        // Retrieved data stays untrusted. It cannot alter the credential scope or
        // turn this fixed read-only route set into arbitrary backend queries.
        if(reports)await reports.recordReferences(scope,issuedReferences(result));
        respond(response,200,{investigationId:scope.investigationId,untrusted:true,evidence:result});
      }catch(error){
        if(error instanceof ReportValidationError)fail(response,400,error.code);
        else if(error instanceof ReportConflict)fail(response,409,error.code);
        else if(error instanceof EvidenceRequestError||error instanceof EvidenceBackendError)fail(response,error.status,error.code);
        else fail(response,503,'evidence_unavailable');
      }finally{active--;}
    })().catch(()=>fail(response,503,'evidence_unavailable'));
  });
  server.maxConnections=64;server.timeout=7000;
  return server;
}
