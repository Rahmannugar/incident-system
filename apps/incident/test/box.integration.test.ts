import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Pool} from 'pg';
import {incidentDatabaseConfig} from '../src/config.ts';
import {IncidentRepository} from '../src/incidents/incidents.repository.ts';
import {manualIntake} from '../src/incidents/incidents.types.ts';
import {CoordinationRepository, type Claim} from '../src/investigations/coordination.ts';
import type {InvestigationJob} from '../src/investigations/dispatch.ts';
import {BoxLifecycleRepository} from '../src/investigations/box.repository.ts';
import {SDKBoxProvider} from '../src/investigations/box.provider.ts';
import {boxExecutor} from '../src/investigations/box.lifecycle.ts';

async function fixture(work:(db:Pool,intake:IncidentRepository)=>Promise<void>,hosted=false) {
  const config=incidentDatabaseConfig(),name=`incident_system_incident_test_${randomUUID().replaceAll('-','')}`;
  const admin=new Pool({...config,user:'postgres',database:'postgres',password:process.env.INCIDENT_SYSTEM_DATABASE_ADMIN_PASSWORD,statement_timeout:30000,max:1});
  let created=false,pool:Pool|undefined;
  try {
    assert.match(config.user??'',/^[a-z_]+$/);
    await admin.query(`CREATE DATABASE "${name}" OWNER "${config.user}"`);created=true;
    await admin.query(`REVOKE ALL ON DATABASE "${name}" FROM PUBLIC`);
    execFileSync('bin/tern',['migrate','-c','apps/incident/tern.conf','-m','apps/incident/src/incidents/migrations'],{env:{...process.env,INCIDENT_SYSTEM_INCIDENT_DATABASE_NAME:name},stdio:'pipe'});
    pool=new Pool({...config,database:name,max:8});
    await work(pool,new IncidentRepository(pool));
  } finally {
    // Never discard the only durable ownership record for an unconfirmed hosted resource.
    let retain=false;
    if(hosted&&pool){
      const pending=await pool.query<{count:number}>("SELECT count(*)::int AS count FROM incidents.investigation_boxes WHERE state<>'deleted'");
      retain=(pending.rows[0]?.count??0)>0;
    }
    await pool?.end();
    if(retain)console.error(`Hosted Box cleanup is unconfirmed; ownership retained in database ${name}`);
    else if(created)await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
  }
}
async function seed(db:Pool,intake:IncidentRepository,count:number) {
  const now=Date.now();
  for(let i=0;i<count;i++)await intake.receive([manualIntake({summary:'Requests failed during the observed window',services:['payment'],source:'integration',window:{start:new Date(now-60000).toISOString(),end:new Date(now).toISOString()}},randomUUID())]);
  const jobs=await db.query<{payload:InvestigationJob}>('SELECT payload FROM incidents.investigation_outbox');
  const coordinator=new CoordinationRepository(db);
  for(const {payload} of jobs.rows)await coordinator.receive(payload,createHash('sha256').update(JSON.stringify(payload)).digest('hex'));
  return coordinator;
}
async function claim(repository:CoordinationRepository) {
  const value=await repository.claim(120);assert.ok(value);return value;
}
async function expire(db:Pool,value:Claim) {
  await db.query("UPDATE incidents.investigations SET lease_until=now()-interval '1 second',run_deadline=now()-interval '1 second' WHERE id=$1",[value.investigationId]);
}
const probe=(marker:string)=>({marker,nodeVersion:'v22.22.0',outboundStatus:200,timeoutVerified:true as const});

test('Unconfirmed remote resources retain shared slots and fence replacement attempts', {timeout:30000},async()=>{
  await fixture(async(db,intake)=>{
    const coordinator=await seed(db,intake,4),resources=new BoxLifecycleRepository(db);
    const first=await claim(coordinator),resource=await resources.reserve(first);
    assert.equal(await resources.beginCreate(first.token),true);
    assert.equal(await resources.beginCreate(first.token),false,'A single durable intent must never issue creation twice');
    await expire(db,first);
    const second=await claim(coordinator),third=await claim(coordinator);
    assert.notEqual(second.investigationId,first.investigationId,'An uncertain remote creation must block its replacement');
    assert.equal(await coordinator.claim(120),undefined,'An orphan resource and two active claims consume the three deployment slots');
    assert.equal(await coordinator.finish(first,'box'),false,'Expired ownership cannot report Box completion');
    assert.equal(await resources.recordCreated(first.token,'fixture-box-one'),true,'Late create responses remain attached to the original attempt');
    assert.equal(await resources.markCleanupError(first.token,'delete_failed'),true);
    assert.equal(await coordinator.claim(120),undefined,'A failed cleanup must not free a remote-execution slot');
    const pending=await resources.pendingCleanup();
    assert.ok(pending.some(row=>row.token===first.token&&row.name===resource.name&&row.boxId==='fixture-box-one'));
    assert.equal(await resources.markDeleted(first.token),true);
    await db.query('UPDATE incidents.investigations SET available_at=now() WHERE id=$1',[first.investigationId]);
    const replacement=await claim(coordinator);
    assert.equal(replacement.investigationId,first.investigationId);
    assert.notEqual(replacement.token,first.token);
    const fresh=await resources.reserve(replacement);
    assert.notEqual(fresh.name,resource.name,'A new attempt owns a different provider identity');
    assert.equal(await resources.beginCreate(first.token),false,'The stale attempt cannot create after confirmed cleanup');
    assert.equal(await resources.recordCreated(first.token,'foreign-box'),false,'A stale create response cannot revive a deleted resource');
    assert.equal(await coordinator.finish(replacement,'box'),false,'Creation/cleanup without a probe is not lifecycle completion');
    assert.equal(await resources.beginCreate(replacement.token),true);
    assert.equal(await resources.recordCreated(replacement.token,'fixture-box-two'),true);
    assert.equal(await resources.recordProbe(replacement.token,probe(replacement.token)),true);
    assert.equal(await coordinator.finish(replacement,'box'),false,'A recorded probe cannot finish before deletion is confirmed');
    assert.equal(await resources.markDeleted(replacement.token),true);
    assert.equal(await coordinator.finish(replacement,'box'),true);
    const result=await intake.investigation(first.investigationId);
    assert.equal(result?.status,'awaiting_evidence');
    assert.equal(await coordinator.finish(first,'box'),false);
    assert.equal(await coordinator.fail(second,'worker_stopped'),true);
    assert.equal(await coordinator.fail(third,'worker_stopped'),true);
  });
});


test('Hosted Box probes use isolated identities, bounded execution and confirmed deletion', {
  skip:process.env.INCIDENT_SYSTEM_BOX_HOSTED_CHECK!=='true',timeout:240000,
},async()=>{
  const key=process.env.INCIDENT_SYSTEM_BOX_API_KEY;
  assert.ok(key,'Set INCIDENT_SYSTEM_BOX_API_KEY in local .env before explicitly running hosted Box acceptance');
  await fixture(async(db,intake)=>{
    const coordinator=await seed(db,intake,2),resources=new BoxLifecycleRepository(db);
    const provider=new SDKBoxProvider(key),execute=boxExecutor(resources,provider);
    const claims=[await claim(coordinator),await claim(coordinator)];
    const outcomes=await Promise.allSettled(claims.map(async value=>{
      const controller=new AbortController();
      const heartbeat=setInterval(()=>{void coordinator.heartbeat(value).then(owned=>{if(!owned)controller.abort();},()=>controller.abort());},2000);
      const deadline=setTimeout(()=>controller.abort(),120000);
      try{
        const scope=await coordinator.readScope(value);
        await execute(scope,controller.signal,value);
        assert.equal(await coordinator.finish(value,'box'),true);
      }finally{clearInterval(heartbeat);clearTimeout(deadline);}
    }));
    for(const outcome of outcomes)if(outcome.status==='rejected')throw outcome.reason;
    const stored=await db.query<{claim_token:string;box_id:string;state:string;probe_result:{marker:string;nodeVersion:string;outboundStatus:number;timeoutVerified:boolean}}>(
      'SELECT claim_token,box_id,state,probe_result FROM incidents.investigation_boxes ORDER BY claim_token',
    );
    assert.equal(stored.rows.length,2);
    assert.equal(new Set(stored.rows.map(row=>row.box_id)).size,2,'Independent investigations must use different hosted Boxes');
    for(const row of stored.rows){
      assert.equal(row.state,'deleted','A lifecycle probe finishes only after confirmed resource deletion');
      assert.equal(row.probe_result.marker,row.claim_token,'Each Box must return its own persisted filesystem marker');
      assert.match(row.probe_result.nodeVersion,/^v\d+\.\d+\.\d+$/);
      assert.ok(row.probe_result.outboundStatus>=200&&row.probe_result.outboundStatus<400);
      assert.equal(row.probe_result.timeoutVerified,true,'Remote command timeout must be exercised inside the Box');
      assert.deepEqual(await provider.find({name:`incident-${row.claim_token}`,label:`is-${createHash('sha256').update(row.claim_token).digest('hex').slice(0,16)}`,marker:row.claim_token},AbortSignal.timeout(30000)),[],'Deleted Box must no longer be discoverable by its attempt identity');
    }
    const statuses=await db.query<{status:string}>('SELECT status FROM incidents.investigations');
    assert.ok(statuses.rows.every(row=>row.status==='awaiting_evidence'));
  },true);
});
