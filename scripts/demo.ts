import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { incidentDatabaseConfig } from '../apps/incident/src/config.ts';
import { serviceEnvironment, type ProcessRole } from './services.ts';
import {displayReports} from './demo-report.ts';
import {paymentTimeoutDiagnosis} from './scenarios.ts';
import type {InvestigationReport} from '../apps/incident/src/reports/report.types.ts';

const processes:ChildProcess[]=[];
const cancellation=new AbortController();
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{cancellation.abort();for(const child of processes)if(child.exitCode===null&&child.signalCode===null)child.kill(signal);});
function milestone(event:string,fields:Record<string,unknown>={}){console.log(JSON.stringify({event,...fields}));}
async function until<T>(read:()=>Promise<T|undefined>,description:string,timeout=240000):Promise<T>{
  const end=Date.now()+timeout;
  while(Date.now()<end){cancellation.signal.throwIfAborted();const value=await read();if(value!==undefined)return value;await delay(1000);}
  throw new Error(description);
}
async function run(cmd:string,args:string[],env=process.env){
  if(cmd!=='task'||args[0]!=='stop')cancellation.signal.throwIfAborted();
  const child=spawn(cmd,args,{stdio:'inherit',env});processes.push(child);
  await new Promise<void>((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error('Demonstration command failed')));});
}
async function start(role:ProcessRole,database:string){
  cancellation.signal.throwIfAborted();
  const child=spawn(process.execPath,['dist/scripts/services.js','incident',...(role==='publisher'?['publish']:role==='worker'?['work']:[])],{
    env:serviceEnvironment('incident',{INCIDENT_SYSTEM_INCIDENT_DATABASE_NAME:database},role),stdio:['ignore','pipe','pipe'],
  });processes.push(child);
  let buffer='';
  await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Incident process startup timed out')),15000);
    child.once('error',reject);child.once('exit',()=>{clearTimeout(timer);reject(new Error('Incident process exited during startup'));});
    child.stdout?.on('data',(value:Buffer)=>{
      buffer+=value.toString();if(buffer.length>131072)buffer=buffer.slice(-65536);
      const lines=buffer.split('\n');buffer=lines.pop()??'';
      for(const line of lines){let row:Record<string,unknown>;try{row=JSON.parse(line);}catch{continue;}
        if(['incident.started','worker.started','outbox.started'].includes(String(row.event))){clearTimeout(timer);resolve();}
        if(['investigation.agent_started','investigation.report_accepted','investigation.succeeded','investigation.attempt_incomplete'].includes(String(row.event)))milestone(String(row.event),{investigation_id:row.investigation_id,attempt:row.attempt,error_code:row.error_code});
      }
    });
    // Errors are reported by safe process exit categories; never print an inherited
    // environment or raw dependency response while diagnosing the demonstration.
    child.stderr?.on('data',()=>{});
  });
}
async function stopProcesses(){
  await Promise.all(processes.map(async child=>{
    if(child.exitCode!==null||child.signalCode!==null)return;
    const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));child.kill('SIGTERM');
    const timer=setTimeout(()=>child.kill('SIGKILL'),65000);try{await closed;}finally{clearTimeout(timer);}
  }));
}

async function main(){
  assert.ok(process.env.INCIDENT_SYSTEM_BOX_API_KEY&&process.env.INCIDENT_SYSTEM_OPENAI_API_KEY,'Configure private model and Box keys');
  assert.ok(process.env.INCIDENT_SYSTEM_INCIDENT_EVIDENCE_PUBLIC_URL,'Start the evidence HTTPS tunnel first');
  assert.equal(process.env.INCIDENT_SYSTEM_QSTASH_MODE,'local','This demonstration uses the real Docker QStash development server');
  const config=incidentDatabaseConfig(),database='incident_system_incident_demo_'+randomUUID().replaceAll('-','');
  let admin:Pool|undefined,pool:Pool|undefined,created=false,pending=false,completed=false;
  try{
    await run('docker',['compose','up','-d','--wait','postgres']);
    await run('docker',['compose','run','--rm','--no-deps','observability-storage']);
    await run('docker',['compose','--profile','observability','up','-d','tempo','loki','otel-collector','prometheus','grafana','qstash']);
    await run(process.execPath,['--experimental-strip-types','scripts/observability.ts','ready']);
    admin=new Pool({...config,user:'postgres',database:'postgres',password:process.env.INCIDENT_SYSTEM_DATABASE_ADMIN_PASSWORD,max:1});
    assert.match(config.user??'',/^[a-z_]+$/);
    await admin.query(`CREATE DATABASE "${database}" OWNER "${config.user}"`);created=true;
    await admin.query(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC`);
    execFileSync('bin/tern',['migrate','-c','apps/incident/tern.conf','-m','apps/incident/src/incidents/migrations'],{env:{...process.env,INCIDENT_SYSTEM_INCIDENT_DATABASE_NAME:database},stdio:'pipe'});
    pool=new Pool({...config,database,max:3});
    await start('server',database);await start('worker',database);await start('publisher',database);
    milestone('demo.ready',{api:'http://127.0.0.1:13003',scenario:'payment-timeout',qstash:'Docker-local',box:'hosted',agent:'Codex'});
    await run(process.execPath,['--experimental-strip-types','scripts/scenarios.ts','payment-timeout']);
    milestone('demo.fault_reset',{scenario:'payment-timeout'});
    const token=process.env.INCIDENT_SYSTEM_INCIDENT_API_TOKEN;assert.ok(token);
    const get=async(path:string,authenticated=true)=>fetch('http://127.0.0.1:13003'+path,{headers:authenticated?{authorization:'Bearer '+token}:{},signal:AbortSignal.timeout(4000)});
    const received=await until(async()=>{
      const response=await get('/incidents?limit=100');assert.equal(response.status,200);const body=await response.json() as {incidents:Record<string,unknown>[]};
      const values=body.incidents.filter(row=>row.source==='grafana'&&typeof row.investigation_id==='string');return values.length?values:undefined;
    },'Grafana did not create a persisted incident');
    await until(async()=>{const response=await get('/incidents?limit=100');assert.equal(response.status,200);const body=await response.json() as {incidents:Record<string,unknown>[]};const rows=body.incidents.filter(row=>row.source==='grafana'&&typeof row.investigation_id==='string');return rows.length&&rows.every(row=>row.status==='resolved')?true:undefined;},'Grafana resolution was not persisted');
    milestone('demo.grafana_received',{incidents:received.length});
    const reports:{incident_id:unknown;investigation_id:unknown;report:InvestigationReport;model:string;usage:unknown}[]=[];
    // There may be independent Gateway and Payment alerts. Each keeps its own
    // investigation; the worker enforces the normal shared three-slot limit.
    for(const incident of received){
      const id=incident.investigation_id;assert.equal(typeof id,'string');
      const result=await until(async()=>{
        const response=await get('/investigations/'+id);assert.equal(response.status,200);const state=await response.json() as {status:string;cleanup:{pending:number}};
        if(state.status==='failed')throw new Error('Investigation exhausted attempts');
        if(state.status!=='succeeded')return undefined;
        assert.equal(state.cleanup.pending,0);
        const report=await get('/investigations/'+id+'/report');assert.equal(report.status,200);
        const value=await report.json() as {report:InvestigationReport;model:string;usage:unknown};assert.ok(value.report.limitations.length);
        assert.equal((await get('/investigations/'+id+'/report',false)).status,401);
        return value;
      },'Investigation did not return a persisted report');
      reports.push({incident_id:incident.id,investigation_id:id,...result});
      milestone('demo.report',{investigation_id:id,model:result.model,confidence:result.report.confidence,summary:result.report.summary,usage:result.usage});
    }
    const facts=await pool.query<{incidents:number;published:number;receipts:number;reports:number;open_boxes:number;unrevoked:number}>(`SELECT
      (SELECT count(*)::int FROM incidents.incidents i JOIN incidents.investigations v ON v.incident_id=i.id WHERE i.source_kind='grafana') AS incidents,
      (SELECT count(*)::int FROM incidents.investigation_outbox WHERE published_at IS NOT NULL) AS published,
      (SELECT count(*)::int FROM incidents.investigation_inbox) AS receipts,
      (SELECT count(*)::int FROM incidents.investigation_reports) AS reports,
      (SELECT count(*)::int FROM incidents.investigation_boxes WHERE state<>'deleted') AS open_boxes,
      (SELECT count(*)::int FROM incidents.evidence_credentials WHERE revoked_at IS NULL) AS unrevoked`);
    const fact=facts.rows[0];assert.ok(fact);assert.ok(fact.incidents>0);assert.equal(fact.published,fact.incidents);assert.equal(fact.receipts,fact.incidents);assert.equal(fact.reports,fact.incidents);assert.equal(fact.open_boxes,0);assert.equal(fact.unrevoked,0);
    const directory='local/runtime/demonstrations/'+randomUUID();await mkdir(directory,{recursive:true,mode:0o700});
    const diagnosisVerified=reports.every(value=>paymentTimeoutDiagnosis(value.report));
    const artifact=JSON.stringify({scenario:'payment-timeout',qstash:'Docker-local',box:'hosted',diagnosis_verified:diagnosisVerified,facts:fact,reports},null,2);
    for(const key of [process.env.INCIDENT_SYSTEM_BOX_API_KEY,process.env.INCIDENT_SYSTEM_OPENAI_API_KEY,token])assert.equal(artifact.includes(key),false);
    await writeFile(directory+'/reports.json',artifact+'\n',{mode:0o600});
    milestone('demo.diagnosis_checked',{passed:diagnosisVerified,artifact:directory+'/reports.json'});
    if(!diagnosisVerified){displayReports(JSON.parse(artifact) as unknown,directory+'/reports.json');throw new Error('Report did not establish the observed blocking mechanism');}
    completed=true;
    milestone('demo.verified',{...fact,artifact:directory+'/reports.json'});
    displayReports(JSON.parse(artifact) as unknown,directory+'/reports.json');
  }finally{
    await stopProcesses();
    if(pool){try{const result=await pool.query<{count:number}>("SELECT count(*)::int AS count FROM incidents.investigation_boxes WHERE state<>'deleted'");pending=(result.rows[0]?.count??0)>0;}catch{pending=true;}finally{await pool.end();}}
    if(created&&!pending)await admin?.query(`DROP DATABASE "${database}"`);
    if(pending)milestone('demo.cleanup_pending',{database,message:'Resource ownership retained; inspect cleanup before removing this database'});
    await admin?.end();
    await run('task',['stop']);
    milestone('demo.stopped',{completed,retainedOwnership:pending});
  }
}
void main().catch(()=>{console.error('Incident demonstration did not complete; inspect safe progress events and retained ownership before retrying.');process.exitCode=1;});
