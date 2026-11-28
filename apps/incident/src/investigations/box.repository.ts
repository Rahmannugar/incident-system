import {createHash} from 'node:crypto';
import type {Pool, PoolClient} from 'pg';
import type {Claim} from './coordination.ts';
import {lockCoordinator} from './coordination.queries.js';
import {reserveBox,beginBoxCreate,recordCreatedBox,recordBoxProbe,markBoxDeleted,markBoxCleanupError,pendingBoxCleanup,type IReserveBoxResult} from './box.queries.js';

export interface BoxProbeResult {
  marker: string;
  nodeVersion: string;
  outboundStatus: number;
  timeoutVerified: true;
}
export type BoxCleanupError = 'create_uncertain' | 'delete_failed' | 'probe_failed' | 'worker_stopped';
export type BoxResourceState = 'reserved' | 'creating' | 'created' | 'cleanup_required' | 'deleted';
export interface BoxResource {
  investigationId: string;
  attempt: number;
  token: string;
  name: string;
  label: string;
  boxId?: string;
  state: BoxResourceState;
}
function resource(row: IReserveBoxResult): BoxResource {
  if (!['reserved','creating','created','cleanup_required','deleted'].includes(row.state)) throw new Error('Invalid Box resource state');
  return {investigationId:row.investigation_id,attempt:row.attempt_no,token:row.claim_token,name:row.name,label:row.label,...(row.box_id?{boxId:row.box_id}:{}),state:row.state as BoxResourceState};
}

export class BoxLifecycleRepository {
  constructor(private readonly pool: Pool) {}
  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client=await this.pool.connect();let discard=false;
    try {await client.query('BEGIN');await lockCoordinator.run(undefined,client);const result=await work(client);await client.query('COMMIT');return result;}
    catch(error){try{await client.query('ROLLBACK');}catch{discard=true;}throw error;}
    finally{client.release(discard);}
  }
  async reserve(claim: Claim): Promise<BoxResource> {
    return this.transaction(async client=>{
      const name=`incident-${claim.token}`,label=`is-${createHash('sha256').update(claim.token).digest('hex').slice(0,16)}`;
      const [row]=await reserveBox.run({investigationId:claim.investigationId,attempt:claim.attempt,token:claim.token,name,label},client);
      if(!row)throw new Error('Box reservation requires a live owned investigation claim');
      return resource(row);
    });
  }
  async beginCreate(token: string): Promise<boolean> {
    return this.transaction(async client=>(await beginBoxCreate.run({token},client)).length===1);
  }
  async recordCreated(token: string, boxId: string): Promise<boolean> {
    if(!boxId || boxId.length>256 || /[\x00-\x20\x7f]/.test(boxId))throw new Error('Invalid Box identifier');
    // Provider acknowledgements can arrive after lease expiry. Immutable attempt
    // identity records that resource for cleanup without reviving execution rights.
    return this.transaction(async client=>(await recordCreatedBox.run({token,boxId},client)).length===1);
  }
  async recordProbe(token: string, result: BoxProbeResult): Promise<boolean> {
    if(result.marker!==token || !/^v\d+\.\d+\.\d+$/.test(result.nodeVersion) || !Number.isInteger(result.outboundStatus) || result.outboundStatus<200 || result.outboundStatus>399 || result.timeoutVerified!==true)throw new Error('Invalid bounded Box probe result');
    const safe={marker:result.marker,nodeVersion:result.nodeVersion,outboundStatus:result.outboundStatus,timeoutVerified:true};
    return this.transaction(async client=>(await recordBoxProbe.run({token,result:JSON.stringify(safe)},client)).length===1);
  }
  async markDeleted(token: string): Promise<boolean> {
    // Only a provider-confirmed deletion permits this durable reservation to free
    // its shared slot. The caller owns verification; lease expiry is insufficient.
    return this.transaction(async client=>(await markBoxDeleted.run({token},client)).length===1);
  }
  async markCleanupError(token: string, code: BoxCleanupError): Promise<boolean> {
    if(!['create_uncertain','delete_failed','probe_failed','worker_stopped'].includes(code))throw new Error('Invalid Box cleanup category');
    return this.transaction(async client=>(await markBoxCleanupError.run({token,code},client)).length===1);
  }
  async pendingCleanup(): Promise<BoxResource[]> {
    return (await pendingBoxCleanup.run(undefined,this.pool)).map(resource);
  }
}
