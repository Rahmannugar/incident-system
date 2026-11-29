import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {Pool,Client,type PoolClient} from 'pg';
import {paymentDatabaseConfig} from '../src/config.ts';
import {PaymentRepository} from '../src/payments/payments.repository.ts';

test('Blocked Payment reads expose real lock evidence with an exhausted business pool', {timeout:15000},async()=>{
  const pool=new Pool({...paymentDatabaseConfig(),max:2}),repository=new PaymentRepository(pool);
  const observations:Record<string,unknown>[]=[],original=console.log;
  console.log=(line:unknown)=>{try{const row=JSON.parse(String(line)) as Record<string,unknown>;if(row.event==='database.lock_wait')observations.push(row);}catch{}};
  let blocker:PoolClient|undefined;
  let pending:Promise<unknown>|undefined;
  try{
    assert.equal(await repository.find(randomUUID()),undefined);
    assert.equal(observations.length,0,'Fast reads must not invent a database lock');
    blocker=await pool.connect();await blocker.query('BEGIN');
    await blocker.query('LOCK TABLE payments.attempts IN ACCESS EXCLUSIVE MODE');
    pending=repository.find(randomUUID()).catch(error=>error);
    const end=Date.now()+1500;while(!observations.length&&Date.now()<end)await delay(20);
    const observed=observations[0];assert.ok(observed,'Blocked reads must expose the real wait while the query is active');
    assert.equal(observed.operation,'payment.read');assert.equal(observed.wait_event_type,'Lock');assert.equal(observed.wait_event,'relation');
    assert.equal(observed.relation_schema,'payments');assert.equal(observed.relation_name,'attempts');
    assert.equal(observed.waiting_lock_mode,'AccessShareLock');assert.equal(observed.blocking_lock_mode,'AccessExclusiveLock');assert.ok(Number(observed.blocking_count)>0);
    assert.equal(Object.hasOwn(observed,'query'),false);assert.equal(Object.hasOwn(observed,'pid'),false);
    const password=paymentDatabaseConfig().password;if(typeof password==='string'&&password)assert.equal(JSON.stringify(observations).includes(password),false);
    await blocker.query('ROLLBACK');blocker.release();blocker=undefined;
    assert.equal(await pending,undefined,'Read completes normally after the blocker releases its lock');
    assert.equal(await repository.find(randomUUID()),undefined);assert.equal(observations.length,1,'Recovered reads must not keep reporting a stale lock');
  }finally{
    if(blocker){await blocker.query('ROLLBACK');blocker.release();}
    await pending;console.log=original;await pool.end();
  }
});


test('A queued lock upgrade is not reported as a nonconflicting granted blocker', {timeout:15000},async()=>{
  const config=paymentDatabaseConfig(),pool=new Pool(config),repository=new PaymentRepository(pool);
  const holder=new Client(config),upgrader=new Client(config),observations:unknown[]=[],original=console.log;
  console.log=(line:unknown)=>{try{const row=JSON.parse(String(line));if(row.event==='database.lock_wait')observations.push(row);}catch{}};
  let upgrade:Promise<unknown>|undefined,read:Promise<unknown>|undefined;
  try{
    await holder.connect();await upgrader.connect();
    await holder.query('BEGIN');await holder.query('SELECT id FROM payments.attempts LIMIT 0');
    await upgrader.query('BEGIN');await upgrader.query('SELECT id FROM payments.attempts LIMIT 0');
    const {rows:[backend]}=await upgrader.query<{pid:number}>('SELECT pg_backend_pid() AS pid');assert.ok(backend);
    upgrade=upgrader.query('LOCK TABLE payments.attempts IN ACCESS EXCLUSIVE MODE').catch(error=>error);
    const end=Date.now()+1000;let queued=false;
    while(Date.now()<end){const {rows:[activity]}=await pool.query<{wait_event_type:string}>('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',[backend.pid]);if(activity?.wait_event_type==='Lock'){queued=true;break;}await delay(20);}
    assert.equal(queued,true,'The upgrader must be queued before the later reader');
    read=repository.find(randomUUID()).catch(error=>error);
    await delay(600);
    assert.equal(observations.length,0,'A soft blocker holding AccessShareLock must not be described as an exclusive lock holder');
  }finally{
    await holder.query('ROLLBACK').catch(()=>{});await upgrade;await upgrader.query('ROLLBACK').catch(()=>{});await read;
    await Promise.all([holder.end(),upgrader.end(),pool.end()]);console.log=original;
  }
});
