// Local synthetic authority campaign. No public targets, ports or fault hooks.
import assert from 'node:assert/strict';
import privateContract from '../contracts/lifecycle-2g.json' with {type:'json'};
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import {mkdir, writeFile, rename,readFile} from 'node:fs/promises';
const execute=promisify(execFile),context=process.platform==='win32'?['--context','desktop-linux']:[];
const docker=(...args)=>execute('docker',[...context,...args],{timeout:45000,maxBuffer:131072});
const root=fileURLToPath(new URL('../../',import.meta.url));
const rust='tokenforge-product-toolchain:rust-1.89.0',node='node:24.22.1-bookworm-slim';
const redis='redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe';
const checks=[],cases=[];let failure;
const check=(name,ok)=>{assert.ok(ok,name);checks.push(name);};
const bind=(source,target)=>['--mount',`type=bind,source=${root+source},target=${target},readonly`];
const bin=()=>bind('product/rust/target/debug','/binaries');
const common=()=>['--pull=never','--network=none','--read-only','--user','10001:10001','--cap-drop=ALL',
  '--security-opt=no-new-privileges:true','--pids-limit=128','--memory=512m','--tmpfs','/tmp:rw,nosuid,size=32m,uid=10001,gid=10001,mode=0700'];
const version=privateContract.version;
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
class Fixture {
  constructor(label){this.label=label;this.prefix='tokenforge-t03-'+randomBytes(5).toString('hex');this.volume=this.prefix+'-state';
    this.names=[];this.children=[];this.supervising=false;this.cleanup=false;}
  sub(name,target,ro=false){if(this.nextGeneration)name=({config:'next-config','issuer-key':'next-issuer-key',holder:'next-holder'})[name]??name;return ['--mount',`type=volume,source=${this.volume},target=${target},volume-subpath=${name}${ro?',readonly':''}`];}
  async helper(action,mounts){return docker('run','--rm',...common(),...bin(),...mounts,rust,'/binaries/examples/separated-fixture',action);}
  async start(role,image,mounts,command,marker,interactive=false){
    const name=this.prefix+'-'+role+(this.nextGeneration?'-next':'');this.names.push(name);
    const child=spawn('docker',[...context,'run','--name',name,'--stop-signal=SIGINT',...(interactive?['-i']:[]),...common(),...mounts,image,...command],{stdio:[interactive?'pipe':'ignore','pipe','pipe']});
    this.children.push(child);let out='';
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error(role+' readiness timeout')),30000);
      const read=b=>{out=(out+b.toString()).slice(-8192);if(out.includes(marker)){clearTimeout(timer);resolve();}};
      child.stdout.on('data',read);child.stderr.on('data',read);
      child.once('error',()=>{clearTimeout(timer);reject(Error(role+' spawn failed'));});
      child.once('exit',code=>{clearTimeout(timer);reject(Error(role+' exited '+code));});
    });
    return {name,child};
  }
  channel(child,coordinator=false){
    let pending,chain=Promise.resolve(),closed=false;
    createInterface({input:child.stdout}).on('line',line=>{
      if(!pending)return;const p=pending;pending=undefined;clearTimeout(p.timer);
      try{const r=JSON.parse(line);assert.ok(!r.error);if(coordinator)assert.equal(r.operation,p.operation);p.resolve(r);}
      catch{p.reject(Error('private action refused'));}
    });
    const fail=()=>{closed=true;if(pending){clearTimeout(pending.timer);pending.reject(Error('private channel closed'));pending=undefined;}};
    child.on('error',fail);child.on('exit',fail);child.stdin.on('error',fail);
    return input=>{
      const next=chain.then(()=>new Promise((resolve,reject)=>{
        if(closed){reject(Error('channel already closed'));return;}
        const value=coordinator?{version,action:input.action,operation:randomBytes(16).toString('hex'),
          challenge:input.challenge??null,sequence:input.sequence??0}:input;
        const timer=setTimeout(()=>{pending=undefined;reject(Error('private action deadline'));},20000);
        pending={resolve,reject,timer,operation:value.operation};
        child.stdin.write((coordinator?JSON.stringify(value,Object.keys(value).sort()):JSON.stringify(value))+'\n');
      }));chain=next.catch(()=>{});return next;
    };
  }
  issuerMounts(){return [...bin(),...this.sub('config','/config',true),...this.sub('state','/state'),...this.sub('issuer-key','/issuer-key',true),
    ...this.sub('issuer-public','/issuer-public'),...this.sub('admission','/admission'),...this.sub('issuer-control','/role-control')];}
  gatewayMounts(slot){return [...bin(),...this.sub('config','/config',true),...this.sub('holder','/holder',true),...this.sub(slot==='b'&&this.label==='claim-ack-loss'?'redis-relay-b':'redis','/redis'),
    ...this.sub('origin','/origin',true),...this.sub(slot==='a'?'gateway':'gateway-b','/gateway'),
    ...this.sub(slot==='b'&&this.label==='grant-ack-loss'?'b-control-real':slot+'-control','/role-control')];}
  coordinatorMounts(){return [...bin(),...this.sub('config','/config',true),...this.sub('redis','/redis'),...this.sub('coordinator','/coordinator'),
    ...this.sub('issuer-control','/issuer-control',true),...this.sub('a-control','/a-control',true),...this.sub('b-control','/b-control',true),
    ...this.sub('origin-observer','/origin-observer',true)];}
  async setup(){
    await docker('volume','create',this.volume);
    await docker('run','--rm','--pull=never','--network=none','--user','0','--mount',`type=volume,source=${this.volume},target=/fixture`,
      '--entrypoint','sh',redis,'-euc','chmod 700 /fixture; chown 10001:10001 /fixture');
    this.seed=JSON.parse((await this.helper('provision-separated',['--mount',`type=volume,source=${this.volume},target=/fixture`])).stdout);
    if(this.label==='grant-ack-loss')await docker('run','--rm',...common(),'--mount',`type=volume,source=${this.volume},target=/fixture`,
      '--entrypoint','sh',rust,'-euc','mkdir -m 700 /fixture/b-control-real');
    if(this.label==='claim-ack-loss')await docker('run','--rm',...common(),'--mount',`type=volume,source=${this.volume},target=/fixture`,
      '--entrypoint','sh',rust,'-euc','mkdir -m 700 /fixture/redis-relay-b');
    let refused=false;
    try {await docker('run','--rm',...common(),...bin(),...this.sub('config','/config',true),...this.sub('state','/state'),rust,
      '/binaries/tokenforge-admin','recover-retire','--policy','/config/policy.json','--state-dir','/state');}
    catch(e){refused=e.code===78;}
    check(this.label+': legacy retirement refuses format3',refused);
    await this.startGeneration();
    const actorName=this.prefix+'-actor';this.names.push(actorName);
    const actor=spawn('docker',[...context,'run','-i','--name',actorName,...common(),...this.sub('app','/app',true),
      ...this.sub('gateway','/gateway-a',true),...this.sub('gateway-b','/gateway-b',true),
      ...bind('product/web','/client/web'),...bind('product/contracts','/client/contracts'),
      ...bind('product/scripts/separated-actor.mjs','/client/scripts/separated-actor.mjs'),node,'node','/client/scripts/separated-actor.mjs'],
      {stdio:['pipe','pipe','pipe']});actor.stderr.resume();this.children.push(actor);this.actor=this.channel(actor);
    check(this.label+': SDK ready',(await this.actor({op:'setup',...this.seed,directGateways:true})).ready);
    check(this.label+': both gateways ready',JSON.stringify((await this.actor({op:'gateway-ready'})).statuses)==='[200,200]');
  }
  async startGeneration(){
    if(!this.redis)this.redis=await this.start('redis',redis,[...this.sub('redis','/redis'),'--tmpfs','/data:rw,size=1m,uid=10001,gid=10001'],
      ['redis-server','--port','0','--unixsocket','/redis/redis.sock','--unixsocketperm','600','--save','','--appendonly','no',
        '--maxmemory','33554432','--maxmemory-policy','noeviction','--loglevel','notice'],'Ready to accept connections');
    this.origin=await this.start('origin',rust,[...bin(),...this.sub('origin','/origin'),...this.sub('origin-observer','/origin-observer')],
      ['/binaries/tokenforge-example-app','serve-origin','--origin-dir','/origin','--observer-dir','/origin-observer'],'resource-local-started');
    this.issuer=await this.start('issuer',rust,this.issuerMounts(),['/binaries/tokenforge-admin','serve-separated-role','--role','issuer'],'issuer-managed-started');
    if(this.label==='claim-ack-loss')this.replayRelay=await this.start('replay-relay',node,[...this.sub('redis-relay-b','/relay-front'),
      ...this.sub('redis','/relay-back',true),...bind('product/scripts/test-replay-relay.mjs','/test.mjs')],['node','/test.mjs'],'replay-relay-ready');
    for(const slot of ['a','b'])this[slot]=await this.start(slot,rust,this.gatewayMounts(slot),
      ['/binaries/tokenforge-admin','serve-separated-role','--role',slot],'gateway-managed-started');
    if(this.label==='grant-ack-loss')this.relay=await this.start('relay',node,[...this.sub('b-control','/relay-front'),
      ...this.sub('b-control-real','/relay-back',true),...bind('product/scripts/test-control-relay.mjs','/test.mjs')],
      ['node','/test.mjs'],'control-relay-ready',true);
    this.app=await this.start('app',rust,[...bin(),...this.sub('config','/config',true),...this.sub('inventory','/inventory',true),
      ...this.sub('admission','/admission',true),...this.sub('issuer-public','/issuer-public',true),...this.sub('gateway','/gateway',true),
      ...this.sub('app','/app'),...bind('product/web/dist','/assets')],
      ['/binaries/tokenforge-example-app','serve-app','--policy','/config/policy.json','--app-origin','https://app.example',
        '--inventory','/inventory/accounts.json','--assets','/assets','--admission-socket','/admission/admission.sock',
        '--issuer-socket','/issuer-public/issuer.sock','--gateway-socket','/gateway/gateway.sock','--public-dir','/app'],'example-app-started');
    this.coordinator=await this.start('coordinator',rust,this.coordinatorMounts(),['/binaries/tokenforge-admin','serve-separated-coordinator'],
      'separated-coordinator-started',true);
    this.control=this.channel(this.coordinator.child,true);
    this.challenge=await this.control({action:'hello'});await this.supervise();this.supervising=true;
    this.heartbeat=(async()=>{while(this.supervising){await sleep(200);if(!this.supervising)break;
      try{await this.supervise();}catch{this.supervising=false;}}})();
    check(this.label+': explicit activation',(await this.control({action:'activate'})).state==='ACTIVE');
  }
  maintenanceMounts(){return [...bin(),...this.sub('config','/config',true),...this.sub('state','/state'),...this.sub('coordinator','/coordinator'),
    ...this.sub('issuer-control','/issuer-control'),...this.sub('a-control','/a-control'),...this.sub('b-control','/b-control'),...this.sub('origin-observer','/origin-observer')];}
  async offline(action,extra=[]){return docker('run','--rm',...common(),...this.maintenanceMounts(),...extra,rust,'/binaries/tokenforge-admin',action);}
  async supervise(){const {challenge,sequence}=this.challenge;this.challenge=await this.control({action:'supervise',challenge,sequence});}
  async stop(item){await docker('stop','--time','3',item.name);check(this.label+': confirmed stopped '+item.name.slice(this.prefix.length+1),
    (await docker('inspect','--format','{{.State.Running}}',item.name)).stdout.trim()==='false');}
  async removeSockets(mounts,command){await docker('run','--rm',...common(),...mounts,'--entrypoint','sh',rust,'-euc',command);}
  async observe(){return JSON.parse((await this.helper('observe',this.sub('origin','/origin',true))).stdout);}
  async acquired(){await this.actor({op:'acquire-drop'});check(this.label+': acquired exact retry batch',(await this.actor({op:'retry'})).acquired===5);}
  async finish(){
    this.supervising=false;await this.heartbeat?.catch(()=>{});
    for(const child of this.children)child.stdin?.end();
    const removed=await Promise.allSettled(this.names.map(async name=>{await docker('rm','-f','-v',name);await assert.rejects(()=>docker('inspect',name));}));
    this.cleanup=removed.every(r=>r.status==='fulfilled');
    try{await docker('volume','rm',this.volume);}catch{this.cleanup=false;}
    for(const child of this.children){child.stdout?.destroy();child.stderr?.destroy();}
    check(this.label+': cleanup',this.cleanup);
  }
}

async function run(label,body){
  const f=new Fixture(label);let observations,error;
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
console.log(JSON.stringify({status:report.status,cases:cases.length,checks:checks.length,...(failure?{failure}:{})}));
if(failure)process.exitCode=1;
