// Finite SQLite-backed pilot. Normal runtime files/binaries and quota stay unchanged.
import assert from 'node:assert/strict';import {mkdir,readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';import {setTimeout as sleep} from 'node:timers/promises';import {performance} from 'node:perf_hooks';import {cpus,totalmem,release} from 'node:os';
import {FiveClientRuntime} from './five-client-runtime.mjs';import {root,docker,node,common,bind} from './separated-runtime.mjs';
import {summary} from './benchmark-stats.mjs';import {validatePilot} from './verify-issuer-storage-pilot.mjs';
import contract from '../contracts/issuer-storage-evaluation-1.json' with {type:'json'};
import {policyDigest} from '../web/src/protocol.ts';
const execute=promisify(execFile),require=createRequire(new URL('../web/package.json',import.meta.url)),{build}=require('esbuild');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
class PilotRuntime extends FiveClientRuntime{
  constructor(){super({rolling:true});this.pilotBundle='product/.runtime/'+this.prefix+'-storage-pilot.mjs';}
  async actor(label,network,script,args=[],sidecar=false){return super.actor(label,network,!sidecar&&/^client-[a-e]$/.test(label)?this.pilotBundle:script,args,sidecar);}
  async finish(){try{return await super.finish();}finally{await unlink(root+this.pilotBundle).catch(()=>{});}}
}
const report={schema:'tf-issuer-storage-pilot-1',contract:contract.version,profile:'S',state:'INCONCLUSIVE',scored_comparison:false,at:new Date().toISOString(),samples:[],rounds:[],unmeasured:contract.unmeasured_in_initial_pilot};
const r=new PilotRuntime(),start=performance.now(),deadline=start+contract.pilot.maximum_run_ms;let stage='source',fenced=false;
const source=async()=>{const paths=(await execute('rg',['--files','product/rust','product/scripts','product/contracts','product/web/src'],{cwd:root})).stdout.trim().split(/\r?\n/).map(p=>p.replaceAll('\\','/')).filter(p=>/\.(rs|mjs|ts|json|lua|toml|lock)$/.test(p)).sort();const h=createHash('sha256');for(const p of paths){h.update(p+'\0');h.update(await readFile(root+p));}return h.digest('hex');};
async function buildActor(){
  await mkdir(root+'product/.runtime',{recursive:true});
  await build({entryPoints:[root+'product/scripts/issuer-storage-client.mjs'],outfile:root+r.pilotBundle,bundle:true,platform:'browser',external:['node:*'],format:'esm',target:'es2022',legalComments:'eof',plugins:[{name:'import-transport-without-standalone-main',setup(b){b.onLoad({filter:/[\\/]egress-client\.mjs$/},async args=>{
    const text=await readFile(args.path,'utf8'),marker="if(process.argv[1]&&resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()){";
    assert.equal(text.split(marker).length,2,'only the imported standalone entrypoint is suppressed');return {contents:text.replace(marker,'if(false){'),loader:'js'};
  });}}]});
}
async function cgroup(){
  try{const raw=(await docker('exec',r.issuer.name,'cat','/sys/fs/cgroup/cpu.stat')).stdout,values={};for(const line of raw.trim().split('\n')){const [key,value]=line.trim().split(/\s+/);if(['usage_usec','user_usec','system_usec','nr_periods','nr_throttled','throttled_usec'].includes(key)){const n=Number(value);assert.ok(Number.isSafeInteger(n)&&n>=0);values[key]=n;}}
    const peak=Number((await docker('exec',r.issuer.name,'cat','/sys/fs/cgroup/memory.peak')).stdout.trim());assert.ok(Number.isSafeInteger(peak)&&peak>=0);return {cpu:values,lifetime_peak_memory_bytes:peak};
  }catch{return null;}
}
function budget(){assert.ok(performance.now()<deadline,'bounded pilot exceeded');}
try{
  report.source={commit:(await execute('git',['rev-parse','HEAD'],{cwd:root})).stdout.trim(),dirty:(await execute('git',['status','--porcelain','--','product'],{cwd:root})).stdout.trim()!=='',sha256:await source()};assert.equal(report.source.dirty,false,'commit pilot source before measuring');
  const info=JSON.parse((await docker('info','--format','{{json .}}')).stdout);report.machine={docker_version:info.ServerVersion,docker_os:info.OSType,docker_arch:info.Architecture,docker_cpus:info.NCPU,docker_memory_bytes:info.MemTotal,docker_kernel:info.KernelVersion,driver_node:process.version,driver_cpu_model:cpus()[0]?.model??'unknown',driver_logical_cpus:cpus().length,driver_total_memory_bytes:totalmem(),driver_os_release:release(),power_and_thermal_state:'not-collected'};
  report.binary_sha256={};for(const name of ['admin','issuer','gateway','example-app'])report.binary_sha256[name]=sha(await readFile(root+'product/rust/target/debug/tokenforge-'+name));
  report.images={};for(const ref of ['tokenforge-product-toolchain:rust-1.89.0','tokenforge-product:finals','tokenforge-product-tls:finals',node,'redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe'])report.images[ref]=JSON.parse((await docker('image','inspect',ref)).stdout)[0].Id;
  stage='build pilot actor';await buildActor();report.actor_bundle_sha256=sha(await readFile(root+r.pilotBundle));
  stage='start actual topology';await r.startNetwork();budget();const p=r.seed.policy,q=p.rolling;report.policy={service_id:p.service_id,policy_digest:await policyDigest(p),generation_id:p.generation_id};
  report.clocks={quota_period_ms:q.quota_period_ms,voucher_ttl_ms:q.voucher_ttl_ms,token_ttl_ms:q.token_ttl_ms,generation_ms:p.window_end_ms-p.window_start_ms};
  assert.deepEqual(report.clocks,{quota_period_ms:60000,voucher_ttl_ms:30000,token_ttl_ms:120000,generation_ms:3600000});
  report.issuer_limits={memory_bytes:(await r.inspect(r.issuer.name)).HostConfig.Memory,pids_limit:(await r.inspect(r.issuer.name)).HostConfig.PidsLimit,cgroup_namespace:(await r.inspect(r.issuer.name)).HostConfig.CgroupnsMode};
  assert.equal(report.issuer_limits.cgroup_namespace,'private');
  for(let i=0;i<5;i++)await r.clients[i].call('setup',{ca:r.ca,policy:p,code:r.seed.codes[i]});
  const identity=await r.serviceIdentity(),bounds=now=>{const s=q.quota_anchor_ms+Math.floor((now-q.quota_anchor_ms)/q.quota_period_ms)*q.quota_period_ms;return {start_ms:s,end_ms:s+q.quota_period_ms};};
  report.issuer_cgroup_before=await cgroup();const driverCpu=process.cpuUsage(),measuredStart=performance.now();
  let period=bounds(Date.now());if(period.end_ms-Date.now()<contract.pilot.minimum_first_period_remaining_ms){await sleep(period.end_ms-Date.now()+250);period=bounds(Date.now());}
  for(let round=1;round<=3;round++){
    budget();if(round>1){const target=report.rounds.at(-1).end_ms;await sleep(Math.max(0,target-Date.now()+250));period=bounds(Date.now());assert.equal(period.start_ms,target,'no skipped or reset quota epoch');}
    stage='round '+round;console.log('SQLite-backed pilot: round '+round+'/3');
    const before=await r.observeNetwork(),row={round,...period,before,after:null,authority:null};report.rounds.push(row);
    for(let i=0;i<5;i++){
      budget();const sample={round,client:contract.pilot.clients[i],measurement:null,control_delivered:false};report.samples.push(sample);
      const measurement=await r.clients[i].call('measure-acquire');sample.measurement=measurement;
      if(!measurement.accepted)throw Error('offered acquisition not confirmed');
      sample.control_delivered=(await r.clients[i].call('read')).delivered===true;assert.equal(sample.control_delivered,true,'actual new-batch control delivery');
    }
    row.after=await r.observeNetwork();row.authority=(await r.control({action:'status'})).state;assert.equal(row.authority,'ACTIVE');
  }
  report.driver_cpu=process.cpuUsage(driverCpu);report.measured_span_ms=performance.now()-measuredStart;report.issuer_cgroup_after=await cgroup();
  report.identities_unchanged=await r.serviceIdentity()===identity;report.common_egress=true;for(const actor of r.clients){const stats=await actor.call('path-stats');if(stats.egress_peers.length!==1||stats.egress_peers[0]!==r.proxyIp)report.common_egress=false;}
  stage='fence and inspect';const fence=await r.fence();assert.equal(fence.fence_complete,true);fenced=true;await r.stop(r.issuer);
  report.ledger=JSON.parse((await docker('run','--rm',...common(),...r.sub('state','/state',true),...bind('product/scripts/inspect-issuer-storage-pilot.mjs','/inspect.mjs'),node,'node','/inspect.mjs')).stdout);
  report.source_unchanged=await source()===report.source.sha256;
  report.summary={sdk_acquisition:summary(report.samples.map(s=>s.measurement.duration_ms)),prepare_http:summary(report.samples.flatMap(s=>s.measurement.http.filter(h=>h.route==='/v2/holder/prepare').map(h=>h.duration_ms))),admission_http:summary(report.samples.flatMap(s=>s.measurement.http.filter(h=>h.route==='/app/admit').map(h=>h.duration_ms))),issuance_http:summary(report.samples.flatMap(s=>s.measurement.http.filter(h=>h.route==='/v2/holder/issue').map(h=>h.duration_ms)))};
  report.state='PASS';
}catch(error){report.state=error.code==='ERR_ASSERTION'?'FAIL':'INCONCLUSIVE';report.failure={stage,reason:error.code==='ERR_ASSERTION'?'invariant-not-confirmed':'pilot-incomplete'};}
finally{
  try{if(!fenced&&r.control){const f=await r.fence();fenced=f.fence_complete===true;}await r.finish();report.cleanup={fence:fenced,removed:r.cleanup===true};}catch{report.cleanup={fence:fenced,removed:r.cleanup===true};report.state='INCONCLUSIVE';}
  report.elapsed_ms=performance.now()-start;
}
try{await validatePilot(report);}catch{report.state='FAIL';report.failure={stage:'receipt validation',reason:'receipt-invariant-not-confirmed'};}
const directory=root+'product/evidence/t07-issuer-storage-pilot-'+Date.now();await mkdir(directory,{recursive:true});const body=JSON.stringify(report,null,2)+'\n';await writeFile(directory+'/report.json.tmp',body,{mode:0o600});await rename(directory+'/report.json.tmp',directory+'/report.json');await writeFile(directory+'/report.sha256',sha(body)+'\n');
console.log(JSON.stringify({state:report.state,samples:report.samples.length,report:directory+'/report.json',failure:report.failure??null}));if(report.state!=='PASS')process.exitCode=1;
