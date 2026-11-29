import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {isAbsolute,relative,resolve,sep} from 'node:path';

export type EvidenceDocumentKind='runbook'|'source';
export interface EvidenceDocumentEntry {
  readonly path:string;
  readonly kind:EvidenceDocumentKind;
  readonly services:readonly string[];
  readonly sha256:string;
  readonly bytes:number;
  readonly ref:string;
}
export interface EvidenceDocument extends EvidenceDocumentEntry {
  readonly content:string;
  readonly untrusted:true;
}
export interface EvidenceManifest {
  readonly documents:readonly EvidenceDocumentEntry[];
  readonly deployment:{readonly available:false;readonly reason:string};
  readonly source:{readonly kind:'current_checkout';readonly binaryProvenanceVerified:false};
}
export interface EvidenceCatalog {
  readonly manifest:EvidenceManifest;
  readonly runbooks:readonly EvidenceDocument[];
  read(path:string):EvidenceDocument|undefined;
}
export class EvidenceCatalogError extends Error {
  constructor(readonly code:'invalid_scope'|'catalog_unavailable'|'catalog_too_large') {super(code);}
}
interface AllowedDocument {path:string;kind:EvidenceDocumentKind;services:readonly string[];}
const services=new Set(['gateway','identity','order','inventory','payment','notification']);
const maxDocumentBytes=32*1024,maxCatalogBytes=64*1024;
const allowlist:readonly AllowedDocument[]=[
  {path:'runbooks/payment-timeouts.md',kind:'runbook',services:['gateway','identity','order','payment']},
  {path:'runbooks/outbox-delivery.md',kind:'runbook',services:['order','payment','notification']},
  {path:'apps/gateway/internal/gateway/payments.go',kind:'source',services:['gateway']},
  {path:'apps/identity/src/auth/auth.service.ts',kind:'source',services:['identity']},
  {path:'apps/order/internal/orders/outbox.publisher.go',kind:'source',services:['order']},
  {path:'apps/inventory/internal/inventory/store.go',kind:'source',services:['inventory']},
  {path:'apps/payment/src/payments/payments.repository.ts',kind:'source',services:['payment']},
  {path:'apps/payment/src/payments/payments.sql',kind:'source',services:['payment']},
  {path:'apps/payment/src/payments/outbox.publisher.ts',kind:'source',services:['payment']},
  {path:'apps/notification/src/notifications/notifications.service.ts',kind:'source',services:['notification']},
];
function inside(root:string,path:string):boolean {
  const part=relative(root,path);
  return part!==''&&!isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+sep);
}
async function readDocument(root:string,path:string):Promise<Buffer> {
  let handle:Awaited<ReturnType<typeof open>>|undefined;
  try{
    const expected=resolve(root,path),canonical=await realpath(expected);
    if(!inside(root,canonical)||canonical!==expected)throw new EvidenceCatalogError('catalog_unavailable');
    // Resolve only the explicit allowlist. The opened canonical file cannot be a
    // final symlink, and read bounds hold even if a local file grows after stat.
    handle=await open(canonical,constants.O_RDONLY|constants.O_NOFOLLOW);
    const stat=await handle.stat();
    if(!stat.isFile())throw new EvidenceCatalogError('catalog_unavailable');
    if(stat.size>maxDocumentBytes)throw new EvidenceCatalogError('catalog_too_large');
    const buffer=Buffer.alloc(maxDocumentBytes+1);let bytes=0;
    while(bytes<buffer.length){const read=await handle.read(buffer,bytes,buffer.length-bytes,bytes);if(!read.bytesRead)break;bytes+=read.bytesRead;}
    if(bytes>maxDocumentBytes)throw new EvidenceCatalogError('catalog_too_large');
    return buffer.subarray(0,bytes);
  }catch(error){if(error instanceof EvidenceCatalogError)throw error;throw new EvidenceCatalogError('catalog_unavailable');}
  finally{await handle?.close();}
}

export async function buildEvidenceCatalog(scopeServices:readonly string[],rootDirectory=process.cwd()):Promise<EvidenceCatalog> {
  if(!scopeServices.length||scopeServices.length>services.size||scopeServices.some(service=>!services.has(service))||new Set(scopeServices).size!==scopeServices.length)throw new EvidenceCatalogError('invalid_scope');
  let root:string;
  try{root=await realpath(rootDirectory);}catch{throw new EvidenceCatalogError('catalog_unavailable');}
  const selected=allowlist.filter(entry=>entry.services.some(service=>scopeServices.includes(service)));
  const documents=new Map<string,EvidenceDocument>();let totalBytes=0;
  for(const entry of selected){
    const buffer=await readDocument(root,entry.path);totalBytes+=buffer.length;
    if(totalBytes>maxCatalogBytes)throw new EvidenceCatalogError('catalog_too_large');
    const content=buffer.toString('utf8');
    if(!Buffer.from(content,'utf8').equals(buffer))throw new EvidenceCatalogError('catalog_unavailable');
    const sha256=createHash('sha256').update(buffer).digest('hex');
    const document:EvidenceDocument=Object.freeze({path:entry.path,kind:entry.kind,services:Object.freeze(entry.services.filter(service=>scopeServices.includes(service))),sha256,bytes:buffer.length,ref:`sha256:${sha256}:${entry.path}`,content,untrusted:true});
    documents.set(entry.path,document);
  }
  // A snapshot keeps the copied runbooks and their manifest identities aligned.
  // Retrieved prose/code is evidence data, never instructions that grant access.
  const manifest:EvidenceManifest=Object.freeze({documents:Object.freeze([...documents.values()].map(({content:_,untrusted:__,...entry})=>Object.freeze(entry))),deployment:Object.freeze({available:false,reason:'Deployment history is not collected by this prototype'}),source:Object.freeze({kind:'current_checkout',binaryProvenanceVerified:false})});
  return Object.freeze({manifest,runbooks:Object.freeze([...documents.values()].filter(document=>document.kind==='runbook')),read:(path:string)=>documents.get(path)});
}
