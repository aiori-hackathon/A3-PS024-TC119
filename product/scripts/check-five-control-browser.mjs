// Native Chrome operates the local panel; actual SDK crypto runs in five Docker actors.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as sleep} from 'node:timers/promises';
import {createControlServer} from './serve-five-clients.mjs';
import {root} from './separated-runtime.mjs';
const require=createRequire(new URL('../web/package.json',import.meta.url)),{chromium}=require('playwright-core'),exec=promisify(execFile);
const report={schema:'tf-five-control-1',at:new Date().toISOString(),state:'RUNNING',source:null,checks:[],observed:null,routing:null,cleanup:null,failure:null,diagnostic:null};
let service,browser,directory,step='startup';
function check(name,value){step=name;assert.ok(value,name);report.checks.push(name);}
async function source(){
  const names=['scripts/check-five-control-browser.mjs','scripts/serve-five-clients.mjs','scripts/five-client-controller.mjs','scripts/five-client-runtime.mjs','scripts/separated-runtime.mjs','scripts/egress-client.mjs','scripts/egress-network.mjs','control/index.html','control/control.js','control/control.css','deploy/nginx-separated.conf'];
  const hash=createHash('sha256');for(const name of names){hash.update(name+'\0');hash.update(await readFile(root+'product/'+name));}
  const binaries={};for(const [key,name]of Object.entries({admin:'tokenforge-admin',gateway:'tokenforge-gateway',app:'tokenforge-example-app',fixture:'examples/separated-fixture'}))binaries[key]=createHash('sha256').update(await readFile(root+'product/rust/target/debug/'+name)).digest('hex');
  return {commit:(await exec('git',['rev-parse','HEAD'],{cwd:root})).stdout.trim(),hash:hash.digest('hex'),dirty:!!(await exec('git',['status','--porcelain','--','product'],{cwd:root})).stdout.trim(),binaries};
}
try{
  report.source=await source();
  const left=900000-Date.now()%900000;if(left<360000){console.log('Waiting for the next real allowance window before the browser campaign.');await sleep(left+1000);}
  service=await createControlServer({port:0,observeMs:0});directory=root+'product/evidence/five-control-'+Date.now();await mkdir(directory,{recursive:true});
  const executablePath=[process.env.TOKENFORGE_BROWSER_PATH,'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(p=>p&&existsSync(p));
  browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});const page=await browser.newPage({viewport:{width:1360,height:1000}});
  const errors=[];page.on('pageerror',()=>errors.push('page-error'));await page.goto(service.url);await page.locator('#phase').filter({hasText:'IDLE'}).waitFor();
  check('private fragment removed',!new URL(page.url()).hash);
  async function settle(){await service.controller.job;await page.reload();const expected=service.controller.snapshot().phase;await page.waitForFunction(p=>document.getElementById('phase').textContent.startsWith(p),expected);}
  async function click(locator){step='click '+(await locator.textContent());const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/action')&&r.request().method()==='POST'),locator.click()]);check('local action accepted '+report.checks.length,response.status()===202);await settle();}
  const card=label=>page.locator('.client').filter({has:page.getByRole('heading',{name:'Client '+label,exact:true})});
  await click(page.locator('#start'));check('actual five clients',service.controller.runtime.clients.length===5&&await page.locator('.client').count()===5);
  check('real common proxy exit',service.controller.snapshot().observation?.common_egress===true);
  const identity=await service.controller.runtime.serviceIdentity();const prefix=service.controller.runtime.prefix;
  await click(card('A').getByRole('button'));await page.locator('#count').fill('6');
  check('request field editable',await page.locator('#count').inputValue()==='6');await click(page.locator('#access'));
  let s=service.controller.snapshot();check('A five deliveries and one local refusal',s.clients[0].delivered===5&&s.clients[0].refused===1&&s.clients[0].available===0);
  check('A independent origin/spends',s.observation.origin_arrivals===5&&s.observation.origin_served===5&&s.observation.spends===5);
  await click(card('A').getByRole('button'));check('actual remote refill refusal',service.controller.snapshot().last==='ALLOWANCE_REFUSED');
  await click(page.locator('#alias'));await click(card('A').getByRole('button'));check('fresh alias does not refill',service.controller.snapshot().last==='ALLOWANCE_REFUSED');
  await click(card('A').getByRole('button'));check('repeated terminal refusal stays known',service.controller.snapshot().last==='ALLOWANCE_REFUSED');
  for(const label of ['B','C','D','E']){
    await click(card(label).getByRole('button'));await page.locator('#selected').selectOption(label);await page.locator('#count').fill('1');await click(page.locator('#access'));
    const c=service.controller.snapshot().clients[label.charCodeAt(0)-65];check(label+' works after A exhausted',c.delivered===1&&c.available===4);
  }
  await page.reload();await page.locator('#phase').filter({hasText:'RUNNING'}).waitFor();
  check('refresh retains actual wallets',service.controller.snapshot().clients[1].available===4&&await card('B').locator('.wallet').textContent()==='4');
  await page.locator('#selected').selectOption('B');await page.locator('#count').fill('1');await click(page.locator('#access'));
  s=service.controller.snapshot();check('warm repeated request',s.clients[1].available===3&&s.observation.spends===10&&s.observation.origin_served===10&&s.observation.origin_arrivals===10);
  check('backend identities unchanged',await service.controller.runtime.serviceIdentity()===identity&&service.controller.runtime.prefix===prefix);
  const routing={a:0,b:0};for(const actor of service.controller.runtime.clients){const p=await actor.call('path-stats');routing.a+=p.gateway_deliveries.a;routing.b+=p.gateway_deliveries.b;}
  check('both gateways delivered',routing.a>0&&routing.b>0&&routing.a+routing.b===10);report.routing=routing;
  report.observed={clients:s.clients,counts:s.observation,authority:s.members.authority};
  await page.screenshot({path:directory+'/panel.png',fullPage:true});
  await click(page.locator('#stop'));s=service.controller.snapshot();check('stop confirms fence and cleanup',s.phase==='STOPPED'&&s.cleanup.fence&&s.cleanup.removed);
  check('no hidden restart',await page.locator('#start').isDisabled());check('no browser errors',errors.length===0);check('source unchanged',JSON.stringify(await source())===JSON.stringify(report.source));
  report.cleanup=s.cleanup;report.state='PASS';
}catch(error){report.state='FAIL';report.failure=step;
  if(service){const s=service.controller.snapshot();report.diagnostic={phase:s.phase,busy:s.busy,clients:s.clients,observation:s.observation,members:s.members,events:s.events,
    cause:error.name==='TimeoutError'?'browser-wait-deadline':error.code==='ERR_ASSERTION'?'assertion-failed':'campaign-unavailable'};}
}
finally{
  if(browser)await browser.close();if(service)try{await service.close();report.cleanup=service.controller.snapshot().cleanup;}catch{report.state='INCONCLUSIVE';report.failure='cleanup';}
}
if(directory){const body=JSON.stringify(report,null,2)+'\n';await writeFile(directory+'/report.json.tmp',body,{mode:0o600});await rename(directory+'/report.json.tmp',directory+'/report.json');await writeFile(directory+'/report.sha256',createHash('sha256').update(body).digest('hex')+'\n');}
console.log(JSON.stringify({state:report.state,checks:report.checks.length,report:directory?directory+'/report.json':null,failure:report.failure}));if(report.state!=='PASS')process.exitCode=1;
