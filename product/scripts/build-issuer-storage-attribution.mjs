// Cached, offline measurement build in its own target directory. Never replaces
// default demo binaries, builds an image or regenerates presentation media.
import assert from 'node:assert/strict';import {spawnSync,execFileSync} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';import {fileURLToPath} from 'node:url';
import {rustSourceHash,sha} from './benchmark-artifacts.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url)),context=process.platform==='win32'?['--context','desktop-linux']:[];
assert.ok(process.argv.slice(2).every(x=>x==='--test'));
const source=await rustSourceHash(),names=['admin','issuer','gateway','example-app'],normal={};
for(const name of names)normal[name]=sha(await readFile(root+'product/rust/target/debug/tokenforge-'+name));
const image='tokenforge-product-toolchain:rust-1.89.0',imageId=JSON.parse(execFileSync('docker',[...context,'image','inspect',image],{encoding:'utf8'}))[0].Id;
const base=[...context,'run','--rm','--pull=never','--network=none','--read-only','--tmpfs','/tmp:rw,nosuid,size=256m','--env','CARGO_HOME=/cargo','--mount','type=volume,source=tokenforge-product-cargo,target=/cargo',
  ...['rust','contracts','fixtures'].flatMap(p=>['--mount',`type=bind,source=${root+'product/'+p},target=/${p==='rust'?'workspace':p}${p==='rust'?'':',readonly'}`]),'--workdir','/workspace',image];
function run(args){const result=spawnSync('docker',[...base,...args],{stdio:'inherit'});if(result.status!==0)process.exit(result.status??1);}
run(['cargo','fmt','--all','--','--check']);
run(['cargo','build','-p','tokenforge-admin','--bin','tokenforge-admin','--features','tokenforge-issuer/storage-measurement','--target-dir','target/t07-storage','--locked','--offline']);
if(process.argv.includes('--test')){
  run(['cargo','test','-p','tokenforge-issuer','--features','storage-measurement','--target-dir','target/t07-storage','--locked','--offline']);
  run(['cargo','test','-p','tokenforge-issuer','--target-dir','target/t07-storage','--locked','--offline']);
}
assert.equal(await rustSourceHash(),source,'source changed during build');
for(const name of names)assert.equal(sha(await readFile(root+'product/rust/target/debug/tokenforge-'+name)),normal[name],'normal binary changed');
const receipt={schema:'tf-storage-attribution-build-1',rust_source_sha256:source,binary_sha256:sha(await readFile(root+'product/rust/target/t07-storage/debug/tokenforge-admin')),toolchain_image:imageId,profile:'dev unoptimized; optional storage-measurement feature',normal_binary_sha256:normal};
await mkdir(root+'product/.runtime',{recursive:true});await writeFile(root+'product/.runtime/t07-storage-attribution-build.json',JSON.stringify(receipt,null,2)+'\n',{mode:0o600});
console.log(JSON.stringify({built:true,default_binaries_unchanged:true,tests_requested:process.argv.includes('--test')}));
