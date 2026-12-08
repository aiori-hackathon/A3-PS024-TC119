// Private host orchestrator. Uses cached images; no ports, internet or real data.
import{spawn,execFile}from'node:child_process';import{promisify}from'node:util';
import{mkdir,readFile,writeFile,rename}from'node:fs/promises';import{fileURLToPath}from'node:url';
import{randomBytes,createHash}from'node:crypto';import{cpus,totalmem,platform,release}from'node:os';
import{startRedis,docker,volume,cleanup,sourceHash}from'./check-lifecycle.mjs';
import{summary}from'./benchmark-stats.mjs';
import{rustSourceHash,binaryHashes}from'./benchmark-artifacts.mjs';
const exec=promisify(execFile),context=process.platform==='win32'?['--context','desktop-linux']:[],repo=fileURLToPath(new URL('../../',import.meta.url));
const directory=fileURLToPath(new URL(`../evidence/benchmark-${randomBytes(6).toString('hex')}/`,import.meta.url));
const nodeImage='node:24.22.1-bookworm-slim',names=[];
async function hash(path){return createHash('sha256').update(await readFile(path)).digest('hex');}
async function identity(){return{source_commit:(await exec('git',['rev-parse','HEAD'],{cwd:repo})).stdout.trim(),working_tree_dirty:!!(await exec('git',['status','--porcelain','--','product'],{cwd:repo})).stdout.trim(),source_hash:await sourceHash(),
 plan_hash:await hash(new URL('../tests/benchmark.json',import.meta.url)),cargo_lock_hash:await hash(new URL('../rust/Cargo.lock',import.meta.url)),npm_lock_hash:await hash(new URL('../web/package-lock.json',import.meta.url)),
 rust_source_hash:await rustSourceHash(),binaries:await binaryHashes()};}
async function run(pilot,primitiveOnly=false){
 const name='tokenforge-benchmark-'+randomBytes(6).toString('hex');names.push(name);
 const child=spawn('docker',[...context,'run','--rm','--name',name,'--pull=never','--network=none','--read-only','--cpus','2','--memory','1g','--pids-limit','256',
  '--tmpfs','/tmp:rw,nosuid,size=256m','--mount',`type=bind,source=${repo},target=/repo,readonly`,'--mount',`type=bind,source=${directory},target=/out`,
  '--mount',`type=volume,source=${volume},target=/redis`,'--env','TOKENFORGE_TEST_REDIS_SOCKET=/redis/redis.sock','--env','TOKENFORGE_TEST_BIN_DIR=/repo/product/rust/target/release','--env','TOKIO_WORKER_THREADS=2',
  nodeImage,'node','/repo/product/scripts/benchmark-worker.mjs',...(pilot?['--pilot']:[]),...(primitiveOnly?['--primitives-only']:[])],{stdio:['ignore','inherit','inherit']});
 const timer=setTimeout(()=>{docker('rm','-f',name).catch(()=>{});},(pilot?240:2700)*1000);
 try{const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve);});if(code!==0)throw Error('benchmark container failed');}finally{clearTimeout(timer);}
}
function markdown(report){
 const r=report.results;
 if(!r.hostile){
  const p=r.primitive;
  return`# TokenForge benchmark prerequisite report\n\nOverall state: **INCONCLUSIVE**. Executed ${r.at}. Parent commit \`${report.artifact.source_commit}\`; dirty development source ${report.artifact.working_tree_dirty}.\n\n## Clock prerequisite\n\nOne-minute Linux clocksource ${report.clock.clocksource}: **${report.clock.state}**. Observed backwards wall-clock steps: ${report.clock.rollbacks.map(x=>x.delta_ms+' ms').join(', ')||'none in this finite observation'}. The production rollback refusal is retained. No gateway capacity or end-to-end speedup claim is valid while this prerequisite fails. No host clock, lease, timeout or security policy was changed.\n\n## Isolated primitive evidence\n\n${p?p.scope:'NOT_RUN: the clock preflight stopped the workload campaign.'}\n\n${p?`Five alternating pairs completed; exact blind-response digests agree. TS/Rust paired p50 ratio, verification median ${p.verify_ratio.median.toFixed(2)} (range ${p.verify_ratio.min.toFixed(2)}–${p.verify_ratio.max.toFixed(2)}), blind signing median ${p.sign_ratio.median.toFixed(2)} (range ${p.sign_ratio.min.toFixed(2)}–${p.sign_ratio.max.toFixed(2)}). Timings use monotonic clocks. These compare pinned crypto implementations, not full services or languages.\n\n| Pair | TS verify p50/p95 ms | Rust verify p50/p95 ms | TS sign p50/p95 ms | Rust sign p50/p95 ms |\n|---|---|---|---|---|\n${p.pairs.map(x=>`| ${x.index+1} | ${x.verify.ts.p50_ms.toFixed(3)} / ${x.verify.ts.p95_ms.toFixed(3)} | ${x.verify.rust.p50_ms.toFixed(3)} / ${x.verify.rust.p95_ms.toFixed(3)} | ${x.sign.ts.p50_ms.toFixed(3)} / ${x.sign.ts.p95_ms.toFixed(3)} | ${x.sign.rust.p50_ms.toFixed(3)} / ${x.sign.rust.p95_ms.toFixed(3)} |`).join('\n')}`:''}\n\n## Pending\n\n${Object.entries(r.pending).map(([k,v])=>`- **${k}:** ${v}`).join('\n')}\n\nFix and independently recheck VM clock stability before gateway scoring. Restarting/repairing the shared Docker/WSL environment needs coordination with its other workloads. A passing one-minute preflight alone never proves future clock stability. All aborted development attempts stay separate and are not pooled. Binary/source/lock hashes, raw numeric primitive samples (when executed), the clock record and file hashes accompany this report.\n`;
 }
 const rows=r.batches.map(b=>`| ${b.index+1} | ${b.load.concurrency} | ${b.load.requests_per_second} | ${b.accepted}/${b.target} | ${b.successful_access_ms.p50_ms?.toFixed(2)??'n/a'} | ${b.successful_access_ms.p95_ms?.toFixed(2)??'n/a'} | ${b.successful_scheduled_ms.p95_ms?.toFixed(2)??'n/a'} | ${b.complete?'complete':'incomplete'} |`).join('\n');
 const pooled=r.frozen.loads.map(load=>{const bs=r.batches.filter(b=>b.load.concurrency===load.concurrency),v=bs.flatMap(b=>b.records.filter(x=>x.status===200).map(x=>x.actual_ms));return{concurrency:load.concurrency,...summary(v)};});
 return`# TokenForge local release benchmark\n\nState: **${r.state}** within the scope below. Parent commit: \`${report.artifact.source_commit}\`; dirty development source: ${report.artifact.working_tree_dirty}. Executed ${r.at}.\n\nActual optimized Rust issuer/gateway + durable SQLite + real Redis + independent counted origin; same Linux host, HTTP/1.1 Unix sockets, forced close. No TLS or deployed browser timing. Node driver and services share a two-CPU / 1 GiB container. These are laptop measurements, not production capacity or a complete language comparison.\n\n## All scored batches\n\nAccess starts before nonce request/signing and ends after complete resource body. Scheduled latency includes driver scheduling delay. Preparation and exact issuance retries are separate. Failures are excluded from successful latency, but retained in JSON outcomes.\n\n| Batch | Max concurrency | Offered req/s | Successes/target | Access p50 ms | Access p95 ms | Scheduled p95 ms | Completeness |\n|---|---|---|---|---|---|---|---|\n${rows}\n\nPooled samples (recomputed from raw successful observations, not averaged percentiles):\n\n${pooled.map(p=>`- Concurrency ${p.concurrency}: n=${p.count}, p50=${p.p50_ms?.toFixed(2)} ms, p95=${p.p95_ms?.toFixed(2)} ms; p99 ${p.p99_ms===null?'suppressed (<10000 successful samples)':p.p99_ms.toFixed(2)+' ms'}.`).join('\n')}\n\n## Paired primitive comparison\n\n${r.primitive.scope}. Five alternating pairs; exact blind-response digests agreed. TS/Rust median paired p50 ratio: verify ${r.primitive.verify_ratio.median.toFixed(2)} (range ${r.primitive.verify_ratio.min.toFixed(2)}–${r.primitive.verify_ratio.max.toFixed(2)}), sign ${r.primitive.sign_ratio.median.toFixed(2)} (range ${r.primitive.sign_ratio.min.toFixed(2)}–${r.primitive.sign_ratio.max.toFixed(2)}). These ratios describe these libraries and primitive boundaries, not a language in general or full-service speedup. Every pair and raw numeric sample is retained.\n\n## Bounded hostile workload\n\n${r.hostile.duration_seconds}s + ${r.hostile.drain_seconds}s drain; ${r.hostile.composition}. Honest completions: ${r.hostile.legitimate.accepted}/${r.hostile.legitimate.offered}. Safety: ${r.hostile.safety}. Availability: ${r.hostile.availability}. Independent origin arrivals: ${r.hostile.evidence.origin_arrivals}; Redis spends: ${r.hostile.evidence.spends}. Full outcomes, scheduling misses, CPU ticks, RSS and stage histograms are in the JSON. No Internet DDoS claim.\n\n## Pending comparisons\n\n${Object.entries(r.pending).map(([k,v])=>`- **${k}:** ${v}`).join('\n')}\n\nEvidence bundle contains pilot, frozen plan, every scored sample, binary/source/lock hashes and environment. Operational p50/p95 values in observer snapshots remain coarse bucket upper bounds, separate from exact driver samples. No tokens, vouchers, holder keys, proofs, principal labels or private keys belong in this report.\n`;
}
try{
 await mkdir(directory,{recursive:true});const initial=await identity(),build=JSON.parse(await readFile(new URL('../evidence/benchmark-build.json',import.meta.url),'utf8'));
 if(initial.rust_source_hash!==build.rust_source_hash||JSON.stringify(initial.binaries)!==JSON.stringify(build.binaries))throw Error('stale binaries: run node product/scripts/build-benchmark.mjs first');
 const images=JSON.parse((await docker('image','inspect',nodeImage,'tokenforge-product-toolchain:rust-1.89.0','redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe')).stdout);
 const info=JSON.parse((await docker('info','--format','{{json .}}')).stdout);
 try{await exec(process.execPath,[fileURLToPath(new URL('./check-benchmark-clock.mjs',import.meta.url))],{timeout:90000,maxBuffer:65536});}catch(e){if(e.code!==2)throw e;}
 const clock=JSON.parse(await readFile(new URL('../evidence/benchmark-clock.json',import.meta.url),'utf8'));
 await writeFile(directory+'/clock.json',JSON.stringify(clock,null,2)+'\n');
 const primitiveOnly=process.argv.includes('--primitives-only');let pilot=null,frozen=null,results;
 if(clock.state!=='PASS'&&!primitiveOnly){
  results={schema:'tf-benchmark-results-1',at:new Date().toISOString(),state:'INCONCLUSIVE',primitive:null,batches:[],hostile:null,
   pending:{B01:'NOT_RUN: legacy endpoint parity remains unimplemented',B02:'NOT_RUN: paired issuer transport remains unimplemented',B03:'NOT_RUN: VM clock rollback; no scored requests started',B04:'NOT_RUN: VM clock rollback; no hostile requests started',B05:'NOT_RUN: legacy context remains separate'}};
 }else{
  await docker('volume','create',volume);await startRedis();
  if(primitiveOnly){await run(false,true);}else{
   await run(true);pilot=JSON.parse(await readFile(directory+'/pilot.json','utf8'));const plan=JSON.parse(await readFile(new URL('../tests/benchmark.json',import.meta.url),'utf8'));
   frozen={...plan,tokens:pilot.recommended_tokens,pilot_preparation_projection_ms:pilot.projected_preparation_1000_ms,frozen_at:new Date().toISOString()};
   await writeFile(directory+'/frozen-plan.json',JSON.stringify(frozen,null,2)+'\n');console.log(JSON.stringify({phase:'plan_frozen',tokens:frozen.tokens}));
   if(!process.argv.includes('--pilot-only'))await run(false);
  }
  if(!process.argv.includes('--pilot-only'))results=JSON.parse(await readFile(directory+'/results.json','utf8'));
 }
 if(process.argv.includes('--pilot-only')&&!results){console.log(JSON.stringify({phase:'pilot_only',directory}));}else{
 if(JSON.stringify(await identity())!==JSON.stringify(initial))throw Error('source/binaries changed during measurements');
 await writeFile(directory+'/pilot.json',JSON.stringify(pilot)+'\n');await writeFile(directory+'/frozen-plan.json',JSON.stringify(frozen)+'\n');await writeFile(directory+'/results.json',JSON.stringify(results)+'\n');
 const report={schema:'tf-benchmark-evidence-1',artifact:initial,build,clock,host:{platform:platform(),release:release(),cpu_model:cpus()[0]?.model,logical_cpus:cpus().length,memory_bytes:totalmem(),power_mode:'not verified; operator must record AC/power mode for release comparison'},
  docker:{os:info.OperatingSystem,kernel:info.KernelVersion,cpus:info.NCPU,memory_bytes:info.MemTotal,images:images.map(i=>({id:i.Id,digests:i.RepoDigests}))},pilot,results};
 const body=JSON.stringify(report,null,2)+'\n';
 if(/"(?:voucher_b64url|token_b64url|signature_b64url|holder_key_spki_b64url|admission_principal|blinded_requests_b64url|private_key)"\s*:/.test(body))throw Error('unexpected sensitive evidence field');
 await writeFile(directory+'/report.json',body);await writeFile(directory+'/report.md',markdown(report));
 await writeFile(directory+'/manifest.json',JSON.stringify({schema:'tf-benchmark-manifest-1',files:await Promise.all(['clock.json','pilot.json','frozen-plan.json','results.json','report.json','report.md'].map(async file=>({file,sha256:await hash(directory+'/'+file)})))},null,2)+'\n');
 const latest=fileURLToPath(new URL('../evidence/benchmark-latest.json',import.meta.url));await writeFile(latest+'.tmp',JSON.stringify({directory,report_sha256:await hash(directory+'/report.json')})+'\n');await rename(latest+'.tmp',latest);
 console.log(JSON.stringify({state:results.state,report:directory+'/report.md',scope:results.scope??'local UDS release measurement; see explicit pending comparisons'}));if(results.state!=='PASS')process.exitCode=2;}
}finally{for(const n of names)await docker('rm','-f',n).catch(()=>{});await cleanup();}
