import assert from 'node:assert/strict';
import {readFile,lstat,realpath} from 'node:fs/promises';
import {resolve,join,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {hashFile} from './verify-five-release.mjs';

// Hashes establish consistency with a trusted original manifest, not publisher identity.
export async function verifyFinalDelivery(directory,{checkArchive=true}={}){
  const root=await realpath(resolve(directory));
  const bytes=await readFile(join(root,'final-delivery.json'));
  assert.ok(bytes.length<1048576);
  const digest=createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest,(await readFile(join(root,'final-delivery.sha256'),'utf8')).trim());
  const m=JSON.parse(bytes);
  assert.ok(['tf-final-delivery-1','tf-final-delivery-2'].includes(m.schema));const legacy=m.schema==='tf-final-delivery-1';assert.match(m.source_commit,/^[a-f0-9]{40}$/);
  assert.equal(m.includes_private_state,false);assert.equal(m.clean_source,true);
  assert.ok(Array.isArray(m.files)&&m.files.length>=(legacy?25:15)&&m.files.length<=400);
  assert.deepEqual(Object.keys(m.images).sort(),['node','operator','redis','runtime','tls']);
  for(const [role,v]of Object.entries(m.images)){
    assert.equal(v.reference,`tokenforge-finals-${role}:${m.source_commit.slice(0,12)}`);
    assert.match(v.id,/^sha256:[a-f0-9]{64}$/);
  }
  assert.ok(Array.isArray(m.regional_images));
  if(legacy){
    assert.equal(m.regional_images.length,4);
    const expected=['tokenforge-lab:local','tokenforge-proxy:local','tokenforge-gateway:local','tokenforge-regional-redis:'+m.source_commit.slice(0,12)];
    assert.deepEqual(m.regional_images.map(v=>v.reference).sort(),expected.sort());
    for(const v of m.regional_images)assert.match(v.id,/^sha256:[a-f0-9]{64}$/);
  }else assert.deepEqual(m.regional_images,[]);
  const names=new Set();
  for(const f of m.files){
    assert.deepEqual(Object.keys(f).sort(),['file','sha256']);
    assert.match(f.file,/^[a-zA-Z0-9_./-]+$/);
    assert.ok(!f.file.startsWith('/')&&!f.file.split('/').some(p=>['.','..',''].includes(p))&&!names.has(f.file));
    assert.ok(!f.file.split('/').some(p=>['.git','.runtime','node_modules','secrets'].includes(p)));
    names.add(f.file);assert.match(f.sha256,/^[a-f0-9]{64}$/);
    const file=join(root,f.file),info=await lstat(file);
    assert.ok(info.isFile()&&!info.isSymbolicLink());
    assert.ok((await realpath(file)).toLowerCase().startsWith((root+sep).toLowerCase()));
    if(checkArchive||f.file!=='images.tar')assert.equal(await hashFile(file),f.sha256,'bundle mismatch: '+f.file);
  }
  const required=['images.tar','README.md','product/deploy/five-runtime.json','product/control/client-bundle.mjs','product/scripts/serve-five-clients.mjs','product/scripts/import-final-delivery.mjs','product/scripts/verify-final-delivery.mjs','product/contracts/lifecycle-2g.json','product/deploy/nginx-separated.conf'];
  if(legacy)required.push('start-ip-baseline.mjs','runtime/regional-backend.mjs','infra/compose.yaml','infra/redis/redis.conf','infra/proxy/tinyproxy.conf','infra/proxy/filter');
  for(const name of required)assert.ok(names.has(name),'missing '+name);
  if(!legacy)for(const name of names)assert.ok(!/^(src\/|infra\/|runtime\/regional|start-ip-baseline)/.test(name),'legacy asset in finals-only kit');
  const config=JSON.parse(await readFile(join(root,'product/deploy/five-runtime.json'),'utf8'));
  assert.equal(config.schema,'tf-five-runtime-2');assert.equal(config.source_commit,m.source_commit);
  assert.deepEqual(config.images,m.images);assert.equal(config.default_issuer_storage,'redis');
  assert.deepEqual(config.supported_issuer_storage,['redis','sqlite']);
  return {schema:m.schema,directory:root,source_commit:m.source_commit,manifest_sha256:digest,files:m.files.length,images:m.images,regional_images:m.regional_images,includes_private_state:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify({verified:true,...await verifyFinalDelivery(process.argv[2]??'.')}));}
  catch(error){console.error('Final offline kit refused: '+error.message);process.exitCode=1;}
}
