import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Pool} from 'pg';
import {incidentDatabaseConfig} from '../src/config.ts';
import {IncidentRepository} from '../src/incidents/incidents.repository.ts';
import {manualIntake} from '../src/incidents/incidents.types.ts';
import {CoordinationRepository} from '../src/investigations/coordination.ts';
import type {InvestigationJob} from '../src/investigations/dispatch.ts';
import {BoxLifecycleRepository} from '../src/investigations/box.repository.ts';
import {SDKBoxProvider} from '../src/investigations/box.provider.ts';
import {boxExecutor} from '../src/investigations/box.lifecycle.ts';
import {evidenceRuntime} from '../src/evidence/evidence.runtime.ts';
import {EvidenceBackend} from '../src/evidence/evidence.backend.ts';
import type {EvidenceScope} from '../src/evidence/evidence.access.ts';

const backends={prometheus:'http://127.0.0.1:19090',loki:'http://127.0.0.1:13100',tempo:'http://127.0.0.1:13200'};
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;

async function storedEvidenceWindow():Promise<{start:Date;end:Date}> {
  const now=Date.now(),url=new URL('/loki/api/v1/query_range',backends.loki);
  url.searchParams.set('query','{service_name="payment"} | json | source="integration" | trace_id=~"[a-f0-9]{32}"');
  url.searchParams.set('start',String(BigInt(now-3*3600000)*1000000n));url.searchParams.set('end',String(BigInt(now)*1000000n));
  url.searchParams.set('direction','backward');url.searchParams.set('limit','100');
  const response=await fetch(url,{signal:AbortSignal.timeout(5000)});assert.equal(response.status,200,'Loki must be running for explicit hosted evidence acceptance');
  const body=object(await response.json()),results=object(body?.data)?.result;
  assert.equal(body?.status,'success');assert.ok(Array.isArray(results),'Expected stored Loki streams');
  const timestamps:bigint[]=[];
  for(const stream of results){const values=object(stream)?.values;if(!Array.isArray(values))continue;for(const pair of values){if(!Array.isArray(pair)||typeof pair[0]!=='string'||typeof pair[1]!=='string'||!/^\d+$/.test(pair[0]))continue;
    let row:Record<string,unknown>|undefined;try{row=object(JSON.parse(pair[1]));}catch{continue;}
    if(row?.service==='payment'&&row.source==='integration'&&typeof row.trace_id==='string'&&/^[a-f0-9]{32}$/.test(row.trace_id))timestamps.push(BigInt(pair[0]));
  }}
  assert.ok(timestamps.length,'No real Payment/integration trace-bearing log exists in the last three hours; run a commerce scenario first');
  timestamps.sort((a,b)=>a>b?-1:a<b?1:0);
  const backend=new EvidenceBackend(backends);
  // Find an actual stored window whose first ten log results support the exact
  // trace-discovery path used by the hosted probe. Never substitute fixture data.
  for(const at of timestamps.slice(0,10)){
    const time=Number(at/1000000n),start=new Date(time-5*60000),end=new Date(Math.min(now,time+5*60000));
    const scope:EvidenceScope={incidentId:randomUUID(),investigationId:randomUUID(),attempt:1,services:['payment'],source:'integration',window:{start,end}};
    try{
      const logs=await backend.logs(scope,{service:'payment',start,end,limit:10});
      const traceId=logs.data.map(row=>row.trace_id??row.traceId).find(value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value));
      if(typeof traceId!=='string')continue;
      const [metrics,trace]=await Promise.all([backend.metrics(scope,{service:'payment',start,end,kind:'request_errors'}),backend.trace(scope,{service:'payment',traceId})]);
      if(metrics.data.length&&trace.data.length)return {start,end};
    }catch{/* Try another real stored window; empty/missing evidence is never invented. */}
  }
  assert.fail('Stored Payment evidence lacks matching nonempty metrics/logs/traces for the hosted probe');
}

async function fixture(work:(pool:Pool,intake:IncidentRepository)=>Promise<void>) {
  const config=incidentDatabaseConfig(),name=`incident_system_incident_test_${randomUUID().replaceAll('-','')}`;
  const admin=new Pool({...config,database:'postgres',user:'postgres',password:process.env.INCIDENT_SYSTEM_DATABASE_ADMIN_PASSWORD,statement_timeout:30000,max:1});
  let created=false,pool:Pool|undefined;
  try{
    assert.match(config.user??'',/^[a-z_]+$/);await admin.query(`CREATE DATABASE "${name}" OWNER "${config.user}"`);created=true;
    await admin.query(`REVOKE ALL ON DATABASE "${name}" FROM PUBLIC`);
    execFileSync('bin/tern',['migrate','-c','apps/incident/tern.conf','-m','apps/incident/src/incidents/migrations'],{env:{...process.env,INCIDENT_SYSTEM_INCIDENT_DATABASE_NAME:name},stdio:'pipe'});
    pool=new Pool({...config,database:name,max:8});await work(pool,new IncidentRepository(pool));
  }finally{
    // A failed hosted check must never discard its only remote-resource owner.
    let retain=false;
    if(pool){try{const pending=await pool.query<{count:number}>("SELECT count(*)::int AS count FROM incidents.investigation_boxes WHERE state<>'deleted'");retain=(pending.rows[0]?.count??0)>0;}catch{retain=true;}}
    await pool?.end();
    if(retain)console.error(`Hosted evidence cleanup is unconfirmed; ownership retained in database ${name}`);
    else if(created)await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
  }
}

test('Hosted Box retrieves real scoped telemetry and copied runbooks through authenticated local evidence access',{
  skip:process.env.INCIDENT_SYSTEM_EVIDENCE_HOSTED_CHECK!=='true',timeout:240000,
},async()=>{
  const key=process.env.INCIDENT_SYSTEM_BOX_API_KEY,origin=process.env.INCIDENT_SYSTEM_INCIDENT_EVIDENCE_PUBLIC_URL;
  assert.ok(key,'Configure the private Box API key before explicit hosted evidence acceptance');
  assert.ok(origin,'Start a temporary evidence tunnel and configure its public HTTPS origin before hosted acceptance');
  const publicURL=new URL(origin);assert.equal(publicURL.protocol,'https:');assert.equal(publicURL.origin,origin);
  const window=await storedEvidenceWindow();
  await fixture(async(pool,intake)=>{
    const [incident]=await intake.receive([manualIntake({summary:'Payment requests failed during the observed window',services:['payment'],source:'integration',window:{start:window.start.toISOString(),end:window.end.toISOString()}},randomUUID())]);
    assert.ok(incident?.investigation_id);
    const coordinator=new CoordinationRepository(pool),resources=new BoxLifecycleRepository(pool);
    const jobs=await pool.query<{payload:InvestigationJob}>('SELECT payload FROM incidents.investigation_outbox');
    assert.equal(jobs.rows.length,1);const job=jobs.rows[0]!.payload;
    await coordinator.receive(job,createHash('sha256').update(JSON.stringify(job)).digest('hex'));
    const claim=await coordinator.claim(120);assert.ok(claim);
    const runtime=evidenceRuntime(pool,{origin,backends}),provider=new SDKBoxProvider(key);
    let token:string|undefined;
    const issue=runtime.access.issue.bind(runtime.access);
    runtime.access.issue=async(...args:Parameters<typeof issue>)=>{const result=await issue(...args);token=result.token;return result;};
    const controller=new AbortController();
    let heartbeat:ReturnType<typeof setInterval>|undefined,deadline:ReturnType<typeof setTimeout>|undefined;
    try{
      await new Promise<void>((resolve,reject)=>{runtime.server.once('error',reject);runtime.server.listen(13005,'127.0.0.1',resolve);});
      heartbeat=setInterval(()=>{void coordinator.heartbeat(claim).then(owned=>{if(!owned)controller.abort();},()=>controller.abort());},2000);
      deadline=setTimeout(()=>controller.abort(),120000);
      await boxExecutor(resources,provider,runtime)(await coordinator.readScope(claim),controller.signal,claim);
      assert.equal(await coordinator.finish(claim,'evidence'),true);
      const row=(await pool.query<{state:string;box_id:string;evidence_result:{version:number;runbooks:number;metrics:boolean;logs:boolean;traces:boolean;denialsVerified:boolean}}>('SELECT state,box_id,evidence_result FROM incidents.investigation_boxes WHERE claim_token=$1',[claim.token])).rows[0];
      assert.ok(row);assert.equal(row.state,'deleted');assert.ok(row.box_id);
      assert.equal(row.evidence_result.version,1);assert.ok(row.evidence_result.runbooks>=1);
      assert.equal(row.evidence_result.metrics,true);assert.equal(row.evidence_result.logs,true);assert.equal(row.evidence_result.traces,true);assert.equal(row.evidence_result.denialsVerified,true);
      assert.equal((await intake.investigation(claim.investigationId))?.status,'awaiting_agent');
      assert.ok(token);assert.equal(await runtime.access.authenticate(claim.investigationId,token),null,'Finished evidence credential must be revoked');
      const credentialRows=await pool.query<{token_hash:string;revoked_at:Date|null}>('SELECT * FROM incidents.evidence_credentials');
      assert.equal(credentialRows.rows.length,1);assert.match(credentialRows.rows[0]!.token_hash,/^[a-f0-9]{64}$/);assert.ok(credentialRows.rows[0]!.revoked_at);
      assert.equal(JSON.stringify(credentialRows.rows).includes(token),false,'Plaintext scoped token must not persist in credential rows');
      assert.equal(JSON.stringify(row).includes(token),false,'Plaintext scoped token must not be exported in saved probe results');
      assert.equal(JSON.stringify(row).includes(key),false,'Provider credential must not become an evidence result');
    }finally{
      controller.abort();if(heartbeat)clearInterval(heartbeat);if(deadline)clearTimeout(deadline);
      if(runtime.server.listening){runtime.server.closeAllConnections();await new Promise<void>(resolve=>runtime.server.close(()=>resolve()));}
    }
  });
});
