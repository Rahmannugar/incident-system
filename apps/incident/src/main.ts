import {Pool} from 'pg';
import {tracing} from '../../../packages/telemetry/ts/telemetry.ts';
import {incidentConfig} from './config.ts';
import {IncidentRepository} from './incidents/incidents.repository.ts';
import {incidentServer} from './incidents/incidents.http.ts';
import {log} from './logger.ts';

async function main() {
  const config=incidentConfig(),shutdown=tracing('incident'),pool=new Pool(config.database);
  pool.on('error',()=>log('warn','database.connection_lost',{message:'Incident database connection was lost'}));
  const server=incidentServer(new IncidentRepository(pool),pool,config);
  try{
    await pool.query('SELECT id FROM incidents.investigations LIMIT 0');
    await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(config.port,config.host,resolve);});
    const address=server.address();if(!address||typeof address==='string')throw new Error('Invalid listener');
    log('info','incident.started',{message:'Incident service started',port:address.port});
  }catch(error){server.close();await pool.end();await shutdown();throw error;}
  let stopping=false;
  const stop=()=>{
    if(stopping)return;stopping=true;
    void(async()=>{
      const timer=setTimeout(()=>server.closeAllConnections(),6000);
      await new Promise<void>(resolve=>server.close(()=>resolve()));clearTimeout(timer);
      await shutdown();await pool.end();log('info','incident.stopped',{message:'Incident service stopped'});
    })().catch(()=>{log('error','incident.shutdown_failed',{message:'Incident service could not shut down cleanly'});process.exitCode=1;});
  };
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
}
void main().catch(()=>{log('error','incident.start_failed',{message:'Incident service could not start'});process.exitCode=1;});
