// Trusted local operator CLI. No browser or network administration endpoint.
import{execFile,spawn}from'node:child_process';import{promisify}from'node:util';import{fileURLToPath}from'node:url';
import{mkdir,readFile,writeFile}from'node:fs/promises';import{createReadStream}from'node:fs';import{createHash}from'node:crypto';
import{connect as tlsConnect}from'node:tls';
const exec=promisify(execFile),context=process.platform==='win32'?['--context','desktop-linux']:[];
export const project=process.env.TOKENFORGE_DEPLOY_PROJECT??'tokenforge-product';
if(!/^(tokenforge-product|tokenforge-check-[a-f0-9]{12})$/.test(project))throw Error('unsupported deployment project name');
const repo=fileURLToPath(new URL('../../',import.meta.url)),composeFile=fileURLToPath(new URL('../deploy/compose.yaml',import.meta.url));
export const directory=fileURLToPath(new URL('../.runtime/'+project+'/',import.meta.url));
export const persistent=['ledger','issuer-secrets','holder-secrets','config','inventory','operator','tls'];
export const sockets=['issuer-public','issuer-private','gateway','admin','edge','origin','redis'];
export const volumes=[...persistent,...sockets];
export const docker=(...args)=>exec('docker',[...context,...args],{cwd:repo,timeout:30000,maxBuffer:131072});
export const compose=(...args)=>docker('compose','--project-name',project,'--file',composeFile,...args);
const mounts=volumes.flatMap(n=>['--mount',`type=volume,source=${project}_${n},target=/${n}`]);
export async function identity(){const build=JSON.parse(await readFile(new URL('../.runtime/release-build.json',import.meta.url),'utf8'));
 for(const name of['tokenforge-product:finals','tokenforge-product-tls:finals','tokenforge-product-redis:finals']){const id=(await docker('image','inspect',name,'--format','{{.Id}}')).stdout.trim();if(build.images.find(i=>i.reference===name)?.id!==id)throw Error('release image identity mismatch; rebuild/import verified bundle');}return build;}
export async function operator(action,{raw=false}={}){
 await identity();const result=await docker('run','--rm','--pull=never','--network=none','--read-only','--user','10001:10001','--cap-drop','ALL','--security-opt','no-new-privileges:true','--tmpfs','/tmp:rw,nosuid,noexec,size=32m,uid=10001,gid=10001,mode=0700',...mounts,...(raw?['--entrypoint','cat']:[]),'tokenforge-product:finals',action);
 return result.stdout;
}
async function stopped(){if((await compose('ps','-q','--status','running')).stdout.trim())throw Error('stop all deployment containers before offline maintenance');}
async function waitLog(service,marker){
 const child=spawn('docker',[...context,'compose','--project-name',project,'--file',composeFile,'logs','--follow','--no-color',service],{stdio:['ignore','pipe','pipe']});
 try{await new Promise((resolve,reject)=>{let tail='';const timer=setTimeout(()=>reject(Error('service startup timeout: '+service)),20000);
  const data=b=>{tail=(tail+b.toString()).slice(-8192);if((Array.isArray(marker)?marker:[marker]).every(m=>tail.includes(m))){clearTimeout(timer);resolve();}};child.stdout.on('data',data);child.stderr.on('data',data);child.once('error',()=>{clearTimeout(timer);reject(Error('startup observer failed'));});child.once('exit',()=>{clearTimeout(timer);reject(Error('service unavailable before readiness'));});});}finally{child.kill();}
}
export async function init(){await identity();await stopped();for(const n of volumes)await docker('volume','create','--label',`com.docker.compose.project=${project}`,'--label',`com.docker.compose.volume=${n}`,`${project}_${n}`);
 const paths=volumes.map(n=>'/'+n).join(' ');
 await docker('run','--rm','--pull=never','--network=none','--read-only','--user','0:0','--cap-drop','ALL','--cap-add','CHOWN','--cap-add','FOWNER',...mounts,'--entrypoint','sh','tokenforge-product:finals','-euc',`for p in ${paths}; do test "$(stat -c %u "$p")" = 0 || exit 78; contents=$(ls -A "$p") || exit 78; test -z "$contents" || exit 78; done; for p in ${paths}; do chown 10001:10001 "$p"; chmod 700 "$p"; done`);
 const result=await operator('provision');await mkdir(directory,{recursive:true});await writeFile(directory+'/ca.crt',await operator('/operator/ca.crt',{raw:true}),{mode:0o600});return result;
}
export async function start(){await identity();await stopped();await operator('cleanup-sockets');
 await compose('up','--detach','--no-deps','--force-recreate','redis','app');await waitLog('app','example-local-started');
 await compose('up','--detach','--no-deps','--force-recreate','managed');await waitLog('managed',['issuer-managed-started','gateway-managed-started','admin-control-local-started','operator-observer-started']);
 await compose('run','--rm','--no-deps','tls','-t','-e','stderr');
 await compose('up','--detach','--no-deps','--force-recreate','tls');
 const ca=await readFile(directory+'/ca.crt');let connected=false,lastError='not-connected';
 for(let i=0;i<30&&!connected;i++){
  connected=await new Promise(resolve=>{const s=tlsConnect({host:'127.0.0.1',port:8443,servername:'app.localhost',ca,minVersion:'TLSv1.3'});let done=false;const end=ok=>{if(done)return;done=true;s.destroy();resolve(ok);};s.on('secureConnect',()=>end(true));s.on('error',e=>{lastError=e.code??'tls-error';end(false);});s.setTimeout(1000,()=>{lastError='timeout';end(false);});});
  if(!connected)await new Promise(r=>setTimeout(r,100));
 }if(!connected){const id=(await compose('ps','-q','tls')).stdout.trim();const state=id?JSON.parse((await docker('inspect',id)).stdout)[0]:null;
  await writeFile(directory+'/startup-failure.json',JSON.stringify({last_error:lastError,container_state:state?.State,ports:state?.HostConfig.PortBindings,network:state?.HostConfig.NetworkMode},null,2)+'\n');throw Error('trusted TLS listener did not become available: '+lastError);}
 return{started:true,activated:false,url:'https://app.localhost:8443',ca_file:directory+'/ca.crt'};
}
export async function stop(){let fenced=false;try{await operator('fence');fenced=true;}catch{/* No false fence ACK; trusted process stop still settles the owner. */}
 await compose('stop','tls','managed','app','redis');return{stopped:true,fence_acknowledged:fenced,activation_on_restart:false};}
async function exportBundle(){const build=await identity();await mkdir(directory+'/offline',{recursive:true});const tar=directory+'/offline/images.tar';
 await exec('docker',[...context,'save','--output',tar,'tokenforge-product:finals','tokenforge-product-tls:finals','tokenforge-product-redis:finals'],{timeout:300000,maxBuffer:65536});
 const hash=createHash('sha256');for await(const b of createReadStream(tar))hash.update(b);
 const files={};for(const name of['compose.yaml','nginx.conf','images.json'])files[name]=createHash('sha256').update(await readFile(new URL('../deploy/'+name,import.meta.url))).digest('hex');
 await writeFile(directory+'/offline/manifest.json',JSON.stringify({schema:'tf-offline-bundle-1',at:new Date().toISOString(),tar_sha256:hash.digest('hex'),build,deployment_files:files},null,2)+'\n');return{exported:true,directory:directory+'/offline',includes_private_volumes:false};
}
async function importBundle(folderOverride){
 await stopped();
 const folder=folderOverride??process.argv[3]??directory+'/offline',manifest=JSON.parse(await readFile(folder+'/manifest.json','utf8'));
 if(manifest.schema!=='tf-offline-bundle-1')throw Error('invalid bundle');
 if(JSON.stringify(Object.keys(manifest.deployment_files).sort())!==JSON.stringify(['compose.yaml','images.json','nginx.conf']))throw Error('incomplete deployment manifest');
 const hash=createHash('sha256');for await(const b of createReadStream(folder+'/images.tar'))hash.update(b);if(hash.digest('hex')!==manifest.tar_sha256)throw Error('bundle checksum mismatch');
 for(const [name,expected]of Object.entries(manifest.deployment_files)){if(!['compose.yaml','nginx.conf','images.json'].includes(name))throw Error('unexpected deployment file');if(createHash('sha256').update(await readFile(new URL('../deploy/'+name,import.meta.url))).digest('hex')!==expected)throw Error('deployment file mismatch');}
 await exec('docker',[...context,'load','--input',folder+'/images.tar'],{timeout:300000,maxBuffer:65536});
 await mkdir(new URL('../.runtime/',import.meta.url),{recursive:true});await writeFile(new URL('../.runtime/release-build.json',import.meta.url),JSON.stringify(manifest.build,null,2)+'\n');await identity();return{imported:true,private_state_restored:false};
}
export async function main(action,options={}){switch(action){
 case'init':return init();case'start':return start();case'stop':return stop();case'rotate':await stopped();return operator('rotate');
 case'activate':{const check=await exec(process.execPath,[fileURLToPath(new URL('./check-benchmark-clock.mjs',import.meta.url)),'--runtime'],{timeout:150000,maxBuffer:65536});if(JSON.parse(check.stdout).state!=='PASS')throw Error('clock preflight refused activation');return operator('activate');}
 case'status':return operator('status');case'codes':return operator('/operator/access-codes.json',{raw:true});case'export':return exportBundle();case'import':return importBundle(options.bundleDirectory);
 default:throw Error('usage: node product/scripts/deploy.mjs init|start|activate|status|stop|rotate|codes|export');}}
if(process.argv[1]&&fileURLToPath(import.meta.url).toLowerCase()===process.argv[1].toLowerCase()){
 try{const result=await main(process.argv[2]);console.log(typeof result==='string'?result:JSON.stringify(result));}catch{console.error('deployment command refused; inspect private configuration, image identity, service state and clock preflight; no reset performed');process.exitCode=1;}}
