import {traceFields} from '../../../packages/telemetry/ts/telemetry.ts';
export function log(level:'info'|'warn'|'error',event:string,fields:Record<string,string|number|boolean>={}) {
  console.log(JSON.stringify({time:new Date().toISOString(),service:'incident',level,event,...fields,...traceFields()}));
}
