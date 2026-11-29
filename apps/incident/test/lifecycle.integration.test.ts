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
import {boxExecutor,recoverBoxes} from '../src/investigations/box.lifecycle.ts';
import {BoxProviderError,type BoxProvider,type ProviderResource} from '../src/investigations/box.provider.ts';
import {EvidenceAccessRepository,type EvidenceScope} from '../src/evidence/evidence.access.ts';
import {buildEvidenceCatalog} from '../src/evidence/evidence.catalog.ts';
import {ReportRepository} from '../src/reports/report.repository.ts';
import type {InvestigationReport} from '../src/reports/report.types.ts';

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
  const end=new Date(),start=new Date(end.getTime()-60000);
  for(let i=0;i<count;i++)await intake.receive([manualIntake({summary:'Payment reads failed during the observed window',services:['payment'],source:'integration',window:{start:start.toISOString(),end:end.toISOString()}},randomUUID())]);
  const coordinator=new CoordinationRepository(pool);
  for(const {payload}of(await pool.query<{payload:InvestigationJob}>('SELECT payload FROM incidents.investigation_outbox')).rows)await coordinator.receive(payload,createHash('sha256').update(JSON.stringify(payload)).digest('hex'));
  return coordinator;
}
const unused=async():Promise<never>=>{throw new Error('Unexpected provider operation');};
function provider(overrides:Partial<BoxProvider>):BoxProvider {
  return {create:unused,find:unused,probe:unused,evidence:unused,investigate:unused,submitReport:unused,delete:unused,...overrides};
}

test('Ambiguous creation retains its slot until discovered resource cleanup succeeds after restart',{timeout:30000},async()=>{
  await fixture(async(pool,intake)=>{
    const coordinator=await seed(pool,intake,4),resources=new BoxLifecycleRepository(pool),claim=await coordinator.claim(120);assert.ok(claim);
    let identity:ProviderResource|undefined,creates=0,deletes=0,discoverable=false;
    let stopping:AbortController|undefined;
    const remote=provider({
      create:async resource=>{
        creates++;identity=resource;
        // Provisioning happened, but its acknowledgement never reached the worker.
        throw new BoxProviderError('box_unavailable');
      },
      find:async resource=>{
        assert.deepEqual(resource,identity,'Recovery must discover only its persisted attempt identity');
        return discoverable?['fixture-created-box']:[];
      },
      delete:async id=>{
        assert.equal(id,'fixture-created-box');deletes++;stopping?.abort();
        if(deletes===1)throw new BoxProviderError('box_unavailable');
      },
    });
    await assert.rejects(boxExecutor(resources,remote)(await coordinator.readScope(claim),new AbortController().signal,claim));
    const uncertain=(await pool.query<{state:string;box_id:string|null;cleanup_error:string}>('SELECT state,box_id,cleanup_error FROM incidents.investigation_boxes WHERE claim_token=$1',[claim.token])).rows[0];
    assert.deepEqual(uncertain,{state:'cleanup_required',box_id:null,cleanup_error:'create_uncertain'});
    assert.equal(await coordinator.fail(claim,'execution_failed'),true);
    const second=await coordinator.claim(120),third=await coordinator.claim(120);assert.ok(second&&third);
    assert.notEqual(second.investigationId,claim.investigationId);assert.notEqual(third.investigationId,claim.investigationId);
    assert.equal(await coordinator.claim(120),undefined,'The uncertain Box and two independent claims consume all three slots');
    discoverable=true;stopping=new AbortController();
    await recoverBoxes(new BoxLifecycleRepository(pool),remote,stopping.signal);
    assert.equal((await pool.query('SELECT cleanup_error FROM incidents.investigation_boxes WHERE claim_token=$1',[claim.token])).rows[0].cleanup_error,'delete_failed');
    assert.equal(await coordinator.claim(120),undefined,'An unsuccessful delete must retain the slot');
    stopping=new AbortController();
    await recoverBoxes(new BoxLifecycleRepository(pool),remote,stopping.signal);
    assert.equal((await pool.query('SELECT state FROM incidents.investigation_boxes WHERE claim_token=$1',[claim.token])).rows[0].state,'deleted');
    assert.equal(creates,1,'Recovery must never repeat a creation after losing its response');assert.equal(deletes,2);
    await pool.query('UPDATE incidents.investigations SET available_at=now() WHERE id=$1',[claim.investigationId]);
    const replacement=await new CoordinationRepository(pool).claim(120);assert.ok(replacement);
    assert.equal(replacement.investigationId,claim.investigationId);assert.notEqual(replacement.token,claim.token);
    assert.equal(await coordinator.finish(claim,'box'),false,'The original attempt cannot complete its replacement');
  });
});

function report(scope:EvidenceScope,reference:string):InvestigationReport {
  return {version:1,incident_id:scope.incidentId,investigation_id:scope.investigationId,services:[...scope.services],window:{start:scope.window.start.toISOString(),end:scope.window.end.toISOString()},summary:'Payment reads failed; the available observation does not identify the underlying cause.',timeline:[],observations:[{statement:'Payment retrieval failures were observed.',evidence_refs:[reference]}],findings:[],likely_cause:null,alternatives:[],confidence:'low',limitations:['The available evidence does not establish a database or transport cause.'],follow_up:['Inspect the scoped dependency evidence before assigning a cause.']};
}

test('Lost report acknowledgement still revokes access, cleans the Box and reconciles without another agent run',{timeout:30000},async()=>{
  await fixture(async(pool,intake)=>{
    const coordinator=await seed(pool,intake),resources=new BoxLifecycleRepository(pool),access=new EvidenceAccessRepository(pool),reports=new ReportRepository(pool);
    const claim=await coordinator.claim(180);assert.ok(claim);
    const reference={id:`loki:${'a'.repeat(64)}`,kind:'loki' as const,sha256:'a'.repeat(64)};
    let scope:EvidenceScope|undefined,credential:string|undefined,agentRuns=0,submissions=0,deletions=0,releases=0;
    const remote=provider({
      create:async()=> 'fixture-report-box',
      probe:async resource=>({marker:resource.marker,nodeVersion:'v22.22.0',outboundStatus:200,timeoutVerified:true}),
      evidence:async(_resource,bundle)=>{
        credential=bundle.token;const issued=await access.authenticate(bundle.investigationId,bundle.token);assert.ok(issued);scope=issued;
        await reports.recordReferences(issued,[reference]);
        return {version:1,runbooks:bundle.runbooks.length,metrics:true,logs:true,traces:false,denialsVerified:true};
      },
      investigate:async()=>{
        agentRuns++;assert.ok(scope);
        return {report:report(scope,reference.id),model:'gpt-5.4-mini',usage:{input_tokens:100,output_tokens:50,tool_calls:1}};
      },
      submitReport:async(_resource,result)=>{
        submissions++;assert.ok(scope);
        assert.deepEqual(await reports.submit(scope,result.report,{model:result.model,usage:result.usage}),{duplicate:false});
        // The durable callback committed, but the Box never received its ACK.
        throw new BoxProviderError('box_unavailable');
      },
      delete:async id=>{assert.equal(id,'fixture-report-box');deletions++;},
    });
    await assert.rejects(boxExecutor(resources,remote,{origin:'https://evidence.example',agent:{model:'openai/gpt-5.4-mini'},access,catalog:scope=>buildEvidenceCatalog(scope.services),release:()=>{releases++;}})(await coordinator.readScope(claim),new AbortController().signal,claim),BoxProviderError);
    assert.ok(credential);assert.equal(await access.authenticate(claim.investigationId,credential),null,'The finally path revokes the live credential even when acknowledgement is lost');
    assert.equal((await pool.query('SELECT state FROM incidents.investigation_boxes WHERE claim_token=$1',[claim.token])).rows[0].state,'deleted');
    assert.ok(await reports.read(claim.investigationId));
    assert.equal(await coordinator.fail(claim,'execution_failed'),true);
    assert.equal(await new CoordinationRepository(pool).claim(180),undefined,'A durable report must reconcile instead of dispatching another agent');
    const finished=await intake.investigation(claim.investigationId);assert.equal(finished?.status,'succeeded');assert.equal(finished?.attempt_count,1);
    assert.equal((await pool.query('SELECT status FROM incidents.investigation_attempts WHERE claim_token=$1',[claim.token])).rows[0].status,'agent_completed');
    assert.deepEqual({agentRuns,submissions,deletions,releases},{agentRuns:1,submissions:1,deletions:1,releases:1});
  });
});
