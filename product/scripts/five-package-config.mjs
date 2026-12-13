// Optional immutable offline-kit configuration, never supplied by an HTTP action.
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
const file=new URL('../deploy/five-runtime.json',import.meta.url);
export const packaged=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):null;
if(packaged){
  assert.deepEqual(Object.keys(packaged).sort(),['images','schema','source_commit']);
  assert.equal(packaged.schema,'tf-five-runtime-1');assert.match(packaged.source_commit,/^[a-f0-9]{40}$/);
  assert.deepEqual(Object.keys(packaged.images).sort(),['node','operator','redis','runtime','tls']);
  for(const [role,image]of Object.entries(packaged.images)){
    assert.deepEqual(Object.keys(image).sort(),['id','reference']);
    assert.equal(image.reference,'tokenforge-five-'+role+':finals');assert.match(image.id,/^sha256:[a-f0-9]{64}$/);
  }
}
