import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Pool} from 'pg';
import {incidentDatabaseConfig} from '../src/config.ts';
import {IncidentRepository} from '../src/incidents/incidents.repository.ts';
import {manualIntake} from '../src/incidents/incidents.types.ts';
import {CoordinationRepository,type Claim} from '../src/investigations/coordination.ts';
import type {InvestigationJob} from '../src/investigations/dispatch.ts';
import {BoxLifecycleRepository} from '../src/investigations/box.repository.ts';
import {EvidenceAccessRepository} from '../src/evidence/evidence.access.ts';
import {ReportRepository,ReportConflict,type ReportExecutionMetadata} from '../src/reports/report.repository.ts';
import {ReportValidationError,type InvestigationReport,type ReportScope} from '../src/reports/report.types.ts';

async function fixture(work:(pool:Pool,intake:IncidentRepository)=>Promise<void>){
  const config=incidentDatabaseConfig(),name=`incident_system_incident_test_${randomUUID().replaceAll('-','')}`;
  const admin=new Pool({...config,user:'postgres',database:'postgres',password:process.env.INCIDENT_SYSTEM_DATABASE_ADMIN_PASSWORD,statement_timeout:30000,max:1});
  let created=false,pool:Pool|undefined;
  try{
    assert.match(config.user??'',/^[a-z_]+$/);
    await admin.query(`CREATE DATABASE "${name}" OWNER "${config.user}"`);created=true;
    await admin.query(`REVOKE ALL ON DATABASE "${name}" FROM PUBLIC`);
    execFileSync('bin/tern',['migrate','-c','apps/incident/tern.conf','-m','apps/incident/src/incidents/migrations'],{env:{...process.env,INCIDENT_SYSTEM_INCIDENT_DATABASE_NAME:name},stdio:'pipe'});
    pool=new Pool({...config,database:name,max:8});await work(pool,new IncidentRepository(pool));
  }finally{await pool?.end();if(created)await admin.query(`DROP DATABASE "${name}"`);await admin.end();}
}
async function seed(pool:Pool,intake:IncidentRepository,count=1){
  const now=Date.now();
  for(let i=0;i<count;i++)await intake.receive([manualIntake({summary:'Payment requests failed during the observed window',services:['payment'],source:'integration',window:{start:new Date(now-90000).toISOString(),end:new Date(now-30000).toISOString()}},randomUUID())]);
  const coordinator=new CoordinationRepository(pool);
  const jobs=await pool.query<{payload:InvestigationJob}>('SELECT payload FROM incidents.investigation_outbox');
  for(const {payload}of jobs.rows)await coordinator.receive(payload,createHash('sha256').update(JSON.stringify(payload)).digest('hex'));
  return coordinator;
}
const execution:ReportExecutionMetadata={model:'gpt-5.4-mini',usage:{input_tokens:1200,output_tokens:450,tool_calls:3}};
const hash=createHash('sha256').update('Local evidence fixture: a Payment retrieval timed out').digest('hex');
const reference={id:`loki:${hash}`,kind:'loki' as const,sha256:hash};
function report(scope:ReportScope):InvestigationReport{
  const evidence_refs=[reference.id];
  return {version:1,incident_id:scope.incidentId,investigation_id:scope.investigationId,services:[...scope.services],window:{start:scope.window.start.toISOString(),end:scope.window.end.toISOString()},summary:'Payment retrieval errors were observed; the underlying cause is not established.',timeline:[{at:scope.window.start.toISOString(),description:'A Payment retrieval timed out.',evidence_refs}],observations:[{statement:'The observed Payment retrieval returned a timeout.',evidence_refs}],findings:[{statement:'The evidence establishes a retrieval failure boundary.',evidence_refs}],likely_cause:null,alternatives:[],confidence:'low',limitations:['The available observation does not establish the underlying database or transport cause.'],follow_up:['Inspect scoped dependency evidence before assigning a cause.']};
}
async function ready(pool:Pool,coordinator:CoordinationRepository){
  const claim=await coordinator.claim(120);assert.ok(claim);
  const boxes=new BoxLifecycleRepository(pool),access=new EvidenceAccessRepository(pool),reports=new ReportRepository(pool);
  const credential=await access.issue(claim);
  // These are explicit local persistence fixtures, not hosted Box/model evidence.
  await boxes.reserve(claim);assert.equal(await boxes.beginCreate(claim.token),true);
  assert.equal(await boxes.recordCreated(claim.token,`fixture-box-${claim.token}`),true);
  assert.equal(await boxes.recordProbe(claim.token,{marker:claim.token,nodeVersion:'v22.22.0',outboundStatus:200,timeoutVerified:true}),true);
  assert.equal(await access.recordResult(claim,{version:1,runbooks:1,metrics:true,logs:true,traces:true,denialsVerified:true}),true);
  await reports.recordReferences(credential.scope,[reference]);
  return {claim,boxes,access,reports,scope:credential.scope,credential};
}
async function expire(pool:Pool,claim:Claim){
  await pool.query("UPDATE incidents.investigations SET lease_until=now()-interval '1 second',run_deadline=now()-interval '1 second' WHERE id=$1",[claim.investigationId]);
}

test('Reports validate scope and issued evidence, preserve immutable duplicates and reject stale submissions',{timeout:30000},async()=>{
  await fixture(async(pool,intake)=>{
    const coordinator=await seed(pool,intake),owned=await ready(pool,coordinator),valid=report(owned.scope);
    const observed={...execution,usage:{...execution.usage,input_tokens:548547}};
    valid.timeline.push({...valid.timeline[0]!,at:owned.scope.window.end.toISOString(),description:'The scoped observation window ended.'});
    const invalids:unknown[]=[
      {...valid,extra:'unrecognised'},
      {...valid,investigation_id:randomUUID()},
      {...valid,window:{...valid.window,start:new Date(owned.scope.window.start.getTime()-1).toISOString()}},
      {...valid,observations:[{statement:'Unsupported evidence identity',evidence_refs:[`loki:${'f'.repeat(64)}`]}]},
      {...valid,summary:'Bearer secret_token_value_must_never_be_stored'},
      {...valid,confidence:'high',likely_cause:null},
      {...valid,timeline:[{...valid.timeline[0]!,at:new Date(owned.scope.window.end.getTime()+1).toISOString()}]},
    ];
    for(const invalid of invalids)await assert.rejects(owned.reports.submit(owned.scope,invalid,execution),ReportValidationError);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM incidents.investigation_reports')).rows[0].count,0);
    await assert.rejects(owned.reports.submit({...owned.scope,incidentId:randomUUID()},valid,execution),ReportConflict);
    const submissions=await Promise.all([owned.reports.submit(owned.scope,{...valid,timeline:[...valid.timeline].reverse()},observed),owned.reports.submit(owned.scope,valid,observed)]);
    assert.equal(submissions.filter(result=>result.duplicate).length,1,'Concurrent identical submissions persist one immutable report');
    const stored=await owned.reports.read(owned.claim.investigationId);assert.ok(stored);
    assert.deepEqual(stored.report,valid);assert.deepEqual(stored.usage,observed.usage);assert.equal(stored.model,execution.model);assert.equal(stored.attempt,1);
    assert.equal(Object.hasOwn(stored,'claim_token'),false);
    await assert.rejects(owned.reports.submit(owned.scope,{...valid,summary:'A changed submission must not overwrite the original.'},execution),ReportConflict);
    assert.equal(await coordinator.finish(owned.claim,'agent'),false,'A durable report cannot complete before confirmed Box deletion');
    await owned.access.revoke(owned.claim);
    await assert.rejects(owned.reports.submit(owned.scope,valid,execution),ReportConflict);
    assert.deepEqual((await owned.reports.read(owned.claim.investigationId))?.report,valid,'Revoked or conflicting submissions preserve the stored report');
    await owned.boxes.markDeleted(owned.claim.token);
    assert.equal(await coordinator.finish(owned.claim,'agent'),true);
    assert.equal((await intake.investigation(owned.claim.investigationId))?.status,'succeeded');
    await assert.rejects(owned.reports.submit(owned.scope,valid,execution),ReportConflict);
  });
});

test('Persisted reports survive worker expiry and complete only after their original Box is deleted',{timeout:30000},async()=>{
  await fixture(async(pool,intake)=>{
    const coordinator=await seed(pool,intake),owned=await ready(pool,coordinator),valid=report(owned.scope);
    await owned.reports.submit(owned.scope,valid,execution);
    await expire(pool,owned.claim);
    assert.equal(await coordinator.claim(120),undefined,'A persisted report must not dispatch a replacement agent after worker expiry');
    await assert.rejects(owned.reports.submit(owned.scope,valid,execution),ReportConflict,'Expired work cannot mutate its immutable report');
    await seed(pool,intake,3);
    const next=await coordinator.claim(120),third=await coordinator.claim(120);assert.ok(next);assert.ok(third);
    assert.notEqual(next.investigationId,owned.claim.investigationId);assert.notEqual(third.investigationId,owned.claim.investigationId);
    assert.equal(await coordinator.claim(120),undefined,'The unfinished original Box retains one of the three shared slots');
    await owned.boxes.markDeleted(owned.claim.token);
    const freshCoordinator=new CoordinationRepository(pool),last=await freshCoordinator.claim(120);
    assert.ok(last);assert.notEqual(last.investigationId,owned.claim.investigationId,'Recovered durable reports are finalized, not re-investigated');
    const recovered=await intake.investigation(owned.claim.investigationId);
    assert.equal(recovered?.status,'succeeded');assert.equal(recovered?.attempt_count,1);
    const attempt=(await pool.query('SELECT status FROM incidents.investigation_attempts WHERE claim_token=$1',[owned.claim.token])).rows[0];assert.equal(attempt.status,'agent_completed');
    assert.deepEqual((await new ReportRepository(pool).read(owned.claim.investigationId))?.report,valid);
    await coordinator.fail(next,'worker_stopped');await coordinator.fail(third,'worker_stopped');await coordinator.fail(last,'worker_stopped');
  });
});
