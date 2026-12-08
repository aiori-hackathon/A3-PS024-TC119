// Offline optimized build. No production benchmark endpoint or fault features.
import{spawnSync}from'node:child_process';import{fileURLToPath}from'node:url';import{mkdir,writeFile}from'node:fs/promises';
import{rustSourceHash,binaryHashes}from'./benchmark-artifacts.mjs';
const context=process.platform==='win32'?['--context','desktop-linux']:[];
const root=fileURLToPath(new URL('../',import.meta.url));
const source=await rustSourceHash();
const r=spawnSync('docker',[...context,'run','--rm','--pull=never','--network=none','--read-only','--tmpfs','/tmp:rw,nosuid,size=256m',
 '--env','CARGO_HOME=/cargo','--mount','type=volume,source=tokenforge-product-cargo,target=/cargo',
 ...['rust','contracts','fixtures'].flatMap(p=>['--mount',`type=bind,source=${root+p},target=/${p==='rust'?'workspace':p}${p==='rust'?'':',readonly'}`]),
 '--workdir','/workspace','tokenforge-product-toolchain:rust-1.89.0','bash','-euc',
 'cargo build --release --locked --offline -p tokenforge-admin --bin tokenforge-admin --example lifecycle-harness; cargo build --release --locked --offline -p tokenforge-interop --example benchmark-crypto'],{stdio:'inherit'});
if(r.error)console.error('offline benchmark build could not start');if(r.status!==0)process.exit(r.status??1);
if(await rustSourceHash()!==source)throw Error('Rust source changed while building');
await mkdir(new URL('../evidence/',import.meta.url),{recursive:true});
await writeFile(new URL('../evidence/benchmark-build.json',import.meta.url),JSON.stringify({schema:'tf-benchmark-build-1',at:new Date().toISOString(),rust_source_hash:source,binaries:await binaryHashes(),rust:'1.89.0',profile:'release default opt-level3',offline:true},null,2)+'\n');
