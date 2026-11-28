import { Pool } from 'pg';
import { tracing } from '../../../packages/telemetry/ts/telemetry.ts';
import { incidentBoxConfig, incidentWorkerConfig } from './config.ts';
import { boxExecutor, recoverBoxes } from './investigations/box.lifecycle.ts';
import { SDKBoxProvider } from './investigations/box.provider.ts';
import { BoxLifecycleRepository } from './investigations/box.repository.ts';
import { CoordinationRepository } from './investigations/coordination.ts';
import { jobServer } from './investigations/jobs.http.ts';
import { runWorker } from './investigations/worker.ts';
import { log } from './logger.ts';

async function main(){
  const config=incidentWorkerConfig(),boxConfig=incidentBoxConfig(),shutdown=tracing('incident');
  const pool=new Pool({...config.database,max:6});
  pool.on('error',()=>log('warn','database.connection_lost',{message:'Incident worker database connection was lost'}));
  const repository=new CoordinationRepository(pool),server=jobServer(repository,pool,config.destination,config.keys);
  const controller=new AbortController();
  const resources=new BoxLifecycleRepository(pool),provider=new SDKBoxProvider(boxConfig.apiKey);
  let recovery:Promise<void>|undefined;
  const stop=()=>controller.abort();
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
  try{
    await pool.query('SELECT job_id FROM incidents.investigation_inbox LIMIT 0');
    await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(config.port,config.host,resolve);});
    const address=server.address();if(!address||typeof address==='string')throw new Error('Invalid worker listener');
    log('info','worker.started',{message:'Incident Box lifecycle worker started; no AI investigation',port:address.port});
    recovery=recoverBoxes(resources,provider,controller.signal);
    await runWorker(repository,boxExecutor(resources,provider),controller.signal,{kind:'box',deadlineSeconds:120});
  }finally{
    controller.abort();await recovery;
    const timer=setTimeout(()=>server.closeAllConnections(),6000);
    await new Promise<void>(resolve=>server.close(()=>resolve()));clearTimeout(timer);
    await shutdown();await pool.end();
    log('info','worker.stopped',{message:'Incident Box lifecycle worker stopped'});
  }
}
void main().catch(()=>{log('error','worker.start_failed',{message:'Incident Box lifecycle worker could not start'});process.exitCode=1;});
