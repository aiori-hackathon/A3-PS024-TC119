// Two bounded ten-minute targets; no polling and no cryptographic randomness claim.
import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import * as c from '../web/src/protocol.ts';
import {sourceHash} from './check-lifecycle.mjs';
const duration=600000;
if(process.argv.includes('--ts-target')){
 const f=JSON.parse(await readFile(new URL('../fixtures/holder-v2-golden.json',import.meta.url),'utf8'));
 const cases=Object.entries(f.messages).map(([kind,value])=>({kind,bytes:Buffer.from(c.encode(kind,value))}));
 let seed=0x51c21f,count=0,accepted=0;const start=performance.now();
 while(performance.now()-start<duration){
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;const original=cases[seed%cases.length];let bytes=Buffer.from(original.bytes);
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;const i=seed%bytes.length;
  switch((seed>>>16)%4){case 0:bytes[i]^=(seed>>>24)|1;break;case 1:bytes=Buffer.concat([bytes.subarray(0,i),bytes.subarray(i+1)]);break;case 2:bytes=Buffer.concat([bytes.subarray(0,i),Buffer.from([seed>>>24]),bytes.subarray(i)]);break;default:bytes=bytes.subarray(0,i);}
  try{c.decode(original.kind,bytes);accepted++;}catch(error){if(error instanceof RangeError)throw error;}
  count++;
 }
 console.log(JSON.stringify({seed:0x51c21f,mutations:count,accepted,elapsed_ms:performance.now()-start,peak_rss_kib:process.resourceUsage().maxRSS}));
}else{
 const initial=await sourceHash();const run=promisify(execFile);const context=process.platform==='win32'?['--context','desktop-linux']:[];
 const name=`tokenforge-parser-fuzz-${randomBytes(8).toString('hex')}`,controller=new AbortController();
 const rustArgs=[...context,'run','--rm','--name',name,'--pull=never','--network=none','--read-only','--cpus','1','--memory','512m','--mount',`type=bind,source=${fileURLToPath(new URL('../rust',import.meta.url))},target=/workspace,readonly`,
  'tokenforge-product-toolchain:rust-1.89.0','/workspace/target/debug/examples/parser-harness',String(duration)];
 let results;
 try{results=await Promise.all([run('docker',rustArgs,{timeout:duration+60000,maxBuffer:65536,signal:controller.signal}),run(process.execPath,['--max-old-space-size=192',fileURLToPath(import.meta.url),'--ts-target'],{timeout:duration+60000,maxBuffer:65536,signal:controller.signal})]);}
 finally{controller.abort();await run('docker',[...context,'rm','-f',name],{timeout:10000}).catch(()=>{});}
 const [r,t]=results;
 const rust=JSON.parse(r.stdout),typescript=JSON.parse(t.stdout);
 for(const result of [rust,typescript]){assert.ok(result.mutations>=10000);assert.ok(result.elapsed_ms>=duration);}
 assert.equal(await sourceHash(),initial,'source changed during bounded fuzz targets');
 const repo=fileURLToPath(new URL('../../',import.meta.url));
 const source_commit=(await run('git',['rev-parse','HEAD'],{cwd:repo})).stdout.trim();
 const working_tree_dirty=Boolean((await run('git',['status','--porcelain','--','product'],{cwd:repo})).stdout.trim());
 const report={schema:'tf-parser-fuzz-1',state:'PASS',at:new Date().toISOString(),source_commit,working_tree_dirty,source_hash:initial,rust,typescript,limits:{rust_memory_mib:512,rust_cpu:1,ts_old_heap_mib:192,duration_ms:duration},scope:'deterministic mutation smoke fuzz; not exhaustive, coverage-guided or an audit'};
 const directory=new URL('../evidence/',import.meta.url);await mkdir(directory,{recursive:true});const temp=new URL(`parser-fuzz-${randomBytes(8).toString('hex')}.tmp`,directory);await writeFile(temp,JSON.stringify(report,null,2)+'\n',{flag:'wx'});await rename(temp,new URL('parser-fuzz.json',directory));console.log(JSON.stringify(report));
}
