import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {request as httpRequest} from 'node:http';
import {test} from 'node:test';
import {Pool} from 'pg';
import {incidentDatabaseConfig} from '../src/config.ts';
import {IncidentRepository} from '../src/incidents/incidents.repository.ts';
import {incidentServer} from '../src/incidents/incidents.http.ts';
import {grafanaIntake,manualIntake,IncidentFailure} from '../src/incidents/incidents.types.ts';

function object(value:unknown){assert.ok(value&&typeof value==='object'&&!Array.isArray(value));return value as Record<string,unknown>;}
test('Incident intake owns durable deduplication, resolution ordering and queued investigations', {timeout:45000}, async()=>{
  const config=incidentDatabaseConfig(),name=`incident_system_incident_test_${randomUUID().replaceAll('-','')}`;
  const admin=new Pool({...config,user:'postgres',database:'postgres',password:process.env.INCIDENT_SYSTEM_DATABASE_ADMIN_PASSWORD,statement_timeout:30000,max:1});
  let created=false,pool:Pool|undefined,server:ReturnType<typeof incidentServer>|undefined;
  const apiToken='fixture-incident-api-token-0000000001',webhookToken='fixture-incident-webhook-token-00001';
  try{
    assert.match(config.user??'',/^[a-z_]+$/);
    await admin.query(`CREATE DATABASE "${name}" OWNER "${config.user}"`);created=true;
    await admin.query(`REVOKE ALL ON DATABASE "${name}" FROM PUBLIC`);
    execFileSync('bin/tern',['migrate','-c','apps/incident/tern.conf','-m','apps/incident/src/incidents/migrations'],{env:{...process.env,INCIDENT_SYSTEM_INCIDENT_DATABASE_NAME:name},stdio:'pipe'});
    pool=new Pool({...config,database:name});const db=pool;
    const repository=new IncidentRepository(db);server=incidentServer(repository,db,{apiToken,webhookToken});
    await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));
    const address=server.address();assert.ok(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}`;
    async function call(path:string,method='GET',input?:unknown,token=apiToken,headers:Record<string,string>={}){
      const response=await fetch(base+path,{method,headers:{Authorization:`Bearer ${token}`,...(input===undefined?{}:{'Content-Type':'application/json'}),...headers},...(input===undefined?{}:{body:JSON.stringify(input)})});
      return {status:response.status,body:object(await response.json())};
    }
    const now=Date.now(),manual={summary:'Orders remain pending',services:['order','payment'],source:'integration',window:{start:new Date(now-60000).toISOString(),end:new Date(now).toISOString()}};
    assert.throws(()=>manualIntake({...manual,services:['postgres']}),IncidentFailure);
    assert.throws(()=>manualIntake({...manual,source:'unknown'}),IncidentFailure);
    assert.throws(()=>manualIntake({...manual,window:{start:new Date(now-7*3600000).toISOString(),end:new Date(now).toISOString()}}),IncidentFailure);
    const key=randomUUID();const submitted=await Promise.all(Array.from({length:6},()=>call('/incidents','POST',manual,apiToken,{'Idempotency-Key':key})));
    assert.equal(submitted.filter(row=>row.status===201).length,1);assert.equal(submitted.filter(row=>row.status===200).length,5);
    const id=String(submitted[0]!.body.incident_id),investigation=String(submitted[0]!.body.investigation_id);
    assert.equal((await call(`/incidents/${id}`)).body.activity_source,'integration');
    const investigationStatus=(await call(`/investigations/${investigation}`)).body;
    assert.equal(investigationStatus.status,'queued');
    assert.deepEqual(investigationStatus.cleanup,{pending:0,error_code:null});
    assert.equal((await call('/incidents','POST',{...manual,summary:'Different scope'},apiToken,{'Idempotency-Key':key})).status,409);
    assert.equal((await call(`/incidents/${id}`,'GET',undefined,webhookToken)).status,401);
    assert.equal((await call('/webhooks/grafana','POST',{alerts:[]},apiToken)).status,401);
    assert.equal((await call('/incidents?limit=101')).status,400);
    const atomic=manualIntake({...manual,summary:'Grouped atomic rollback'},'00000000-0000-4000-8000-000000000001');
    const conflict=manualIntake({...manual,summary:'Conflicting retry'},key);
    await assert.rejects(repository.receive([atomic,conflict]),IncidentFailure);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM incidents.incidents WHERE external_key=$1',[atomic.externalKey])).rows[0].count,0);

    const fingerprint=randomUUID().replaceAll('-',''),startsAt=new Date(now-30000).toISOString();
    function alert(status:'firing'|'resolved',start=startsAt){return {alerts:[{status,fingerprint,startsAt:start,endsAt:status==='resolved'?new Date(now).toISOString():'0001-01-01T00:00:00Z',labels:{service_name:'payment',source:'integration',alertname:'Service errors'},annotations:{summary:'Elevated request failures'}}]};}
    const first=(await repository.receive(grafanaIntake(alert('firing'),now)))[0]!;
    const next=(await repository.receive(grafanaIntake(alert('firing'),now+60000)))[0]!;
    assert.equal(first.incident_id,next.incident_id);assert.equal(first.investigation_id,next.investigation_id);
    const extended=await repository.incident(first.incident_id);assert.equal(extended?.window_end.getTime(),now+60000);
    await repository.receive(grafanaIntake(alert('resolved'),now+60000));
    await repository.receive(grafanaIntake(alert('firing'),now+120000));
    const resolved=await repository.incident(first.incident_id);assert.equal(resolved?.status,'resolved');assert.equal(resolved?.window_end.getTime(),now+60000,'Stale firing cannot expand a resolved scope');
    const secondStart=new Date(now-10000).toISOString();
    const resolutionFirst=(await call('/webhooks/grafana','POST',alert('resolved',secondStart),webhookToken));assert.equal(resolutionFirst.status,202);
    const resolutionRecord=object((resolutionFirst.body.incidents as unknown[])[0]);assert.equal(resolutionRecord.investigation_id,null);
    const stale=(await repository.receive(grafanaIntake(alert('firing',secondStart),now)))[0]!;assert.equal(stale.investigation_id,null);
    const laterStart=new Date(now-5000).toISOString();const later=(await repository.receive(grafanaIntake(alert('firing',laterStart),now)))[0]!;
    assert.notEqual(later.incident_id,first.incident_id);assert.ok(later.investigation_id);
    const failed=manualIntake({...manual,summary:'Atomic rollback'},randomUUID());
    await db.query('ALTER TABLE incidents.investigations ADD CONSTRAINT fixture_failure CHECK(false) NOT VALID');
    try{await assert.rejects(repository.receive([failed]),{code:'23514'});}finally{await db.query('ALTER TABLE incidents.investigations DROP CONSTRAINT fixture_failure');}
    assert.equal((await db.query('SELECT count(*)::int AS count FROM incidents.incidents WHERE external_key=$1',[failed.externalKey])).rows[0].count,0);
    await assert.rejects(db.query("UPDATE incidents.investigations SET status='running' WHERE id=$1",[investigation]),{code:'23514'});
    const malformed=await new Promise<number>(resolve=>{const req=httpRequest({hostname:'127.0.0.1',port:address.port,path:'//[',method:'GET'},response=>{response.resume();response.once('end',()=>resolve(response.statusCode??0));});req.end();});assert.equal(malformed,400);
    assert.equal((await call('/health/live')).status,200);
    const other=new Pool({...config,database:name,user:process.env.INCIDENT_SYSTEM_ORDER_DATABASE_USER,password:process.env.INCIDENT_SYSTEM_ORDER_DATABASE_PASSWORD});
    try{await assert.rejects(other.query('SELECT 1'),{code:'42501'});}finally{await other.end();}
    // Rebuilding the adapter proves status is persisted, not process-local.
    assert.equal((await new IncidentRepository(db).incident(first.incident_id))?.status,'resolved');
    assert.ok((await call('/incidents?limit=100')).body.incidents);
  }finally{
    if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));
    await pool?.end();if(created)await admin.query(`DROP DATABASE "${name}"`);await admin.end();
  }
});
