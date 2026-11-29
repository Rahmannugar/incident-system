import {setTimeout as delay} from 'node:timers/promises';
import type {Claim} from './coordination.ts';
import {BoxLifecycleRepository, type BoxResource} from './box.repository.ts';
import {BoxProviderError,type BoxProvider,type ProviderResource} from './box.provider.ts';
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
    if(!ids.length){
      await repository.markCleanupError(resource.token,'create_uncertain');
      log('warn','investigation.box_cleanup_pending',{message:'Box creation remains uncertain; resource identity could not be found and its slot is retained',investigation_id:resource.investigationId,attempt:resource.attempt,error_code:'create_uncertain'});
      return false;
    }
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
  agent?:{model:string};
  access:EvidenceAccessRepository;
  catalog(scope:EvidenceScope):Promise<EvidenceCatalog>;
  release(scope:EvidenceScope):unknown;
}
export function boxExecutor(repository:BoxLifecycleRepository,provider:BoxProvider,evidence?:EvidenceExecution):Executor {
  return async(_scope,signal,claim:Claim)=>{
    const resource=await repository.reserve(claim);
    let id=resource.boxId;
    let completed=false;
    let phase='create';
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
      phase='probe';
      const result=await provider.probe({...providerIdentity,id},signal);
      signal.throwIfAborted();
      if(!await repository.recordProbe(resource.token,result))throw new Error('Box probe could not be persisted');
      if(evidence&&credential){
        credential=await evidence.access.issue(claim);
        const catalog=await evidence.catalog(credential.scope);
        phase='evidence';
        const result=await provider.evidence({...providerIdentity,id},{origin:evidence.origin,token:credential.token,investigationId:claim.investigationId,services:credential.scope.services,window:{start:credential.scope.window.start.toISOString(),end:credential.scope.window.end.toISOString()},runbooks:catalog.runbooks.map(({path,content,sha256})=>({path,content,sha256}))},signal);
        signal.throwIfAborted();
        if(!await evidence.access.recordResult(claim,result))throw new Error('Evidence result could not be persisted');
        if(evidence.agent){
          phase='agent';
          log('info','investigation.agent_started',{message:'Codex started the scoped incident investigation',investigation_id:claim.investigationId,incident_id:claim.incidentId,attempt:claim.attempt,model:evidence.agent.model});
          const result=await provider.investigate({...providerIdentity,id},{scope:{summary:_scope.summary.replace(/\bBearer\s+\S+|\b(?:sk-|box_|sig_)[A-Za-z0-9_-]{12,}/gi,'[redacted]').slice(0,1200),incidentId:claim.incidentId,investigationId:claim.investigationId,services:credential.scope.services,window:{start:credential.scope.window.start.toISOString(),end:credential.scope.window.end.toISOString()}},model:evidence.agent.model},signal);
          signal.throwIfAborted();
          log('info','investigation.report_generated',{message:'Codex returned a structured report for validation',investigation_id:claim.investigationId,attempt:claim.attempt,model:result.model,input_tokens:result.usage.input_tokens,output_tokens:result.usage.output_tokens,tool_calls:result.usage.tool_calls});
          phase='report';
          await provider.submitReport({...providerIdentity,id},result,signal);
          log('info','investigation.report_accepted',{message:'Validated investigation report was durably accepted',investigation_id:claim.investigationId,attempt:claim.attempt});
          signal.throwIfAborted();
        }
      }
      completed=true;
    }catch(error){
      log('warn','investigation.execution_failed',{message:'Investigation execution did not complete',investigation_id:claim.investigationId,attempt:claim.attempt,operation:phase,error_code:error instanceof BoxProviderError?error.code:'execution_failed'});
      throw error;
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
