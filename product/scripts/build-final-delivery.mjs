// Builds a fresh immutable, source-frozen finals-only kit. Existing kits are never rewritten.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {hashFile} from './verify-five-release.mjs';
import {verifyFinalDelivery} from './verify-final-delivery.mjs';
import {verifyDemoFlowBuild,DEMO_FLOW_BIN_DIR} from './build-demo-flow.mjs';
import {computeStep3SourceHashes} from './verify-issuer-redis-step3.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url)),exec=promisify(execFile);
const command=(cmd,args)=>exec(cmd,args,{cwd:root,timeout:1800000,maxBuffer:8*1048576});
const ctx=process.platform==='win32'?['--context','desktop-linux']:[],docker=(...args)=>command('docker',[...ctx,...args]);
assert.equal((await command('git',['status','--porcelain'])).stdout.trim(),'','commit source before packaging');
const source=(await command('git',['rev-parse','HEAD'])).stdout.trim(),short=source.slice(0,12);
const build=await verifyDemoFlowBuild(root);
assert.equal((await computeStep3SourceHashes(root)).rust_contracts_fixtures_sha256,build.source.rust_contracts_fixtures_sha256,'Rust/contracts changed since release compilation');
const dir=join(root,'product/.runtime/releases','tokenforge-final-'+short+'-'+randomBytes(3).toString('hex'));
const stage=join(root,'product/.runtime','final-image-'+randomBytes(4).toString('hex'));
await mkdir(stage,{recursive:true});await mkdir(dir,{recursive:true});
await command(process.execPath,['product/scripts/build-web.mjs']);
await mkdir(join(stage,'bin/examples'),{recursive:true});
const binaryHashes={};
for(const name of ['tokenforge-admin','tokenforge-issuer','tokenforge-gateway','tokenforge-example-app','tokenforge-operator','examples/separated-fixture']){
 const input=join(root,DEMO_FLOW_BIN_DIR,name);binaryHashes[name]=await hashFile(input);
 await copyFile(input,join(stage,'bin',name));
}
const baseRefs={runtime:'tokenforge-product:finals',tls:'tokenforge-product-tls:finals',node:'node:24.22.1-bookworm-slim',redis:'redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe'};
const bases={};for(const [role,ref]of Object.entries(baseRefs))bases[role]=JSON.parse((await docker('image','inspect',ref)).stdout)[0].Id;
// BuildKit interprets bare sha256 IDs in FROM as registry names. A unique local
// tag plus before/after ID checks pins the already cached base without that lookup.
const baseTag='tokenforge-finals-base:'+short;
await docker('tag',bases.runtime,baseTag);
await writeFile(join(stage,'Dockerfile'),`FROM ${baseTag}\nLABEL org.opencontainers.image.revision="${source}"\nCOPY --chmod=0755 bin/ /binaries/\nENTRYPOINT []\nCMD ["/binaries/tokenforge-admin", "--help"]\n`);
const runtimeRef='tokenforge-finals-runtime:'+short;
console.log('Building offline runtime from local base and current isolated release binaries.');
await docker('build','--network=none','--pull=false','-t',runtimeRef,stage);
assert.equal(JSON.parse((await docker('image','inspect',baseTag)).stdout)[0].Id,bases.runtime,'local base identity moved during build');
const images={};
for(const role of ['runtime','operator','tls','node','redis']){
 const reference='tokenforge-finals-'+role+':'+short;
 if(role!=='runtime')await docker('tag',role==='operator'?runtimeRef:bases[role],reference);
 images[role]={reference,id:JSON.parse((await docker('image','inspect',reference)).stdout)[0].Id};
}
const files=[];
async function put(file,data){await mkdir(dirname(join(dir,file)),{recursive:true});await writeFile(join(dir,file),data);files.push({file,sha256:await hashFile(join(dir,file))});}
const sourceFiles=['scripts/serve-five-clients.mjs','scripts/five-client-controller.mjs','scripts/five-client-runtime.mjs','scripts/separated-runtime.mjs','scripts/five-package-config.mjs','scripts/actor-rpc.mjs','scripts/demo-events.mjs','scripts/five-compose.mjs','scripts/five-security-receipt.mjs','scripts/five-client-report.mjs','scripts/verify-five-release.mjs','scripts/verify-final-delivery.mjs','scripts/import-final-delivery.mjs','scripts/egress-network.mjs','contracts/lifecycle-2g.json','deploy/nginx-separated.conf','control/index.html','control/control.js','control/control.css',...['app.js','sdk.js','index.html','style.css'].map(n=>'web/dist/'+n)];
for(const name of sourceFiles)await put('product/'+name,await readFile(join(root,'product',name)));
await put('product/deploy/five-runtime.json',JSON.stringify({schema:'tf-five-runtime-2',source_commit:source,images,default_issuer_storage:'redis',supported_issuer_storage:['redis','sqlite']},null,2)+'\n');
const require=createRequire(new URL('../web/package.json',import.meta.url)),esbuild=require('esbuild');
const bundle=async(entry,opts={})=>(await esbuild.build({entryPoints:[join(root,entry)],bundle:true,platform:'node',external:['node:*'],format:'esm',target:'es2022',legalComments:'eof',write:false,...opts})).outputFiles[0].contents;
await put('product/control/client-bundle.mjs',await bundle('product/scripts/egress-client.mjs',{platform:'browser'}));
const tracked=(await command('git',['ls-files','product/docs','product/presentation/finals','product/evidence/two-gateways.json','product/evidence/two-gateways.sha256'])).stdout.trim().split(/\r?\n/);
for(const name of tracked){
 if(!/\.(md|json|sha256|pptx|pdf|png)$/.test(name))continue;
 if(name.includes('node_modules')||name.includes('.runtime'))continue;
 await put(name,await readFile(join(root,name)));
}
await put('README.md',`# TokenForge finals offline delivery

Source: ${source}. Default: separate issuer Redis, 15 containers. SQLite alternative: 14 containers.

Requires Node 24, Docker Desktop Linux engine and a browser already installed.

Run from this directory:

    node product/scripts/verify-final-delivery.mjs .
    node product/scripts/import-final-delivery.mjs .
    node product/scripts/serve-five-clients.mjs

Open the private loopback link printed by the controller. Use product/docs/FINALS_LIVE_DEMO.md. Stop services in the page before stopping the terminal. Never publish the operator link or generated runtime state.

This package includes only the final holder solution. Original presentations remain in the repository; the earlier dual-demo kit retains its own source-bound scope.

Startup uses bundled code and local images without a compiler, npm install or cloud API. Hashes require a trusted expected manifest. Single-host deployment; no transparent HA claim.
`);
console.log('Exporting finals images. This may take several minutes.');
await docker('image','save','--output',join(dir,'images.tar'),...Object.values(images).map(v=>v.reference));
files.push({file:'images.tar',sha256:await hashFile(join(dir,'images.tar'))});
assert.equal((await command('git',['status','--porcelain'])).stdout.trim(),'','source changed during build');
const m={schema:'tf-final-delivery-2',at:new Date().toISOString(),source_commit:source,clean_source:true,includes_private_state:false,images,regional_images:[],bases,binaryHashes,build_contract_digests:build.contract_digests,scope:'trusted single-host finals-only demo; preinstalled Node/Docker/browser; no physical-offline certification',files};
const bytes=JSON.stringify(m,null,2)+'\n';
await writeFile(join(dir,'final-delivery.json'),bytes);await writeFile(join(dir,'final-delivery.sha256'),createHash('sha256').update(bytes).digest('hex')+'\n');
const verified=await verifyFinalDelivery(dir);
await writeFile(join(root,'product/.runtime/final-delivery-latest.json'),JSON.stringify(verified,null,2)+'\n');
console.log(JSON.stringify({state:'BUILT',directory:dir,files:verified.files,source_commit:source}));
