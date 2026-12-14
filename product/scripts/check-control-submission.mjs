// Deterministic frontend-only pending-POST regression; no protocol/container evidence.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {FiveClientController} from './five-client-controller.mjs';
import {createControlServer} from './serve-five-clients.mjs';
const require=createRequire(new URL('../web/package.json',import.meta.url));
const {chromium}=require('playwright-core');
const ctrl=new FiveClientController();
ctrl.phase='RUNNING';ctrl.policy={quota:5,start:Date.now()-1000,end:Date.now()+86400000};
ctrl.clients.forEach(c=>Object.assign(c,{available:0,state:'ready'}));
let submitted=0;ctrl.submit=()=>{submitted++;throw Error('fixture must not submit');};
const srv=await createControlServer({controller:ctrl,port:0,observeMs:0});
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
let release;
try{
  const page=await browser.newPage();
  await page.addInitScript(()=>{
    const Original=window.EventSource;
    window.EventSource=class extends Original{
      constructor(...args){super(...args);this.addEventListener('state',()=>{window.testStates=(window.testStates??0)+1;});}
    };
  });
  const held=new Promise(resolve=>{release=resolve;});
  await page.route('**/api/action',async route=>{await held;await route.abort();});
  await page.goto(srv.url);
  await page.waitForFunction(()=>!document.getElementById('get-voucher').disabled);
  await page.click('#get-voucher');
  await page.waitForFunction(()=>document.body.dataset.actionSubmitting==='true');
  const before=await page.evaluate(()=>window.testStates??0);
  ctrl.changed();
  await page.waitForFunction(n=>(window.testStates??0)>n,before);
  assert.equal(await page.locator('#get-voucher').isDisabled(),true);
  assert.equal(await page.locator('#access').isDisabled(),true);
  assert.equal(await page.locator('#stop').isDisabled(),true);
  release();
  await page.waitForFunction(()=>document.body.dataset.actionSubmitting==='false');
  await page.waitForFunction(()=>!document.getElementById('get-voucher').disabled);
  assert.equal(submitted,0);
  console.log(JSON.stringify({suite:'control-submission',passed:true,checks:5,scope:'real-browser deferred POST and SSE; no Docker'}));
}finally{release?.();await browser.close();await srv.close();}
