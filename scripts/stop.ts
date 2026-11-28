import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const root=resolve(import.meta.dirname,'..');
const rows=execFileSync('ps',['-axo','pid=,command='],{encoding:'utf8'}).split('\n');
const targets:number[]=[];
for(const row of rows){
  const match=/^\s*(\d+)\s+(.+)$/.exec(row);if(!match)continue;
  const pid=Number(match[1]),command=match[2]??'';
  const launcher=/^(?:\S*\/)?node .*scripts\/services\.ts (?:incident|identity|payment|notification|gateway|order|inventory)(?: |$)/.test(command);
  const directNode=/^(?:\S*\/)?node (?:.* )?dist\/apps\/(?:incident|identity|payment|notification)\/src\/(?:main|publisher|dispatch-main|worker-main)\.js(?: |$)/.test(command);
  const directGo=['gateway','order','order-publisher','inventory'].some(name=>command===resolve(root,'bin',name)||command.startsWith(resolve(root,'bin',name)+' ')||command==='bin/'+name||command.startsWith('bin/'+name+' '));
  const tunnel=/^ngrok http http:\/\/127\.0\.0\.1:13005(?: |$)/.test(command);
  const cloudflare=/^(?:\S*\/)?cloudflared tunnel .*--url(?:=| )http:\/\/127\.0\.0\.1:13005(?: |$)/.test(command);
  if(pid===process.pid||!(launcher||directNode||directGo||tunnel||cloudflare))continue;
  // Match both a project launcher and its actual checkout, never another app's
  // process sharing a name or port. No environment/credential inspection needed.
  let cwd:string;try{cwd=execFileSync('lsof',['-a','-p',String(pid),'-d','cwd','-Fn'],{encoding:'utf8',stdio:['ignore','pipe','ignore']});}catch{continue;}
  if(!cloudflare&&!cwd.split('\n').includes('n'+root))continue;
  targets.push(pid);try{process.kill(pid,'SIGTERM');}catch{}
}
const end=Date.now()+65000;
while(targets.length&&Date.now()<end){
  for(let i=targets.length-1;i>=0;i--){try{process.kill(targets[i]!,0);}catch{targets.splice(i,1);}}
  if(targets.length)await delay(250);
}
if(targets.length)throw new Error('Some project processes are still shutting down; containers were left running to preserve cleanup');
console.log('Project native processes and temporary evidence tunnel stopped.');
