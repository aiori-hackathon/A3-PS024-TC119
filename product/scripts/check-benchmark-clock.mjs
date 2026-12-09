// Bounded prerequisite check, no clock changes, credentials or service traffic.
import{execFile}from'node:child_process';import{promisify}from'node:util';
import{writeFile,mkdir}from'node:fs/promises';
const context=process.platform==='win32'?['--context','desktop-linux']:[];
const seconds=process.argv.length===2?60:Number(process.argv[2]==='--seconds'?process.argv[3]:NaN);
if(![60,300].includes(seconds)||![2,4].includes(process.argv.length))throw Error('usage: node product/scripts/check-benchmark-clock.mjs [--seconds 60|300]');
const code=`const fs=require('fs');let last=Date.now(),mono=performance.now(),rollbacks=[];const start=performance.now();
const clocksource=fs.readFileSync('/sys/devices/system/clocksource/clocksource0/current_clocksource','utf8').trim();
const timer=setInterval(()=>{const now=Date.now(),m=performance.now();if(now<last)rollbacks.push({delta_ms:now-last,monotonic_delta_ms:m-mono,offset_ms:m-start});last=now;mono=m;},5);
setTimeout(()=>{clearInterval(timer);console.log(JSON.stringify({schema:'tf-clock-preflight-1',at:new Date().toISOString(),clocksource,requested_seconds:${seconds},span_ms:performance.now()-start,rollbacks,state:rollbacks.length?'FAIL':'PASS',scope:'bounded clock observation only; not proof of future clock stability'}));},${seconds*1000});`;
// Docker startup/teardown is outside the in-container observation interval.
const r=await promisify(execFile)('docker',[...context,'run','--rm','--pull=never','--network=none','--read-only','--cpus','2','--memory','128m','node:24.22.1-bookworm-slim','node','-e',code],{timeout:seconds*1000+90000,maxBuffer:65536});
const result=JSON.parse(r.stdout);await mkdir(new URL('../evidence/',import.meta.url),{recursive:true});await writeFile(new URL('../evidence/benchmark-clock.json',import.meta.url),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));if(result.state!=='PASS')process.exitCode=2;
