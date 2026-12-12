import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {FiveClientRuntime} from './five-client-runtime.mjs';
import {docker,root} from './separated-runtime.mjs';
import {writeFiveClientReport} from './five-client-report.mjs';
const exec=promisify(execFile),sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function sourceHash(){const {stdout}=await exec('rg',['--files','product/rust','product/contracts','product/scripts','product/web/src','product/deploy'],{cwd:root,maxBuffer:262144});
  const files=stdout.trim().split(/\r?\n/).map(p=>p.replaceAll('\\','/')).filter(p=>/\.(rs|toml|lock|lua|mjs|ts|json|conf)$/.test(p)).sort();
  const hash=createHash('sha256');for(const path of files){const bytes=await readFile(root+path);hash.update(path+'\0'+bytes.length+'\0');hash.update(bytes);}return hash.digest('hex');}
const assertions=[];let phase='startup',unknown=false;
const check=(name,value)=>{phase=name;assert.ok(value,name);assertions.push(name);};
const runtime=new FiveClientRuntime({onCheck:check});
const directory=root+'product/evidence/five-clients-'+runtime.prefix.slice(-10);
const source={commit:(await exec('git',['rev-parse','HEAD'],{cwd:root})).stdout.trim(),hash:await sourceHash(),
  dirty:!!(await exec('git',['status','--porcelain','--','product'],{cwd:root})).stdout.trim(),binaries:{}};
for(const [key,name]of Object.entries({admin:'tokenforge-admin',gateway:'tokenforge-gateway','example-app':'tokenforge-example-app',fixture:'examples/separated-fixture'}))source.binaries[key]=sha(await readFile(root+'product/rust/target/debug/'+name));
const report={schema:'tf-five-clients-1',at:new Date().toISOString(),state:'RUNNING',source,
  topology:{clients:0,client_networks:0,proxies:0,gateways:0,separate_roles:false,direct_blocked:0,proxy_client_peers:0,common_egress:false},
  controls:{route_all:false,proxy_outage:false,proxy_resume:false,unexpected_target:false,wrong_ca:false,wrong_sni:false,preflight:false,a_refill:false,alias_refill:false,anonymous_credentials:false},
  routing:{a:0,b:0,cross_gateway_reads:0},events:[],assertions,cleanup:{fence:false,resources_removed:false},failure:null};
async function checkpoint(name,count){
  phase=name;let observed;try{observed=await runtime.observeNetwork();}catch{unknown=true;throw Error('independent observation unavailable');}
  check(name+': independent counts',observed.origin_arrivals===count&&observed.origin_served===count&&observed.spends===count&&observed.origin_active===0);
  report.events.push({phase:name,...observed});
}
try{
  const left=900000-Date.now()%900000;
  if(left<240000){console.log('Waiting for the next real allowance window.');await sleep(left+1000);}
  await runtime.startNetwork();assert.ok(runtime.seed.policy.window_end_ms-Date.now()>120000,'enough real window');
  report.topology={clients:5,client_networks:5,proxies:1,gateways:2,separate_roles:true,direct_blocked:0,proxy_client_peers:0,common_egress:false};
  await checkpoint('baseline',0);
  for(const client of runtime.clients)check('working verified route',(await client.call('route-probe')).available);
  report.controls.route_all=true;
  const direct=await Promise.all(runtime.clients.map(client=>client.call('direct-probe',{host:runtime.tlsIp,port:8443})));
  check('all direct TLS paths blocked',direct.every(v=>v.connected===false));report.topology.direct_blocked=5;
  await runtime.proxy.call('pause');for(const client of runtime.clients)check('proxy outage blocks client',!(await client.call('route-probe')).available);
  report.controls.proxy_outage=true;await runtime.proxy.call('resume');
  for(const client of runtime.clients)check('proxy resume restores client',(await client.call('route-probe')).available);
  report.controls.proxy_resume=true;
  check('unexpected CONNECT destination refused',(await runtime.clients[0].call('unexpected-target')).refused);report.controls.unexpected_target=true;
  const tls=await runtime.clients[0].call('tls-negative');check('wrong CA refused',tls.bad_ca);check('wrong SNI refused',tls.bad_sni);
  report.controls.wrong_ca=tls.bad_ca;report.controls.wrong_sni=tls.bad_sni;
  check('gateway credential-free preflight',(await runtime.clients[0].call('preflight')).accepted);report.controls.preflight=true;
  const proxyStats=await runtime.proxy.call('stats');assert.deepEqual([...proxyStats.peers].sort(),[...runtime.clientIps].sort());
  report.topology.proxy_client_peers=proxyStats.peers.length;await checkpoint('paths',0);
  for(const [i,client]of runtime.clients.entries())check('real client setup',(await client.call('setup',{ca:runtime.ca,policy:runtime.seed.policy,code:runtime.seed.codes[i]})).configured);
  const a=runtime.clients[0];const allowance=await a.call('acquire');check('A five-token allowance',allowance.accepted&&allowance.count===5&&allowance.admission_status===200);
  await checkpoint('allowance-a',0);
  for(let i=0;i<5;i++)check('A delivered resource',(await a.call('read')).delivered);
  const extra=await a.call('try-read');check('exhausted A cannot deliver',!extra.delivered&&extra.remaining===0&&extra.reason==='WALLET_EMPTY');
  await checkpoint('exhaust-a',5);
  const denied=await a.call('acquire');check('A issuer refuses refill',!denied.accepted&&denied.admission_status===403);
  report.controls.a_refill=true;await checkpoint('refill-a',5);
  check('fresh alias SDK',(await a.call('alias',{code:runtime.seed.alias})).configured);
  const alias=await a.call('acquire');check('alias cannot refill A',!alias.accepted&&alias.admission_status===403);report.controls.alias_refill=true;
  await checkpoint('alias-a',5);
  for(const [i,label]of ['b','c','d','e'].entries()){
    const client=runtime.clients[i+1],result=await client.call('acquire');
    check(label+' independent allowance',result.accepted&&result.count===5&&result.admission_status===200);
    check(label+' delivered resource',(await client.call('read')).delivered);await checkpoint('client-'+label,6+i);
  }
  for(const client of runtime.clients){
    const path=await client.call('path-stats'),stats=await client.call('stats');
    assert.deepEqual(path.egress_peers,[runtime.proxyIp]);check('no anonymous identity credentials',stats.anonymous_credentials===0&&stats.tls_verified>0);
    report.routing.a+=path.gateway_deliveries.a;report.routing.b+=path.gateway_deliveries.b;report.routing.cross_gateway_reads+=path.cross_gateway_reads;
  }
  report.topology.common_egress=true;report.controls.anonymous_credentials=true;
  check('both gateways deliver actual responses',report.routing.a>0&&report.routing.b>0&&report.routing.a+report.routing.b===9);
  check('cross-gateway nonce/redemption',report.routing.cross_gateway_reads>0);
  check('coordinator remains active',(await runtime.control({action:'status'})).state==='ACTIVE');
  const fence=await runtime.fence();check('complete observed fence',fence.fence_complete&&fence.origin_disposition.resources_served===9);report.cleanup.fence=true;
  check('source unchanged',await sourceHash()===source.hash);
}catch(error){report.failure=runtime.stage??phase;report.state=unknown?'INCONCLUSIVE':'FAIL';
  const detail=String(error.stderr??error.message).split(/\r?\n/).filter(Boolean).slice(-3).join(' ').replace(/[A-Za-z0-9+/_=-]{60,}/g,'[redacted]').slice(0,300);
  console.error(JSON.stringify({phase:report.failure,diagnostic:detail}));}
finally{
  try{await runtime.finish();report.cleanup.resources_removed=runtime.cleanup;}catch{report.failure??='cleanup';report.state='INCONCLUSIVE';}
}
if(report.failure===null&&report.cleanup.fence&&report.cleanup.resources_removed)report.state='PASS';
else if(report.state==='RUNNING')report.state='INCONCLUSIVE';
await writeFiveClientReport(directory,report);
console.log(JSON.stringify({state:report.state,phases:report.events.length,assertions:assertions.length,report:directory+'/report.json',failure:report.failure}));
if(report.state!=='PASS')process.exitCode=1;
