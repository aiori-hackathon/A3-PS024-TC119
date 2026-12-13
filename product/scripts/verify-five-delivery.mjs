import assert from 'node:assert/strict';import {readFile,lstat,realpath} from 'node:fs/promises';import {join,resolve,sep} from 'node:path';import {pathToFileURL} from 'node:url';
import {verifyFiveRelease,hashFile} from './verify-five-release.mjs';
export async function verifyFiveDelivery(directory){
  const runtime=await verifyFiveRelease(directory),m=JSON.parse(await readFile(join(runtime.directory,'presentation-manifest.json'),'utf8'));
  assert.equal(m.schema,'tf-five-presentation-1');assert.equal(m.source_commit,runtime.source_commit);assert.equal(m.runtime_manifest_sha256,runtime.manifest_sha256);
  const required=['TokenForge-Finals-2026.pptx','TokenForge-Finals-2026.pdf','architecture-trust-boundary.png','speech.md','TokenForge-Finals-Fallback.mp4','topology-evidence.json'];assert.deepEqual(m.files.map(f=>f.file).sort(),required.sort());
  for(const f of m.files){assert.match(f.sha256,/^[a-f0-9]{64}$/);const path=join(runtime.directory,'presentation',f.file),info=await lstat(path);assert.ok(info.isFile()&&!info.isSymbolicLink());assert.ok((await realpath(path)).toLowerCase().startsWith((runtime.directory+sep).toLowerCase()));assert.equal(await hashFile(path),f.sha256);}
  assert.equal(m.human_rehearsal,'pending');assert.equal(m.physical_disconnect_check,'pending');
  return {...runtime,media_files:m.files.length,human_rehearsal:'pending',physical_disconnect_check:'pending'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){console.log(JSON.stringify({verified:true,...await verifyFiveDelivery(resolve(process.argv[2]??'.'))}));}
