// Current individual-voucher UI acceptance, separate from immutable batch-era receipts.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {FiveClientController} from './five-client-controller.mjs';
import {createControlServer} from './serve-five-clients.mjs';
import {verifyDemoFlowBuild,DEMO_FLOW_BIN_DIR} from './build-demo-flow.mjs';
const require=createRequire(new URL('../web/package.json',import.meta.url));
const {chromium}=require('playwright-core');
assert.ok(process.argv.slice(2).every(a=>a==='--recovery-only'));
const recoveryOnly=process.argv.includes('--recovery-only');
await verifyDemoFlowBuild();
const source=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const dir=new URL('../evidence/unit-vouchers-'+Date.now()+'/',import.meta.url);
await mkdir(dir,{recursive:true});
const report={schema:'tf-unit-vouchers-1',source,scope:recoveryOnly?'recovery-compatibility':'selective-issuance',state:'INCONCLUSIVE',modes:[],failure:null};
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{
  for(const issuerStorage of ['redis','sqlite']){
    const ctrl=new FiveClientController({issuerStorage,binariesDir:DEMO_FLOW_BIN_DIR});
    const srv=await createControlServer({controller:ctrl,issuerStorage,binariesDir:DEMO_FLOW_BIN_DIR,port:0,observeMs:0});
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(45000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const click=async(selector)=>{
      await page.waitForFunction(()=>document.body.dataset.actionSubmitting!=='true');
      await page.waitForFunction(s=>!document.querySelector(s).disabled,selector);
      await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/action')&&r.request().method()==='POST'),page.waitForResponse(r=>r.url().endsWith('/api/state')),page.click(selector)]);
      await ctrl.job;
      await page.waitForFunction(()=>document.body.dataset.actionSubmitting!=='true');
      await page.waitForFunction(()=>!document.getElementById('phase').textContent.includes('STARTING'));
      if(ctrl.phase==='RUNNING')await page.waitForFunction(()=>!document.getElementById('get-voucher').disabled);
    };
    try{
      await page.goto(srv.url);await click('#start');assert.equal(ctrl.phase,'RUNNING');
      assert.equal(ctrl.runtime.seed.policy.rolling.token_ttl_ms,600000);
      assert.equal(ctrl.runtime.seed.policy.rolling.voucher_ttl_ms,45000);
      assert.equal(ctrl.runtime.seed.policy.window_end_ms-ctrl.runtime.seed.policy.window_start_ms,86400000);
      assert.equal(await page.locator('#horizon').count(),0);
      if(recoveryOnly){
        await page.selectOption('#selected','A');await click('#get-voucher');
        await page.fill('#token-count','3');await click('#get-tokens');
        await page.fill('#count','1');await click('#access');
        const oldPolicy=structuredClone(ctrl.runtime.seed.policy);
        ctrl.submit({action:'kill-issuer'});await ctrl.job;assert.equal(ctrl.phase,'ISSUER_OUTAGE');
        await click('#access');assert.equal(ctrl.snapshot().clients[0].available,1);
        await page.click('#recovery-panel summary');await click('#restart-issuer');assert.equal(ctrl.phase,'RUNNING');
        await page.selectOption('#selected','C');await click('#get-voucher');
        assert.equal(ctrl.last,'VOUCHER_ACQUIRED','Client C must actually obtain vouchers before recovery');
        assert.equal(ctrl.snapshot().clients[2].voucher.availableCount,5);
        await click('#lose-replay-redis');assert.equal(ctrl.phase,'REPLAY_LOST');
        await click('#recover-generation');assert.equal(ctrl.phase,'RUNNING');
        assert.equal(ctrl.recoveryState.recovery.marker_phase,'SYNCHRONIZED');
        assert.equal(ctrl.snapshot().clients[0].available,0);
        assert.equal(ctrl.snapshot().clients[0].retired_tokens,1);
        assert.ok((await page.locator('[data-client="A"] .retired-line').textContent()).includes('Retired: 1'));
        assert.equal(ctrl.runtime.seed.policy.service_id,oldPolicy.service_id);
        assert.deepEqual(ctrl.runtime.seed.policy.rolling,oldPolicy.rolling);
        await page.selectOption('#selected','C');
        await click('#test-retired');const retired=ctrl.recoveryState.retired_test;
        assert.equal(retired.state,'PASS');assert.equal(retired.old_voucher.status,410);
        assert.deepEqual(retired.deltas,{spends:0,origin_arrivals:0,origin_served:0});
        await page.selectOption('#selected','A');await click('#test-retired');
        assert.equal(ctrl.recoveryState.retired_test.state,'PASS');
        assert.equal(ctrl.snapshot().clients[0].retired_tokens,1);
        await page.selectOption('#selected','D');await click('#get-voucher');
        await page.fill('#token-count','1');await click('#get-tokens');
        assert.equal(ctrl.snapshot().clients[3].available,1);assert.equal(ctrl.snapshot().clients[3].voucher.availableCount,4);
        await click('#stop');assert.equal(ctrl.cleanup.removed,true);assert.deepEqual(errors,[]);
        report.modes.push({backend:issuerStorage,state:'PASS',issuer_restart:true,recovery:'SYNCHRONIZED',old_voucher_status:410,successor_unit_wallet:true,retired_wallet_count:1,voucher_ttl_ms:45000,generation_ms:86400000,token_ttl_ms:600000,cleanup:true});
        continue;
      }
      await page.selectOption('#selected','A');await click('#get-voucher');
      let a=ctrl.snapshot().clients[0];assert.equal(a.available,0);assert.equal(a.voucher.availableCount,5);
      assert.equal(a.voucher.state,'AVAILABLE');
      const admissionEvents=ctrl.events.filter(e=>e.result==='voucher_registered');assert.equal(admissionEvents.length,5);
      assert.equal(await page.locator('#events').textContent().then(t=>t.includes('Voucher registered')),false);
      await page.check('#show-details');assert.ok((await page.locator('#events').textContent()).includes('Voucher registered'));
      await page.uncheck('#show-details');
      await page.fill('#token-count','1');await click('#get-tokens');
      a=ctrl.snapshot().clients[0];assert.equal(a.available,1);assert.equal(a.voucher.availableCount,4);
      assert.ok(a.token_expiries_ms[0]>Date.now()+580000);
      await page.fill('#token-count','2');await click('#get-tokens');
      a=ctrl.snapshot().clients[0];assert.equal(a.available,3);assert.equal(a.voucher.availableCount,2);
      await page.fill('#token-count','3');await click('#get-tokens');
      assert.equal(ctrl.snapshot().clients[0].available,3);assert.equal(ctrl.snapshot().clients[0].voucher.availableCount,2);
      await page.fill('#count','1');await click('#access');
      assert.equal(ctrl.snapshot().resource.body,'TokenForge protected research brief');
      assert.equal(ctrl.snapshot().clients[0].available,2);
      await click('#get-voucher');assert.equal(ctrl.last,'ALLOWANCE_REFUSED');
      assert.equal(ctrl.snapshot().clients[0].available,2);assert.equal(ctrl.snapshot().clients[0].voucher.availableCount,2);
      const before=await ctrl.runtime.observeNetwork();assert.equal(before.spends,1);assert.equal(before.origin_served,1);
      await click('#holder-check');assert.equal(ctrl.holderCheck.state,'PASS');
      assert.equal(ctrl.holderCheck.attacker,'D');
      assert.ok(ctrl.events.some(e=>e.client==='D'&&e.result==='unrelated_proof_refused'));
      assert.ok(!JSON.stringify(ctrl.snapshot()).includes('token_b64url'));
      await page.selectOption('#selected','B');await click('#same-token-race');assert.equal(ctrl.raceResult.state,'PASS');
      assert.ok(ctrl.events.some(e=>e.result==='race_nonce_a')&&ctrl.events.some(e=>e.result==='race_nonce_b'));
      assert.equal(await page.locator('#events').textContent().then(t=>/\b\d+(?:\.\d+)?ms\b/.test(t)),false);
      assert.equal(await page.locator('#events').textContent().then(t=>t.includes('bound atomically to batch')),false);
      assert.equal((await page.locator('#events').textContent()).includes('Rust issuer'),false);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(errors,[]);
      await page.screenshot({path:new URL(issuerStorage+'.png',dir).pathname.replace(/^\/([A-Za-z]:)/,'$1'),fullPage:true});
      await click('#stop');assert.equal(ctrl.phase,'STOPPED');assert.equal(ctrl.cleanup.removed,true);
      report.modes.push({backend:issuerStorage,state:'PASS',voucher_counts:[5,4,2],token_counts:[0,1,3],token_ttl_ms:600000,holder:'PASS',holder_attacker:'D',holder_owner:'E',race:'PASS',race_nonce_kind:'redemption',cleanup:true});
    }catch(error){
      console.error(JSON.stringify({test_backend:issuerStorage,phase:ctrl.phase,last:ctrl.last,selected:await page.inputValue('#selected').catch(()=>null),retired_client:ctrl.recoveryState?.retired_test?.client??null,recovery_error:ctrl.recoveryState?.recovery_error??null,test_error:error instanceof assert.AssertionError?{expected:error.expected,actual:error.actual}:error.name}));
      throw error;
    }finally{
      await page.close();
      await srv.close().catch(error=>console.error(JSON.stringify({cleanup_uncertain:true,error:error.name})));
    }
  }
  report.state='PASS';
}catch(e){report.state='FAIL';report.failure=e instanceof assert.AssertionError?'assertion-failed':'execution-failed';throw e;}
finally{await browser.close();await writeFile(new URL('report.json',dir),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({state:report.state,modes:report.modes.length,evidence:dir.pathname}));}
