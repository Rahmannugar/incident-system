import {createHash} from 'node:crypto';
import type {EvidenceScope} from './evidence.access.ts';

export type MetricKind='request_errors'|'request_latency'|'outbox_depth'|'outbox_age';
export interface EvidenceRange {service:string;start:Date;end:Date}
export interface EvidenceReference {id:string;backend:'prometheus'|'loki'|'tempo';sha256:string}
export interface EvidenceResult {references:EvidenceReference[];data:Record<string,unknown>[];truncated:boolean;nextCursor?:string;untrusted:true}
export class EvidenceBackendError extends Error {
  constructor(readonly status:400|403|404|413|502,readonly code:'invalid_query'|'forbidden_scope'|'evidence_not_found'|'evidence_too_large'|'evidence_unavailable'){super(code);}
}
export interface EvidenceBackendConfig {prometheus?:string;loki?:string;tempo?:string;redact?:readonly string[]}
const serviceNames=new Set(['gateway','identity','order','inventory','payment','notification']);
const metricKinds=new Set<MetricKind>(['request_errors','request_latency','outbox_depth','outbox_age']);
const responseLimit=256*1024,outputLimit=30*1024;
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
function origin(value:string):string {
  let url:URL;try{url=new URL(value);}catch{throw new Error('Evidence backend requires a loopback origin');}
  if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new Error('Evidence backend requires a loopback origin');
  return url.origin;
}
function range(scope:EvidenceScope,input:EvidenceRange):void {
  if(!serviceNames.has(input.service)||!scope.services.includes(input.service))throw new EvidenceBackendError(403,'forbidden_scope');
  if(!(input.start instanceof Date)||!(input.end instanceof Date)||!Number.isFinite(input.start.getTime())||!Number.isFinite(input.end.getTime())||input.end<=input.start)throw new EvidenceBackendError(400,'invalid_query');
  if(input.start<scope.window.start||input.end>scope.window.end)throw new EvidenceBackendError(403,'forbidden_scope');
}
function hexID(value:unknown,length:number):string|undefined {
  if(typeof value!=='string')return undefined;
  if(new RegExp(`^[a-fA-F0-9]{${length}}$`).test(value))return value.toLowerCase();
  // OTLP JSON encodes bytes as base64; normalize only fixed-length identifiers.
  if(!/^[a-zA-Z0-9+/]+={0,2}$/.test(value))return undefined;
  const bytes=Buffer.from(value,'base64');return bytes.length===length/2?bytes.toString('hex'):undefined;
}
function attributes(value:unknown):Record<string,unknown> {
  const result:Record<string,unknown>={};
  if(!Array.isArray(value))return result;
  for(const entry of value){const row=object(entry),v=object(row?.value);if(typeof row?.key==='string'&&v)result[row.key]=v.stringValue??v.intValue??v.boolValue;}
  return result;
}

export class EvidenceBackend {
  private readonly origins:{prometheus:string;loki:string;tempo:string};
  private readonly secrets:readonly string[];
  constructor(config:EvidenceBackendConfig={}){
    this.origins={prometheus:origin(config.prometheus??'http://127.0.0.1:19090'),loki:origin(config.loki??'http://127.0.0.1:13100'),tempo:origin(config.tempo??'http://127.0.0.1:13200')};
    this.secrets=(config.redact??[]).filter(value=>value.length>=8);
  }
  private clean(value:string,max=256):string {
    let safe=value;
    for(const secret of this.secrets)safe=safe.replaceAll(secret,'[redacted]');
    return safe.replace(/\bBearer\s+[^\s"']+/gi,'Bearer [redacted]').replace(/\b(?:box_|sig_|sk-)[a-zA-Z0-9_-]{12,}/g,'[redacted]').replace(/(https?:\/\/|rediss?:\/\/)[^\s/@]+:[^\s/@]+@/gi,'$1[redacted]@').replace(/\b(password|token|secret|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi,'$1=[redacted]').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').slice(0,max);
  }
  private async json(backend:keyof EvidenceBackend['origins'],path:string,params:Record<string,string>={}):Promise<unknown>{
    const url=new URL(path,this.origins[backend]);for(const [key,value]of Object.entries(params))url.searchParams.set(key,value);
    try{
      const response=await fetch(url,{headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(5000)});
      if(response.status===404){await response.body?.cancel();throw new EvidenceBackendError(404,'evidence_not_found');}
      if(!response.ok){await response.body?.cancel();throw new EvidenceBackendError(502,'evidence_unavailable');}
      if(!response.body)throw new EvidenceBackendError(502,'evidence_unavailable');
      const reader=response.body.getReader(),chunks:Uint8Array[]=[];let bytes=0;
      try{while(true){const next=await reader.read();if(next.done)break;bytes+=next.value.byteLength;if(bytes>responseLimit){await reader.cancel();throw new EvidenceBackendError(413,'evidence_too_large');}chunks.push(next.value);}}
      finally{reader.releaseLock();}
      try{return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;}catch{throw new EvidenceBackendError(502,'evidence_unavailable');}
    }catch(error){if(error instanceof EvidenceBackendError)throw error;throw new EvidenceBackendError(502,'evidence_unavailable');}
  }
  private result(scope:EvidenceScope,backend:EvidenceReference['backend'],query:unknown,rows:Record<string,unknown>[],truncated=false,nextCursor?:string):EvidenceResult {
    // Returned references identify exactly the bounded, redacted evidence snapshot.
    const digest=createHash('sha256').update(JSON.stringify({investigation:scope.investigationId,source:scope.source,query,data:rows})).digest('hex');
    const originalLength=rows.length;
    const result:EvidenceResult={references:[{id:`${backend}:${digest}`,backend,sha256:digest}],data:rows,truncated,...(nextCursor?{nextCursor}:{}),untrusted:true};
    while(Buffer.byteLength(JSON.stringify(result))>outputLimit&&rows.length){rows.pop();result.truncated=true;}
    if(backend==='loki'&&rows.length<originalLength){const prior=object(query)?.cursor;const cursor=this.cursor(rows,typeof prior==='string'?prior:undefined);if(cursor)result.nextCursor=cursor;else delete result.nextCursor;}
    if(result.truncated){
      const sha=createHash('sha256').update(JSON.stringify({investigation:scope.investigationId,source:scope.source,query,data:rows})).digest('hex');
      result.references=[{id:`${backend}:${sha}`,backend,sha256:sha}];
    }
    return result;
  }
  private cursor(rows:Record<string,unknown>[],prior?:string):string|undefined {
    const last=rows.at(-1)?.timestamp;if(typeof last!=='string')return undefined;
    const [previous,offset]=prior?.split(':')??[];
    return `${last}:${(previous===last?Number(offset??0):0)+rows.filter(row=>row.timestamp===last).length}`;
  }
  private selector(scope:EvidenceScope,service:string):string{return `service_name="${service}",source="${scope.source}"`;}
  async metrics(scope:EvidenceScope,input:EvidenceRange&{kind:MetricKind}):Promise<EvidenceResult>{
    range(scope,input);if(!metricKinds.has(input.kind))throw new EvidenceBackendError(400,'invalid_query');
    const labels=this.selector(scope,input.service),group='service_name,source,process_role,operation';
    // Counter rates only use samples inside the authorized window. Gauges use
    // point-in-time values; request queries reserve their first30s for lookback.
    const expressions:Record<MetricKind,string>={
      request_errors:`sum by(${group})(increase(incident_system_operations_total{${labels},outcome="server_error"}[30s]))`,
      request_latency:`sum by(${group})(rate(incident_system_operation_duration_seconds_sum{${labels}}[30s])) / sum by(${group})(rate(incident_system_operation_duration_seconds_count{${labels}}[30s]))`,
      outbox_depth:`max by(service_name,source,process_role)(incident_system_outbox_pending{${labels}})`,
      outbox_age:`max by(service_name,source,process_role)(incident_system_outbox_oldest_seconds{${labels}})`,
    };
    const start=input.start.getTime()+(input.kind.startsWith('request_')?30000:0),end=input.end.getTime();
    if(end<start)throw new EvidenceBackendError(400,'invalid_query');
    const step=Math.max(30,Math.ceil((end-start)/1000/20));
    const response=object(await this.json('prometheus','/api/v1/query_range',{query:expressions[input.kind],start:String(start/1000),end:String(end/1000),step:String(step),limit:'20',timeout:'4s'}));
    const result=object(response?.data)?.result;if(response?.status!=='success'||!Array.isArray(result))throw new EvidenceBackendError(502,'evidence_unavailable');
    const rows:Record<string,unknown>[]=[];let truncated=false;
    for(const series of result){const row=object(series),metric=object(row?.metric);if(!metric||metric.service_name!==input.service||metric.source!==scope.source||!Array.isArray(row?.values))continue;
      for(const pair of row.values){if(!Array.isArray(pair)||typeof pair[0]!=='number')continue;const at=pair[0]*1000,value=Number(pair[1]);if(!Number.isFinite(value)||at<start||at>end)continue;
        if(rows.length>=120){truncated=true;break;}rows.push({service:input.service,time:new Date(at).toISOString(),value,...(typeof metric.process_role==='string'?{processRole:this.clean(metric.process_role,32)}:{}),...(typeof metric.operation==='string'?{operation:this.clean(metric.operation,128)}:{})});
      }
    }
    return this.result(scope,'prometheus',{...input,start:input.start.toISOString(),end:input.end.toISOString()},rows,truncated||result.length>=20);
  }
  private async logRows(scope:EvidenceScope,input:EvidenceRange&{limit:number;cursor?:string;traceId?:string}):Promise<{rows:Record<string,unknown>[];truncated:boolean;nextCursor?:string}>{
    range(scope,input);if(!Number.isInteger(input.limit)||input.limit<1||input.limit>100)throw new EvidenceBackendError(400,'invalid_query');
    const start=BigInt(input.start.getTime())*1000000n,end=BigInt(input.end.getTime())*1000000n;
    let upper=end,offset=0;
    if(input.cursor!==undefined){if(!/^\d{1,20}:\d{1,3}$/.test(input.cursor))throw new EvidenceBackendError(400,'invalid_query');const [timestamp,skip]=input.cursor.split(':');upper=BigInt(timestamp!);offset=Number(skip);if(offset>199)throw new EvidenceBackendError(400,'invalid_query');if(upper<start||upper>end)throw new EvidenceBackendError(403,'forbidden_scope');}
    const query=`{service_name="${input.service}"} | json | source="${scope.source}"${input.traceId?` | trace_id="${input.traceId}"`:''}`;
    const response=object(await this.json('loki','/loki/api/v1/query_range',{query,start:String(start),end:String(upper),direction:'backward',limit:'200'}));
    const results=object(response?.data)?.result;if(response?.status!=='success'||!Array.isArray(results))throw new EvidenceBackendError(502,'evidence_unavailable');
    const records:{at:bigint;row:Record<string,unknown>}[]=[];
    for(const stream of results){const entry=object(stream);if(!Array.isArray(entry?.values))continue;for(const pair of entry.values){if(!Array.isArray(pair)||typeof pair[0]!=='string'||!/^\d{1,20}$/.test(pair[0])||typeof pair[1]!=='string')continue;
      const at=BigInt(pair[0]);if(at<start||at>upper)continue;let row:Record<string,unknown>|undefined;try{row=object(JSON.parse(pair[1]));}catch{continue;}
      if(row?.service!==input.service||row.source!==scope.source||input.traceId&&row.trace_id!==input.traceId)continue;
      const safe:Record<string,unknown>={timestamp:String(at),time:new Date(Number(at/1000000n)).toISOString(),service:input.service,source:scope.source};
      for(const key of ['level','message','event','operation','error_code','error_type','error_message','sqlstate','status','code','duration_ms','request_id','order_id','payment_id','event_id','trace_id','span_id','retryable','attempt','process_role','wait_event_type','wait_event','relation_schema','relation_name','waiting_lock_mode','blocking_lock_mode','blocking_count']as const){const value=row[key];if(typeof value==='string')safe[key]=this.clean(value,key==='message'||key==='error_message'?512:128);else if(typeof value==='number'&&Number.isFinite(value)||typeof value==='boolean')safe[key]=value;}
      records.push({at,row:safe});
    }}
    records.sort((a,b)=>a.at>b.at?-1:a.at<b.at?1:JSON.stringify(a.row).localeCompare(JSON.stringify(b.row)));
    // Loki has no stable offset cursor. Fetch a bounded complete tie group and
    // sort equal timestamps locally; an incomplete200-row tie fails explicitly.
    const boundary=records.length>=200?records.at(-1)?.at:undefined;
    const complete=boundary===undefined?records:records.filter(item=>item.at>boundary);
    if(boundary!==undefined&&!complete.length)throw new EvidenceBackendError(413,'evidence_too_large');
    const remaining=complete.filter((item,index)=>item.at!==upper||index>=offset),selected=remaining.slice(0,input.limit),rows=selected.map(item=>item.row);
    const more=remaining.length>selected.length||boundary!==undefined;let nextCursor=more?this.cursor(rows,input.cursor):undefined;
    const last=selected.at(-1);if(nextCursor&&last){const consumed=(last.at===upper?offset:0)+selected.filter(item=>item.at===last.at).length;const total=complete.filter(item=>item.at===last.at).length;if(consumed>=total)nextCursor=`${last.at-1n}:0`;}
    return {rows,truncated:more,...(nextCursor?{nextCursor}:{})};
  }
  async logs(scope:EvidenceScope,input:EvidenceRange&{limit:number;cursor?:string}):Promise<EvidenceResult>{
    const result=await this.logRows(scope,input);return this.result(scope,'loki',input,result.rows,result.truncated,result.nextCursor);
  }
  async trace(scope:EvidenceScope,input:{traceId:string;service?:string}):Promise<EvidenceResult>{
    if(!/^[a-f0-9]{32}$/.test(input.traceId))throw new EvidenceBackendError(400,'invalid_query');
    const services=input.service?[input.service]:[...scope.services];if(!services.length||services.some(service=>!serviceNames.has(service)||!scope.services.includes(service)))throw new EvidenceBackendError(403,'forbidden_scope');
    // Current spans carry service.name but no source attribute. A matching scoped
    // log must establish the trace's source/window before any spans are returned.
    const relevant=new Set<string>();
    await Promise.all(services.map(async service=>{const logs=await this.logRows(scope,{service,start:scope.window.start,end:scope.window.end,limit:1,traceId:input.traceId});if(logs.rows.length)relevant.add(service);}));
    if(!relevant.size)throw new EvidenceBackendError(404,'evidence_not_found');
    const response=object(await this.json('tempo',`/api/traces/${input.traceId}`)),batches=response?.batches??response?.resourceSpans;
    if(!Array.isArray(batches))throw new EvidenceBackendError(502,'evidence_unavailable');
    const rows:Record<string,unknown>[]=[];let truncated=false;
    for(const batchValue of batches){const batch=object(batchValue),resource=object(batch?.resource),attrs=attributes(resource?.attributes),service=attrs['service.name'];
      if(typeof service!=='string'||!relevant.has(service)||attrs.source!==undefined&&attrs.source!==scope.source)continue;const groups=batch?.scopeSpans??batch?.instrumentationLibrarySpans;if(!Array.isArray(groups))continue;
      for(const group of groups){const spans=object(group)?.spans;if(!Array.isArray(spans))continue;for(const value of spans){const span=object(value);if(!span||hexID(span.traceId,32)!==input.traceId)continue;const spanAttrs=attributes(span.attributes);if(spanAttrs.source!==undefined&&spanAttrs.source!==scope.source)continue;
        const startRaw=span.startTimeUnixNano,endRaw=span.endTimeUnixNano;if(typeof startRaw!=='string'||typeof endRaw!=='string'||!/^\d{1,20}$/.test(startRaw)||!/^\d{1,20}$/.test(endRaw))continue;
        const start=BigInt(startRaw),end=BigInt(endRaw);if(start<BigInt(scope.window.start.getTime())*1000000n||end>BigInt(scope.window.end.getTime())*1000000n||end<start)continue;
        const spanId=hexID(span.spanId,16);if(!spanId)continue;if(rows.length>=200){truncated=true;break;}
        const parent=hexID(span.parentSpanId,16),status=object(span.status);rows.push({service,traceId:input.traceId,spanId,...(parent?{parentSpanId:parent}:{}),name:this.clean(typeof span.name==='string'?span.name:'unnamed',128),start:new Date(Number(start/1000000n)).toISOString(),end:new Date(Number(end/1000000n)).toISOString(),durationMs:Number(end-start)/1e6,status:status?.code===2||status?.code==='STATUS_CODE_ERROR'?'error':'ok'});
      }}
    }
    if(!rows.length)throw new EvidenceBackendError(404,'evidence_not_found');
    return this.result(scope,'tempo',input,rows,truncated);
  }
  async health(scope:EvidenceScope,input:{service:string}):Promise<EvidenceResult>{
    range(scope,{...input,start:scope.window.start,end:scope.window.end});const labels=this.selector(scope,input.service);
    const response=object(await this.json('prometheus','/api/v1/query_range',{query:`max by(__name__,service_name,source,process_role)({__name__=~"incident_system_process_heartbeat_seconds|incident_system_outbox_collection_success",${labels}})`,start:String(scope.window.start.getTime()/1000),end:String(scope.window.end.getTime()/1000),step:String(Math.max(30,Math.ceil((scope.window.end.getTime()-scope.window.start.getTime())/1000/20))),limit:'10',timeout:'4s'}));
    const result=object(response?.data)?.result;if(response?.status!=='success'||!Array.isArray(result))throw new EvidenceBackendError(502,'evidence_unavailable');
    const rows:Record<string,unknown>[]=[];
    for(const value of result){const series=object(value),metric=object(series?.metric);if(metric?.service_name!==input.service||metric.source!==scope.source||!Array.isArray(series?.values))continue;for(const pair of series.values){if(!Array.isArray(pair)||typeof pair[0]!=='number')continue;const at=pair[0]*1000,numeric=Number(pair[1]);if(!Number.isFinite(numeric)||at<scope.window.start.getTime()||at>scope.window.end.getTime())continue;if(rows.length>=120)break;rows.push({service:input.service,time:new Date(at).toISOString(),value:numeric,processRole:this.clean(String(metric.process_role??'unknown'),32),metric:this.clean(String(metric.__name__??'unknown'),64)});}}
    return this.result(scope,'prometheus',{...input,kind:'historical_telemetry_health'},rows,rows.length>=120);
  }
}
