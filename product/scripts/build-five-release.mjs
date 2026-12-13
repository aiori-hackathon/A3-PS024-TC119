// Clean-source offline demo kit. Compilation is an operator build step, never runtime startup.
import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';import {createRequire} from 'node:module';
import {join} from 'node:path';import {fileURLToPath} from 'node:url';
import {verifyFiveRelease,hashFile} from './verify-five-release.mjs';
const exec=promisify(execFile),repo=fileURLToPath(new URL('../../',import.meta.url)),product=join(repo,'product');
const command=async(cmd,args)=>exec(cmd,args,{cwd:repo,timeout:1800000,maxBuffer:1048576});
const context=process.platform==='win32'?['--context','desktop-linux']:[],docker=(...args)=>command('docker',[...context,...args]);
if((await command('git',['status','--porcelain','--','product'])).stdout.trim())throw Error('commit the product source freeze before building the kit');
const commit=(await command('git',['rev-parse','HEAD'])).stdout.trim(),dir=join(product,'.runtime/releases','tokenforge-five-'+commit.slice(0,12)+'-'+randomBytes(3).toString('hex'));
const stage=join(product,'.runtime','five-image-context-'+randomBytes(5).toString('hex'));await mkdir(stage,{recursive:true});
await command(process.execPath,['product/scripts/build-web.mjs']);
console.log('Compiling cached offline release binaries');
await docker('run','--rm','--pull=never','--network=none','--read-only','--tmpfs','/tmp:rw,size=256m','--env','CARGO_HOME=/cargo','--mount','type=volume,source=tokenforge-product-cargo,target=/cargo',
 ...['rust','contracts','fixtures'].flatMap(p=>['--mount',`type=bind,source=${join(product,p)},target=/${p==='rust'?'workspace':p}${p==='rust'?'':',readonly'}`]),'--workdir','/workspace','tokenforge-product-toolchain:rust-1.89.0','cargo','build','--release','--workspace','--bins','--example','separated-fixture','--locked','--offline');
const bases={};for(const ref of ['tokenforge-product:finals','tokenforge-product-tls:finals','node:24.22.1-bookworm-slim','redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe'])bases[ref]=JSON.parse((await docker('image','inspect',ref)).stdout)[0].Id;
const binaryHashes={};await mkdir(join(stage,'bin'),{recursive:true});
for(const name of ['tokenforge-admin','tokenforge-issuer','tokenforge-gateway','tokenforge-example-app','tokenforge-operator']){const file=join(product,'rust/target/release',name);binaryHashes[name]=await hashFile(file);await copyFile(file,join(stage,'bin',name));}
await copyFile(join(product,'rust/target/release/examples/separated-fixture'),join(stage,'separated-fixture'));
binaryHashes['lab-provisioner']=await hashFile(join(stage,'separated-fixture'));
await writeFile(join(stage,'Dockerfile'),`FROM tokenforge-product:finals\nLABEL org.opencontainers.image.revision="${commit}"\nCOPY --chmod=0755 bin/ /binaries/\nENTRYPOINT []\nCMD ["/binaries/tokenforge-admin", "--help"]\n`);
await docker('build','--network=none','--pull=false','-t','tokenforge-five-runtime:finals',stage);
await writeFile(join(stage,'Dockerfile.operator'),`FROM tokenforge-five-runtime:finals\nCOPY --chmod=0755 separated-fixture /binaries/examples/separated-fixture\nLABEL tokenforge.scope="trusted synthetic lab provisioner; never a public service"\n`);
await docker('build','--network=none','--pull=false','-t','tokenforge-five-operator:finals','-f',join(stage,'Dockerfile.operator'),stage);
for(const [role,ref]of Object.entries({tls:'tokenforge-product-tls:finals',node:'node:24.22.1-bookworm-slim',redis:'redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe'}))await docker('tag',ref,'tokenforge-five-'+role+':finals');
const images={};for(const role of ['runtime','operator','tls','node','redis']){const reference='tokenforge-five-'+role+':finals';images[role]={reference,id:JSON.parse((await docker('image','inspect',reference)).stdout)[0].Id};}
for(const [ref,id]of Object.entries(bases))if(JSON.parse((await docker('image','inspect',ref)).stdout)[0].Id!==id)throw Error('base image moved during build');
const files=[];async function put(name,data){await mkdir(join(dir,name,'..'),{recursive:true});await writeFile(join(dir,name),data);files.push({file:name,sha256:await hashFile(join(dir,name))});}
for(const name of ['scripts/serve-five-clients.mjs','scripts/five-client-controller.mjs','scripts/five-client-runtime.mjs','scripts/separated-runtime.mjs','scripts/five-package-config.mjs','scripts/actor-rpc.mjs','scripts/demo-events.mjs','scripts/five-compose.mjs','scripts/five-security-receipt.mjs','scripts/five-client-report.mjs','scripts/verify-five-release.mjs','scripts/verify-five-delivery.mjs','scripts/import-five-release.mjs','contracts/lifecycle-2g.json','deploy/nginx-separated.conf','control/index.html','control/control.js','control/control.css',...['app.js','sdk.js','index.html','style.css'].map(n=>'web/dist/'+n)])await put('product/'+name,await readFile(join(product,name)));
await put('product/deploy/five-runtime.json',JSON.stringify({schema:'tf-five-runtime-1',source_commit:commit,images},null,2)+'\n');
const require=createRequire(new URL('../web/package.json',import.meta.url)),bundle=await require('esbuild').build({entryPoints:[join(product,'scripts/egress-client.mjs')],bundle:true,platform:'browser',external:['node:*'],format:'esm',target:'es2022',legalComments:'eof',write:false});
await put('product/control/client-bundle.mjs',bundle.outputFiles[0].contents);
await put('product/scripts/egress-network.mjs',await readFile(join(product,'scripts/egress-network.mjs')));
for(const name of ['FIVE_CLIENT_CONTROL.md','FIVE_CLIENT_TOPOLOGY.md','TWO_GATEWAY_RUNTIME.md','TOPOLOGY_DESIGN.md','TOPOLOGY_PRESERVATION.md','FINALS_TOPOLOGY_RUNBOOK.md','TOPOLOGY_PRIVACY.md'])await put('product/docs/'+name,await readFile(join(product,'docs',name)));
await mkdir(join(dir,'product/evidence'),{recursive:true});
const {readSecurityReceipt}=await import('./five-security-receipt.mjs');const security=await readSecurityReceipt(join(product,'evidence'));if(!security.recorded||security.source_commit!==commit)throw Error('complete component campaign from this source freeze required before packaging');
for(const name of ['two-gateways.json','two-gateways.sha256'])await put('product/evidence/'+name,await readFile(join(product,'evidence',name)));
await put('README.md',`# TokenForge five-client offline kit\n\nSource ${commit}. Trusted local lab; no private state included.\nRequires installed Node 24, Docker Desktop Linux engine and a browser. No compiler, npm install, registry or cloud API is used at startup.\n\nFrom this folder:\n\n\`\`\`powershell\nnode product/scripts/verify-five-release.mjs .\nnode product/scripts/import-five-release.mjs .\nnode product/scripts/serve-five-clients.mjs\n\`\`\`\n\nOpen the private local link printed by the controller. See product/docs/FINALS_TOPOLOGY_RUNBOOK.md. Start once, operate A-E, Stop at the end. A new command is a new synthetic lab service, not quota recovery. Integrity hashes require a trusted original manifest; they do not authenticate an unknown sender.\n`);
console.log('Exporting five frozen images');await docker('image','save','--output',join(dir,'images.tar'),...Object.values(images).map(v=>v.reference));files.push({file:'images.tar',sha256:await hashFile(join(dir,'images.tar'))});
if((await command('git',['status','--porcelain','--','product'])).stdout.trim())throw Error('source changed while building');
const m={schema:'tf-five-release-1',at:new Date().toISOString(),source_commit:commit,clean_source:true,includes_private_state:false,images,bases,binaryHashes,scope:'single-host five-client synthetic demo, five prebuilt images, Node/Docker/browser preinstalled; not production HA or physical offline certification',files};
const bytes=JSON.stringify(m,null,2)+'\n';await writeFile(join(dir,'five-release.json'),bytes);await writeFile(join(dir,'five-release.sha256'),createHash('sha256').update(bytes).digest('hex')+'\n');
const verified=await verifyFiveRelease(dir);await writeFile(join(product,'evidence/five-release-latest.json'),JSON.stringify(verified,null,2)+'\n');console.log(JSON.stringify(verified));
