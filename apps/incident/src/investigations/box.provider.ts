import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {agentConfiguration,agentInput,agentResult,type AgentConfiguration,type AgentInput,type AgentResult} from './box.agent.ts';
import {evidenceBundle,evidenceResult,evidenceOrigin,type EvidenceBundle,type EvidenceProbeResult} from './box.evidence.ts';

export interface ProviderResource {name:string;label:string;marker:string;evidenceOrigin?:string}
export interface ProviderResourceWithId extends ProviderResource {id:string}
export interface ProbeResult {marker:string;nodeVersion:string;outboundStatus:number;timeoutVerified:true}
export interface BoxProvider {
  create(resource:ProviderResource,signal:AbortSignal):Promise<string>;
  find(resource:ProviderResource,signal:AbortSignal):Promise<string[]>;
  probe(resource:ProviderResourceWithId,signal:AbortSignal):Promise<ProbeResult>;
  delete(id:string,signal:AbortSignal):Promise<void>;
  investigate(resource:ProviderResourceWithId,input:AgentInput,signal:AbortSignal):Promise<AgentResult>;
  submitReport(resource:ProviderResourceWithId,result:AgentResult,signal:AbortSignal):Promise<void>;
  evidence(resource:ProviderResourceWithId,bundle:EvidenceBundle,signal:AbortSignal):Promise<EvidenceProbeResult>;
}
export type ProviderErrorCode='box_interrupted'|'box_timeout'|'box_unavailable'|'box_invalid_response'|'box_not_found'|'box_rejected';
const codes:readonly ProviderErrorCode[]=['box_interrupted','box_timeout','box_unavailable','box_invalid_response','box_not_found','box_rejected'];
export class BoxProviderError extends Error {
  constructor(readonly code:ProviderErrorCode){super(code);this.name='BoxProviderError';}
}
export type SDKRequest={apiKey:string;agentModel?:string}&(
  |{operation:'create';resource:ProviderResource;agent?:AgentConfiguration}
  |{operation:'list';resource:ProviderResource}
  |{operation:'probe';resource:ProviderResourceWithId}
  |{operation:'delete';id:string}
  |{operation:'evidence';resource:ProviderResourceWithId;bundle:EvidenceBundle}
  |{operation:'investigate';resource:ProviderResourceWithId;input:AgentInput}
  |{operation:'submitReport';resource:ProviderResourceWithId;result:AgentResult}
);
export function record(value:unknown):Record<string,unknown>|undefined{return value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;}
export function providerId(value:unknown):value is string{return typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value);}
export function providerResource(value:unknown):value is ProviderResource {
  const row=record(value);
  return !!row&&typeof row.name==='string'&&/^[a-z0-9][a-z0-9_-]{0,99}$/.test(row.name)&&typeof row.label==='string'&&/^[a-zA-Z0-9._:-]{1,20}$/.test(row.label)&&typeof row.marker==='string'&&/^[a-f0-9-]{36}$/.test(row.marker)&&(row.evidenceOrigin===undefined||evidenceOrigin(row.evidenceOrigin));
}
export function probeResult(value:unknown,marker:string):value is ProbeResult {
  const row=record(value);
  return !!row&&Object.keys(row).length===4&&row.marker===marker&&typeof row.nodeVersion==='string'&&/^v\d+\.\d+\.\d+$/.test(row.nodeVersion)&&typeof row.outboundStatus==='number'&&Number.isInteger(row.outboundStatus)&&row.outboundStatus>=200&&row.outboundStatus<300&&row.timeoutVerified===true;
}

export class SDKBoxProvider implements BoxProvider {
  constructor(private readonly apiKey:string,private readonly agent?:AgentConfiguration){if(!apiKey||apiKey.length>4096||agent!==undefined&&!agentConfiguration(agent))throw new BoxProviderError('box_rejected');}
  private async call(request:SDKRequest,signal:AbortSignal):Promise<unknown>{
    if(signal.aborted)throw new BoxProviderError('box_interrupted');
    if(this.agent)request={...request,agentModel:this.agent.model};
    if(Buffer.byteLength(JSON.stringify(request))>131072)throw new BoxProviderError('box_rejected');
    // SDK static calls have no cancellation API. Isolate their local lifetime;
    // stopping this child does not prove remote creation/execution has stopped.
    return new Promise((resolve,reject)=>{
      const child=fork(fileURLToPath(new URL('./box.sdk-process.js',import.meta.url)),[],{execArgv:[],env:{PATH:process.env.PATH??'',LANG:process.env.LANG??'en_US.UTF-8'},stdio:['ignore','ignore','ignore','ipc'],serialization:'json'});
      let finished=false,answer:unknown,error:BoxProviderError|undefined,received=false;
      const kill=(code:ProviderErrorCode)=>{error??=new BoxProviderError(code);child.kill('SIGKILL');};
      const abort=()=>kill('box_interrupted');
      const timer=setTimeout(()=>kill('box_timeout'),request.operation==='create'?90000:request.operation==='investigate'?100000:request.operation==='evidence'?60000:request.operation==='submitReport'?20000:30000);
      const finish=()=>{
        if(finished)return;finished=true;clearTimeout(timer);signal.removeEventListener('abort',abort);
        if(error)reject(error);else if(received)resolve(answer);else reject(new BoxProviderError('box_unavailable'));
      };
      signal.addEventListener('abort',abort,{once:true});
      child.once('error',()=>{error??=new BoxProviderError('box_unavailable');finish();});
      child.once('close',finish);
      child.once('message',(message:unknown)=>{
        let size:number;try{size=Buffer.byteLength(JSON.stringify(message));}catch{kill('box_invalid_response');return;}
        const row=record(message);
        if(size>(request.operation==='investigate'?40960:16384)||!row||typeof row.ok!=='boolean'){kill('box_invalid_response');return;}
        if(row.ok){answer=row.value;received=true;}
        else if(typeof row.code==='string'&&codes.includes(row.code as ProviderErrorCode))error=new BoxProviderError(row.code as ProviderErrorCode);
        else error=new BoxProviderError('box_invalid_response');
        // Await close before releasing the local child and its IPC channel.
        child.kill('SIGKILL');
      });
      child.send(request,error=>{if(error)kill('box_unavailable');});
      if(signal.aborted)abort();
    });
  }
  async create(resource:ProviderResource,signal:AbortSignal):Promise<string>{
    if(!providerResource(resource))throw new BoxProviderError('box_rejected');
    const result=await this.call({operation:'create',apiKey:this.apiKey,resource,...(this.agent?{agent:this.agent}:{})},signal);
    if(!providerId(result))throw new BoxProviderError('box_invalid_response');return result;
  }
  async find(resource:ProviderResource,signal:AbortSignal):Promise<string[]>{
    if(!providerResource(resource))throw new BoxProviderError('box_rejected');
    const result=await this.call({operation:'list',apiKey:this.apiKey,resource},signal);
    if(!Array.isArray(result)||result.length>100||!result.every(providerId))throw new BoxProviderError('box_invalid_response');return result;
  }
  async probe(resource:ProviderResourceWithId,signal:AbortSignal):Promise<ProbeResult>{
    if(!providerResource(resource)||!providerId(resource.id))throw new BoxProviderError('box_rejected');
    const result=await this.call({operation:'probe',apiKey:this.apiKey,resource},signal);
    if(!probeResult(result,resource.marker))throw new BoxProviderError('box_invalid_response');return result;
  }
  async evidence(resource:ProviderResourceWithId,bundle:EvidenceBundle,signal:AbortSignal):Promise<EvidenceProbeResult>{
    if(!providerResource(resource)||!providerId(resource.id)||!evidenceBundle(bundle)||resource.evidenceOrigin!==bundle.origin)throw new BoxProviderError('box_rejected');
    const result=await this.call({operation:'evidence',apiKey:this.apiKey,resource,bundle},signal);
    if(!evidenceResult(result))throw new BoxProviderError('box_invalid_response');return result;
  }
  async investigate(resource:ProviderResourceWithId,input:AgentInput,signal:AbortSignal):Promise<AgentResult>{
    if(!this.agent||!providerResource(resource)||!providerId(resource.id)||!agentInput(input)||input.model!==this.agent.model)throw new BoxProviderError('box_rejected');
    const result=await this.call({operation:'investigate',apiKey:this.apiKey,resource,input},signal);
    if(!agentResult(result)||result.model!==this.agent.model.slice('openai/'.length))throw new BoxProviderError('box_invalid_response');return result;
  }
  async submitReport(resource:ProviderResourceWithId,result:AgentResult,signal:AbortSignal):Promise<void>{
    if(!this.agent||!providerResource(resource)||!providerId(resource.id)||!agentResult(result)||result.model!==this.agent.model.slice('openai/'.length))throw new BoxProviderError('box_rejected');
    const response=await this.call({operation:'submitReport',apiKey:this.apiKey,resource,result},signal);
    if(response!==null)throw new BoxProviderError('box_invalid_response');
  }
  async delete(id:string,signal:AbortSignal):Promise<void>{
    if(!providerId(id))throw new BoxProviderError('box_rejected');
    const result=await this.call({operation:'delete',apiKey:this.apiKey,id},signal);
    if(result!==null)throw new BoxProviderError('box_invalid_response');
  }
}
