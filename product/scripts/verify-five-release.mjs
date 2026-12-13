import assert from 'node:assert/strict';
import {readFile,lstat,realpath} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
export async function hashFile(path){const h=createHash('sha256');for await(const part of createReadStream(path))h.update(part);return h.digest('hex');}
export async function verifyFiveRelease(directory){
  const root=await realpath(resolve(directory)),bytes=await readFile(join(root,'five-release.json'));
  assert.ok(bytes.length<1048576);const digest=createHash('sha256').update(bytes).digest('hex');assert.equal(digest,(await readFile(join(root,'five-release.sha256'),'utf8')).trim());
  const m=JSON.parse(bytes);assert.equal(m.schema,'tf-five-release-1');assert.match(m.source_commit,/^[a-f0-9]{40}$/);assert.equal(m.clean_source,true);assert.equal(m.includes_private_state,false);
  assert.ok(Array.isArray(m.files)&&m.files.length>=12&&m.files.length<200);assert.deepEqual(Object.keys(m.images).sort(),['node','operator','redis','runtime','tls']);
  for(const [role,v]of Object.entries(m.images)){assert.equal(v.reference,'tokenforge-five-'+role+':finals');assert.match(v.id,/^sha256:[a-f0-9]{64}$/);}
  const names=new Set();for(const f of m.files){assert.match(f.file,/^[a-zA-Z0-9_./-]+$/);assert.ok(!f.file.startsWith('/')&&!f.file.split('/').some(p=>['.','..',''].includes(p))&&!names.has(f.file));
    names.add(f.file);assert.match(f.sha256,/^[a-f0-9]{64}$/);const file=join(root,f.file),info=await lstat(file);assert.ok(info.isFile()&&!info.isSymbolicLink());assert.ok((await realpath(file)).toLowerCase().startsWith((root+sep).toLowerCase()));assert.equal(await hashFile(file),f.sha256,'bundle file mismatch: '+f.file);}
  for(const name of ['images.tar','README.md','product/deploy/five-runtime.json','product/control/client-bundle.mjs','product/scripts/serve-five-clients.mjs','product/scripts/import-five-release.mjs','product/scripts/actor-rpc.mjs','product/contracts/lifecycle-2g.json','product/deploy/nginx-separated.conf'])assert.ok(names.has(name));
  const config=JSON.parse(await readFile(join(root,'product/deploy/five-runtime.json'),'utf8'));assert.equal(config.schema,'tf-five-runtime-1');assert.equal(config.source_commit,m.source_commit);assert.deepEqual(config.images,m.images);
  return {directory:root,source_commit:m.source_commit,manifest_sha256:digest,files:m.files.length,images:m.images,includes_private_state:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){try{console.log(JSON.stringify({verified:true,...await verifyFiveRelease(process.argv[2]??'.')}));}catch{console.error('Five-service offline kit refused: integrity/configuration mismatch');process.exitCode=1;}}
