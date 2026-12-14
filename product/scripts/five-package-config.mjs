// Optional immutable offline-kit configuration, never supplied by an HTTP action.
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
const file=new URL('../deploy/five-runtime.json',import.meta.url);
export const packaged=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):null;
if(packaged){
  assert.ok(['tf-five-runtime-1','tf-five-runtime-2'].includes(packaged.schema));
  assert.deepEqual(Object.keys(packaged).sort(),packaged.schema==='tf-five-runtime-1'?['images','schema','source_commit']:['default_issuer_storage','images','schema','source_commit','supported_issuer_storage']);
  if(packaged.schema==='tf-five-runtime-2'){
    assert.equal(packaged.default_issuer_storage,'redis');
    assert.deepEqual(packaged.supported_issuer_storage,['redis','sqlite']);
  }
  assert.match(packaged.source_commit,/^[a-f0-9]{40}$/);
  assert.deepEqual(Object.keys(packaged.images).sort(),['node','operator','redis','runtime','tls']);
  for(const [role,image]of Object.entries(packaged.images)){
    assert.deepEqual(Object.keys(image).sort(),['id','reference']);
    assert.equal(image.reference,packaged.schema==='tf-five-runtime-1'?'tokenforge-five-'+role+':finals':'tokenforge-finals-'+role+':'+packaged.source_commit.slice(0,12));assert.match(image.id,/^sha256:[a-f0-9]{64}$/);
  }
}
