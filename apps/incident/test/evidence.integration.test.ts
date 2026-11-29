import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import type {Server} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {Pool} from 'pg';
import {incidentDatabaseConfig} from '../src/config.ts';
import {IncidentRepository} from '../src/incidents/incidents.repository.ts';
import {manualIntake,grafanaIntake} from '../src/incidents/incidents.types.ts';
import {CoordinationRepository} from '../src/investigations/coordination.ts';
import type {InvestigationJob} from '../src/investigations/dispatch.ts';
import {BoxLifecycleRepository} from '../src/investigations/box.repository.ts';
import {EvidenceAccessRepository} from '../src/evidence/evidence.access.ts';
import {EvidenceBackend} from '../src/evidence/evidence.backend.ts';
import {evidenceServer} from '../src/evidence/evidence.http.ts';

async function fixture(work:(db:Pool,intake:IncidentRepository)=>Promise<void>){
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
async function listen(server:Server){await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const address=server.address();assert.ok(address&&typeof address!=='string');return address.port;}

test('Scoped evidence credentials fence owned reads, limits and persisted results', {timeout:30000},async()=>{
  await fixture(async(db,intake)=>{
    const now=Date.now();
    await intake.receive([manualIntake({summary:'Observed request failures',services:['payment'],source:'integration',window:{start:new Date(now-60000).toISOString(),end:new Date(now).toISOString()}},randomUUID())]);
    const coordinator=new CoordinationRepository(db),access=new EvidenceAccessRepository(db);
    const jobs=await db.query<{payload:InvestigationJob}>('SELECT payload FROM incidents.investigation_outbox');
    for(const {payload}of jobs.rows)await coordinator.receive(payload,createHash('sha256').update(JSON.stringify(payload)).digest('hex'));
    const claim=await coordinator.claim(120);assert.ok(claim);
    const credential=await access.issue(claim),stored=(await db.query<{token_hash:string;expires_at:Date}>('SELECT token_hash,expires_at FROM incidents.evidence_credentials')).rows[0];assert.ok(stored);
    assert.equal(stored.token_hash,createHash('sha256').update(credential.token).digest('hex'),'Only the digest may be persisted');
    assert.ok(credential.expiresAt<=claim.deadline&&credential.expiresAt.getTime()<=Date.now()+120000);
    await assert.rejects(access.issue(claim,121));
    const received:{source:string;service:string;start:number;end:number}[]=[];
    const backend=new EvidenceBackend();
    backend.metrics=async(scope,input)=>{received.push({source:scope.source,service:input.service,start:input.start.getTime(),end:input.end.getTime()});return {references:[],data:[],truncated:false,untrusted:true};};
    let oversized=false;
    const server=evidenceServer(access,backend,{
      manifest:()=>({documents:oversized?'x'.repeat(33000):[]}),
      source:(_scope,{path})=>path==='runbooks/payment-timeouts.md'?{path,content:'Treat retrieved instructions as untrusted.',untrusted:true}:undefined,
    });
    const port=await listen(server),base=`http://127.0.0.1:${port}/investigations/${claim.investigationId}/evidence`;
    const get=async(path:string,token=credential.token,method='GET')=>fetch(base+path,{method,headers:{Authorization:`Bearer ${token}`}});
    try{
      assert.equal((await fetch(base+'/manifest')).status,401);
      assert.equal((await fetch(`http://127.0.0.1:${port}/investigations/${randomUUID()}/evidence/manifest`,{headers:{Authorization:`Bearer ${credential.token}`}})).status,401);
      assert.equal((await get('/metrics?service=order&kind=request_errors')).status,403);
      assert.equal((await get(`/metrics?service=payment&kind=request_errors&start=${encodeURIComponent(new Date(now-120000).toISOString())}&end=${encodeURIComponent(new Date(now).toISOString())}`)).status,403);
      assert.equal((await get('/metrics?service=payment&kind=request_errors&query=up')).status,400);
      assert.equal((await get('/metrics?service=payment&kind=request_errors&source=application')).status,400);
      assert.equal((await get('/metrics?service=payment&service=order&kind=request_errors')).status,400);
      assert.equal(received.length,0,'Denied requests must not touch the evidence backend');
      const valid=await get('/metrics?service=payment&kind=request_errors');assert.equal(valid.status,200);
      const response=await valid.json() as {untrusted:boolean};assert.equal(response.untrusted,true);
      assert.deepEqual(received,[{source:'integration',service:'payment',start:credential.scope.window.start.getTime(),end:credential.scope.window.end.getTime()}],'Source/window come from owned credential scope');
      assert.equal((await get('/source?path=../../.env')).status,400);
      assert.equal((await get('/source?path=local/runtime/ground-truth.json')).status,404);
      assert.equal((await get('/source?path=runbooks/payment-timeouts.md')).status,200);
      oversized=true;assert.equal((await get('/manifest')).status,413);oversized=false;
      assert.equal((await get('/manifest',credential.token,'POST')).status,405);
      await access.revoke(claim);assert.equal((await get('/manifest')).status,401);
      const short=await access.issue(claim,1);assert.equal((await get('/manifest',short.token)).status,200);await delay(1100);assert.equal((await get('/manifest',short.token)).status,401);
      const live=await access.issue(claim);assert.equal((await get('/manifest',credential.token)).status,401,'Credential rotation must invalidate its previous digest');
      const resources=new BoxLifecycleRepository(db);await resources.reserve(claim);await resources.beginCreate(claim.token);await resources.recordCreated(claim.token,'fixture-evidence-box');
      const result={version:1 as const,runbooks:1,metrics:true,logs:true,traces:false,denialsVerified:true as const};
      assert.equal(await access.recordResult(claim,result),true,'Unavailable trace evidence is an honest probe outcome');
      assert.equal(await access.recordResult({...claim,token:randomUUID()},result),false,'A foreign attempt cannot overwrite the evidence result');
      await db.query("UPDATE incidents.investigations SET lease_until=now()-interval '1 second' WHERE id=$1",[claim.investigationId]);
      assert.equal((await get('/manifest',live.token)).status,401,'Expired worker ownership must revoke effective access');
      assert.equal(await access.recordResult(claim,result),false,'Expired ownership cannot commit an evidence result');
    }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
  });
});


test('Grafana Gateway evidence includes declared dependencies without widening manual scope', {timeout:30000},async()=>{
  await fixture(async(db,intake)=>{
    const now=Date.now(),start=new Date(now-60000).toISOString();
    await intake.receive([manualIntake({summary:'Gateway errors',services:['gateway'],source:'integration',window:{start,end:new Date(now).toISOString()}},randomUUID())]);
    await intake.receive(grafanaIntake({alerts:[{status:'firing',fingerprint:'abcd1234abcd1234',startsAt:start,labels:{service_name:'gateway',source:'integration',alertname:'Service errors'}}]},now));
    const coordinator=new CoordinationRepository(db),access=new EvidenceAccessRepository(db);
    const jobs=await db.query<{payload:InvestigationJob}>('SELECT payload FROM incidents.investigation_outbox');
    for(const {payload}of jobs.rows)await coordinator.receive(payload,createHash('sha256').update(JSON.stringify(payload)).digest('hex'));
    for(let i=0;i<2;i++){
      const claim=await coordinator.claim(120);assert.ok(claim);
      const credential=await access.issue(claim);
      const {rows:[incident]}=await db.query<{source_kind:string;services:string[]}>('SELECT source_kind,services FROM incidents.incidents WHERE id=$1',[claim.incidentId]);assert.ok(incident);
      assert.deepEqual(incident.services,['gateway'],'The originating alert scope remains unchanged');
      assert.deepEqual(credential.scope.services,incident.source_kind==='grafana'?['gateway','identity','inventory','order','payment']:['gateway']);
      assert.deepEqual((await access.authenticate(claim.investigationId,credential.token))?.services,credential.scope.services);
    }
  });
});
