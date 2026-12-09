// Build only four approved production binaries and precompiled browser assets.
import{spawnSync,execFileSync}from'node:child_process';import{mkdir,copyFile,readFile,writeFile}from'node:fs/promises';
import{fileURLToPath}from'node:url';import{createHash}from'node:crypto';
const root=fileURLToPath(new URL('../../',import.meta.url)),context=process.platform==='win32'?['--context','desktop-linux']:[];
const deploy=new URL('../deploy/',import.meta.url),stage=new URL('../.runtime/image-context/',import.meta.url);
const run=(args)=>{const r=spawnSync(args[0],args.slice(1),{stdio:'inherit',cwd:root});if(r.status!==0)throw Error('release build step failed');};
run([process.execPath,'product/scripts/build-web.mjs']);
run(['docker',...context,'run','--rm','--pull=never','--network=none','--read-only','--tmpfs','/tmp:rw,size=256m','--env','CARGO_HOME=/cargo','--mount','type=volume,source=tokenforge-product-cargo,target=/cargo',
 ...['rust','contracts','fixtures'].flatMap(p=>['--mount',`type=bind,source=${fileURLToPath(new URL('../'+p,import.meta.url))},target=/${p==='rust'?'workspace':p}${p==='rust'?'':',readonly'}`]),'--workdir','/workspace','tokenforge-product-toolchain:rust-1.89.0','cargo','build','--release','--workspace','--bins','--locked','--offline']);
await mkdir(new URL('bin/',stage),{recursive:true});await mkdir(new URL('assets/',stage),{recursive:true});
const files=[];for(const role of['issuer','admin','example-app','operator']){const name='tokenforge-'+role,bytes=await readFile(new URL('../rust/target/release/'+name,import.meta.url));await writeFile(new URL('bin/'+name,stage),bytes,{mode:0o755});files.push({file:'bin/'+name,sha256:createHash('sha256').update(bytes).digest('hex')});}
for(const name of['app.js','sdk.js','index.html','style.css']){await copyFile(new URL('../web/dist/'+name,import.meta.url),new URL('assets/'+name,stage));}
await copyFile(new URL('Dockerfile.runtime',deploy),new URL('Dockerfile',stage));
run(['docker',...context,'build','--pull=false','-t','tokenforge-product:finals',fileURLToPath(stage)]);
run(['docker',...context,'build','--pull=false','-t','tokenforge-product-tls:finals','-f','product/deploy/Dockerfile.tls','product/deploy']);
const pins=JSON.parse(await readFile(new URL('images.json',deploy),'utf8'));
run(['docker',...context,'tag',pins.redis,'tokenforge-product-redis:finals']);
const references=['tokenforge-product:finals','tokenforge-product-tls:finals','tokenforge-product-redis:finals'];
const images=JSON.parse(execFileSync('docker',[...context,'image','inspect',...references],{encoding:'utf8',maxBuffer:131072})).map((i,index)=>({reference:references[index],tags:i.RepoTags,id:i.Id,digests:i.RepoDigests}));
const packages={};for(const tag of['tokenforge-product:finals','tokenforge-product-tls:finals'])packages[tag]=execFileSync('docker',[...context,'run','--rm','--pull=never','--network=none','--read-only','--entrypoint','dpkg-query',tag,'-W'],{encoding:'utf8',maxBuffer:131072});
await writeFile(new URL('../.runtime/release-build.json',import.meta.url),JSON.stringify({schema:'tf-release-build-1',at:new Date().toISOString(),commit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),working_tree_dirty:!!execFileSync('git',['status','--porcelain','--','product'],{cwd:root,encoding:'utf8'}).trim(),images,binaries:files,base_images:pins,packages},null,2)+'\n');
console.log('Release images built; no keys, inventory, databases or test harnesses copied into the context.');
