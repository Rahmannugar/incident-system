export interface ReportScope {
  incidentId:string;
  investigationId:string;
  attempt:number;
  services:readonly string[];
  window:{start:Date;end:Date};
}
export interface ReportClaim {statement:string;evidence_refs:string[]}
export interface InvestigationReport {
  version:1;
  incident_id:string;
  investigation_id:string;
  services:string[];
  window:{start:string;end:string};
  summary:string;
  timeline:{at:string;description:string;evidence_refs:string[]}[];
  observations:ReportClaim[];
  findings:ReportClaim[];
  likely_cause:ReportClaim|null;
  alternatives:ReportClaim[];
  confidence:'low'|'medium'|'high';
  limitations:string[];
  follow_up:string[];
}
export class ReportValidationError extends Error {
  constructor(readonly code:'invalid_report'|'unissued_evidence'|'unsupported_confidence'='invalid_report'){super(code);}
}
const text=(maxLength:number)=>({type:'string',minLength:1,maxLength});
const refs={type:'array',minItems:1,maxItems:6,items:text(300)};
const claim={type:'object',additionalProperties:false,required:['statement','evidence_refs'],properties:{statement:text(600),evidence_refs:refs}};
export const reportSchema={
  type:'object',additionalProperties:false,
  required:['version','incident_id','investigation_id','services','window','summary','timeline','observations','findings','likely_cause','alternatives','confidence','limitations','follow_up'],
  properties:{
    version:{type:'integer',enum:[1]},incident_id:text(36),investigation_id:text(36),
    services:{type:'array',minItems:1,maxItems:6,items:{type:'string',enum:['gateway','identity','order','inventory','payment','notification']}},
    window:{type:'object',additionalProperties:false,required:['start','end'],properties:{start:text(30),end:text(30)}},
    summary:text(1200),
    timeline:{type:'array',maxItems:20,items:{type:'object',additionalProperties:false,required:['at','description','evidence_refs'],properties:{at:text(30),description:text(400),evidence_refs:refs}}},
    observations:{type:'array',maxItems:12,items:claim},findings:{type:'array',maxItems:10,items:claim},
    likely_cause:{anyOf:[claim,{type:'null'}]},alternatives:{type:'array',maxItems:6,items:claim},
    confidence:{type:'string',enum:['low','medium','high']},
    limitations:{type:'array',minItems:1,maxItems:12,items:text(400)},follow_up:{type:'array',minItems:1,maxItems:8,items:text(400)},
  },
} as const;
function invalid():never{throw new ReportValidationError();}
function record(value:unknown,keys:readonly string[]):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value))return invalid();
  const row=value as Record<string,unknown>;
  if(Object.keys(row).length!==keys.length||keys.some(key=>!Object.hasOwn(row,key)))return invalid();
  return row;
}
function string(value:unknown,max:number):string {
  if(typeof value!=='string'||!value.trim()||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))return invalid();
  // Reports are externally model-generated. Reject credential-shaped material,
  // rather than persisting it as evidence or relying on a logging filter later.
  if(/\bBearer\s+\S{8,}|\b(?:box_|sig_|sk-)[A-Za-z0-9_-]{12,}|\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{8,}|(?:https?|rediss?):\/\/[^\s/@]+:[^\s/@]+@/i.test(value))return invalid();
  return value;
}
function list<T>(value:unknown,min:number,max:number,parse:(entry:unknown)=>T):T[]{
  if(!Array.isArray(value)||value.length<min||value.length>max)return invalid();
  return value.map(parse);
}
function date(value:unknown):string {
  const input=string(value,30);
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(input)||!Number.isFinite(Date.parse(input)))return invalid();
  const canonical=new Date(input).toISOString();
  // Date.parse normalizes impossible calendar dates; reject those normalizations.
  const normalized=input.includes('.')?input.slice(0,-1).padEnd(23,'0')+'Z':input.slice(0,-1)+'.000Z';
  if(canonical!==normalized)return invalid();
  return canonical;
}
export function validateReport(value:unknown,scope:ReportScope,knownRefs:ReadonlySet<string>):InvestigationReport {
  let serialized:string;
  try{serialized=JSON.stringify(value);}catch{return invalid();}
  if(typeof serialized!=='string'||Buffer.byteLength(serialized)>30*1024)return invalid();
  const row=record(value,reportSchema.required);
  if(row.version!==1||row.incident_id!==scope.incidentId||row.investigation_id!==scope.investigationId)return invalid();
  const services=list(row.services,1,6,item=>string(item,32));
  if(new Set(services).size!==services.length||services.length!==scope.services.length||services.some(service=>!scope.services.includes(service)))return invalid();
  const window=record(row.window,['start','end']),start=date(window.start),end=date(window.end);
  if(start!==scope.window.start.toISOString()||end!==scope.window.end.toISOString())return invalid();
  const references=(input:unknown)=>{
    const values=list(input,1,6,item=>string(item,300));
    if(new Set(values).size!==values.length)return invalid();
    if(values.some(ref=>!knownRefs.has(ref)))throw new ReportValidationError('unissued_evidence');
    return values;
  };
  const statement=(input:unknown):ReportClaim=>{const item=record(input,['statement','evidence_refs']);return {statement:string(item.statement,600),evidence_refs:references(item.evidence_refs)};};
  const timeline=list(row.timeline,0,20,input=>{
    const item=record(input,['at','description','evidence_refs']),at=date(item.at),time=Date.parse(at);
    if(time<scope.window.start.getTime()||time>scope.window.end.getTime())return invalid();
    return {at,description:string(item.description,400),evidence_refs:references(item.evidence_refs)};
  });
  timeline.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
  const observations=list(row.observations,0,12,statement),findings=list(row.findings,0,10,statement),alternatives=list(row.alternatives,0,6,statement);
  const likelyCause=row.likely_cause===null?null:statement(row.likely_cause);
  if(!['low','medium','high'].includes(String(row.confidence)))return invalid();
  const confidence=row.confidence as InvestigationReport['confidence'];
  if((!knownRefs.size&&(confidence!=='low'||likelyCause!==null))||(confidence==='high'&&(!likelyCause||!findings.length||!observations.length))||(!observations.length&&confidence!=='low'))throw new ReportValidationError('unsupported_confidence');
  return {version:1,incident_id:scope.incidentId,investigation_id:scope.investigationId,services:[...scope.services],window:{start,end},summary:string(row.summary,1200),timeline,observations,findings,likely_cause:likelyCause,alternatives,confidence,limitations:list(row.limitations,1,12,input=>string(input,400)),follow_up:list(row.follow_up,1,8,input=>string(input,400))};
}
