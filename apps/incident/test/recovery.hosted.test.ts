import assert from 'node:assert/strict';
import {execFileSync,fork,type ChildProcess} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {Pool} from 'pg';
import {incidentDatabaseConfig} from '../src/config.ts';
import {IncidentRepository} from '../src/incidents/incidents.repository.ts';
import {manualIntake} from '../src/incidents/incidents.types.ts';
import {CoordinationRepository} from '../src/investigations/coordination.ts';
import {BoxLifecycleRepository} from '../src/investigations/box.repository.ts';
import {SDKBoxProvider} from '../src/investigations/box.provider.ts';
import type {InvestigationJob} from '../src/investigations/dispatch.ts';

async function until(check:()=>Promise<boolean>,message:string,timeout=30000){const deadline=Date.now()+timeout;while(Date.now()<deadline){if(await check())return;await delay(100);}assert.fail(message);}
function child(database:ReturnType<typeof incidentDatabaseConfig>,apiKey:string,mode:'create'|'recover',failDelete=false){
  const process=fork(fileURLToPath(new URL('./fixtures/recovery.worker.js',import.meta.url)),[],{execArgv:[],env:{PATH:globalThis.process.env.PATH??''},stdio:['ignore','ignore','ignore','ipc']});
  process.send({database,apiKey,mode,failDelete});return process;
}
async function stop(process:ChildProcess,signal:NodeJS.Signals='SIGTERM'){
  if(process.exitCode!==null||process.signalCode!==null)return;
  const exited=new Promise<void>(resolve=>process.once('close',()=>resolve()));process.kill(signal);await exited;
}

test('A killed Box owner retains its slot until a restarted process confirms cleanup',{
  skip:process.env.INCIDENT_SYSTEM_RECOVERY_HOSTED_CHECK!=='true',timeout:180000,
},async()=>{
  const apiKey=process.env.INCIDENT_SYSTEM_BOX_API_KEY;assert.ok(apiKey);
  const config=incidentDatabaseConfig(),name='incident_system_incident_test_'+randomUUID().replaceAll('-','');
  const admin=new Pool({...config,user:'postgres',database:'postgres',password:process.env.INCIDENT_SYSTEM_DATABASE_ADMIN_PASSWORD,max:1});
  let pool:Pool|undefined,created=false;const workers:ChildProcess[]=[];
  const provider=new SDKBoxProvider(apiKey);
  try{
    execFileSync('bin/tern',['--version'],{stdio:'pipe'});
    await admin.query(`CREATE DATABASE "${name}" OWNER "${config.user}"`);created=true;
    await admin.query(`REVOKE ALL ON DATABASE "${name}" FROM PUBLIC`);
    execFileSync('bin/tern',['migrate','-c','apps/incident/tern.conf','-m','apps/incident/src/incidents/migrations'],{env:{...process.env,INCIDENT_SYSTEM_INCIDENT_DATABASE_NAME:name},stdio:'pipe'});
    const database={...config,database:name};pool=new Pool({...database,max:5});
    const intake=new IncidentRepository(pool),coordinator=new CoordinationRepository(pool),resources=new BoxLifecycleRepository(pool);
    for(let n=0;n<4;n++)await intake.receive([manualIntake({summary:'Service errors were observed',services:['payment'],window:{start:new Date(Date.now()-60000).toISOString(),end:new Date().toISOString()}},randomUUID())]);
    const jobs=await pool.query<{payload:InvestigationJob}>('SELECT payload FROM incidents.investigation_outbox');for(const{payload}of jobs.rows)await coordinator.receive(payload,createHash('sha256').update(JSON.stringify(payload)).digest('hex'));
    const owner=child(database,apiKey,'create');workers.push(owner);
    const message=await new Promise<{created:boolean;investigationId:string;boxId:string}>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Hosted create did not finish')),100000);
      owner.once('message',value=>{clearTimeout(timer);const row=value as {created:boolean;investigationId:string;boxId:string};if(!row.created)reject(new Error('Hosted create failed'));else resolve(row);});
      owner.once('error',reject);owner.once('exit',()=>{clearTimeout(timer);reject(new Error('Hosted owner exited before creation'));});
    });
    await stop(owner,'SIGKILL');
    await pool.query("UPDATE incidents.investigations SET lease_until=now()-interval '1 second',run_deadline=now()-interval '1 second' WHERE id=$1",[message.investigationId]);
    const second=await coordinator.claim(120),third=await coordinator.claim(120);assert.ok(second&&third);
    assert.equal(await coordinator.claim(120),undefined,'The real orphan Box plus two other claims consume all three slots');
    const failing=child(database,apiKey,'recover',true);workers.push(failing);
    await until(async()=>(await intake.investigation(message.investigationId))?.cleanup_error==='delete_failed','Failed deletion must remain inspectable');
    assert.equal((await intake.investigation(message.investigationId))?.cleanup_pending,1);
    assert.equal(await coordinator.claim(120),undefined,'An unconfirmed deletion must not release a slot');
    await stop(failing);
    const restarted=child(database,apiKey,'recover');workers.push(restarted);
    await until(async()=>(await intake.investigation(message.investigationId))?.cleanup_pending===0,'A fresh recovery process must confirm deletion');
    await stop(restarted);
    const old=(await pool.query<{claim_token:string}>('SELECT claim_token FROM incidents.investigation_boxes WHERE investigation_id=$1',[message.investigationId])).rows[0];assert.ok(old);
    assert.equal(await resources.recordCreated(old.claim_token,'unrelated-resource'),false,'Late stale ownership cannot revive a deleted resource');
    await pool.query('UPDATE incidents.investigations SET available_at=now() WHERE id=$1',[message.investigationId]);
    const replacement=await new CoordinationRepository(pool).claim(120);assert.ok(replacement);assert.equal(replacement.investigationId,message.investigationId);assert.equal(replacement.attempt,2);
    await coordinator.fail(second,'worker_stopped');await coordinator.fail(third,'worker_stopped');await coordinator.fail(replacement,'worker_stopped');
    console.log(JSON.stringify({event:'recovery.hosted_verified',box_id:message.boxId,owner_killed:true,cleanup_restarted:true,retained_slot_verified:true}));
  }finally{
    for(const process of workers)await stop(process);
    let pending=false;
    if(pool){
      for(const resource of await new BoxLifecycleRepository(pool).pendingCleanup()){
        try{
          const ids=resource.boxId?[resource.boxId]:await provider.find({name:resource.name,label:resource.label,marker:resource.token},AbortSignal.timeout(15000));
          if(!ids.length&&resource.state!=='reserved'){pending=true;continue;}
          for(const id of ids)await provider.delete(id,AbortSignal.timeout(20000));
          await new BoxLifecycleRepository(pool).markDeleted(resource.token);
        }catch{pending=true;}
      }
      const count=await pool.query<{count:number}>("SELECT count(*)::int AS count FROM incidents.investigation_boxes WHERE state<>'deleted'");pending||=(count.rows[0]?.count??0)>0;
      await pool.end();
    }
    if(pending)console.error('Hosted cleanup unconfirmed; ownership retained in '+name);
    else if(created)await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
  }
});
