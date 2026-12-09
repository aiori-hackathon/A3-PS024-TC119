// Short unscored diagnostic; never replaces the frozen full campaign.
import{spawn}from'node:child_process';import{mkdir,readFile,writeFile}from'node:fs/promises';import{fileURLToPath}from'node:url';import{randomBytes}from'node:crypto';
import{docker,volume,startRedis,cleanup,sourceHash}from'./check-lifecycle.mjs';import{rustSourceHash,binaryHashes}from'./benchmark-artifacts.mjs';
const repo=fileURLToPath(new URL('../../',import.meta.url)),id=randomBytes(6).toString('hex'),name='tokenforge-capacity-'+id,out=fileURLToPath(new URL('../evidence/capacity-'+id+'/',import.meta.url)),ctx=process.platform==='win32'?['--context','desktop-linux']:[];
const code=`import{batch}from'/repo/product/scripts/benchmark-worker.mjs';import{readFile,writeFile}from'node:fs/promises';import{performance}from'node:perf_hooks';
const plan=JSON.parse(await readFile('/repo/product/tests/benchmark.json','utf8')),batches=[],before=await readFile('/sys/fs/cgroup/cpu.stat','utf8'),cpuMax=await readFile('/sys/fs/cgroup/cpu.max','utf8'),eventLoop=performance.eventLoopUtilization();
for(let i=0;i<3;i++)for(const load of(i%2?[...plan.loads].reverse():plan.loads)){batches.push(await batch(250,load,i));console.log(JSON.stringify({round:i,concurrency:load.concurrency,accepted:batches.at(-1).accepted,outcomes:batches.at(-1).outcomes}));}
const result={schema:'tf-capacity-diagnostic-1',scope:'UNSCORED diagnostic, three 250-token batches per load at unchanged offered rates; no replacement for full campaign or hostile tests',cpu_max:cpuMax,cgroup_cpu_before:before,cgroup_cpu_after:await readFile('/sys/fs/cgroup/cpu.stat','utf8'),client_event_loop:performance.eventLoopUtilization(eventLoop),batches};await writeFile('/out/results.json',JSON.stringify(result)+'\\n');`;
try{
 await mkdir(out,{recursive:true});const source=await sourceHash(),build=JSON.parse(await readFile(new URL('../evidence/benchmark-build.json',import.meta.url),'utf8'));
 if(build.rust_source_hash!==await rustSourceHash()||JSON.stringify(build.binaries)!==JSON.stringify(await binaryHashes()))throw Error('stale binaries');
 await docker('volume','create',volume);await startRedis();
 const child=spawn('docker',[...ctx,'run','--rm','--name',name,'--pull=never','--network=none','--read-only','--cpus','2','--memory','1g','--pids-limit','256','--tmpfs','/tmp:rw,nosuid,size=256m','--mount',`type=bind,source=${repo},target=/repo,readonly`,'--mount',`type=bind,source=${out},target=/out`,'--mount',`type=volume,source=${volume},target=/redis`,'--env','TOKENFORGE_TEST_REDIS_SOCKET=/redis/redis.sock','--env','TOKENFORGE_TEST_BIN_DIR=/repo/product/rust/target/release','--env','TOKIO_WORKER_THREADS=2','node:24.22.1-bookworm-slim','node','--input-type=module','-e',code],{stdio:['ignore','inherit','inherit']});
 const timer=setTimeout(()=>{docker('rm','-f',name).catch(()=>{});},600000);let exit;try{exit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});}finally{clearTimeout(timer);}
 if(exit!==0)throw Error('capacity diagnostic failed');if(source!==await sourceHash())throw Error('source changed during diagnostic');
 await writeFile(out+'/identity.json',JSON.stringify({source_hash:source,build,unscored:true})+'\n');console.log(JSON.stringify({directory:out,unscored:true}));
}finally{await docker('rm','-f',name).catch(()=>{});await cleanup();}
