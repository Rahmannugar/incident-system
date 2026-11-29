import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import type {Server} from 'node:http';
import {join} from 'node:path';
import {test} from 'node:test';
import {Pool} from 'pg';
import {incidentDatabaseConfig} from '../src/config.ts';
import {IncidentRepository} from '../src/incidents/incidents.repository.ts';
import {incidentServer} from '../src/incidents/incidents.http.ts';
import {manualIntake} from '../src/incidents/incidents.types.ts';
import {CoordinationRepository} from '../src/investigations/coordination.ts';
import type {InvestigationJob} from '../src/investigations/dispatch.ts';
import {BoxLifecycleRepository} from '../src/investigations/box.repository.ts';
import {SDKBoxProvider} from '../src/investigations/box.provider.ts';
import {boxExecutor} from '../src/investigations/box.lifecycle.ts';
import {EvidenceBackend} from '../src/evidence/evidence.backend.ts';
import {evidenceRuntime} from '../src/evidence/evidence.runtime.ts';
import type {EvidenceScope} from '../src/evidence/evidence.access.ts';
import {ReportRepository,type ReportRead} from '../src/reports/report.repository.ts';

const backends={prometheus:'http://127.0.0.1:19090',loki:'http://127.0.0.1:13100',tempo:'http://127.0.0.1:13200'};
type ScenarioName='payment-timeout'|'outbox-delay';
interface Scenario {name:ScenarioName;input:unknown;endedAt:number;control:string}
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;

async function scenarios():Promise<Scenario[]>{
  const base='local/runtime/scenarios',latest=new Map<ScenarioName,Scenario>();
  for(const entry of await readdir(base,{withFileTypes:true})){
    if(!entry.isDirectory())continue;
    let input:unknown,truth:Record<string,unknown>|undefined;
    try{
      input=JSON.parse(await readFile(join(base,entry.name,'incident-input.json'),'utf8')) as unknown;
      truth=object(JSON.parse(await readFile(join(base,entry.name,'ground-truth.json'),'utf8')));
    }catch{continue;}
    if(!truth)continue;
    const name=truth.scenario;
    if((name!=='payment-timeout'&&name!=='outbox-delay')||truth.status!=='reset_verified'||typeof truth.ended_at!=='string'||typeof truth.control!=='string')continue;
    const endedAt=Date.parse(truth.ended_at);if(!Number.isFinite(endedAt))continue;
    // Validate and retain only neutral intake fields. Private control information
    // is used exclusively by this test after execution, never as agent input.
    try{manualIntake(input,randomUUID());}catch{continue;}
    const previous=latest.get(name);if(!previous||previous.endedAt<endedAt)latest.set(name,{name,input,endedAt,control:truth.control});
  }
  const result=[latest.get('payment-timeout'),latest.get('outbox-delay')];
  assert.ok(result.every(Boolean),'Run and reset both agreed scenarios before explicit hosted agent acceptance');
  return result as Scenario[];
}
async function listen(server:Server,port=0):Promise<number>{
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  const address=server.address();assert.ok(address&&typeof address!=='string');return address.port;
}
async function close(server:Server){
  if(!server.listening)return;server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
}
async function fixture(work:(pool:Pool,intake:IncidentRepository)=>Promise<void>){
  const config=incidentDatabaseConfig(),name=`incident_system_incident_test_${randomUUID().replaceAll('-','')}`;
  const admin=new Pool({...config,user:'postgres',database:'postgres',password:process.env.INCIDENT_SYSTEM_DATABASE_ADMIN_PASSWORD,statement_timeout:30000,max:1});
  let created=false,pool:Pool|undefined;
  try{
    assert.match(config.user??'',/^[a-z_]+$/);
    await admin.query(`CREATE DATABASE "${name}" OWNER "${config.user}"`);created=true;
    await admin.query(`REVOKE ALL ON DATABASE "${name}" FROM PUBLIC`);
    execFileSync('bin/tern',['migrate','-c','apps/incident/tern.conf','-m','apps/incident/src/incidents/migrations'],{env:{...process.env,INCIDENT_SYSTEM_INCIDENT_DATABASE_NAME:name},stdio:'pipe'});
    pool=new Pool({...config,database:name,max:10});await work(pool,new IncidentRepository(pool));
  }finally{
    let retain=false;
    if(pool){try{const pending=await pool.query<{count:number}>("SELECT count(*)::int AS count FROM incidents.investigation_boxes WHERE state<>'deleted'");retain=(pending.rows[0]?.count??0)>0;}catch{retain=true;}}
    await pool?.end();
    if(retain)console.error(`Hosted agent cleanup is unconfirmed; ownership retained in database ${name}`);
    else if(created)await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
  }
}
function evaluation(scenario:Scenario,stored:ReportRead){
  const prose=[stored.report.summary,...stored.report.timeline.map(item=>item.description),...stored.report.observations.map(item=>item.statement),...stored.report.findings.map(item=>item.statement),...(stored.report.likely_cause?[stored.report.likely_cause.statement]:[]),...stored.report.alternatives.map(item=>item.statement),...stored.report.limitations];
  const text=prose.join(' ').toLowerCase();
  const controlMatchesScenario=scenario.name==='payment-timeout'?/exclusive lock/i.test(scenario.control):/publication eligibility/i.test(scenario.control);
  assert.equal(controlMatchesScenario,true,'Private control must match the agreed scenario being evaluated');
  const boundary=scenario.name==='payment-timeout'
    ? /payment/.test(text)&&/timeout|timed? out|deadline|storage|database|rpc|dependency/.test(text)
    : /order|notification/.test(text)&&/outbox|backlog|publish|queue/.test(text)&&/\b(?:delay(?:ed|s)?|pending|age|stall(?:ed)?)\b/.test(text);
  return {scenario:scenario.name,observedBoundaryAddressed:boundary,limitationsRecorded:stored.report.limitations.length>0,evidenceCited:stored.report.observations.length>0,confidence:stored.report.confidence,assessment:'Checks observable failure boundaries and uncertainty; does not require the hidden injected mechanism'};
}

test('Built-in Codex investigates selected retained scenarios and exposes durable evidence-backed reports',{skip:process.env.INCIDENT_SYSTEM_AGENT_HOSTED_CHECK!=='true',timeout:300000},async()=>{
  const boxKey=process.env.INCIDENT_SYSTEM_BOX_API_KEY,openAIKey=process.env.INCIDENT_SYSTEM_OPENAI_API_KEY,model=process.env.INCIDENT_SYSTEM_OPENAI_MODEL,origin=process.env.INCIDENT_SYSTEM_INCIDENT_EVIDENCE_PUBLIC_URL;
  assert.ok(boxKey&&openAIKey&&model&&origin,'Configure private Box/OpenAI credentials, model and a live evidence HTTPS origin before explicit hosted agent acceptance');
  assert.equal(new URL(origin).protocol,'https:');assert.equal(new URL(origin).origin,origin);
  const all=await scenarios(),selected=process.env.INCIDENT_SYSTEM_AGENT_SCENARIO?all.filter(s=>s.name===process.env.INCIDENT_SYSTEM_AGENT_SCENARIO):all,backend=new EvidenceBackend(backends);
  assert.ok(selected.length,'Unsupported hosted scenario selection');
  for(const scenario of selected){
    const input=manualIntake(scenario.input,randomUUID()),service=input.services.includes('payment')?'payment':'order';
    const scope:EvidenceScope={incidentId:randomUUID(),investigationId:randomUUID(),attempt:1,services:input.services,source:input.source,window:{start:input.start,end:input.end}};
    const [logs,metrics]=await Promise.all([backend.logs(scope,{service,start:input.start,end:input.end,limit:10}),backend.metrics(scope,{service,start:input.start,end:input.end,kind:scenario.name==='payment-timeout'?'request_errors':'outbox_age'})]);
    assert.ok(logs.data.length&&metrics.data.length,'Retained scenario telemetry is unavailable; rerun the agreed scenarios before spending model usage');
  }
  await fixture(async(pool,intake)=>{
    const assignments=new Map<string,Scenario>();
    for(const scenario of selected){const [row]=await intake.receive([manualIntake(scenario.input,randomUUID())]);assert.ok(row?.investigation_id);assignments.set(row.investigation_id,scenario);}
    const coordinator=new CoordinationRepository(pool),resources=new BoxLifecycleRepository(pool),reports=new ReportRepository(pool);
    const jobs=await pool.query<{payload:InvestigationJob}>('SELECT payload FROM incidents.investigation_outbox');
    for(const {payload}of jobs.rows)await coordinator.receive(payload,createHash('sha256').update(JSON.stringify(payload)).digest('hex'));
    const runtime=evidenceRuntime(pool,{origin,backends,redact:[boxKey,openAIKey]}),provider=new SDKBoxProvider(boxKey,{apiKey:openAIKey,model});
    const apiToken=randomUUID()+randomUUID(),webhookToken=randomUUID()+randomUUID(),api=incidentServer(intake,pool,{apiToken,webhookToken});
    const credentials:string[]=[];const issue=runtime.access.issue.bind(runtime.access);
    runtime.access.issue=async(...args:Parameters<typeof issue>)=>{const result=await issue(...args);credentials.push(result.token);return result;};
    try{
      await listen(runtime.server,13005);const apiPort=await listen(api);
      assert.equal((await fetch('http://127.0.0.1:13005/health/live',{signal:AbortSignal.timeout(2000)})).status,200,'Evidence listener must be ready; the Box evidence probe verifies public HTTPS before model execution');
      const claims=[];for(const _ of selected){const claim=await coordinator.claim(180);assert.ok(claim);claims.push(claim);}
      const outputDirectory=join('local/runtime/reports',randomUUID());await mkdir(outputDirectory,{recursive:true});
      const outcomes=await Promise.allSettled(claims.map(async claim=>{
        assert.ok(claim);const scenario=assignments.get(claim.investigationId);assert.ok(scenario);
        const controller=new AbortController(),heartbeat=setInterval(()=>{void coordinator.heartbeat(claim).then(owned=>{if(!owned)controller.abort();},()=>controller.abort());},2000),deadline=setTimeout(()=>controller.abort(),180000);
        try{
          await boxExecutor(resources,provider,{...runtime,agent:{model}})(await coordinator.readScope(claim),controller.signal,claim);
          assert.equal(await coordinator.finish(claim,'agent'),true);
          const stored=await reports.read(claim.investigationId);assert.ok(stored);
          assert.equal(stored.report.incident_id,claim.incidentId);assert.equal(stored.report.investigation_id,claim.investigationId);
          assert.equal((await intake.investigation(claim.investigationId))?.status,'succeeded');
          const resource=(await pool.query<{state:string}>('SELECT state FROM incidents.investigation_boxes WHERE claim_token=$1',[claim.token])).rows[0];assert.equal(resource?.state,'deleted');
          const apiURL=`http://127.0.0.1:${apiPort}/investigations/${claim.investigationId}/report`;
          assert.equal((await fetch(apiURL)).status,401);
          for(let attempt=0;attempt<2;attempt++){const response=await fetch(apiURL,{headers:{authorization:'Bearer '+apiToken}});assert.equal(response.status,200);const value=await response.json() as unknown;assert.deepEqual(object(value)?.report,stored.report);}
          const serialized=JSON.stringify(stored);for(const secret of [boxKey,openAIKey,...credentials])assert.equal(serialized.includes(secret),false,'Credentials must not enter report artifacts');
          const assessed=evaluation(scenario,stored);
          await writeFile(join(outputDirectory,scenario.name+'.json'),JSON.stringify({report:stored.report,model:stored.model,usage:stored.usage,evaluation:assessed},null,2)+'\n',{mode:0o600});
          assert.equal(assessed.observedBoundaryAddressed,true,'The report must address the observable scenario boundary');assert.equal(assessed.limitationsRecorded,true);assert.equal(assessed.evidenceCited,true);
        }finally{controller.abort();clearInterval(heartbeat);clearTimeout(deadline);}
      }));
      for(const outcome of outcomes)if(outcome.status==='rejected')throw outcome.reason;
      const remaining=await pool.query<{count:number}>('SELECT count(*)::int AS count FROM incidents.evidence_credentials WHERE revoked_at IS NULL');assert.equal(remaining.rows[0]?.count,0);
    }finally{await close(runtime.server);await close(api);}
  });
});
