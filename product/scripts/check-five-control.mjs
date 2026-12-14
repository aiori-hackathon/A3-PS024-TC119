// Local state and HTTP contract regressions; live Docker/browser check is separate.
import assert from 'node:assert/strict';
import {request as httpRequest} from 'node:http';
import {FiveClientController,validateAction} from './five-client-controller.mjs';
import {createControlServer,parseServeArgs} from './serve-five-clients.mjs';
let checks=0;const check=(name,ok)=>{assert.ok(ok,name);checks++;};
function fixture(){
  let now=10000;const allocation=[0,0,0,0,0],wallet=[0,0,0,0,0],denials=[0,0,0,0,0];let delivered=0,ended=false,observationFails=false,actorFails=false,accessUncertain=false;
  const runtime={prefix:'synthetic-controller-test',ca:'test-public-ca',proxyIp:'private-peer',
    seed:{policy:{quota:5,window_start_ms:0,window_end_ms:900000},codes:['a','b','c','d','e'],alias:'alias'},
    async startNetwork(){},async control(){return {state:ended?'CLOSED':'ACTIVE',issuer_available:true};},
    async observeNetwork(){if(observationFails)throw Error('private detail');return {origin_arrivals:delivered,origin_served:delivered,origin_active:0,spends:delivered};},
    async inspect(){return {State:{Running:true}};},async fence(){ended=true;return {fence_complete:true};},async finish(){ended=true;this.cleanup=true;}};
  for(const key of ['a','b','issuer','origin','redis','coordinator'])runtime[key]={name:key};
  runtime.clients=allocation.map((_,i)=>({call:async op=>{
    if(actorFails&&i===0)throw Error('private actor error');
    if(op==='setup')return {configured:true};if(op==='path-stats')return {egress_peers:['private-peer']};
    if(op==='status')return {available:wallet[i],state:now>=900000?'expired':'ready',pending:false};
    if(op==='alias'){wallet[i]=0;return {configured:true};}
    if(op==='get-voucher'){if(allocation[i])return {accepted:false,authorized_count:0,expires_ms:null,admission_status:403,reason:'ADMISSION_DENIED',retry:'none'};allocation[i]=5;return {accepted:true,authorized_count:5,expires_ms:now+30000,admission_status:200,reason:null,retry:'none'};}
    if(op==='get-tokens'){if(!allocation[i])return {accepted:false,count:0,reason:'NO_VOUCHER',retry:'none'};wallet[i]=5;return {accepted:true,count:5,reason:null,retry:'none'};}
    if(op==='acquire'){if(allocation[i])return ++denials[i]>1?{accepted:false,admission_status:null,reason:'PENDING_OPERATION_REFUSED'}:{accepted:false,admission_status:403};allocation[i]=5;wallet[i]=5;return {accepted:true,count:5};}
    if(op==='try-read'){if(accessUncertain)return {delivered:false,reason:'RESOURCE_OUTCOME_UNCERTAIN'};if(!wallet[i])return {delivered:false,reason:'WALLET_EMPTY'};wallet[i]--;delivered++;return {delivered:true,resource:'TokenForge protected research brief'};}
    if(op==='holder-check')return {refused:true};
    if(op==='prepare-token-copy')return {fixture:true};
    if(op==='settle-token-copy')return {settled:true};
    if(op==='try-token-copy')return {refused:true,reason:'ACCESS_DENIED'};
    throw Error('unexpected test operation');
  }}));
  const controller=new FiveClientController({runtimeFactory:()=>runtime,now:()=>now});
  return {controller,runtime,expire:()=>{now=900001;},failObserve:()=>{observationFails=true;},failActor:()=>{actorFails=true;},uncertainAccess:()=>{accessUncertain=true;}};
}
async function act(c,a){c.submit(a);await c.job;await c.diagnostics;return c.snapshot();}
for(const invalid of [null,{},[],{action:'exec',command:'anything'},{action:'start',quota:9},{action:'access',client:'F',count:1},{action:'access',client:'A',count:0},{action:'access',client:'A',count:52},{action:'access',client:'A',count:1.1},{action:'alias',client:'B'}]){assert.throws(()=>validateAction(invalid));checks++;}
const f=fixture(),c=f.controller;check('idle',c.snapshot().phase==='IDLE');
const a=c.submit({action:'start'});assert.throws(()=>c.submit({action:'start'}));checks++;await c.job;
check('operation id',a.operation===1);check('five actual actor slots',c.snapshot().clients.length===5);check('running',c.phase==='RUNNING');
await act(c,{action:'acquire',client:'A'});let s=await act(c,{action:'access',client:'A',count:6});
check('five delivered one refused',s.clients[0].delivered===5&&s.clients[0].refused===1);check('matching independent counts',s.observation.spends===5&&s.observation.origin_arrivals===5);
await act(c,{action:'alias',client:'A'});s=await act(c,{action:'acquire',client:'A'});check('alias no refill',s.last==='ALLOWANCE_REFUSED');
s=await act(c,{action:'acquire',client:'A'});check('terminal SDK refusal remains known refusal',s.last==='ALLOWANCE_REFUSED');
await act(c,{action:'acquire',client:'B'});s=await act(c,{action:'access',client:'B',count:1});check('honest B still works',s.clients[1].delivered===1&&s.observation.spends===6);
const before=JSON.stringify(c.snapshot());c.snapshot();check('snapshot no mutation',JSON.stringify(c.snapshot())===before);
f.failObserve();s=await act(c,{action:'observe'});check('unknown observations not zero',s.observation===null&&s.observed_at===null&&s.members===null);
f.failActor();s=await act(c,{action:'observe'});check('actor loss wallet unknown',s.clients[0].available===null&&s.clients[0].state==='unavailable');
f.expire();check('expired separate from stopped',c.snapshot().phase==='EXPIRED'&&c.runtime===f.runtime);assert.throws(()=>c.submit({action:'access',client:'B',count:1}));checks++;
s=await act(c,{action:'stop'});check('fence and cleanup',s.phase==='STOPPED'&&s.cleanup.fence&&s.cleanup.removed);assert.throws(()=>c.submit({action:'start'}));checks++;
check('stopped remains stopped after expiry',s.clients.every(c=>c.state==='stopped'&&c.available===null));
const startFailure=fixture();let cleanups=0;startFailure.runtime.startNetwork=async()=>{throw Error('synthetic setup failure');};startFailure.runtime.finish=async()=>{cleanups++;startFailure.runtime.cleanup=true;};
await act(startFailure.controller,{action:'start'});await startFailure.controller.close();check('failed-start cleanup is not repeated',cleanups===1&&startFailure.controller.snapshot().cleanup.removed);
const stopFailure=fixture();await act(stopFailure.controller,{action:'start'});stopFailure.runtime.fence=async()=>({fence_complete:false});
s=await act(stopFailure.controller,{action:'stop'});check('incomplete fence cannot look stopped',s.phase==='UNCERTAIN'&&!s.cleanup.fence&&s.cleanup.removed);
const u=fixture();await act(u.controller,{action:'start'});u.uncertainAccess();s=await act(u.controller,{action:'access',client:'A',count:51});
check('uncertain dispatch not retried',s.events.filter(e=>e.result==='ACCESS_UNCERTAIN').length===1&&s.clients[0].uncertain===1);await u.controller.close();
const hp=fixture();await act(hp.controller,{action:'start'});s=await act(hp.controller,{action:'holder-check'});
check('holder check needs independent no-spend and owner delivery',s.holder_check.state==='PASS'&&s.holder_check.evidence.after_probe.spends===0&&s.holder_check.evidence.after_owner.spends===1);
check('resource panel receives actual actor response',s.resource.body==='TokenForge protected research brief'&&s.resource.client==='E');await hp.controller.close();
const badProbe=fixture();await act(badProbe.controller,{action:'start'});const original=badProbe.runtime.clients[4].call;
const originalD=badProbe.runtime.clients[3].call;
badProbe.runtime.clients[3].call=async op=>{if(op==='try-token-copy'){await original('try-read');return {refused:true,reason:'ACCESS_DENIED'};}return originalD(op);};
s=await act(badProbe.controller,{action:'holder-check'});check('client refusal claim cannot hide an origin arrival',s.holder_check.state==='FAIL'&&s.holder_check.probe==='INVARIANT_VIOLATION'&&s.holder_check.owner===null);await badProbe.controller.close();
const slow=fixture();await act(slow.controller,{action:'start'});let release,observations=0;
slow.runtime.observeNetwork=()=>{observations++;return observations===1?new Promise(done=>{release=()=>done({origin_arrivals:0,origin_served:0,origin_active:0,spends:0});}):Promise.resolve({origin_arrivals:0,origin_served:0,origin_active:0,spends:0});};
slow.controller.submit({action:'acquire',client:'A'});await slow.controller.job;
check('wallet published without waiting for diagnostics',slow.controller.snapshot().clients[0].available===5&&!slow.controller.busy&&slow.controller.observing);
slow.controller.submit({action:'acquire',client:'B'});await slow.controller.job;
release();await slow.controller.diagnostics;check('overlapping actions coalesce a fresh final observation',observations===2&&slow.controller.snapshot().clients[1].available===5);await slow.controller.close();
const h=fixture(),service=await createControlServer({controller:h.controller,port:0,observeMs:0});
try{
  const request=(path,options={})=>fetch(service.origin+path,{...options,redirect:'error'});
  check('page loads', (await request('/')).status===200);
  check('state needs local auth',(await request('/api/state')).status===401);
  check('stream needs local auth',(await request('/api/events')).status===401);
  const wrongHost=await new Promise((yes,no)=>{const q=httpRequest(service.origin,{headers:{host:'untrusted.invalid'}},r=>{r.resume();r.on('end',()=>yes(r.statusCode));});q.on('error',no);q.end();});
  check('wrong Host refused',wrongHost===403);
  check('cross-origin refused',(await request('/api/session',{method:'POST',headers:{origin:'http://untrusted.invalid','content-type':'application/json'},body:'{}'})).status===403);
  check('session requires JSON',(await request('/api/session',{method:'POST',headers:{origin:service.origin},body:'{}'})).status===415);
  const response=await request('/api/session',{method:'POST',headers:{origin:service.origin,'content-type':'application/json'},body:JSON.stringify({key:new URL(service.url).hash.slice(1)})});
  check('authenticated local bootstrap',response.status===200);const cookie=response.headers.get('set-cookie').split(';')[0];
  check('cookie protected',response.headers.get('set-cookie').includes('HttpOnly')&&response.headers.get('set-cookie').includes('SameSite=Strict'));
  const state=await (await request('/api/state',{headers:{cookie}})).json();
  const abort=new AbortController(),stream=await request('/api/events',{headers:{cookie},signal:abort.signal});
  check('SSE has no-store content type',stream.headers.get('content-type').startsWith('text/event-stream')&&stream.headers.get('cache-control')==='no-store');
  const reader=stream.body.getReader(),first=new TextDecoder().decode((await reader.read()).value);
  check('SSE initial snapshot',first.includes('event: state')&&first.includes('"phase":"IDLE"'));
  h.controller.event('observe',null,'OBSERVATION_UNAVAILABLE');
  const update=new TextDecoder().decode((await reader.read()).value);
  check('SSE pushes changes without polling',update.includes('OBSERVATION_UNAVAILABLE'));abort.abort();await reader.cancel().catch(()=>{});
  const reconnect=await request('/api/events',{headers:{cookie}}),reconnectReader=reconnect.body.getReader();
  check('SSE reconnect returns current snapshot without actions',new TextDecoder().decode((await reconnectReader.read()).value).includes('OBSERVATION_UNAVAILABLE')&&h.controller.operation===0);
  await reconnectReader.cancel();
  await new Promise(done=>setTimeout(done,10));
  const readers=[];for(let i=0;i<8;i++){const r=await request('/api/events',{headers:{cookie}});assert.equal(r.status,200);const streamReader=r.body.getReader();await streamReader.read();readers.push(streamReader);}
  check('SSE connection count bounded',(await request('/api/events',{headers:{cookie}})).status===429);
  await Promise.all(readers.map(r=>r.cancel()));
  check('CSRF required',(await request('/api/action',{method:'POST',headers:{cookie,origin:service.origin,'content-type':'application/json'},body:'{"action":"start"}'})).status===403);
  const headers={cookie,origin:service.origin,'content-type':'application/json','x-tokenforge-csrf':state.csrf};
  check('invalid action refused',(await request('/api/action',{method:'POST',headers,body:'{"action":"start","quota":99}'})).status===400);
  check('bounded body',(await request('/api/action',{method:'POST',headers,body:' '.repeat(1025)})).status===413);
  check('fixed action accepted',(await request('/api/action',{method:'POST',headers,body:'{"action":"start"}'})).status===202);await h.controller.job;
  const before=h.controller.snapshot().clients[0].available;
  await request('/api/state',{headers:{cookie}});check('HTTP state refresh retains wallet',h.controller.snapshot().clients[0].available===before);
  check('state serialization omits credentials',!JSON.stringify(h.controller.snapshot()).includes('test-public-ca')&&!JSON.stringify(h.controller.snapshot()).includes('codes'));
}finally{await service.close();}
check('server unsubscribes its observer on close',h.controller.listeners.size===0);
check('checkout CLI defaults to redis release',parseServeArgs([],{isPackaged:false}).issuerStorage==='redis'&&parseServeArgs([],{isPackaged:false}).binariesDir==='product/rust/target/demo-flow/release');
check('checkout CLI explicit sqlite uses release binaries',parseServeArgs(['--issuer-storage','sqlite'],{isPackaged:false}).issuerStorage==='sqlite'&&parseServeArgs(['--issuer-storage','sqlite'],{isPackaged:false}).binariesDir==='product/rust/target/demo-flow/release');
check('checkout CLI explicit redis',parseServeArgs(['--issuer-storage','redis'],{isPackaged:false}).issuerStorage==='redis');
check('packaged CLI defaults to sqlite only',parseServeArgs([],{isPackaged:true}).issuerStorage==='sqlite'&&parseServeArgs([],{isPackaged:true}).binariesDir===null);
assert.throws(()=>parseServeArgs(['--issuer-storage','redis'],{isPackaged:true}),/packaged-sqlite-only/);
assert.throws(()=>parseServeArgs(['--binaries-dir','product/rust/target/debug'],{isPackaged:true}),/packaged-binaries-fixed/);
assert.throws(()=>parseServeArgs(['--issuer-storage','mysql'],{isPackaged:false}));assert.throws(()=>parseServeArgs(['--unknown'],{isPackaged:false}));assert.throws(()=>parseServeArgs(['--binaries-dir','../escape'],{isPackaged:false}));assert.throws(()=>parseServeArgs(['--binaries-dir','/abs/path'],{isPackaged:false}));checks+=6;
const rf=fixture();rf.runtime.issuerRedis={name:'issuer-redis'};let observedArgs=null,issuerRunning=true,issuerAvailable=true;
rf.runtime.control=async()=>({state:'ACTIVE',issuer_available:issuerAvailable});
rf.runtime.observeNetwork=async opts=>{observedArgs=opts;return {origin_arrivals:0,origin_served:0,origin_active:0,spends:0};};
rf.runtime.inspect=async name=>({State:{Running:(name==='issuer'||name==='issuer-redis')?issuerRunning:true}});
const rc=new FiveClientController({issuerStorage:'redis',runtimeFactory:()=>rf.runtime,now:()=>10000});
check('redis controller defaults immutable storage label',rc.snapshot().issuer_storage==='redis');
rc.submit({action:'start'});await rc.job;await rc.diagnostics;
check('redis controller observes 15th role',rc.snapshot().members?.processes?.['issuer-redis']===true&&observedArgs?.allowIssuerOutage===true);
issuerRunning=false;issuerAvailable=false;await act(rc,{action:'observe'});
check('degraded issuer outage preserves ACTIVE authority and shows issuer/issuer-redis unavailable',rc.snapshot().phase==='RUNNING'&&rc.snapshot().members?.authority==='ACTIVE'&&rc.snapshot().members?.issuer_available===false&&rc.snapshot().members?.processes?.['issuer']===false&&rc.snapshot().members?.processes?.['issuer-redis']===false);
await rc.close();
console.log(JSON.stringify({suite:'five-client-control',checks,passed:true,scope:'state machine and local HTTP contract; real browser/container acceptance is separate'}));
