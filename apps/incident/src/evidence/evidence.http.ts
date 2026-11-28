import {createServer,type ServerResponse} from 'node:http';
import {uuidPattern} from '../incidents/incidents.types.ts';
import type {EvidenceAccess,EvidenceScope} from './evidence.access.ts';
import {EvidenceBackendError,type EvidenceBackend} from './evidence.backend.ts';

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

export function evidenceServer(access:EvidenceAccess,backend:EvidenceBackend,catalog:EvidenceCatalogReader){
  let active=0;
  const server=createServer({maxHeaderSize:8192,headersTimeout:5000,requestTimeout:5000},(request,response)=>{
    response.setHeader('Cache-Control','no-store');response.setHeader('X-Content-Type-Options','nosniff');
    void(async()=>{
      if(request.method==='GET'&&request.url==='/health/live'){respond(response,200,{status:'ok'});return;}
      if(request.method!=='GET'){fail(response,405,'method_not_allowed');return;}
      if(!request.url||Buffer.byteLength(request.url)>8192){fail(response,414,'invalid_request');return;}
      if(request.headers['transfer-encoding']||Number(request.headers['content-length']??'0')!==0){fail(response,400,'invalid_request');return;}
      if(active>=20){response.setHeader('Retry-After','1');fail(response,503,'evidence_busy');return;}
      active++;
      try{
        const url=new URL(request.url,'http://evidence.invalid');
        const route=/^\/investigations\/([^/]+)\/evidence\/(metrics|logs|health|manifest|source|traces\/([a-f0-9]{32}))$/.exec(url.pathname);
        if(!route||!route[1]||!uuidPattern.test(route[1]))return reject(404,'not_found');
        const headers=request.headersDistinct.authorization;
        const authorization=headers?.length===1?headers[0]:undefined;
        const token=authorization&&/^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization)?.[1];
        if(!token)return reject(401,'unauthorized');
        const scope=await access.authenticate(route[1],token);
        if(!scope)return reject(401,'unauthorized');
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
        respond(response,200,{investigationId:scope.investigationId,untrusted:true,evidence:result});
      }catch(error){
        if(error instanceof EvidenceRequestError||error instanceof EvidenceBackendError)fail(response,error.status,error.code);
        else fail(response,503,'evidence_unavailable');
      }finally{active--;}
    })().catch(()=>fail(response,503,'evidence_unavailable'));
  });
  server.maxConnections=64;server.timeout=7000;
  return server;
}
