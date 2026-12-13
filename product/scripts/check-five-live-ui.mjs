// UI-only regression with a synthetic runtime; real crypto/network acceptance is separate.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {FiveClientController} from './five-client-controller.mjs';
import {createControlServer} from './serve-five-clients.mjs';
const require=createRequire(new URL('../web/package.json',import.meta.url)),{chromium}=require('playwright-core');
const counts=[0,0,0,0,0],wallet=[0,0,0,0,0];let deliveries=0,block=false,release;
const start=Date.now()-58000,policy={quota:5,window_start_ms:start,window_end_ms:start+3600000,rolling:{version:1,quota_anchor_ms:start,quota_period_ms:60000,voucher_ttl_ms:30000,token_ttl_ms:120000}};
const runtime={prefix:'ui-synthetic',proxyIp:'private',ca:'synthetic',seed:{policy,codes:['a','b','c','d','e'],alias:'alias'},async startNetwork(){},async control(){return {state:'ACTIVE',issuer_available:true};},async observeNetwork(){if(block)await new Promise(done=>{release=done;});return {origin_arrivals:deliveries,origin_served:deliveries,spends:deliveries};},async inspect(){return {State:{Running:true}};},async fence(){return {fence_complete:true};},async finish(){this.cleanup=true;}};
for(const role of ['a','b','issuer','origin','redis','coordinator'])runtime[role]={name:role};
runtime.clients=wallet.map((_,i)=>({call:async op=>{if(op==='setup')return {};if(op==='path-stats')return {egress_peers:['private']};if(op==='status')return {available:wallet[i],state:'ready',pending:false};if(op==='acquire'){counts[i]++;wallet[i]+=5;return {accepted:true};}if(op==='holder-check')return {refused:true};if(op==='try-read'){wallet[i]--;deliveries++;return {delivered:true,resource:'TokenForge protected research brief'};}throw Error('unexpected op');}}));
const controller=new FiveClientController({runtimeFactory:()=>runtime}),service=await createControlServer({controller,port:0,observeMs:0});let browser,checks=0;
const check=(name,ok)=>{assert.ok(ok,name);checks++;};
try{
 browser=await chromium.launch({channel:'chrome',headless:true});const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(service.url);await page.locator('#start').click();await page.locator('#phase').filter({hasText:'RUNNING'}).waitFor();
 const card=label=>page.locator('.client').filter({has:page.getByRole('heading',{name:'Client '+label,exact:true})});
 await page.locator('#count').fill('26');block=true;await card('A').getByRole('button').click();
 await page.waitForFunction(()=>document.querySelector('.wallet')?.textContent==='5'&&!document.getElementById('access').disabled);
 check('confirmed wallet pushed while diagnostic blocked',controller.observing&&controller.snapshot().clients[0].available===5);
 await card('B').getByRole('button').click();await page.waitForFunction(()=>document.querySelectorAll('.wallet')[1]?.textContent==='5'&&!document.getElementById('access').disabled);
 check('next action did not await slow diagnostics',counts[1]===1);
 check('state pushes preserve editable request count',await page.locator('#count').inputValue()==='26');
 block=false;release();await controller.diagnostics;
 await page.reload();await page.locator('#phase').filter({hasText:'RUNNING'}).waitFor();
 check('reload retains wallet without repeating commands',counts[0]===1&&counts[1]===1&&await card('A').locator('.wallet').textContent()==='5');
 await page.waitForFunction(()=>document.getElementById('remaining').textContent.includes('automatic rollover'));
 check('three clocks displayed',await page.locator('#clocks').textContent().then(t=>t.includes('Quota: 60s')&&t.includes('Voucher: 30s')&&t.includes('Token: 120s')));
 await page.locator('#count').fill('1');await page.locator('#access').click();await page.locator('#resource-body').waitFor({state:'visible'});
 check('actual response displayed as text',await page.locator('#resource-body').textContent()==='TokenForge protected research brief');
 await page.locator('#holder-check').click();await page.waitForFunction(()=>document.getElementById('holder-result').textContent.startsWith('PASS'));
 check('holder result includes independent evidence',await page.locator('#holder-result').textContent().then(t=>t.includes('REFUSED_WITHOUT_SPEND')&&t.includes('After owner: 2 / 2')));
 const actor=runtime.clients[0],call=actor.call;actor.call=async(op,input)=>op==='status'?{available:5,state:'usable',pending:false,tokenExpiriesMs:Array(5).fill(Date.now()+1000)}:call(op,input);
 await controller.clientStatus(0);
 await page.waitForFunction(()=>document.querySelector('.wallet')?.textContent==='0');
 check('wallet count expires without a new command or poll',counts[0]===1&&controller.snapshot().clients[0].available===0);
 check('no browser errors',errors.length===0);
 console.log(JSON.stringify({suite:'five-live-ui',checks,passed:true,scope:'native Chrome and synthetic controller runtime; no cryptographic acceptance claim'}));
}finally{block=false;release?.();if(browser)await browser.close();await service.close();}
