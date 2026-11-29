import {configureBoxTransport} from './box.transport.ts';
import {agentConfiguration,agentInput,agentModel,agentReportSchema,agentResult,agentToolObservationLimit,investigationPrompt,reportSubmissionSource} from './box.agent.ts';
import {evidenceBundle,evidenceResult,evidenceProbeSource} from './box.evidence.ts';
import {Agent,Box,BoxError} from '@upstash/box';
import {BoxProviderError,probeResult,providerId,providerResource,record,type ProviderErrorCode,type SDKRequest} from './box.provider.ts';

configureBoxTransport();

const probeSource=`'use strict';
const fs=require('node:fs');
(async()=>{
  const marker=fs.readFileSync('/workspace/home/marker.txt','utf8');
  if(!/^[a-f0-9-]{36}$/.test(marker))throw new Error('Invalid marker');
  const response=await fetch('https://upstash.com/docs/llms.txt',{redirect:'error',signal:AbortSignal.timeout(5000)});
  const outboundStatus=response.status;
  await response.body?.cancel();
  if(outboundStatus<200||outboundStatus>=300)throw new Error('Outbound probe failed');
  fs.writeFileSync('/workspace/home/result.json',JSON.stringify({marker,nodeVersion:process.version,outboundStatus}));
})().catch(()=>{process.exitCode=1;});
`;

function verifyBox(box:Box,resource:{evidenceOrigin?:string},expectedAgentModel?:string):void {
  const policy=box.networkPolicy;
  const allowed=['upstash.com',...(resource.evidenceOrigin?[new URL(resource.evidenceOrigin).hostname]:[]),...(expectedAgentModel?['api.openai.com']:[])];
  if(expectedAgentModel&&(box.modelConfig.harness!==Agent.Codex||![expectedAgentModel,expectedAgentModel.slice('openai/'.length)].includes(box.modelConfig.model??'')))throw new BoxProviderError('box_invalid_response');
  if(box.size!=='small'||policy.mode!=='custom'||policy.allowedDomains?.length!==allowed.length||!allowed.every(domain=>policy.allowedDomains?.includes(domain))||(policy.allowedCidrs?.length??0)!==0)throw new BoxProviderError('box_invalid_response');
}

function request(value:unknown):SDKRequest {
  const row=record(value);
  if(!row||typeof row.apiKey!=='string'||!row.apiKey||row.apiKey.length>4096||row.agentModel!==undefined&&!agentModel(row.agentModel))throw new BoxProviderError('box_rejected');
  const connection={apiKey:row.apiKey,...(typeof row.agentModel==='string'?{agentModel:row.agentModel}:{})};
  if(row.operation==='delete'&&providerId(row.id))return {...connection,operation:'delete',id:row.id};
  if(!providerResource(row.resource))throw new BoxProviderError('box_rejected');
  if(row.operation==='create'){
    if(row.agent!==undefined&&(!agentConfiguration(row.agent)||row.agent.model!==row.agentModel))throw new BoxProviderError('box_rejected');
    if(row.agentModel!==undefined&&!row.agent)throw new BoxProviderError('box_rejected');
    return {...connection,operation:'create',resource:row.resource,...(agentConfiguration(row.agent)?{agent:row.agent}:{})};
  }
  if(row.operation==='list')return {...connection,operation:'list',resource:row.resource};
  const resource=record(row.resource);
  if(!resource||!providerId(resource.id))throw new BoxProviderError('box_rejected');
  const withId={...row.resource,id:resource.id};
  if(row.operation==='evidence'&&evidenceBundle(row.bundle)&&row.resource.evidenceOrigin===row.bundle.origin)return {...connection,operation:'evidence',resource:withId,bundle:row.bundle};
  if(row.operation==='investigate'&&agentInput(row.input)&&row.input.model===row.agentModel)return {...connection,operation:'investigate',resource:withId,input:row.input};
  if(row.operation==='submitReport'&&agentResult(row.result)&&row.result.model===String(row.agentModel).slice('openai/'.length))return {...connection,operation:'submitReport',resource:withId,result:row.result};
  if(row.operation==='probe')return {...connection,operation:'probe',resource:withId};
  throw new BoxProviderError('box_rejected');
}
async function execute(input:SDKRequest):Promise<unknown>{
  const connection={apiKey:input.apiKey,enableTelemetry:false};
  if(input.operation==='create'){
    const box=await Box.create({...connection,name:input.resource.name,labels:[input.resource.label],runtime:'node',size:'small',timeout:20000,networkPolicy:{mode:'custom',allowedDomains:['upstash.com',...(input.resource.evidenceOrigin?[new URL(input.resource.evidenceOrigin).hostname]:[]),...(input.agentModel?['api.openai.com']:[])]},...(input.agent?{agent:{harness:Agent.Codex,model:input.agent.model,apiKey:input.agent.apiKey}}:{})});
    if(!providerId(box.id))throw new BoxProviderError('box_invalid_response');verifyBox(box,input.resource,input.agentModel);return box.id;
  }
  if(input.operation==='list'){
    const boxes:unknown=await Box.list({...connection,label:input.resource.label});
    if(!Array.isArray(boxes))throw new BoxProviderError('box_invalid_response');
    const matches:string[]=[];
    for(const value of boxes){
      const box=record(value);if(!box)throw new BoxProviderError('box_invalid_response');
      if(box.name!==input.resource.name||box.status==='deleted')continue;
      if(!Array.isArray(box.labels)||!box.labels.includes(input.resource.label)||!providerId(box.id))throw new BoxProviderError('box_invalid_response');
      matches.push(box.id);if(matches.length>100)throw new BoxProviderError('box_invalid_response');
    }
    return matches;
  }
  if(input.operation==='delete'){
    try{await Box.delete({...connection,boxIds:[input.id]});}
    catch(error){if(!(error instanceof BoxError&&error.statusCode===404))throw error;}
    // Hosted Box retains a deleted metadata tombstone with HTTP200. The SDK
    // get() object omits status, so inspect this exact resource through its API.
    for(let attempt=0;attempt<8;attempt++){
      const response=await fetch(`https://us-east-1.box.upstash.com/v2/box/${input.id}`,{
        headers:{'X-Box-Api-Key':input.apiKey},redirect:'error',signal:AbortSignal.timeout(5000),
      });
      if(response.status===404)return null;
      if(!response.ok)throw new BoxProviderError('box_unavailable');
      const data=record(await response.json());
      if(!data||data.id!==input.id)throw new BoxProviderError('box_invalid_response');
      if(data.status==='deleted')return null;
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    throw new BoxProviderError('box_unavailable');
  }
  if(input.operation==='investigate'){
    const box=await Box.get(input.resource.id,{...connection,timeout:95000});
    verifyBox(box,input.resource,input.agentModel);
    let tools=0;
    const run=await box.agent.run({
      prompt:investigationPrompt(input.input),responseSchema:agentReportSchema,
      timeout:90000,maxRetries:0,
      options:{modelReasoningEffort:'low',webSearch:false},
      // The SDK callback is an observation, not a pre-execution permission gate.
      // BoxError propagates through its event parser; parent cleanup then deletes
      // the Box before this attempt can release its durable resource slot.
      onToolUse:()=>{tools++;if(tools>agentToolObservationLimit)throw new BoxError('Agent tool observation limit reached');},
    });
    if(run.status!=='completed')throw new BoxProviderError('box_unavailable');
    const result={report:run.result,model:input.input.model.slice('openai/'.length),usage:{input_tokens:run.cost.inputTokens,output_tokens:run.cost.outputTokens,tool_calls:tools}};
    if(!agentResult(result)||Buffer.byteLength(JSON.stringify(result))>32768)throw new BoxProviderError('box_invalid_response');
    return result;
  }
  if(input.operation==='submitReport'){
    const box=await Box.get(input.resource.id,{...connection,timeout:15000});
    verifyBox(box,input.resource,input.agentModel);
    const body=JSON.stringify(input.result);
    if(Buffer.byteLength(body)>32768)throw new BoxProviderError('box_rejected');
    await box.files.write({path:'/workspace/home/report-submission.json',content:body});
    await box.files.write({path:'/workspace/home/submit-report.cjs',content:reportSubmissionSource});
    const run=await box.exec.command('timeout -k 1s 10s node /workspace/home/submit-report.cjs');
    if(run.status!=='completed'||run.exitCode!==0)throw new BoxProviderError('box_unavailable');
    const acknowledgement=record(JSON.parse(await box.files.read('/workspace/home/report-submitted.json',{length:4096})));
    if(acknowledgement?.accepted!==true)throw new BoxProviderError('box_invalid_response');
    return null;
  }
  if(input.operation==='evidence'){
    const box=await Box.get(input.resource.id,{...connection,timeout:55000});
    verifyBox(box,input.resource,input.agentModel);
    await box.files.write({path:'/workspace/home/evidence-access.json',content:JSON.stringify(input.bundle)});
    const directory=await box.exec.command('timeout -k 1s 3s mkdir -p /workspace/home/runbooks');
    if(directory.status!=='completed'||directory.exitCode!==0)throw new BoxProviderError('box_unavailable');
    for(const book of input.bundle.runbooks)await box.files.write({path:'/workspace/home/'+book.path,content:book.content});
    await box.files.write({path:'/workspace/home/evidence-probe.cjs',content:evidenceProbeSource});
    const run=await box.exec.command('timeout -k 2s 50s node /workspace/home/evidence-probe.cjs');
    if(run.status!=='completed'||run.exitCode!==0)throw new BoxProviderError('box_unavailable');
    const raw=await box.files.read('/workspace/home/evidence-result.json',{length:8192});
    let result:unknown;try{result=JSON.parse(raw);}catch{throw new BoxProviderError('box_invalid_response');}
    if(!evidenceResult(result))throw new BoxProviderError('box_invalid_response');return result;
  }
  if(input.operation!=='probe')throw new BoxProviderError('box_rejected');
  const box=await Box.get(input.resource.id,{...connection,timeout:20000});
  if(box.id!==input.resource.id)throw new BoxProviderError('box_invalid_response');
  verifyBox(box,input.resource,input.agentModel);
  await box.files.write({path:'/workspace/home/marker.txt',content:input.resource.marker});
  await box.files.write({path:'/workspace/home/probe.cjs',content:probeSource});
  const run=await box.exec.command('timeout -k 2s 10s node /workspace/home/probe.cjs');
  if(run.status!=='completed'||run.exitCode!==0)throw new BoxProviderError('box_unavailable');
  const timed=await box.exec.command("timeout -k 1s 1s node -e 'setInterval(()=>{},1000)'");
  if(timed.status!=='failed'||timed.exitCode!==124)throw new BoxProviderError('box_invalid_response');
  const raw=await box.files.read('/workspace/home/result.json',{length:8192});
  let value:unknown;try{value=JSON.parse(raw);}catch{throw new BoxProviderError('box_invalid_response');}
  const row=record(value);const result={...row,timeoutVerified:true};
  if(!probeResult(result,input.resource.marker))throw new BoxProviderError('box_invalid_response');
  return result;
}
function errorCode(error:unknown):ProviderErrorCode {
  if(error instanceof BoxProviderError)return error.code;
  if(error instanceof BoxError){
    if(error.statusCode===404)return 'box_not_found';
    if(error.statusCode&&error.statusCode>=400&&error.statusCode<500)return 'box_rejected';
  }
  return 'box_unavailable';
}
function reply(message:unknown,limit=16384):void {
  if(!process.send){process.exitCode=1;return;}
  if(Buffer.byteLength(JSON.stringify(message))>limit)message={ok:false,code:'box_invalid_response'};
  process.send(message,()=>{process.disconnect();process.exitCode=0;});
}
process.once('message',(value:unknown)=>{
  // Only fixed operations/results cross IPC. SDK errors, stdout and credentials
  // never become parent logs or investigation artifacts.
  void Promise.resolve().then(()=>request(value)).then(async input=>{const value=await execute(input);reply({ok:true,value},input.operation==='investigate'?40960:16384);},error=>reply({ok:false,code:errorCode(error)})).catch(error=>reply({ok:false,code:errorCode(error)}));
});
process.once('disconnect',()=>{process.exitCode=0;});
