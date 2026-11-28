import {setTimeout as delay} from 'node:timers/promises';
import type {Claim} from './coordination.ts';
import {BoxLifecycleRepository, type BoxResource} from './box.repository.ts';
import type {BoxProvider, ProviderResource} from './box.provider.ts';
import type {Executor} from './worker.ts';
import {log} from '../logger.ts';
import type {EvidenceAccessRepository,EvidenceCredential,EvidenceScope} from '../evidence/evidence.access.ts';
import type {EvidenceCatalog} from '../evidence/evidence.catalog.ts';

function identity(resource:BoxResource):ProviderResource {
  return {name:resource.name,label:resource.label,marker:resource.token};
}

// Cleanup gets its own bounded wait: cancelling local execution is not evidence
// that a remote Box stopped. The durable resource continues to occupy a slot.
async function cleanup(repository:BoxLifecycleRepository,provider:BoxProvider,resource:BoxResource,knownId?:string):Promise<boolean> {
  const signal=AbortSignal.timeout(60000);
  try {
    if(resource.state==='reserved'&&!knownId)return repository.markDeleted(resource.token);
    const ids=knownId?[knownId]:resource.boxId?[resource.boxId]:await provider.find(identity(resource),signal);
    if(!ids.length){await repository.markCleanupError(resource.token,'create_uncertain');return false;}
    for(const id of ids)await provider.delete(id,signal);
    const applied=await repository.markDeleted(resource.token);
    if(applied)log('info','investigation.box_deleted',{message:'Investigation Box deletion confirmed',investigation_id:resource.investigationId,attempt:resource.attempt});
    return applied;
  }catch{
    try{await repository.markCleanupError(resource.token,'delete_failed');}catch{/* Persisted intent retains ownership until storage recovers. */}
    log('warn','investigation.box_cleanup_pending',{message:'Investigation Box cleanup is unconfirmed; its slot remains occupied',investigation_id:resource.investigationId,attempt:resource.attempt});
    return false;
  }
}

export interface EvidenceExecution {
  origin:string;
  access:EvidenceAccessRepository;
  catalog(scope:EvidenceScope):Promise<EvidenceCatalog>;
  release(scope:EvidenceScope):unknown;
}
export function boxExecutor(repository:BoxLifecycleRepository,provider:BoxProvider,evidence?:EvidenceExecution):Executor {
  return async(_scope,signal,claim:Claim)=>{
    const resource=await repository.reserve(claim);
    let id=resource.boxId;
    let completed=false;
    let credential:EvidenceCredential|undefined;
    try{
      signal.throwIfAborted();
      if(evidence)credential=await evidence.access.issue(claim);
      const providerIdentity={...identity(resource),...(evidence?{evidenceOrigin:evidence.origin}:{})};
      if(!await repository.beginCreate(resource.token))throw new Error('Box create intent is already owned');
      // Exactly one create call follows the persisted intent. An ambiguous result
      // is reconciled by that identity, never retried as another create request.
      resource.state='creating';
      id=await provider.create(providerIdentity,signal);
      if(!await repository.recordCreated(resource.token,id))throw new Error('Box ownership could not be persisted');
      resource.boxId=id;resource.state='created';
      log('info','investigation.box_created',{message:'Dedicated investigation Box created',investigation_id:claim.investigationId,attempt:claim.attempt,box_id:id});
      const result=await provider.probe({...providerIdentity,id},signal);
      signal.throwIfAborted();
      if(!await repository.recordProbe(resource.token,result))throw new Error('Box probe could not be persisted');
      if(evidence&&credential){
        const catalog=await evidence.catalog(credential.scope);
        const result=await provider.evidence({...providerIdentity,id},{origin:evidence.origin,token:credential.token,investigationId:claim.investigationId,services:credential.scope.services,window:{start:credential.scope.window.start.toISOString(),end:credential.scope.window.end.toISOString()},runbooks:catalog.runbooks.map(({path,content,sha256})=>({path,content,sha256}))},signal);
        signal.throwIfAborted();
        if(!await evidence.access.recordResult(claim,result))throw new Error('Evidence result could not be persisted');
      }
      completed=true;
    }finally{
      try{
        if(evidence&&credential)await evidence.access.revoke(claim);
      }finally{
        if(evidence&&credential)evidence.release(credential.scope);
        if(!await cleanup(repository,provider,resource,id))throw new Error('Box cleanup is unconfirmed');
      }
    }
    if(!completed)throw new Error('Box probe did not complete');
  };
}

export async function recoverBoxes(repository:BoxLifecycleRepository,provider:BoxProvider,signal:AbortSignal):Promise<void> {
  while(!signal.aborted){
    try{
      for(const resource of await repository.pendingCleanup()){
        if(signal.aborted)break;
        await cleanup(repository,provider,resource);
      }
    }catch{log('warn','investigation.box_recovery_unavailable',{message:'Box recovery storage is unavailable; persisted ownership is retained'});}
    try{await delay(5000,undefined,{signal});}catch{break;}
  }
}
