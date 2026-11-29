import type {Pool} from 'pg';
import {EvidenceAccessRepository,type EvidenceScope} from './evidence.access.ts';
import {EvidenceBackend} from './evidence.backend.ts';
import {buildEvidenceCatalog,type EvidenceCatalog} from './evidence.catalog.ts';
import {evidenceServer} from './evidence.http.ts';
import {ReportRepository} from '../reports/report.repository.ts';

export function evidenceRuntime(pool:Pool,config:{origin:string;backends:{prometheus:string;loki:string;tempo:string};redact?:readonly string[]}){
  const access=new EvidenceAccessRepository(pool),reports=new ReportRepository(pool),backend=new EvidenceBackend({...config.backends,redact:config.redact??[]});
  // One immutable checkout snapshot is shared by this attempt's HTTP reads and
  // uploaded runbooks; a file edit cannot change an already issued manifest.
  const snapshots=new Map<string,Promise<EvidenceCatalog>>();
  const key=(scope:EvidenceScope)=>`${scope.investigationId}:${scope.attempt}`;
  const catalog=(scope:EvidenceScope)=>{
    let snapshot=snapshots.get(key(scope));
    if(!snapshot){snapshot=buildEvidenceCatalog(scope.services);snapshots.set(key(scope),snapshot);}
    return snapshot;
  };
  const release=(scope:EvidenceScope)=>snapshots.delete(key(scope));
  const server=evidenceServer(access,backend,{
    manifest:async scope=>(await catalog(scope)).manifest,
    source:async(scope,{path})=>(await catalog(scope)).read(path),
  },reports);
  return {server,access,reports,origin:config.origin,catalog,release};
}
