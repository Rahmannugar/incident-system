import assert from 'node:assert/strict';
import {readFile, readdir, stat} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';

function object(value:unknown):Record<string,unknown>{
  assert.ok(value && typeof value==='object' && !Array.isArray(value),'Invalid saved report');
  return value as Record<string,unknown>;
}
function text(value:unknown):string{
  assert.equal(typeof value,'string','Invalid saved report text');
  return (value as string).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'');
}
function list(value:unknown):unknown[]{assert.ok(Array.isArray(value),'Invalid saved report list');return value;}
function claims(title:string,value:unknown){
  const rows=list(value);if(!rows.length)return;
  console.log('\n'+title+':');
  for(const row of rows){const claim=object(row);console.log('- '+text(claim.statement));console.log('  Evidence: '+list(claim.evidence_refs).map(text).join(', '));}
}
function lines(title:string,value:unknown){
  const rows=list(value);if(!rows.length)return;
  console.log('\n'+title+':');for(const row of rows)console.log('- '+text(row));
}

export function displayReports(value:unknown,artifact:string){
  const saved=object(value),reports=list(saved.reports);
  console.log('\nAI investigation reports — '+text(saved.scenario));
  console.log('Saved JSON: '+artifact);
  if(typeof saved.diagnosis_verified==='boolean')console.log('Scenario diagnosis check: '+(saved.diagnosis_verified?'passed':'not verified'));
  for(const entry of reports){
    const result=object(entry),report=object(result.report),window=object(report.window);
    console.log('\n'+'='.repeat(64));
    console.log('Services: '+list(report.services).map(text).join(', '));
    console.log('Investigation: '+text(result.investigation_id));
    console.log('Model: '+text(result.model)+' | Confidence: '+text(report.confidence));
    console.log('Window: '+text(window.start)+' → '+text(window.end));
    console.log('\nSummary:\n'+text(report.summary));
    claims('Observed facts',report.observations);claims('Findings',report.findings);
    if(report.likely_cause===null)console.log('\nLikely cause: Not established.');
    else claims('Likely cause',[report.likely_cause]);
    const timeline=list(report.timeline);
    if(timeline.length){console.log('\nTimeline:');for(const item of timeline){const row=object(item);console.log('- '+text(row.at)+' '+text(row.description));}}
    claims('Alternative explanations',report.alternatives);
    lines('Limitations',report.limitations);lines('Suggested follow-up',report.follow_up);
  }
}

async function latestArtifact():Promise<string>{
  const directory=resolve('local/runtime/demonstrations');
  const entries=await readdir(directory,{withFileTypes:true});
  const files=await Promise.all(entries.filter(entry=>entry.isDirectory()).map(async entry=>{
    const path=join(directory,entry.name,'reports.json');
    try{return {path,time:(await stat(path)).mtimeMs};}catch{return undefined;}
  }));
  const latest=files.filter(file=>file!==undefined).sort((a,b)=>b.time-a.time)[0];
  assert.ok(latest,'No completed demo report found. Run task demo:incident first.');
  return latest.path;
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  void (async()=>{
    assert.ok(process.argv.length<=3,'Usage: task demo:report -- [reports.json]');
    const artifact=process.argv[2]?resolve(process.argv[2]):await latestArtifact();
    displayReports(JSON.parse(await readFile(artifact,'utf8')) as unknown,artifact);
  })().catch(()=>{console.error('Could not read a completed demo report. Run task demo:incident, then task demo:report; or pass a saved reports.json path.');process.exitCode=1;});
}
