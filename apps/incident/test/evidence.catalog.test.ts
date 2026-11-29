import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {buildEvidenceCatalog,EvidenceCatalogError} from '../src/evidence/evidence.catalog.ts';

async function paymentCheckout(root:string) {
  for(const path of ['runbooks/payment-timeouts.md','runbooks/outbox-delivery.md','apps/payment/src/payments/payments.repository.ts','apps/payment/src/payments/payments.sql','apps/payment/src/payments/outbox.publisher.ts']){
    await mkdir(dirname(join(root,path)),{recursive:true});await writeFile(join(root,path),`Evidence from ${path}\n`);
  }
}
test('Evidence catalog snapshots only scoped allowlisted source and runbooks with exact content identities',async()=>{
  const catalog=await buildEvidenceCatalog(['payment']);
  assert.equal(catalog.runbooks.length,2);
  assert.equal(catalog.manifest.deployment.available,false);
  assert.equal(catalog.manifest.source.binaryProvenanceVerified,false);
  assert.ok(catalog.manifest.documents.every(document=>document.services.every(service=>service==='payment')));
  for(const entry of catalog.manifest.documents){
    assert.equal('content' in entry,false);
    const document=catalog.read(entry.path);assert.ok(document);assert.equal(document.untrusted,true);
    assert.equal(document.sha256,createHash('sha256').update(document.content).digest('hex'));
    assert.equal(document.bytes,Buffer.byteLength(document.content));assert.ok(document.ref.includes(document.sha256));
  }
  for(const path of ['.env','local/runtime/scenarios/ground-truth.json','scripts/scenarios.ts','apps/identity/src/auth/auth.service.ts','../.env','runbooks/../.env'])assert.equal(catalog.read(path),undefined);
  const root=await mkdtemp(join(tmpdir(),'incident-evidence-catalog-'));
  try{
    await paymentCheckout(root);const snapshot=await buildEvidenceCatalog(['payment'],root);
    const path='runbooks/payment-timeouts.md',before=snapshot.read(path);await writeFile(join(root,path),'changed after snapshot');assert.equal(snapshot.read(path),before);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('Evidence catalog rejects files outside checkout and oversized allowed files',async()=>{
  const root=await mkdtemp(join(tmpdir(),'incident-evidence-catalog-')),outside=await mkdtemp(join(tmpdir(),'incident-evidence-outside-'));
  try{
    await paymentCheckout(root);const path=join(root,'runbooks/payment-timeouts.md');await rm(path);await writeFile(join(outside,'private.txt'),'not authorised');await symlink(join(outside,'private.txt'),path);
    await assert.rejects(buildEvidenceCatalog(['payment'],root),(error:unknown)=>error instanceof EvidenceCatalogError&&error.code==='catalog_unavailable');
    await rm(path);await symlink(join(root,'apps/payment/src/payments/payments.repository.ts'),path);
    await assert.rejects(buildEvidenceCatalog(['payment'],root),(error:unknown)=>error instanceof EvidenceCatalogError&&error.code==='catalog_unavailable');
    await rm(path);await writeFile(path,'x'.repeat(32769));
    await assert.rejects(buildEvidenceCatalog(['payment'],root),(error:unknown)=>error instanceof EvidenceCatalogError&&error.code==='catalog_too_large');
  }finally{await rm(root,{recursive:true,force:true});await rm(outside,{recursive:true,force:true});}
});
