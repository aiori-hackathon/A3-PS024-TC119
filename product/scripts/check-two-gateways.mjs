import {SeparatedRuntime as Fixture,docker,root,rust,node,redis,bind,bin,common} from './separated-runtime.mjs';
// Local synthetic authority campaign. No public targets, ports or fault hooks.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {mkdir, writeFile, rename,readFile} from 'node:fs/promises';
const execute=promisify(execFile);
const checks=[],cases=[];let failure;
const check=(name,ok)=>{assert.ok(ok,name);checks.push(name);};
const required=['healthy','inflight-origin','origin-observation-loss','grant-ack-loss','claim-ack-loss','gateway-pause','redis-restart','coordinator-pause','host-supervision-loss'];
const selected=process.argv.slice(2);
assert.ok(selected.length===0||(selected.length===2&&selected[0]==='--case'&&required.includes(selected[1])));
const enabled=name=>selected.length===0||selected[1]===name;
async function sourceHash(){
  const {stdout}=await execute('rg',['--files','product/rust','product/contracts','product/scripts','product/web/src'],{cwd:root,maxBuffer:262144});
  const files=stdout.trim().split(/\r?\n/).map(p=>p.replaceAll('\\','/')).filter(p=>/\.(rs|toml|lock|lua|mjs|ts|json)$/.test(p)).sort();
  const hash=createHash('sha256');for(const path of files){const bytes=await readFile(root+path);hash.update(path+'\0'+bytes.length+'\0');hash.update(bytes);}return hash.digest('hex');
}
const sourceBefore=await sourceHash(),gitHead=(await execute('git',['rev-parse','HEAD'],{cwd:root})).stdout.trim();
const binaries={};for(const name of ['admin','issuer','gateway','example-app'])binaries[name]=createHash('sha256').update(await readFile(root+'product/rust/target/debug/tokenforge-'+name)).digest('hex');
function event(child,marker){return new Promise((resolve,reject)=>{
  let seen='';const timer=setTimeout(()=>{child.stdout.off('data',onData);reject(Error('fixture event deadline'));},12000);
  function onData(b){seen=(seen+b.toString()).slice(-2048);if(seen.includes(marker)){clearTimeout(timer);child.stdout.off('data',onData);resolve();}}
  child.stdout.on('data',onData);
});}

async function run(label,body){
  const f=new Fixture(label,{onCheck:check});let observations,error;
  try{await f.setup();observations=await body(f);}catch(e){error=e;}
  try{await f.finish();}catch(e){error??=e;}
  cases.push({name:label,status:error?'FAIL':'PASS',observations:observations??null});
  if(error)throw error;
}
try {
  if(enabled('healthy'))await run('healthy',async f=>{
    await f.actor({op:'acquire-drop'});await f.stop(f.issuer);
    // Multiple authority periods without issuer must not stop issued-token routing.
    await sleep(2200);
    check('healthy: issuer outage does not expire gateways',JSON.stringify((await f.actor({op:'gateway-ready'})).statuses)==='[200,200]');
    await f.removeSockets([...f.sub('issuer-public','/issuer-public'),...f.sub('admission','/admission'),...f.sub('issuer-control','/issuer-control')],
      'rm -- /issuer-public/issuer.sock /admission/admission.sock /issuer-control/control.sock');
    f.issuer=await f.start('issuer-retry',rust,f.issuerMounts(),['/binaries/tokenforge-admin','serve-separated-role','--role','issuer'],'issuer-managed-started');
    await sleep(800);
    check('healthy: original coordinator reattached issuer',(await f.control({action:'status'})).issuer_available);
    const retry=await f.actor({op:'retry'});check('healthy: durable identical response retained',retry.acquired===5&&retry.matchingRequest&&retry.matchingResult);
    const protectedOwner=await f.actor({op:'invalid-then-owner'});
    check('healthy: invalid proof leaves original owner usable',protectedOwner.invalidStatus===403&&protectedOwner.resource);
    check('healthy: nonce from A redeemed by B',(await f.actor({op:'read',gateway:'b'})).resource);
    check('healthy: A independently serves resource',(await f.actor({op:'read',gateway:'a'})).resource);
    const race=await f.actor({op:'race-read'});check('healthy: concurrent A/B one winner',race.resource&&JSON.stringify(race.statuses)==='[200,403]');
    const observed=await f.observe();check('healthy: exactly four origin arrivals',observed.protected_requests_received===4&&observed.resources_served===4);
    check('healthy: reuse refused',(await f.actor({op:'replay'})).status===403);
    check('healthy: refusal adds no origin arrival',JSON.stringify(await f.observe())===JSON.stringify(observed));
    check('healthy: alias cannot refill',(await f.actor({op:'refill'})).refused);
    f.supervising=false;await f.heartbeat;
    const fence=await f.control({action:'fence'});check('healthy: both gateway drains and durable retirement',fence.fence.fence_complete&&fence.fence.a_drained&&fence.fence.b_drained);
    check('healthy: origin barrier observed',fence.fence.origin_disposition.acceptance_closed&&fence.fence.origin_disposition.active_work===0&&fence.fence.origin_disposition.resources_served===4);
    check('healthy: fenced gateways not ready',JSON.stringify((await f.actor({op:'gateway-ready'})).statuses)==='[503,503]');
    await f.stop(f.coordinator);await f.stop(f.issuer);await f.stop(f.a);await f.stop(f.origin);await f.stop(f.app);
    let blocked=false;try{await f.offline('retire-separated-after-stop');}catch(e){blocked=e.code===78;}
    check('healthy: remaining gateway ownership blocks offline retirement',blocked);
    await f.stop(f.b);await f.offline('retire-separated-after-stop');check('healthy: all stopped ownership permits retirement',true);
    await f.helper('prepare-successor',['--mount',`type=volume,source=${f.volume},target=/fixture`]);
    await f.offline('stage-separated-successor-after-stop',[...f.sub('next-config','/next-config',true),...f.sub('next-issuer-key','/next-issuer-key',true),...f.sub('next-holder','/next-holder',true)]);
    const budget=JSON.parse((await f.helper('allocation',[...f.sub('next-config','/config',true),...f.sub('state','/state')])).stdout);
    check('healthy: same-window rotation retains allocation',budget.allocated===5&&budget.quota===5&&!budget.binding_present);
    await f.removeSockets(['--mount',`type=volume,source=${f.volume},target=/fixture`],
      'rm -- /fixture/issuer-public/issuer.sock /fixture/admission/admission.sock /fixture/issuer-control/control.sock /fixture/gateway/gateway.sock /fixture/gateway-b/gateway.sock /fixture/a-control/control.sock /fixture/b-control/control.sock /fixture/origin/resource.sock /fixture/origin-observer/resource.sock /fixture/app/app.sock');
    f.nextGeneration=true;await f.startGeneration();
    check('healthy: old generation token cannot access new gateways',(await f.actor({op:'closed-read'})).refused);
    const nextPolicy=JSON.parse((await docker('run','--rm',...common(),...f.sub('config','/config',true),'--entrypoint','cat',rust,'/config/policy.json')).stdout);
    check('healthy: new generation cannot refill old principal',(await f.actor({op:'next-refill',policy:nextPolicy})).refused);
    check('healthy: no old-token origin arrival',(await f.observe()).protected_requests_received===0);
    f.supervising=false;await f.heartbeat;check('healthy: successor fence completes',(await f.control({action:'fence'})).fence.fence_complete);
  });
  if(enabled('inflight-origin'))await run('inflight-origin',async f=>{
    await f.acquired();await f.stop(f.origin);
    await f.removeSockets([...f.sub('origin','/origin'),...f.sub('origin-observer','/origin-observer')],
      'rm -- /origin/resource.sock /origin-observer/resource.sock');
    f.origin=await f.start('delayed-origin',node,[...f.sub('origin','/origin'),...f.sub('origin-observer','/origin-observer'),
      ...bind('product/scripts/test-delayed-origin.mjs','/test.mjs')],['node','/test.mjs'],'delayed-origin-ready');
    const arrival=event(f.origin.child,'resource-arrival'),read=f.actor({op:'try-read'});
    await arrival;f.supervising=false;await f.heartbeat;
    const start=performance.now(),result=await f.control({action:'fence'}),elapsed=performance.now()-start;
    check('inflight: fence waits for actual gateway work',elapsed>=250&&result.fence.a_drained&&result.fence.b_drained);
    check('inflight: closed permit refuses resource body',!(await read).resource);
    check('inflight: origin barrier and real disposition',result.fence.fence_complete&&result.fence.origin_disposition.acceptance_closed&&
      result.fence.origin_disposition.active_work===0&&result.fence.origin_disposition.protected_requests_received===1);
  });
  if(enabled('origin-observation-loss'))await run('origin-observation-loss',async f=>{
    await f.acquired();await f.stop(f.origin);f.supervising=false;await f.heartbeat;
    const result=await f.control({action:'fence'});
    check('missing origin: no fabricated fence completion',!result.fence.fence_complete&&!result.fence.origin_settled&&result.fence.origin_disposition===null);
  });
  if(enabled('grant-ack-loss'))await run('grant-ack-loss',async f=>{
    await f.acquired();const armed=event(f.relay.child,'relay-armed'),dropped=event(f.relay.child,'grant-ack-dropped');
    f.relay.child.stdin.write('arm\n');await armed;await dropped;await sleep(700);
    check('lost grant ACK: whole generation closed',(await f.control({action:'status'})).state==='CLOSED');
    check('lost grant ACK: neither member can resume',JSON.stringify((await f.actor({op:'gateway-ready'})).statuses)==='[503,503]');
    check('lost grant ACK: no origin request',(await f.observe()).protected_requests_received===0);
  });
  if(enabled('claim-ack-loss'))await run('claim-ack-loss',async f=>{
    await f.acquired();const dropped=event(f.replayRelay.child,'claim-ack-dropped');
    const attempted=f.actor({op:'try-read'});await dropped;
    check('lost claim ACK: no usable client resource',!(await attempted).resource);await sleep(600);
    const pattern=`tf:holder:separated:${f.seed.policy.service_id}:${f.seed.policy.generation_id}:spent:*`;
    const raw=(await docker('exec',f.redis.name,'redis-cli','-s','/redis/redis.sock','--raw','--scan','--pattern',pattern)).stdout.trim();
    const spends=raw?raw.split(/\r?\n/).length:0;const origin=await f.observe();
    check('lost claim ACK: one real committed spend',spends===1);
    check('lost claim ACK: zero origin arrivals',origin.protected_requests_received===0&&origin.resources_served===0);
    check('lost claim ACK: both gateways close',JSON.stringify((await f.actor({op:'gateway-ready'})).statuses)==='[503,503]');
    return {committed_spends:spends,origin_arrivals:origin.protected_requests_received,ack_drop_observed:true};
  });
  for(const interruption of ['gateway-pause','redis-restart','coordinator-pause','host-supervision-loss']) {
    if(!enabled(interruption))continue;
    await run(interruption,async f=>{
      await f.acquired();
      if(interruption==='gateway-pause')await docker('pause',f.b.name);
      if(interruption==='redis-restart')await docker('restart',f.redis.name);
      if(interruption==='coordinator-pause')await docker('pause',f.coordinator.name);
      if(interruption==='host-supervision-loss'){f.supervising=false;await f.heartbeat;}
      await sleep(2000);
      if(interruption==='gateway-pause')await docker('unpause',f.b.name);
      if(interruption==='coordinator-pause')await docker('unpause',f.coordinator.name);
      await sleep(300);
      check(interruption+': both gateways closed',JSON.stringify((await f.actor({op:'gateway-ready'})).statuses)==='[503,503]');
      check(interruption+': no usable access',(await f.actor({op:'closed-read'})).refused);
      const observed=await f.observe();check(interruption+': no origin delivery',observed.protected_requests_received===0&&observed.resources_served===0);
      check(interruption+': no reopening',(await f.control({action:'status'})).state==='CLOSED');
      if(interruption==='redis-restart'){
        f.supervising=false;await f.heartbeat;
        check('redis-restart: uncertain revocation never completes fence',!(await f.control({action:'fence'})).fence.fence_complete);
      }
    });
  }
}catch(e){failure=String(e.message).replace(/[a-f0-9]{32,}/g,'[redacted]').slice(0,180);}
if(await sourceHash()!==sourceBefore)failure??='source changed during campaign';
const complete=selected.length===0&&required.every(name=>cases.some(c=>c.name===name&&c.status==='PASS'));
const report={schema:'tf-two-gateways-2',status:failure?'FAIL':complete?'PASS':'INCONCLUSIVE',at:new Date().toISOString(),cases,checks,
  required_cases:required,campaign_complete:complete,git_head:gitHead,source_state:'development snapshot; uncommitted changes permitted',source_sha256:sourceBefore,binary_sha256:binaries,
  scope:'local format3 fixed-member authority; UDS SDK adapter; no TLS, five-client network or HA acceptance',...(failure?{failure}:{})};
const dir=new URL('../evidence/',import.meta.url);await mkdir(dir,{recursive:true});const out=fileURLToPath(new URL('two-gateways.json',dir));
await writeFile(out+'.tmp',JSON.stringify(report,null,2)+'\n');await rename(out+'.tmp',out);
await writeFile(out.slice(0,-5)+'.sha256',createHash('sha256').update(await readFile(out)).digest('hex')+'\n');
console.log(JSON.stringify({status:report.status,cases:cases.length,checks:checks.length,...(failure?{failure}:{})}));
if(failure)process.exitCode=1;
