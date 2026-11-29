import assert from 'node:assert/strict';
import {createServer,type ServerResponse} from 'node:http';
import {test} from 'node:test';
import {EvidenceBackend,EvidenceBackendError} from '../src/evidence/evidence.backend.ts';
import type {EvidenceScope} from '../src/evidence/evidence.access.ts';

const now=Date.parse('2026-11-28T12:00:00Z');
const scope:EvidenceScope={incidentId:'incident',investigationId:'investigation',attempt:1,services:['payment'],source:'integration',window:{start:new Date(now),end:new Date(now+120000)}};
const range={service:'payment',start:scope.window.start,end:scope.window.end};
const traceId='a'.repeat(32),spanId='b'.repeat(16);
function reply(response:ServerResponse,value:unknown){response.setHeader('Content-Type','application/json');response.end(JSON.stringify(value));}
async function fixture(work:(backend:EvidenceBackend,requests:URL[],set:(handler:(url:URL,response:ServerResponse)=>void)=>void)=>Promise<void>){
  const requests:URL[]=[];let handler:(url:URL,response:ServerResponse)=>void=(_url,response)=>reply(response,{});
  const server=createServer((request,response)=>{const url=new URL(request.url??'/','http://localhost');requests.push(url);handler(url,response);});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();assert.ok(address&&typeof address!=='string');const origin=`http://127.0.0.1:${address.port}`;
  try{await work(new EvidenceBackend({prometheus:origin,loki:origin,tempo:origin,redact:['private-provider-credential']}),requests,next=>{handler=next;});}
  finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
const failure=(status:number)=>(error:unknown)=>error instanceof EvidenceBackendError&&error.status===status;

test('Evidence metrics preserve service/source/time scope and reject unsupported backend access',async()=>{
  await fixture(async(backend,requests,set)=>{
    await assert.rejects(backend.metrics(scope,{...range,service:'order',kind:'outbox_depth'}),failure(403));
    await assert.rejects(backend.metrics(scope,{...range,start:new Date(now-1),kind:'outbox_depth'}),failure(403));
    await assert.rejects(backend.metrics(scope,{...range,kind:'arbitrary{query}' as 'outbox_depth'}),failure(400));
    assert.equal(requests.length,0,'Rejected scope must not reach a backend');
    assert.throws(()=>new EvidenceBackend({prometheus:'http://example.com'}));
    set((_url,response)=>reply(response,{status:'success',data:{result:[
      {metric:{service_name:'payment',source:'integration',process_role:'server',operation:'payment.get'},values:[[(now+30000)/1000,'2'],[(now-1)/1000,'999']]},
      {metric:{service_name:'payment',source:'application',process_role:'server'},values:[[(now+30000)/1000,'999']]},
      {metric:{service_name:'order',source:'integration',process_role:'server'},values:[[(now+30000)/1000,'999']]},
    ]}}));
    const result=await backend.metrics(scope,{...range,kind:'request_errors'});
    assert.equal(result.data.length,1);assert.equal(result.data[0]?.value,2);
    const request=requests.at(-1)!;
    assert.equal(request.pathname,'/api/v1/query_range');assert.equal(Number(request.searchParams.get('start')),(now+30000)/1000);
    assert.equal(Number(request.searchParams.get('end')),(now+120000)/1000);assert.ok(Number(request.searchParams.get('step'))>=30);
    assert.match(request.searchParams.get('query')??'',/service_name="payment",source="integration"/);
    assert.match(request.searchParams.get('query')??'',/\[30s\]/);
    assert.match(result.references[0]?.id??'',/^prometheus:[a-f0-9]{64}$/);
    await backend.health(scope,{service:'payment'});
    assert.match(requests.at(-1)?.searchParams.get('query')??'',/\(\{__name__=~/);
  });
});

test('Scoped logs paginate equal timestamps and corroborate filtered trace evidence',async()=>{
  await fixture(async(backend,requests,set)=>{
    const lockWait={wait_event_type:'Lock',wait_event:'relation',relation_schema:'payments',relation_name:'attempts',waiting_lock_mode:'AccessShareLock',blocking_lock_mode:'AccessExclusiveLock',blocking_count:2};
    const time=BigInt(now+30000)*1000000n,values=Array.from({length:5},(_,i)=>[String(time),JSON.stringify({service:'payment',source:'integration',trace_id:traceId,event:i===1?'database.lock_wait':`event.${i}`,message:i===0?'Bearer raw-credential private-provider-credential':'Observed request',...(i===1?{...lockWait,query:'SELECT private-provider-credential FROM private_table',blocker_pid:12345,blocking_pids:[12345],password:'private-provider-credential',connection_url:'postgresql://person:private-provider-credential@database.invalid'}:{})})]);
    set((url,response)=>{
      if(url.pathname.includes('loki'))reply(response,{status:'success',data:{result:[{values}]}});
      else reply(response,{batches:[
        {resource:{attributes:[{key:'service.name',value:{stringValue:'payment'}}]},scopeSpans:[{spans:[
          {traceId,spanId,name:'payment.get',startTimeUnixNano:String(time),endTimeUnixNano:String(time+1000000n)},
          {traceId,spanId:'c'.repeat(16),name:'outside-window',startTimeUnixNano:String(BigInt(now-1000)*1000000n),endTimeUnixNano:String(time)},
        ]}]},
        {resource:{attributes:[{key:'service.name',value:{stringValue:'order'}}]},scopeSpans:[{spans:[{traceId,spanId:'d'.repeat(16),name:'foreign-service',startTimeUnixNano:String(time),endTimeUnixNano:String(time+1000000n)}]}]},
      ]});
    });
    const first=await backend.logs(scope,{...range,limit:2});assert.equal(first.data.length,2);assert.ok(first.nextCursor);assert.match(first.nextCursor,/^\d+:2$/);
    assert.equal(JSON.stringify(first).includes('raw-credential'),false);assert.equal(JSON.stringify(first).includes('private-provider-credential'),false);
    const second=await backend.logs(scope,{...range,limit:2,cursor:first.nextCursor});assert.equal(second.data.length,2);assert.ok(second.nextCursor);
    const third=await backend.logs(scope,{...range,limit:2,cursor:second.nextCursor});assert.equal(third.data.length,1);assert.equal(third.nextCursor,undefined);
    const rows=[...first.data,...second.data,...third.data],events=rows.map(row=>row.event);assert.equal(new Set(events).size,5,'Equal timestamp pages cannot skip or replay rows');
    const lock=rows.find(row=>row.event==='database.lock_wait');assert.ok(lock,'Observed blocking evidence must reach the investigator');
    assert.deepEqual(Object.fromEntries(Object.keys(lockWait).map(key=>[key,lock[key]])),lockWait);
    for(const key of ['query','blocker_pid','blocking_pids','password','connection_url'])assert.equal(Object.hasOwn(lock,key),false,`${key} must not be exposed as evidence`);
    assert.equal(JSON.stringify(rows).includes('private-provider-credential'),false);
    assert.equal(requests[1]?.searchParams.get('end'),String(time),'Offset page includes the boundary timestamp');
    await assert.rejects(backend.logs(scope,{...range,limit:2,cursor:`${BigInt(now-1)*1000000n}:0`}),failure(403));
    const trace=await backend.trace(scope,{traceId});assert.equal(trace.data.length,1);assert.equal(trace.data[0]?.name,'payment.get');
    const traceRequests=requests.filter(url=>url.pathname.includes('/api/traces/')).length;
    set((_url,response)=>reply(response,{status:'success',data:{result:[]}}));
    await assert.rejects(backend.trace(scope,{traceId}),failure(404));
    assert.equal(requests.filter(url=>url.pathname.includes('/api/traces/')).length,traceRequests,'Trace lookup must not proceed without scoped source corroboration');
    set((_url,response)=>reply(response,{status:'success',data:{result:[{values:Array.from({length:100},(_,i)=>[String(time),JSON.stringify({service:'payment',source:'integration',event:`large.${i}`,message:'x'.repeat(512)})])}]}}));
    const bounded=await backend.logs(scope,{...range,limit:100});assert.ok(Buffer.byteLength(JSON.stringify(bounded))<=30*1024);assert.ok(bounded.data.length<100);assert.ok(bounded.nextCursor,'Output trimming must retain a continuation cursor even when backend returned its final page');
    set((_url,response)=>reply(response,{status:'success',data:{result:[{values:Array.from({length:200},(_,i)=>[String(time),JSON.stringify({service:'payment',source:'integration',event:`tie.${i}`})])}]}}));
    await assert.rejects(backend.logs(scope,{...range,limit:100}),failure(413),'An incomplete bounded tie group must not silently skip evidence');
  });
});

test('Evidence backend bounds response size and waiting without returning backend error contents',{timeout:10000},async()=>{
  await fixture(async(backend,_requests,set)=>{
    set((_url,response)=>response.end('x'.repeat(300000)));
    await assert.rejects(backend.logs(scope,{...range,limit:1}),failure(413));
    set((_url,response)=>{response.statusCode=500;response.end('private-provider-credential');});
    await assert.rejects(backend.logs(scope,{...range,limit:1}),error=>error instanceof EvidenceBackendError&&error.status===502&&!error.message.includes('private-provider-credential'));
    set(()=>{});const started=Date.now();
    await assert.rejects(backend.logs(scope,{...range,limit:1}),failure(502));
    assert.ok(Date.now()-started<8000,'Backend wait must remain bounded');
  });
});
