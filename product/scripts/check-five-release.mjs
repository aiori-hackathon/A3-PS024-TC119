// Temporary integrity fixtures only; no Docker images are loaded by this test.
import assert from 'node:assert/strict';import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createHash} from 'node:crypto';
import {verifyFiveRelease,hashFile} from './verify-five-release.mjs';
const dir=await mkdtemp(join(tmpdir(),'tf-five-integrity-test-'));let checks=0;
try{
 const images={};for(const role of ['runtime','operator','tls','node','redis'])images[role]={reference:'tokenforge-five-'+role+':finals',id:'sha256:'+'1'.repeat(64)};
 const config={schema:'tf-five-runtime-1',source_commit:'1'.repeat(40),images};
 const files=[];for(const name of ['images.tar','README.md','product/deploy/five-runtime.json','product/control/client-bundle.mjs','product/scripts/serve-five-clients.mjs','product/scripts/import-five-release.mjs','product/scripts/actor-rpc.mjs','product/contracts/lifecycle-2g.json','product/deploy/nginx-separated.conf','product/control/index.html','product/control/control.js','product/control/control.css']){
  await mkdir(join(dir,name,'..'),{recursive:true});await writeFile(join(dir,name),name.endsWith('five-runtime.json')?JSON.stringify(config):'test fixture only');files.push({file:name,sha256:await hashFile(join(dir,name))});
 }
 const original={schema:'tf-five-release-1',source_commit:'1'.repeat(40),clean_source:true,includes_private_state:false,images,files};
 async function manifest(value){const bytes=JSON.stringify(value);await writeFile(join(dir,'five-release.json'),bytes);await writeFile(join(dir,'five-release.sha256'),createHash('sha256').update(bytes).digest('hex'));}
 await manifest(original);assert.equal((await verifyFiveRelease(dir)).files,12);checks++;
 for(const mutate of [r=>r.files[0].file='../outside',r=>r.files.push(r.files[0]),r=>r.clean_source=false,r=>r.includes_private_state=true,r=>r.images.node.reference='unapproved:latest',r=>r.source_commit='bad',r=>r.images.runtime.id='sha256:bad']){
  const r=structuredClone(original);mutate(r);await manifest(r);await assert.rejects(()=>verifyFiveRelease(dir));checks++;
 }
 await manifest(original);await writeFile(join(dir,'README.md'),'changed');await assert.rejects(()=>verifyFiveRelease(dir));checks++;await writeFile(join(dir,'README.md'),'test fixture only');
 await writeFile(join(dir,'five-release.sha256'),'0'.repeat(64));await assert.rejects(()=>verifyFiveRelease(dir));checks++;
 await manifest(original);const p=join(dir,'product/deploy/five-runtime.json'),c=JSON.parse(await readFile(p,'utf8'));c.source_commit='2'.repeat(40);await writeFile(p,JSON.stringify(c));const r=structuredClone(original);r.files.find(f=>f.file==='product/deploy/five-runtime.json').sha256=await hashFile(p);await manifest(r);await assert.rejects(()=>verifyFiveRelease(dir));checks++;
}finally{await rm(dir,{recursive:true,force:true});}
console.log(JSON.stringify({suite:'five-release-integrity',checks,passed:true,scope:'temporary manifest/file fixtures; no imported Docker runtime claim'}));
