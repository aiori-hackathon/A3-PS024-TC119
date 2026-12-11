// Controlled shared-proxy acceptance on synthetic Docker state; no runtime edits.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash,randomBytes} from 'node:crypto';
import {mkdir,readFile,open,unlink} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {createServer} from 'node:net';
import {writeEgress} from './egress-report.mjs';
import {collectPreflight} from './preflight.mjs';
import * as c from '../web/src/protocol.ts';

const exact=(o,keys)=>{assert.ok(o&&typeof o==='object'&&!Array.isArray(o));assert.deepEqual(Object.keys(o).sort(),keys.sort());};

export async function attachJsonLineRpc(child,{startupMs=20000,callMs=30000,role=null}={}){
  let pending,id=0,dead=false,isReady=false,readyResolve,readyReject;
  const ready=new Promise((resolvePromise,rejectPromise)=>{readyResolve=resolvePromise;readyReject=rejectPromise;});
  const timer=setTimeout(()=>{readyReject(Error('sidecar startup deadline'));child.kill();},startupMs);
  const fail=()=>{dead=true;clearTimeout(timer);readyReject(Error('sidecar unavailable'));if(pending){clearTimeout(pending.timer);pending.reject(Error('sidecar unavailable'));pending=undefined;}};
  child.on('error',fail);child.on('exit',fail);child.stdin.on('error',fail);
  createInterface({input:child.stdout}).on('line',line=>{
    try{
      assert.ok(line.length<=4096);const value=JSON.parse(line);
      if(!isReady&&value.ready===true){isReady=true;clearTimeout(timer);readyResolve();return;}
      assert.ok(pending);const p=pending;exact(value,['id','ok','data']);assert.equal(value.id,p.id);assert.equal(value.ok,true);
      pending=undefined;clearTimeout(p.timer);p.resolve(value.data);
    }catch{fail();child.kill();}
  });
  await ready;
  return (op,input={})=>{
    if(dead||pending)throw Error('sidecar unavailable');
    return new Promise((resolvePromise,rejectPromise)=>{
      const current=++id,callTimer=setTimeout(()=>{pending=undefined;rejectPromise(Error('sidecar deadline'));child.kill();},callMs);
      pending={id:current,timer:callTimer,resolve:resolvePromise,reject:rejectPromise};
      child.stdin.write(JSON.stringify(role?{id:current,op}:{id:current,op,input})+'\n');
    });
  };
}

if(process.argv[1]&&resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()){
  if(process.argv.length!==2){console.error('Usage: node product/scripts/shared-egress.mjs');process.exit(78);}
  const run=randomBytes(6).toString('hex');process.env.TOKENFORGE_DEPLOY_PROJECT='tokenforge-check-'+run;
  const d=await import('./deploy.mjs'),exec=promisify(execFile),root=fileURLToPath(new URL('../',import.meta.url)),repo=resolve(root,'..');
  assert.equal(d.project,'tokenforge-check-'+run);
  const output=root+'evidence/egress-'+run,clientNet=d.project+'-clients',egressNet=d.project+'-egress',lockPath=root+'.runtime/judge-controller.lock';
  const containers=[],networks=[],children=[],context=process.platform==='win32'?['--context','desktop-linux']:[],hash=x=>createHash('sha256').update(x).digest('hex');
  let lock,policy,baseline,proxyPeer,owned=false,started=false,outputCreated=false,step='startup',unknown=false,failed=false,interrupted=false;
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{interrupted=true;});
  const report={schema:'tf-shared-egress-1',run,at:new Date().toISOString(),state:'RUNNING',controller:{commit:'0'.repeat(40),source_hash:'0'.repeat(64),dirty:true},deployment:null,sdk_bundle_hash:'0'.repeat(64),topology:null,controls:null,events:[],preflight:null,cleanup:{fence_acknowledged:false,resources_removed:false}};
  async function source(){const files=['scripts/shared-egress.mjs','scripts/egress-client.mjs','scripts/egress-network.mjs','scripts/egress-report.mjs','scripts/preflight.mjs','scripts/deploy.mjs','web/src/sdk.ts','web/src/protocol.ts','web/src/sdk-clock.ts','web/package-lock.json','contracts/holder-v2.json'];const values=[];for(const p of files)values.push([p,hash(await readFile(root+p))]);return hash(JSON.stringify(values));}
  async function save(){report.at=new Date().toISOString();await writeEgress(output,report);}
  async function inspect(name){return JSON.parse((await d.docker('inspect',name)).stdout)[0];}
  async function ownedContainer(name){const data=await inspect(name);assert.equal(data.Config.Labels['com.docker.compose.project'],d.project);return data;}
  async function network(name){networks.push(name);await d.docker('network','create','--internal','--label','com.docker.compose.project='+d.project,name);}
  async function actor(name,net,script,role){
    containers.push(name);const args=['run','--rm','--interactive','--name',name,'--label','com.docker.compose.project='+d.project,'--pull=never','--network',net,'--network-alias',role??name,
      '--read-only','--user','10001:10001','--cap-drop','ALL','--security-opt','no-new-privileges:true','--pids-limit','64','--memory','128m','--cpus','1',
      '--mount',`type=bind,source=${script},target=/fixture.mjs,readonly`,'node:24.22.1-bookworm-slim','node','/fixture.mjs',...(role?[role]:[])];
    const child=spawn('docker',[...context,...args],{stdio:['pipe','pipe','pipe']});children.push(child);child.stderr.resume();
    return attachJsonLineRpc(child,{role});
  }
  async function originAndSpends(){
    try{
      const ids=(await d.compose('ps','-q')).stdout.trim().split(/\s+/).filter(Boolean);assert.equal(ids.length,4);
      const current=[];for(const id of ids){const item=await ownedContainer(id);assert.equal(item.State.Running,true);current.push([item.Id,item.State.StartedAt,item.State.Pid]);}
      const identity=hash(JSON.stringify(current.sort()));if(baseline)assert.equal(baseline,identity);baseline??=identity;
      const code=`const h=require('http');const q=h.request({socketPath:'/origin/resource.sock',path:'/v2/private/evidence',headers:{host:'protected-origin.local',connection:'close'},agent:false},r=>{let b='';r.on('data',x=>{b+=x;if(b.length>4096)q.destroy();});r.on('end',()=>{if(!r.complete||r.statusCode!==200)process.exitCode=1;else console.log(b);});});q.on('error',()=>process.exitCode=1);q.setTimeout(2000,()=>q.destroy());q.end();`;
      const observed=JSON.parse((await d.docker('run','--rm','--pull=never','--network=none','--user','10001:10001','--read-only','--cap-drop','ALL','--mount',`type=volume,source=${d.project}_origin,target=/origin,readonly`,'node:24.22.1-bookworm-slim','node','-e',code)).stdout);
      const prefix=`tf:holder:product:${policy.service_id}:${policy.generation_id}:spent:*`;
      const raw=(await d.compose('exec','-T','redis','redis-cli','--raw','-s','/redis/redis.sock','EVAL',"return #redis.call('KEYS',ARGV[1])",'0',prefix)).stdout.trim();assert.match(raw,/^(0|[1-9][0-9]*)$/);
      const info=(await d.compose('exec','-T','redis','redis-cli','--raw','-s','/redis/redis.sock','INFO','server')).stdout;const incarnation=info.match(/^run_id:([a-f0-9]{40})\r?$/m)?.[1];assert.ok(incarnation);
      assert.ok(Number.isSafeInteger(observed.resources_served)&&observed.resources_served>=0);
      return {spends:Number(raw),deliveries:observed.resources_served,authority:hash(identity+incarnation)};
    }catch{unknown=true;throw Error('independent observation unavailable');}
  }
  function stats(value){exact(value,['enabled','accepted','refused','upstream','active','peers']);for(const k of ['accepted','refused','upstream','active'])assert.ok(Number.isSafeInteger(value[k])&&value[k]>=0);assert.equal(typeof value.enabled,'boolean');assert.ok(Array.isArray(value.peers)&&value.peers.length<=4);return value;}
  let proxy,witness;
  async function checkpoint(name,count){
    if(interrupted)throw Error('interrupted');step=name;
    const observation=await originAndSpends(),p=stats(await proxy('stats')),w=stats(await witness('stats'));
    assert.equal(observation.spends,count);assert.equal(observation.deliveries,count);
    if(w.upstream){assert.deepEqual(w.peers,[proxyPeer]);if(report.topology)report.topology.one_expected_proxy_peer=true;}
    report.events.push({name,...observation,witness_connections:w.upstream,proxy_upstreams:p.upstream});await save();
    console.log(JSON.stringify({phase:name,spends:observation.spends,deliveries:observation.deliveries}));
  }
  try{
    await mkdir(root+'.runtime',{recursive:true});lock=await open(lockPath,'wx',0o600);await lock.writeFile(JSON.stringify({pid:process.pid,run})+'\n');
    const port=createServer();await new Promise((resolvePort,rejectPort)=>{port.once('error',rejectPort);port.listen(8443,'127.0.0.1',()=>port.close(resolvePort));});
    await mkdir(root+'evidence',{recursive:true});await mkdir(output,{mode:0o700});outputCreated=true;
    report.controller={commit:(await exec('git',['rev-parse','HEAD'],{cwd:repo})).stdout.trim(),source_hash:await source(),dirty:!!(await exec('git',['status','--porcelain','--','product'],{cwd:repo})).stdout.trim()};
    const clientBundle=root+'.runtime/egress-client-'+run+'.mjs',require=createRequire(new URL('../web/package.json',import.meta.url));
    await require('esbuild').build({entryPoints:[root+'scripts/egress-client.mjs'],outfile:clientBundle,bundle:true,platform:'browser',external:['node:*'],format:'esm',target:'es2022',legalComments:'eof'});
    report.sdk_bundle_hash=hash(await readFile(clientBundle));await save();console.log('Shared-egress receipt: '+output+'/index.html');
    assert.ok(900000-Date.now()%900000>=420000,'insufficient real epoch');await d.docker('image','inspect','node:24.22.1-bookworm-slim');const build=await d.identity();
    owned=true;step='provision';await d.init();policy=JSON.parse(await d.operator('/config/policy.json',{raw:true}));await c.validatePolicy(policy);
    report.deployment={commit:build.commit,generation:policy.generation_id,images:build.images.map(({reference,id})=>({reference,id}))};
    const ca=await readFile(d.directory+'/ca.crt','utf8'),codes=JSON.parse(await d.operator('/operator/access-codes.json',{raw:true}));
    const accounts=JSON.parse(await d.operator('/inventory/accounts.json',{raw:true})).accounts;
    const principalFor=codeHash=>accounts.find(a=>a.code_hash===codeHash)?.principal;
    const p1=principalFor(hash(codes['client-1'])),p1Alias=principalFor(hash(codes['client-1-alias'])),p2=principalFor(hash(codes['client-2']));
    assert.ok(p1&&p1===p1Alias&&p2&&p1!==p2);
    await d.start();started=true;console.log('Activation clock observation started.');await d.main('activate');
    step='preflight';const preflight=await collectPreflight(d);report.preflight={state:preflight.state,remaining_ms:preflight.remaining_ms,storage:preflight.storage,grant_usage:'UNKNOWN',generation_usage:'UNKNOWN'};assert.equal(preflight.state,'CHECKS_PASS_WITH_LIMITS');
    step='network-setup';
    await network(clientNet);await network(egressNet);
    witness=await actor(d.project+'-witness',egressNet,root+'scripts/egress-network.mjs','witness');await d.docker('network','connect',d.project+'_public',d.project+'-witness');
    proxy=await actor(d.project+'-proxy',clientNet,root+'scripts/egress-network.mjs','proxy');await d.docker('network','connect',egressNet,d.project+'-proxy');
    const a=await actor(d.project+'-a',clientNet,clientBundle),b=await actor(d.project+'-b',clientNet,clientBundle);
    for(const name of [d.project+'-a',d.project+'-b']){const item=await ownedContainer(name);assert.deepEqual(Object.keys(item.NetworkSettings.Networks),[clientNet]);assert.equal(Object.keys(item.HostConfig.PortBindings??{}).length,0);assert.equal(item.HostConfig.Privileged,false);}
    const p=await ownedContainer(d.project+'-proxy'),w=await ownedContainer(d.project+'-witness');proxyPeer=p.NetworkSettings.Networks[egressNet].IPAddress;
    const tlsId=(await d.compose('ps','-q','tls')).stdout.trim(),tls=await ownedContainer(tlsId),tlsIp=tls.NetworkSettings.Networks[d.project+'_public'].IPAddress,witnessIp=w.NetworkSettings.Networks[egressNet].IPAddress;
    await a('transport-init',{ca,policy});await b('transport-init',{ca,policy});
    for(const client of [a,b])for(const [host,portNum] of [[tlsIp,8443],[witnessIp,9443]]){const result=await client('direct-probe',{host,port:portNum});exact(result,['connected']);assert.equal(result.connected,false);}
    report.topology={isolated_clients:true,one_expected_proxy_peer:false,direct_tcp_blocked:true};await checkpoint('topology',0);
    step='route-controls';
    for(const client of [a,b])assert.equal((await client('route-probe')).available,true);
    await proxy('pause');for(const client of [a,b])assert.equal((await client('route-probe')).available,false);
    await proxy('resume');for(const client of [a,b])assert.equal((await client('route-probe')).available,true);
    const beforeTarget=stats(await witness('stats')).upstream;assert.equal((await a('unexpected-target')).refused,true);assert.equal(stats(await witness('stats')).upstream,beforeTarget);
    const badTls=await a('tls-negative');exact(badTls,['bad_ca','bad_sni']);assert.equal(badTls.bad_ca,true);assert.equal(badTls.bad_sni,true);
    report.controls={proxy_outage_blocks_both:true,resume_restores_both:true,unexpected_target_refused:true,wrong_ca_refused:true,wrong_sni_refused:true,anonymous_credentials_absent:false,a_reallocation_refused:false,fresh_alias_refused:false};await checkpoint('route-controls',0);
    assert.equal((await a('setup',{ca,policy,code:codes['client-1']})).configured,true);assert.equal((await b('setup',{ca,policy,code:codes['client-2']})).configured,true);
    const allowance=await a('acquire');exact(allowance,['accepted','count','admission_status','reason']);assert.equal(allowance.accepted,true);assert.equal(allowance.admission_status,200);assert.equal(allowance.count,5);await checkpoint('shared-access',0);
    for(let remaining=4;remaining>=0;remaining--){const result=await a('read');exact(result,['delivered','remaining']);assert.equal(result.delivered,true);assert.equal(result.remaining,remaining);}
    const refill=await a('acquire');exact(refill,['accepted','count','admission_status','reason']);assert.equal(refill.accepted,false);assert.equal(refill.admission_status,403);assert.equal(refill.reason,'ADMISSION_DENIED');assert.equal(refill.count,0);report.controls.a_reallocation_refused=true;await checkpoint('client-a-exhaustion',5);
    const alias=await actor(d.project+'-alias',clientNet,clientBundle);assert.equal((await alias('setup',{ca,policy,code:codes['client-1-alias']})).configured,true);
    const aliasResult=await alias('acquire');exact(aliasResult,['accepted','count','admission_status','reason']);assert.equal(aliasResult.accepted,false);assert.equal(aliasResult.admission_status,403);assert.equal(aliasResult.reason,'ADMISSION_DENIED');assert.equal(aliasResult.count,0);report.controls.fresh_alias_refused=true;await checkpoint('alias-refusal',5);
    const other=await b('acquire');exact(other,['accepted','count','admission_status','reason']);assert.equal(other.accepted,true);assert.equal(other.admission_status,200);assert.equal(other.count,5);const served=await b('read');exact(served,['delivered','remaining']);assert.equal(served.delivered,true);assert.equal(served.remaining,4);
    for(const client of [a,b,alias]){const s=await client('stats');exact(s,['anonymous_credentials','tls_verified','available']);assert.equal(s.anonymous_credentials,0);assert.ok(s.tls_verified>0);}report.controls.anonymous_credentials_absent=true;await checkpoint('client-b-independent',6);
    assert.equal(await source(),report.controller.source_hash);
  }catch{failed=true;report.state=unknown?'INCONCLUSIVE':'FAILED';console.error(JSON.stringify({state:report.state,phase:step,reason:unknown?'observation-unavailable':'fixture-or-assertion-refused'}));}
  finally{
    for(const child of children)child.stdin.end();
    try{
      for(const name of [...containers].reverse()){try{await ownedContainer(name);await d.docker('rm','-f',name);}catch(e){if(!(await d.docker('ps','--all','--quiet','--filter','name=^/'+name+'$')).stdout.trim())continue;throw e;}}
      for(const name of [...networks].reverse()){const net=JSON.parse((await d.docker('network','inspect',name)).stdout)[0];assert.equal(net.Labels['com.docker.compose.project'],d.project);await d.docker('network','rm',name);}
      if(owned){const stopped=await d.stop();report.cleanup.fence_acknowledged=started&&stopped.fence_acknowledged;await d.compose('down');
        for(const name of d.volumes){const volume=d.project+'_'+name;const exists=(await d.docker('volume','ls','--quiet','--filter','name=^'+volume+'$')).stdout.trim();if(!exists)continue;
          const data=JSON.parse((await d.docker('volume','inspect',volume)).stdout)[0];assert.equal(data.Labels['com.docker.compose.project'],d.project);await d.docker('volume','rm',volume);}}
      report.cleanup.resources_removed=true;
    }catch{failed=true;}
    for(const child of children)child.kill();
    report.state=failed?(unknown?'INCONCLUSIVE':'FAILED'):report.cleanup.fence_acknowledged&&report.cleanup.resources_removed?'PASS':'INCONCLUSIVE';
    if(outputCreated){try{await save();}catch{failed=true;report.state='FAILED';}}
    if(lock){await lock.close();await unlink(lockPath).catch(()=>{});}
  }
  if(failed||report.state!=='PASS')process.exitCode=1;else console.log(JSON.stringify({state:'PASS',run,steps:report.events.length,report:output+'/report.json'}));
}