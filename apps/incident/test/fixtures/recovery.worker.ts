import {Pool,type PoolConfig} from 'pg';
import {CoordinationRepository} from '../../src/investigations/coordination.ts';
import {BoxLifecycleRepository} from '../../src/investigations/box.repository.ts';
import {SDKBoxProvider} from '../../src/investigations/box.provider.ts';
import {recoverBoxes} from '../../src/investigations/box.lifecycle.ts';

interface Input {database:PoolConfig;apiKey:string;mode:'create'|'recover';failDelete?:boolean}
process.once('message',(input:Input)=>{void run(input).catch(()=>{process.send?.({failed:true});process.exitCode=1;process.disconnect();});});
async function run(input:Input){
  const pool=new Pool({...input.database,max:3}),repo=new BoxLifecycleRepository(pool),provider=new SDKBoxProvider(input.apiKey);
  const stop=new AbortController();process.on('SIGTERM',()=>stop.abort());
  try{
    if(input.mode==='create'){
      const coordinator=new CoordinationRepository(pool),claim=await coordinator.claim(120);
      if(!claim)throw new Error('No claim');
      const resource=await repo.reserve(claim);if(!await repo.beginCreate(claim.token))throw new Error('No ownership');
      const id=await provider.create({name:resource.name,label:resource.label,marker:resource.token},AbortSignal.timeout(90000));
      if(!await repo.recordCreated(claim.token,id))throw new Error('Lost resource');
      process.send?.({created:true,investigationId:claim.investigationId,boxId:id});
      // The parent deliberately SIGKILLs this owner after its resource is durable.
      await new Promise<void>(resolve=>stop.signal.addEventListener('abort',()=>resolve(),{once:true}));
    }else{
      if(input.failDelete)provider.delete=async()=>{throw new Error('Deliberate transport failure');};
      await recoverBoxes(repo,provider,stop.signal);
    }
  }finally{await pool.end();if(process.connected)process.disconnect();}
}
