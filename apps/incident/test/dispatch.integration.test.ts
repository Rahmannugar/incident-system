import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {createServer, type Server} from 'node:http';
import {createServer as createSocket} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {Pool} from 'pg';
import {incidentDatabaseConfig} from '../src/config.ts';
import {IncidentRepository} from '../src/incidents/incidents.repository.ts';
import {manualIntake} from '../src/incidents/incidents.types.ts';
import {CoordinationRepository, CoordinationConflict} from '../src/investigations/coordination.ts';
import {runWorker, type Executor} from '../src/investigations/worker.ts';
import {DispatchRepository, type InvestigationJob} from '../src/investigations/dispatch.ts';
import {DispatchPublisher} from '../src/investigations/dispatch.publisher.ts';
import {jobServer} from '../src/investigations/jobs.http.ts';
import {startQStashContainer} from '../../../scripts/qstash.ts';
import {qstashConnection, qstashSigningKeys} from '../../../packages/qstash/config.ts';

async function fixture(work:(db:Pool,intake:IncidentRepository)=>Promise<void>) {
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
    await pool?.end();
    if(created)await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
  }
}
async function seed(intake:IncidentRepository,count=1) {
  const now=Date.now(),rows=[];
  for(let i=0;i<count;i++) {
    const [row]=await intake.receive([manualIntake({summary:'Requests failed during the observed window',services:['payment'],source:'integration',window:{start:new Date(now-60000).toISOString(),end:new Date(now).toISOString()}},randomUUID())]);
    assert.ok(row?.investigation_id);rows.push(row);
  }
  return rows;
}
async function until(check:()=>Promise<boolean>,description:string,timeout=15000) {
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){if(await check())return;await delay(50);}
  assert.fail(description);
}
async function listen(server:Server) {
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();assert.ok(address&&typeof address!=='string');return address.port;
}
async function close(server:Server|undefined) {
  if(server?.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
}
async function freePort() {const server=createSocket();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();assert.ok(address&&typeof address!=='string');await new Promise<void>(resolve=>server.close(()=>resolve()));return address.port;}

async function jobs(db:Pool):Promise<InvestigationJob[]> {
  const result=await db.query('SELECT payload FROM incidents.investigation_outbox ORDER BY created_at,job_id');
  return result.rows.map(row=>row.payload as InvestigationJob);
}
const bodyHash=(body:string)=>createHash('sha256').update(body).digest('hex');
async function acceptAll(db:Pool,receipts:CoordinationRepository) {for(const job of await jobs(db))await receipts.receive(job,bodyHash(JSON.stringify(job)));}

test('Investigation intent, durable receipts and shared worker claims preserve recovery', {timeout:60000}, async()=>{
  await fixture(async(db,intake)=>{
    const repo=new CoordinationRepository(db);
    const input=manualIntake({summary:'Atomic investigation dispatch',services:['payment'],window:{start:new Date(Date.now()-60000).toISOString(),end:new Date().toISOString()}},randomUUID());
    await db.query('ALTER TABLE incidents.investigation_outbox ADD CONSTRAINT fixture_dispatch_failure CHECK(false) NOT VALID');
    try{await assert.rejects(intake.receive([input]),{code:'23514'});}finally{await db.query('ALTER TABLE incidents.investigation_outbox DROP CONSTRAINT fixture_dispatch_failure');}
    assert.equal((await db.query('SELECT count(*)::int AS count FROM incidents.incidents WHERE external_key=$1',[input.externalKey])).rows[0].count,0,'Outbox failure must roll back incident/investigation intent');

    await seed(intake,5);
    assert.equal((await jobs(db)).length,5);
    assert.equal(await repo.claim(),undefined,'Undelivered outbox intent cannot execute before its durable receipt');
    const first=(await jobs(db))[0]!;
    const firstHash=bodyHash(JSON.stringify(first));
    const accepted=await Promise.all(Array.from({length:5},()=>repo.receive(first,firstHash)));
    assert.equal(accepted.filter(row=>!row.duplicate).length,1,'Concurrent receipts must have one durable identity');
    await assert.rejects(repo.receive(first,bodyHash('different exact bytes')),CoordinationConflict);
    await assert.rejects(repo.receive({...first,incident_id:randomUUID()},firstHash),CoordinationConflict);
    await acceptAll(db,repo);

    let active=0,peak=0;const seen=new Set<string>();let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    const executor:Executor=async(scope,signal)=>{
      const id=scope.investigationId;
      assert.equal(seen.has(id),false,'An investigation cannot run twice concurrently');seen.add(id);
      active++;peak=Math.max(peak,active);
      try{await Promise.race([gate,new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))]);}
      finally{active--;}
    };
    const a=new AbortController(),b=new AbortController();
    const workers=[runWorker(repo,executor,a.signal),runWorker(new CoordinationRepository(db),executor,b.signal)];
    try{
      await until(async()=>active===3,'Two workers did not fill the three shared slots');
      await delay(100);
      assert.equal(active,3);assert.equal((await db.query("SELECT count(*)::int AS count FROM incidents.investigations WHERE status='running'")).rows[0].count,3);
      assert.equal(seen.size,3,'Additional queued jobs must wait for a shared slot');
      release();
      await until(async()=>(await db.query("SELECT count(*)::int AS count FROM incidents.investigations WHERE status='awaiting_box'")).rows[0].count===5,'Queued receipts did not progress after slots released');
      assert.equal(peak,3);assert.equal(seen.size,5);
    }finally{release();a.abort();b.abort();await Promise.all(workers);}

    const [interrupted]=await seed(intake);assert.ok(interrupted);await acceptAll(db,repo);
    const stop=new AbortController();let started=false;
    const blocked:Executor=async(_scope,signal)=>{started=true;await new Promise<void>(resolve=>{if(signal.aborted)resolve();else signal.addEventListener('abort',()=>resolve(),{once:true});});};
    const running=runWorker(new CoordinationRepository(db),blocked,stop.signal);
    await until(async()=>started,'Worker did not start its persisted claim');stop.abort();await running;
    const afterStop=(await db.query('SELECT status,error_code FROM incidents.investigations WHERE id=$1',[interrupted.investigation_id])).rows[0];
    assert.equal(afterStop.status,'queued');assert.equal(afterStop.error_code,'worker_stopped');
    await db.query('UPDATE incidents.investigations SET available_at=now() WHERE id=$1',[interrupted.investigation_id]);
    const resumed=await new CoordinationRepository(db).claim();assert.ok(resumed);assert.equal(resumed.investigationId,interrupted.investigation_id);assert.equal(await repo.finish(resumed),true,'A fresh worker must recover the durable receipt');

    const [crashed]=await seed(intake);assert.ok(crashed);await acceptAll(db,repo);
    const stale=await repo.claim();assert.ok(stale);
    await db.query("UPDATE incidents.investigations SET lease_until=now()-interval '1 second' WHERE id=$1",[stale.investigationId]);
    await repo.claim();
    await db.query('UPDATE incidents.investigations SET available_at=now() WHERE id=$1',[stale.investigationId]);
    const replacement=await repo.claim();assert.ok(replacement);assert.notEqual(replacement.token,stale.token);assert.equal(replacement.attempt,2);
    assert.equal(await repo.heartbeat(stale),false);assert.equal(await repo.finish(stale),false,'Old work cannot commit after recovery owns the claim');
    assert.equal(await repo.fail(replacement,'execution_failed'),true);
    await db.query('UPDATE incidents.investigations SET available_at=now() WHERE id=$1',[replacement.investigationId]);
    const last=await repo.claim();assert.ok(last);assert.equal(last.attempt,3);assert.equal(await repo.fail(last,'execution_failed'),true);
    assert.equal((await db.query('SELECT status FROM incidents.investigations WHERE id=$1',[last.investigationId])).rows[0].status,'failed');
    assert.equal(await repo.claim(),undefined,'Exhausted coordination attempts must not run a fourth time');

    const [timed]=await seed(intake);assert.ok(timed);await acceptAll(db,repo);
    let cancelled=false;const deadlineStop=new AbortController();
    const waiting:Executor=async(_scope,signal)=>{await new Promise<void>(resolve=>signal.addEventListener('abort',()=>{cancelled=true;resolve();},{once:true}));};
    const deadlineWorker=runWorker(new CoordinationRepository(db),waiting,deadlineStop.signal);
    try{await until(async()=>cancelled,'The persisted execution deadline did not cancel local work',15000);}
    finally{deadlineStop.abort();await deadlineWorker;}
    const timedState=(await db.query('SELECT status,error_code FROM incidents.investigations WHERE id=$1',[timed.investigation_id])).rows[0];
    assert.equal(timedState.status,'queued');
    assert.ok(['execution_timeout','attempt_expired'].includes(timedState.error_code),'Deadline recovery must remain retryable without reporting successful execution');

  });
});

test('Real QStash dispatch commits signed receipts before independent worker coordination', {timeout:60000},async()=>{
  await fixture(async(db,intake)=>{
    const outbox=new DispatchRepository(db),receipts=new CoordinationRepository(db);
    await seed(intake,4);
    const a=randomUUID(),b=randomUUID();const [left,right]=await Promise.all([outbox.claim(a,2),outbox.claim(b,2)]);
    assert.equal(left.length,2);assert.equal(right.length,2);assert.equal(new Set([...left,...right].map(row=>row.job_id)).size,4);
    await db.query("UPDATE incidents.investigation_outbox SET claim_until=now()-interval '1 second' WHERE claim_token=$1",[a]);
    const fresh=randomUUID(),reclaimed=await outbox.claim(fresh,2);assert.equal(reclaimed.length,2);
    const accepted=left.map(row=>({job_id:row.job_id,message_id:'fixture-acknowledgement',error_code:null}));
    assert.equal((await outbox.finish(a,accepted)).length,0,'Expired publishers cannot acknowledge reclaimed jobs');
    assert.equal((await outbox.finish(fresh,accepted)).length,2);
    await outbox.finish(b,right.map(row=>({job_id:row.job_id,message_id:null,error_code:'publish_unconfirmed'})));
    assert.equal((await db.query('SELECT bool_and(available_at>now()) AS delayed FROM incidents.investigation_outbox WHERE published_at IS NULL')).rows[0].delayed,true);
    await db.query("UPDATE incidents.investigation_outbox SET publish_attempts=8,claim_until=now()-interval '1 second' WHERE published_at IS NULL");
    assert.equal((await outbox.claim(randomUUID())).length,0);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM incidents.investigation_outbox WHERE exhausted_at IS NOT NULL')).rows[0].count,2);
    // New rows below use actual QStash. The prior direct acknowledgements only
    // exercise SQL fencing and never masquerade as broker acceptance evidence.
    await db.query('TRUNCATE incidents.investigation_reports,incidents.evidence_references,incidents.evidence_credentials,incidents.investigation_boxes,incidents.investigation_attempts,incidents.investigation_inbox,incidents.investigation_outbox,incidents.investigations,incidents.incidents');

    const previous=process.env.INCIDENT_SYSTEM_QSTASH_MODE;process.env.INCIDENT_SYSTEM_QSTASH_MODE='local';
    let local:Awaited<ReturnType<typeof startQStashContainer>>|undefined,receiver:Server|undefined,proxy:Server|undefined;
    const published=new AbortController(),polled=new AbortController(),worked=new AbortController();
    let publisherRun:Promise<void>|undefined,pollRun:Promise<void>|undefined,workerRun:Promise<void>|undefined;
    const captures:{body:string;signature:string;status:number}[]=[];
    let target='',failFirst=true;
    try{
      const port=await freePort();local=await startQStashContainer(port);
      const connection=qstashConnection(),baseURL=`http://127.0.0.1:${port}`;
      proxy=createServer((request,response)=>{
        void(async()=>{
          const chunks:Buffer[]=[];for await(const part of request)chunks.push(Buffer.isBuffer(part)?part:Buffer.from(String(part)));
          const body=Buffer.concat(chunks).toString(),signature=String(request.headers['upstash-signature']??'');
          let status:number;
          if(failFirst){failFirst=false;status=503;}
          else {const received=await fetch(target,{method:'POST',headers:{'Content-Type':'application/json','Upstash-Signature':signature},body,signal:AbortSignal.timeout(5000)});status=received.status;await received.arrayBuffer();}
          captures.push({body,signature,status});if(status===503)response.setHeader('Retry-After','1');response.writeHead(status);response.end();
        })().catch(()=>{response.setHeader('Retry-After','1');response.writeHead(503);response.end();});
      });
      const callbackPort=await listen(proxy),destination=`http://host.docker.internal:${callbackPort}/jobs/investigation`;
      receiver=jobServer(receipts,db,destination,qstashSigningKeys());target=`http://127.0.0.1:${await listen(receiver)}/jobs/investigation`;
      await seed(intake,3);
      const publisher=new DispatchPublisher(outbox,{baseURL,token:connection.token,destination});
      const database={...incidentDatabaseConfig(),database:db.options.database};
      publisherRun=publisher.run(published.signal,database);
      await until(async()=>(await db.query('SELECT count(*)::int AS count FROM incidents.investigation_inbox')).rows[0].count===3,'QStash did not retry and durably deliver all jobs');
      assert.ok(captures.some(row=>row.status===503)&&captures.some(row=>row.status===204),'Actual broker delivery must recover a consumer failure');
      assert.equal((await db.query("SELECT count(*)::int AS count FROM incidents.investigations WHERE status='queued' AND attempt_count=0")).rows[0].count,3,'HTTP acknowledgement must not claim execution');
      await until(async()=>(await db.query('SELECT count(*)::int AS count FROM incidents.investigation_outbox WHERE published_at IS NOT NULL')).rows[0].count===3,'Publication results were not persisted');
      const capture=captures.find(row=>row.status===204);assert.ok(capture);
      async function replay(body=capture!.body,signature=capture!.signature){const result=await fetch(target,{method:'POST',headers:{'Content-Type':'application/json','Upstash-Signature':signature},body});await result.arrayBuffer();return result.status;}
      assert.deepEqual(await Promise.all(Array.from({length:4},()=>replay())),[204,204,204,204]);
      assert.equal(await replay(capture.body+' '),401);assert.equal(await replay(capture.body,'invalid-signature'),401);
      await close(receiver);receiver=jobServer(new CoordinationRepository(db),db,destination,qstashSigningKeys());target=`http://127.0.0.1:${await listen(receiver)}/jobs/investigation`;
      assert.equal(await replay(),204,'The receipt must survive a fresh HTTP/repository instance');
      assert.equal((await db.query('SELECT count(*)::int AS count FROM incidents.investigation_inbox')).rows[0].count,3);

      const badScope={...JSON.parse(capture.body) as InvestigationJob,incident_id:randomUUID()};
      const badMessages=[{destination:destination+'/wrong',body:capture.body},{destination,body:JSON.stringify(badScope)}];
      const bad=await fetch(baseURL+'/v2/batch',{method:'POST',headers:{Authorization:`Bearer ${connection.token}`,'Content-Type':'application/json'},body:JSON.stringify(badMessages.map(row=>({...row,headers:{'Content-Type':'application/json','Upstash-Deduplication-Id':randomUUID(),'Upstash-Retries':'0'}})))});
      assert.ok(bad.ok);await bad.arrayBuffer();
      await until(async()=>captures.some(row=>row.status===401)&&captures.some(row=>row.status===409),'Authentic wrong-destination and conflicting-scope messages were not rejected');
      assert.equal((await db.query('SELECT count(*)::int AS count FROM incidents.investigation_inbox')).rows[0].count,3);
      await until(async()=>(await db.query("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND query='LISTEN incident_outbox'")).rows[0].count===1,'Publisher did not subscribe to owned outbox notifications');
      await delay(100);
      await seed(intake);
      await until(async()=>(await db.query('SELECT count(*)::int AS count FROM incidents.investigation_inbox')).rows[0].count===4,'A later committed job did not wake the running publisher',4000);
      published.abort();await publisherRun;publisherRun=undefined;
      // A listener that cannot connect still recovers newly committed work through
      // the bounded fallback scan. Its repository remains on the owned database.
      const unavailablePort=await freePort();
      pollRun=publisher.run(polled.signal,{...database,host:'127.0.0.1',port:unavailablePort,connectionTimeoutMillis:100});
      await delay(200);await seed(intake);
      await until(async()=>(await db.query('SELECT count(*)::int AS count FROM incidents.investigation_inbox')).rows[0].count===5,'Fallback polling did not recover after notification-listener failure',9000);
      polled.abort();await pollRun;pollRun=undefined;
      workerRun=runWorker(new CoordinationRepository(db),async(scope,signal)=>{signal.throwIfAborted();assert.deepEqual(scope.services,['payment']);},worked.signal);
      await until(async()=>(await db.query("SELECT count(*)::int AS count FROM incidents.investigations WHERE status='awaiting_box'")).rows[0].count===5,'Durably accepted jobs did not reach coordination handoff');
      worked.abort();await workerRun;workerRun=undefined;
      assert.equal(await replay(),204);
      assert.equal((await db.query('SELECT count(*)::int AS count FROM incidents.investigation_attempts')).rows[0].count,5,'Completed duplicate delivery must not create another attempt');
    }finally{
      published.abort();polled.abort();worked.abort();await Promise.allSettled([publisherRun,pollRun,workerRun].filter((run):run is Promise<void>=>run!==undefined));
      await close(proxy);await close(receiver);await local?.stop();
      if(previous===undefined)delete process.env.INCIDENT_SYSTEM_QSTASH_MODE;else process.env.INCIDENT_SYSTEM_QSTASH_MODE=previous;
    }
  });
});
