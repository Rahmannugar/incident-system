import {Pool} from 'pg';
import {tracing} from '../../../packages/telemetry/ts/telemetry.ts';
import {observeOutbox} from '../../../packages/telemetry/ts/metrics.ts';
import {incidentDispatchConfig} from './config.ts';
import {DispatchRepository} from './investigations/dispatch.ts';
import {DispatchPublisher} from './investigations/dispatch.publisher.ts';
import {log} from './logger.ts';

async function main(){
  const config=incidentDispatchConfig(),shutdown=tracing('incident');
  const pool=new Pool({...config.database,max:3});
  pool.on('error',()=>log('warn','database.connection_lost',{message:'Incident dispatch database connection was lost'}));
  const repository=new DispatchRepository(pool),publisher=new DispatchPublisher(repository,config);
  const controller=new AbortController();
  const stop=()=>controller.abort();
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
  observeOutbox(()=>repository.metrics());
  try{await pool.query('SELECT job_id FROM incidents.investigation_outbox LIMIT 0');await publisher.run(controller.signal,config.database);}
  finally{controller.abort();await shutdown();await pool.end();}
}
void main().catch(()=>{log('error','outbox.start_failed',{message:'Investigation dispatch publisher could not start'});process.exitCode=1;});
