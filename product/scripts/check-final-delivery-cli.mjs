// Real CLI startup/idle smoke check. Full service operations have a separate live receipt.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile,unlink,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {verifyFinalDelivery} from './verify-final-delivery.mjs';
const directory=resolve(process.argv[2]),kit=await verifyFinalDelivery(directory);
const require=createRequire(new URL('../web/package.json',import.meta.url)),{chromium}=require('playwright-core');
const child=spawn(process.execPath,[join(directory,'product/scripts/serve-five-clients.mjs')],{cwd:directory,windowsHide:true,stdio:['ignore','pipe','pipe']});
const ended=once(child,'close');let browser;
const report={schema:'tf-final-delivery-cli-1',source_commit:kit.source_commit,manifest_sha256:kit.manifest_sha256,state:'INCONCLUSIVE',default_issuer_storage:null,phase:null,cleanup:false};
try{
 const url=await new Promise((yes,no)=>{
   const timer=setTimeout(()=>no(Error('CLI startup timeout')),45000);let text='';
   child.stdout.on('data',b=>{text+=b.toString();const match=text.match(/http:\/\/127\.0\.0\.1:8787\/#([a-f0-9]+)/);if(match){clearTimeout(timer);yes(match[0]);}});
   child.once('exit',()=>{clearTimeout(timer);no(Error('CLI exited before ready'));});
   child.once('error',e=>{clearTimeout(timer);no(e);});
 });
 child.stderr.resume();
 browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 const page=await browser.newPage();await page.goto(url);
 const state=await page.evaluate(async()=>await(await fetch('/api/state')).json());
 assert.equal(state.phase,'IDLE');assert.equal(state.issuer_storage,'redis');assert.equal(state.run,null);
 report.default_issuer_storage='redis';report.phase='IDLE';
}finally{
 if(browser)await browser.close();
 if(child.exitCode===null)child.kill('SIGTERM');await ended;
 // Windows terminates child processes rather than delivering a catchable SIGTERM.
 // No services were started. Remove only this confirmed-dead child's own lock.
 const lock=join(directory,'product/.runtime/five-control.lock');
 try{
  assert.equal((await readFile(lock,'utf8')).trim(),String(child.pid));
  assert.throws(()=>process.kill(child.pid,0));await unlink(lock);
 }catch(error){if(error.code!=='ENOENT')throw error;}
 report.cleanup=true;
}
report.state='PASS';
await writeFile(new URL('../.runtime/final-delivery-cli-latest.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report));
