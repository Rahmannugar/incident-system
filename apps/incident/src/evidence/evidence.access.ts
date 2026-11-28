import {createHash, randomBytes} from 'node:crypto';
import type {Pool} from 'pg';
import type {Claim} from '../investigations/coordination.ts';
import {authenticateEvidenceCredential,issueEvidenceCredential,revokeEvidenceCredential,recordEvidenceResult} from './evidence.queries.js';

export interface EvidenceScope {
  incidentId:string;
  investigationId:string;
  attempt:number;
  services:readonly string[];
  source:'application'|'integration';
  window:{start:Date;end:Date};
}
export interface EvidenceAccess {authenticate(investigationId:string,token:string):Promise<EvidenceScope|null>}
export interface EvidenceProbeResult {version:1;runbooks:number;metrics:boolean;logs:boolean;traces:boolean;denialsVerified:true}
export interface EvidenceCredential {token:string;expiresAt:Date;scope:EvidenceScope}
interface ScopeRow {
  incident_id:string;investigation_id:string;attempt_no:number;services:string[];
  activity_source:string;window_start:Date;window_end:Date;
}
function scope(row:ScopeRow):EvidenceScope {
  if(row.activity_source!=='application'&&row.activity_source!=='integration')throw new Error('Invalid evidence source');
  return {incidentId:row.incident_id,investigationId:row.investigation_id,attempt:row.attempt_no,services:[...row.services],source:row.activity_source,window:{start:row.window_start,end:row.window_end}};
}
const digest=(token:string)=>createHash('sha256').update(token).digest('hex');
export class EvidenceAccessRepository implements EvidenceAccess {
  constructor(private readonly pool:Pool){}
  async issue(claim:Claim,ttlSeconds=120):Promise<EvidenceCredential> {
    if(!Number.isInteger(ttlSeconds)||ttlSeconds<1||ttlSeconds>120)throw new Error('Evidence credential lifetime must be between1 and120seconds');
    const token=randomBytes(32).toString('base64url');
    // Insertion copies scope and checks ownership in the same statement. A
    // rotated credential invalidates the prior digest for this attempt.
    const [row]=await issueEvidenceCredential.run({hash:digest(token),investigationId:claim.investigationId,incidentId:claim.incidentId,token:claim.token,attempt:claim.attempt,ttlSeconds},this.pool);
    if(!row)throw new Error('Evidence access requires a live owned investigation claim');
    return {token,expiresAt:row.expires_at,scope:scope(row)};
  }
  async authenticate(investigationId:string,token:string):Promise<EvidenceScope|null> {
    if(!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
    const [row]=await authenticateEvidenceCredential.run({hash:digest(token),investigationId},this.pool);
    return row?scope(row):null;
  }
  async recordResult(claim:Claim,result:EvidenceProbeResult):Promise<boolean> {
    if(Object.keys(result).length!==6||result.version!==1||!Number.isInteger(result.runbooks)||result.runbooks<0||result.runbooks>2||result.metrics!==true||result.logs!==true||typeof result.traces!=='boolean'||result.denialsVerified!==true)throw new Error('Invalid bounded evidence probe result');
    return (await recordEvidenceResult.run({investigationId:claim.investigationId,token:claim.token,result:JSON.stringify(result)},this.pool)).length===1;
  }
  async revoke(claim:Claim):Promise<void> {
    await revokeEvidenceCredential.run({investigationId:claim.investigationId,token:claim.token},this.pool);
  }
}
