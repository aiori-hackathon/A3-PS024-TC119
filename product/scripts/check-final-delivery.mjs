import assert from 'node:assert/strict';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
import {verifyFinalDelivery} from './verify-final-delivery.mjs';
const dir=fileURLToPath(new URL('../.runtime/delivery-verifier-'+randomBytes(5).toString('hex')+'/',import.meta.url));
const sha=v=>createHash('sha256').update(v).digest('hex'),source='a'.repeat(40),id='sha256:'+'b'.repeat(64);
const images=Object.fromEntries(['node','operator','redis','runtime','tls'].map(role=>[role,{reference:'tokenforge-finals-'+role+':'+source.slice(0,12),id}]));
const required=['images.tar','README.md','start-ip-baseline.mjs','runtime/regional-backend.mjs','infra/compose.yaml','infra/redis/redis.conf','infra/proxy/tinyproxy.conf','infra/proxy/filter','product/deploy/five-runtime.json','product/control/client-bundle.mjs','product/scripts/serve-five-clients.mjs','product/scripts/import-final-delivery.mjs','product/scripts/verify-final-delivery.mjs','product/contracts/lifecycle-2g.json','product/deploy/nginx-separated.conf'];
const config={schema:'tf-five-runtime-2',source_commit:source,images,default_issuer_storage:'redis',supported_issuer_storage:['redis','sqlite']};
const m={schema:'tf-final-delivery-1',source_commit:source,clean_source:true,includes_private_state:false,images,regional_images:['tokenforge-lab:local','tokenforge-proxy:local','tokenforge-gateway:local','tokenforge-regional-redis:'+source.slice(0,12)].map(reference=>({reference,id})),files:[]};
await mkdir(dir,{recursive:true});
for(const name of [...required,...Array.from({length:15},(_,i)=>'docs/fixture-'+i+'.md')]){
 const data=name==='product/deploy/five-runtime.json'?JSON.stringify(config):'fixture';
 await mkdir(dirname(join(dir,name)),{recursive:true});await writeFile(join(dir,name),data);m.files.push({file:name,sha256:sha(data)});
}
async function manifest(value){const bytes=JSON.stringify(value);await writeFile(join(dir,'final-delivery.json'),bytes);await writeFile(join(dir,'final-delivery.sha256'),sha(bytes)+'\n');}
let checks=0;await manifest(m);assert.equal((await verifyFinalDelivery(dir)).source_commit,source);checks++;
async function bad(edit){const copy=structuredClone(m);edit(copy);await manifest(copy);await assert.rejects(()=>verifyFinalDelivery(dir));checks++;}
await bad(x=>x.files[0].file='../escape');
await bad(x=>x.files[0].file='C:/outside');
await bad(x=>x.files.push(x.files[0]));
await bad(x=>x.files=x.files.filter(f=>f.file!=='README.md'));
await bad(x=>x.files=x.files.filter(f=>f.file!=='infra/redis/redis.conf'));
await bad(x=>x.includes_private_state=true);
await bad(x=>x.images.runtime.reference='untrusted:latest');
await bad(x=>x.regional_images[0].id='not-an-image-id');
await bad(x=>x.files[0].file='product/.runtime/secrets.txt');
await manifest(m);await writeFile(join(dir,'README.md'),'changed');await assert.rejects(()=>verifyFinalDelivery(dir));checks++;
await writeFile(join(dir,'README.md'),'fixture');await writeFile(join(dir,'final-delivery.sha256'),'0'.repeat(64));await assert.rejects(()=>verifyFinalDelivery(dir));checks++;
await manifest(m);const wrong=JSON.stringify({...config,default_issuer_storage:'sqlite'});await writeFile(join(dir,'product/deploy/five-runtime.json'),wrong);
const altered=structuredClone(m);altered.files.find(f=>f.file==='product/deploy/five-runtime.json').sha256=sha(wrong);await manifest(altered);await assert.rejects(()=>verifyFinalDelivery(dir));checks++;
const finalsOnly=structuredClone(m);
await writeFile(join(dir,'product/deploy/five-runtime.json'),JSON.stringify(config));
finalsOnly.schema='tf-final-delivery-2';finalsOnly.regional_images=[];
finalsOnly.files=finalsOnly.files.filter(f=>!required.slice(2,8).includes(f.file));
await manifest(finalsOnly);assert.equal((await verifyFinalDelivery(dir)).schema,'tf-final-delivery-2');checks++;
for(const edit of [x=>x.files=x.files.filter(f=>f.file!=='product/deploy/nginx-separated.conf'),x=>x.schema='unknown',x=>x.regional_images=[m.regional_images[0]],x=>x.files.push(m.files.find(f=>f.file==='infra/redis/redis.conf'))]){
 const copy=structuredClone(finalsOnly);edit(copy);await manifest(copy);await assert.rejects(()=>verifyFinalDelivery(dir));checks++;
}
// Preserve fixtures under ignored .runtime for diagnosis; never recurse over an inferred delete target.
console.log(JSON.stringify({state:'PASS',checks}));
