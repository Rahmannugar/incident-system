export interface EvidenceBundle {
  origin:string;
  token:string;
  investigationId:string;
  services:readonly string[];
  window:{start:string;end:string};
  runbooks:readonly {path:string;content:string;sha256:string}[];
}
export interface EvidenceProbeResult {
  version:1;
  runbooks:number;
  metrics:boolean;
  logs:boolean;
  traces:boolean;
  denialsVerified:true;
}
export function evidenceResult(value:unknown):value is EvidenceProbeResult {
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const row=value as Record<string,unknown>;
  return Object.keys(row).length===6&&row.version===1&&Number.isInteger(row.runbooks)&&Number(row.runbooks)>=0&&Number(row.runbooks)<=2&&typeof row.metrics==='boolean'&&typeof row.logs==='boolean'&&typeof row.traces==='boolean'&&row.denialsVerified===true;
}
export function evidenceOrigin(value:unknown):value is string {
  if(typeof value!=='string')return false;
  try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&url.pathname==='/'&&!url.search&&!url.hash&&url.hostname.includes('.')&&!/^[\d.]+$/.test(url.hostname)&&!url.hostname.endsWith('.localhost')&&url.hostname===url.hostname.toLowerCase();}catch{return false;}
}
export function evidenceBundle(value:unknown):value is EvidenceBundle {
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const row=value as Record<string,unknown>,window=row.window as Record<string,unknown>|undefined;
  return evidenceOrigin(row.origin)&&typeof row.token==='string'&&/^[A-Za-z0-9_-]{32,128}$/.test(row.token)&&typeof row.investigationId==='string'&&/^[0-9a-f-]{36}$/.test(row.investigationId)&&Array.isArray(row.services)&&row.services.length>0&&row.services.length<=6&&row.services.every(s=>['gateway','identity','order','inventory','payment','notification'].includes(s))&&!!window&&typeof window.start==='string'&&typeof window.end==='string'&&Number.isFinite(Date.parse(window.start))&&Date.parse(String(window.end))>Date.parse(window.start)&&Array.isArray(row.runbooks)&&row.runbooks.length<=2&&row.runbooks.every(book=>book&&typeof book==='object'&&typeof book.path==='string'&&/^runbooks\/[a-z-]+\.md$/.test(book.path)&&typeof book.content==='string'&&Buffer.byteLength(book.content)<=32768&&typeof book.sha256==='string'&&/^[0-9a-f]{64}$/.test(book.sha256));
}

// Fixed probe code treats retrieved JSON/source/runbooks as data, never commands.
export const evidenceProbeSource=String.raw`'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
(async()=>{
 const bundle=JSON.parse(fs.readFileSync('/workspace/home/evidence-access.json','utf8'));
 const prefix='/investigations/'+bundle.investigationId+'/evidence/';
 const headers={authorization:'Bearer '+bundle.token,'ngrok-skip-browser-warning':'true'};
 async function request(path,authenticate=true){
  const response=await fetch(new URL(path,bundle.origin),{headers:authenticate?headers:{'ngrok-skip-browser-warning':'true'},redirect:'error',signal:AbortSignal.timeout(7000)});
  const chunks=[];let size=0;
  if(response.body){const reader=response.body.getReader();try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>32768)throw new Error('Evidence too large');chunks.push(Buffer.from(value));}}finally{await reader.cancel();}}
  let data;try{data=JSON.parse(Buffer.concat(chunks).toString());}catch{throw new Error('Invalid evidence JSON');}
  return {status:response.status,data:data.evidence??data};
 }
 const service=bundle.services.includes('payment')?'payment':bundle.services.includes('order')?'order':bundle.services[0];
 const query=new URLSearchParams({service,start:bundle.window.start,end:bundle.window.end});
 const manifest=await request(prefix+'manifest');if(manifest.status!==200)throw new Error('Manifest unavailable');
 fs.mkdirSync('/workspace/home/evidence',{recursive:true});
 fs.writeFileSync('/workspace/home/evidence/manifest.json',JSON.stringify(manifest.data));
 for(const book of bundle.runbooks){
  const content=fs.readFileSync('/workspace/home/'+book.path,'utf8');
  if(crypto.createHash('sha256').update(content).digest('hex')!==book.sha256)throw new Error('Runbook identity mismatch');
 }
 const scopedServices=[];
 let traces=false;
 fs.mkdirSync('/workspace/home/evidence/services',{recursive:true});
 for(const name of bundle.services){
  const range=new URLSearchParams({service:name,start:bundle.window.start,end:bundle.window.end});
  const logs=await request(prefix+'logs?'+range+'&limit=30');
  const metrics=await request(prefix+'metrics?'+range+'&kind=request_errors');
  const health=await request(prefix+'health?service='+name);
  if(logs.status!==200||metrics.status!==200||health.status!==200)throw new Error('Evidence unavailable');
  const data={service:name,logs:'services/'+name+'-logs.json',metrics:'services/'+name+'-metrics.json',health:'services/'+name+'-health.json'};
  fs.writeFileSync('/workspace/home/evidence/'+data.logs,JSON.stringify(logs.data));
  fs.writeFileSync('/workspace/home/evidence/'+data.metrics,JSON.stringify(metrics.data));
  fs.writeFileSync('/workspace/home/evidence/'+data.health,JSON.stringify(health.data));
  if(name===service){
   fs.writeFileSync('/workspace/home/evidence/logs.json',JSON.stringify(logs.data));
   fs.writeFileSync('/workspace/home/evidence/metrics.json',JSON.stringify(metrics.data));
   fs.writeFileSync('/workspace/home/evidence/health.json',JSON.stringify(health.data));
  }
  if(['order','payment'].includes(name))for(const kind of ['outbox_depth','outbox_age']){const view=await request(prefix+'metrics?'+range+'&kind='+kind);if(view.status===200)data[kind]=view.data;}
  const match=JSON.stringify(logs.data).match(/"(?:trace_id|traceId)":"([a-f0-9]{32})"/);
  if(match){const trace=await request(prefix+'traces/'+match[1]+'?service='+name);if(trace.status===200){data.trace='services/'+name+'-trace.json';fs.writeFileSync('/workspace/home/evidence/'+data.trace,JSON.stringify(trace.data));if(name===service)fs.writeFileSync('/workspace/home/evidence/trace.json',JSON.stringify(trace.data));traces=true;}}
  scopedServices.push(data);
 }
 fs.writeFileSync('/workspace/home/evidence/services.json',JSON.stringify(scopedServices));
 const docs=manifest.data.documents??manifest.data.manifest?.documents??[];
 const sources=[];let primarySource=false;
 fs.mkdirSync('/workspace/home/evidence/sources',{recursive:true});
 for(const source of docs.filter(d=>d.kind==='source')){
  const result=await request(prefix+'source?'+new URLSearchParams({path:source.path}));if(result.status!==200)throw new Error('Source unavailable');
  const file='sources/'+sources.length+'.json';fs.writeFileSync('/workspace/home/evidence/'+file,JSON.stringify(result.data));sources.push({path:source.path,file,ref:source.ref});
  if(!primarySource&&source.services?.includes(service)){fs.writeFileSync('/workspace/home/evidence/source.json',JSON.stringify(result.data));primarySource=true;}
 }
 fs.writeFileSync('/workspace/home/evidence/sources.json',JSON.stringify(sources));
 const foreign=prefix.replace(bundle.investigationId,crypto.randomUUID());
 const denied=[await request(foreign+'manifest'),await request(prefix+'manifest',false),await request(prefix+'source?path=.env'),await request(prefix+'metrics?'+query+'&kind=request_errors&query=up'),await request(prefix+'logs?'+new URLSearchParams({service,start:new Date(Date.parse(bundle.window.start)-1).toISOString(),end:bundle.window.end}))];
 if(denied.some(r=>![400,401,403,404].includes(r.status)))throw new Error('Evidence boundary failed');
 const result={version:1,runbooks:bundle.runbooks.length,metrics:true,logs:true,traces,denialsVerified:true};
 fs.writeFileSync('/workspace/home/evidence-result.json',JSON.stringify(result));
})().catch(()=>{process.exitCode=1;});
`;
