// Bounded prerequisite check, no clock changes, credentials or service traffic.
import{execFile}from'node:child_process';import{promisify}from'node:util';
import{writeFile,mkdir}from'node:fs/promises';
const context=process.platform==='win32'?['--context','desktop-linux']:[];
const flags=process.argv.slice(2),runtime=flags.includes('--runtime'),args=flags.filter(x=>x!=='--runtime');
const seconds=args.length===0?60:Number(args.length===2&&args[0]==='--seconds'?args[1]:NaN);
if(![60,300].includes(seconds)||flags.filter(x=>x==='--runtime').length>1)throw Error('usage: node product/scripts/check-benchmark-clock.mjs [--seconds 60|300] [--runtime]');
const code=`const fs=require('fs');let last=Date.now(),mono=performance.now(),rollbacks=[];const start=performance.now();
const clocksource=fs.readFileSync('/sys/devices/system/clocksource/clocksource0/current_clocksource','utf8').trim();
const timer=setInterval(()=>{const now=Date.now(),m=performance.now();if(now<last)rollbacks.push({delta_ms:now-last,monotonic_delta_ms:m-mono,offset_ms:m-start});last=now;mono=m;},5);
setTimeout(()=>{clearInterval(timer);console.log(JSON.stringify({schema:'tf-clock-preflight-1',at:new Date().toISOString(),clocksource,requested_seconds:${seconds},span_ms:performance.now()-start,rollbacks,state:rollbacks.length?'FAIL':'PASS',scope:'bounded clock observation only; not proof of future clock stability'}));},${seconds*1000});`;
// Docker startup/teardown is outside the in-container observation interval.
let r;try{r=await promisify(execFile)('docker',[...context,'run','--rm','--pull=never','--network=none','--read-only','--cpus','2','--memory','128m',...(runtime?['tokenforge-product:finals','check-clock',String(seconds)]:['node:24.22.1-bookworm-slim','node','-e',code])],{timeout:seconds*1000+90000,maxBuffer:65536});}catch(e){if(!runtime||e.code!==2||!e.stdout)throw e;r=e;}
const result=JSON.parse(r.stdout);if(runtime){result.at=new Date(result.at_ms).toISOString();delete result.at_ms;}
if(result.schema!=='tf-clock-preflight-1'||!['PASS','FAIL'].includes(result.state)||!Array.isArray(result.rollbacks)||result.requested_seconds!==seconds||result.state!==(result.rollbacks.length?'FAIL':'PASS'))throw Error('invalid clock observation');
await mkdir(new URL('../evidence/',import.meta.url),{recursive:true});await writeFile(new URL('../evidence/benchmark-clock.json',import.meta.url),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));if(result.state!=='PASS')process.exitCode=2;
