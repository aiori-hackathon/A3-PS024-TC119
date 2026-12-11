// Trusted local, synthetic-fixture controller. No public demo/control endpoint.
import assert from 'node:assert/strict';
import {fork,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes,createHash} from 'node:crypto';
import {readFile,mkdir,open,unlink} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {createServer} from 'node:net';
import {request} from 'node:https';
import {createInterface} from 'node:readline/promises';
import {writeReport} from './judge-report.mjs';
import * as c from '../web/src/protocol.ts';

const args=process.argv.slice(2),interactive=args.includes('--interactive'),race=args.includes('--race');
if(args.some(a=>!['--interactive','--race'].includes(a))||new Set(args).size!==args.length||interactive&&!process.stdin.isTTY){console.error('Usage: node product/scripts/judge-demo.mjs [--interactive] [--race]; interactive requires a terminal.');process.exit(78);}
// Never accept an inherited ordinary deployment project as a fixture target.
const run=randomBytes(6).toString('hex');process.env.TOKENFORGE_DEPLOY_PROJECT='tokenforge-check-'+run;
const d=await import('./deploy.mjs'),exec=promisify(execFile),root=fileURLToPath(new URL('../',import.meta.url));
assert.equal(d.project,'tokenforge-check-'+run);
const output=root+'evidence/judge-'+run,lockPath=root+'.runtime/judge-controller.lock',actors=[];
let lock,rl,baselineIdentity,policy,owned=false,provisionedAll=false,started=false,outputCreated=false,step='startup',failReason=null,failed=false,observerUnknown=false,interrupted=false;
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{interrupted=true;rl?.close();});
const now=()=>new Date().toISOString(),hash=b=>createHash('sha256').update(b).digest('hex');
const report={schema:'tf-judge-demo-1',run,started:now(),updated:now(),state:'RUNNING',mode:interactive?'interactive':'auto',
  controller:{commit:'0'.repeat(40),source_hash:'0'.repeat(64),dirty:true},deployment:null,issued:0,events:[],
  cleanup:{state:'PENDING',fence_acknowledged:false,resources_removed:false}};
function exact(value,fields){assert.ok(value&&typeof value==='object'&&!Array.isArray(value));assert.deepEqual(Object.keys(value).sort(),[...fields].sort());}
async function source(){const names=['judge-demo.mjs','judge-actor.mjs','judge-report.mjs','deploy.mjs'];const hashes=[];
  for(const n of names)hashes.push([n,hash(await readFile(new URL(n,import.meta.url)))]);
  for(const n of ['web/src/protocol.ts','web/src/sdk-clock.ts','contracts/holder-v2.json','contracts/holder-v2.schema.json','web/package-lock.json'])hashes.push([n,hash(await readFile(root+n))]);
  return hash(JSON.stringify(hashes));
}
async function save(){report.updated=now();await writeReport(output,report);}
async function gate(label){if(interrupted)throw Error('interrupted');if(interactive){rl??=createInterface({input:process.stdin,output:process.stdout});await rl.question(label+' Press Enter. ');}if(interrupted)throw Error('interrupted');}
function actor(role){
  const child=fork(fileURLToPath(new URL('./judge-actor.mjs',import.meta.url)),[role],{execArgv:[],stdio:['ignore','ignore','ignore','ipc'],
    env:{...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{}),...(process.env.WINDIR?{WINDIR:process.env.WINDIR}:{})}});
  let pending,next=0,dead=false;actors.push(child);
  const fail=()=>{dead=true;if(pending){clearTimeout(pending.timer);pending.reject(Error('actor unavailable'));pending=undefined;}};
  child.on('error',fail);child.on('exit',fail);
  child.on('message',message=>{
    if(!pending){fail();child.kill();return;}const current=pending;pending=undefined;clearTimeout(current.timer);
    try{assert.ok(Buffer.byteLength(JSON.stringify(message))<=20000);exact(message,message.ok?['id','ok','data']:['id','ok','error']);assert.equal(message.id,current.id);
      assert.equal(message.ok,true);current.resolve(message.data);
    }catch{current.reject(Error('invalid actor reply'));child.kill();}
  });
  return async(op,input)=>{if(dead||pending)throw Error('actor unavailable');return new Promise((resolve,reject)=>{
    const id=++next,timer=setTimeout(()=>{pending=undefined;reject(Error('actor deadline'));child.kill();},45000);
    pending={id,timer,resolve,reject};child.send({id,op,input},error=>{if(error)fail();});
  });};
}
function outcome(value){exact(value,['status','code','resource']);assert.ok([200,400,403,422,500,502,503].includes(value.status));assert.equal(typeof value.resource,'boolean');
  assert.ok(value.code===null||['ACCESS_DENIED','ALREADY_SPENT','BUSY','EXPIRED','GENERATION_RETIRED','DEPENDENCY_UNCERTAIN','INVALID_REQUEST'].includes(value.code));return value;}
async function containers(){
  const ids=(await d.compose('ps','-q')).stdout.trim().split(/\s+/).filter(Boolean);assert.equal(ids.length,4);
  const inspected=JSON.parse((await d.docker('inspect',...ids)).stdout);
  assert.deepEqual(inspected.map(i=>i.Config.Labels['com.docker.compose.service']).sort(),['app','managed','redis','tls']);
  for(const i of inspected){assert.equal(i.Config.Labels['com.docker.compose.project'],d.project);assert.equal(i.State.Running,true);}
  return hash(JSON.stringify(inspected.map(i=>[i.Id,i.Image,i.State.StartedAt,i.State.Pid]).sort()));
}
async function observe(){
  try{
    const before=await containers();if(baselineIdentity)assert.equal(before,baselineIdentity);
    const code=`const{request}=require('http');const get=(socketPath,host,path)=>new Promise((resolve,reject)=>{const q=request({socketPath,host,path,agent:false,headers:{host,connection:'close'}},r=>{let b='';r.on('data',x=>{b+=x;if(b.length>4096)q.destroy();});r.on('end',()=>r.complete&&r.statusCode===200?resolve(JSON.parse(b)):reject(Error('refused')));});q.on('error',reject);q.setTimeout(2000,()=>q.destroy());q.end();});Promise.all([get('/origin/resource.sock','protected-origin.local','/v2/private/evidence'),get('/gateway/gateway.sock','gateway.localhost:8443','/health/ready')]).then(([origin,gateway])=>console.log(JSON.stringify({origin,gateway}))).catch(()=>process.exitCode=1);`;
    const observation=JSON.parse((await d.docker('run','--rm','--pull=never','--network=none','--read-only','--user','10001:10001','--cap-drop','ALL','--security-opt','no-new-privileges:true',
      '--mount',`type=volume,source=${d.project}_origin,target=/origin,readonly`,'--mount',`type=volume,source=${d.project}_gateway,target=/gateway,readonly`,'node:24.22.1-bookworm-slim','node','-e',code)).stdout);
    assert.equal(observation.gateway.ready,true);
    const prefix=`tf:holder:product:${policy.service_id}:${policy.generation_id}:spent:*`;
    const rawSpends=(await d.compose('exec','-T','redis','redis-cli','--raw','-s','/redis/redis.sock','EVAL',"return #redis.call('KEYS',ARGV[1])",'0',prefix)).stdout.trim();
    assert.match(rawSpends,/^(0|[1-9][0-9]*)$/);const spends=Number(rawSpends);
    const info=(await d.compose('exec','-T','redis','redis-cli','--raw','-s','/redis/redis.sock','INFO','server')).stdout;
    const incarnation=info.match(/^run_id:([a-f0-9]{40})\r?$/m)?.[1];assert.ok(incarnation);
    assert.equal(await containers(),before);baselineIdentity??=before;
    assert.ok(Number.isSafeInteger(spends)&&spends>=0&&Number.isSafeInteger(observation.origin.resources_served)&&observation.origin.resources_served>=0);
    return {at:now(),spends,origin:observation.origin.resources_served,authority:hash(before+incarnation)};
  }catch{observerUnknown=true;throw Error('independent observer unavailable');}
}
async function phase(name,work,{delivered=0,status=403,code='ACCESS_DENIED',resource=false}={}){
  step=name;const event={name,state:'UNKNOWN',http_status:null,code:null,resource:false,before:null,after:null,race:null};report.events.push(event);
  try{
    if(interrupted)throw Error('interrupted');
    event.before=await observe();const result=await work();
    if(result!==null){const value=outcome(result);event.http_status=value.status;event.code=value.code;event.resource=value.resource;}
    event.after=await observe();assert.equal(event.before.authority,event.after.authority);
    assert.equal(event.after.spends-event.before.spends,delivered);assert.equal(event.after.origin-event.before.origin,delivered);
    assert.equal(event.http_status,status);assert.equal(event.code,code);assert.equal(event.resource,resource);
    event.state='PASS';await save();console.log(JSON.stringify({phase:name,state:'PASS',spends:event.after.spends,origin_deliveries:event.after.origin}));
    return event;
  }catch{event.state=observerUnknown?'UNKNOWN':'FAILED';await save();throw Error('phase failed');}
}
async function replay(proof,ca){
  // A real HTTP request with the complete accepted envelope; no re-signing.
  const body=c.encode('RedeemRequest',proof);
  return new Promise((resolvePromise,reject)=>{
    let settled=false;
    const fail=err=>{if(settled)return;settled=true;reject(err);};
    const q=request({hostname:'127.0.0.1',port:8443,servername:'gateway.localhost',ca,agent:false,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',path:c.spec.routes.redeem,method:'POST',
      headers:{host:'gateway.localhost:8443',origin:'https://app.localhost:8443','content-type':'application/json','content-length':body.length}},r=>{
      let data='';r.on('data',b=>{data+=b;if(data.length>4096)q.destroy();});r.on('error',()=>fail(Error('replay unavailable')));
      r.on('close',()=>{if(!settled&&!r.complete)fail(Error('replay unavailable'));});
      r.on('end',()=>{if(settled)return;settled=true;if(r.statusCode===200)return resolvePromise({status:200,code:null,resource:data==='TokenForge protected research brief'});try{const e=c.decode('Error',new TextEncoder().encode(data));c.validateError(e,r.statusCode);resolvePromise({status:r.statusCode,code:e.code,resource:false});}catch{reject(Error('unexpected replay response'));}});
    });q.on('error',()=>fail(Error('replay unavailable')));q.setTimeout(5000,()=>q.destroy());q.end(body);
  });
}
try{
  await mkdir(root+'.runtime',{recursive:true});
  try{lock=await open(lockPath,'wx',0o600);}catch{failReason='controller-lock-held';throw Error('controller lock held');}
  await lock.writeFile(JSON.stringify({pid:process.pid,run})+'\n');
  const port=createServer();
  try{await new Promise((resolvePort,reject)=>{port.once('error',reject);port.listen(8443,'127.0.0.1',()=>port.close(resolvePort));});}catch{failReason='port-8443-occupied';throw Error('presentation port occupied');}
  await mkdir(root+'evidence',{recursive:true});await mkdir(output,{recursive:false,mode:0o700});outputCreated=true;
  const repoRoot=resolve(root,'..');
  report.controller={commit:(await exec('git',['rev-parse','HEAD'],{cwd:repoRoot})).stdout.trim(),source_hash:await source(),dirty:!!(await exec('git',['status','--porcelain','--','product'],{cwd:repoRoot})).stdout.trim()};await save();
  console.log('Judge evidence page: '+output+'/index.html');
  // Runtime/tooling images must already exist; never fetch dependencies in a demo.
  try{await d.docker('image','inspect','node:24.22.1-bookworm-slim');}catch{failReason='missing-prereq-image';throw Error('missing observer image');}
  const build=await d.identity();
  const remaining=900000-Date.now()%900000;if(remaining<300000){failReason='insufficient-quota-window';throw Error('insufficient real window; rerun in next epoch');}
  owned=true;step='provision';await d.init();provisionedAll=true;policy=JSON.parse(await d.operator('/config/policy.json',{raw:true}));await c.validatePolicy(policy);
  report.deployment={commit:build.commit,images:build.images.map(({reference,id})=>({reference,id})),generation:policy.generation_id};await save();
  const ca=await readFile(d.directory+'/ca.crt','utf8'),inventory=JSON.parse(await d.operator('/operator/access-codes.json',{raw:true}));
  step='activate';await d.start();started=true;console.log('Observing the VM clock for sixty seconds before activation.');await d.main('activate');
  const owner=actor('owner'),thief=actor('thief');
  await gate('Ready to issue owner allowance.');
  await phase('issuance',async()=>{const issued=await owner('setup',{policy,ca,code:inventory['client-1']});exact(issued,['issued','nonextractable']);assert.equal(issued.issued,5);assert.equal(issued.nonextractable,true);report.issued=issued.issued;return null;},{status:null,code:null});
  const copy=await owner('copy',{index:0});exact(copy,['token_b64url','holder_key_spki_b64url']);c.unb64(copy.token_b64url,354);c.unb64(copy.holder_key_spki_b64url,91);
  const thiefReady=await thief('setup',{policy,ca,copy});exact(thiefReady,['configured']);assert.equal(thiefReady.configured,true);
  await gate('Owner token is unused. Run both thief attempts.');
  await phase('token-theft',()=>thief('wrong-key',{}));
  await phase('holder-substitution',()=>thief('substitution',{}));
  await gate('Theft did not spend the token. Owner redemption and immediate replay run together.');
  let acceptedProof;
  await phase('owner-redemption',async()=>{const value=await owner('redeem',{index:0});exact(value,['result','proof']);c.validateShape('RedeemRequest',value.proof);acceptedProof=value.proof;return outcome(value.result);},{delivered:1,status:200,code:null,resource:true});
  // No interactive pause here: an expired nonce is not a successful replay test.
  await phase('request-replay',async()=>{assert.ok(Date.now()<acceptedProof.nonce.body.expires_ms);try{return await replay(acceptedProof,ca);}finally{acceptedProof=undefined;}},{code:'ALREADY_SPENT'});
  if(race){
    step='copied-proof-race';await gate('Optional race uses a different token: twenty copies of one valid request.');
    const event={name:step,state:'UNKNOWN',http_status:null,code:null,resource:false,before:null,after:null,race:null};report.events.push(event);
    try{event.before=await observe();const value=await owner('race',{index:1});exact(value,['results']);assert.equal(value.results.length,20);const results=value.results.map(outcome);
      event.after=await observe();event.race={attempts:20,accepted:results.filter(r=>r.status===200&&r.resource&&r.code===null).length,replays:results.filter(r=>r.status===403&&r.code==='ALREADY_SPENT'&&!r.resource).length,busy:results.filter(r=>r.status===503&&r.code==='BUSY'&&!r.resource).length};
      assert.equal(event.before.authority,event.after.authority);assert.equal(event.race.accepted,1);assert.equal(Object.values(event.race).slice(1).reduce((a,b)=>a+b,0),20);
      assert.equal(event.after.spends-event.before.spends,1);assert.equal(event.after.origin-event.before.origin,1);event.resource=true;event.state='PASS';await save();
      console.log(JSON.stringify({phase:step,state:'PASS',spends:event.after.spends,origin_deliveries:event.after.origin,race:event.race}));
    }catch{event.state=observerUnknown?'UNKNOWN':'FAILED';await save();throw Error('race failed');}
  }
  assert.equal(await source(),report.controller.source_hash);
  await gate('Security steps complete. Keep the warm fixture running while explaining; Enter fences and removes only this fixture.');
}catch{
  failed=true;report.state=observerUnknown?'INCONCLUSIVE':'FAILED';console.error(JSON.stringify({state:report.state,phase:step,reason:observerUnknown?'independent-evidence-unavailable':interrupted?'interrupted':(failReason??'fixture-or-invariant-failed')}));
}finally{
  rl?.close();for(const child of actors){if(child.connected)child.disconnect();child.kill();}
  if(owned){
    let cleanupFailed=false;
    try{const stopped=await d.stop();report.cleanup.fence_acknowledged=started&&stopped.fence_acknowledged;}catch{cleanupFailed=true;}
    try{await d.compose('down');}catch{cleanupFailed=true;}
    let removedAll=provisionedAll;
    for(const name of d.volumes){
      const volume=d.project+'_'+name;
      try{const metadata=JSON.parse((await d.docker('volume','inspect',volume)).stdout)[0];assert.equal(metadata.Labels?.['com.docker.compose.project'],d.project);await d.docker('volume','rm',volume);}
      catch{if(provisionedAll)cleanupFailed=true;removedAll=false;}
    }
    report.cleanup.resources_removed=removedAll;
    report.cleanup.state=(!cleanupFailed&&report.cleanup.fence_acknowledged&&report.cleanup.resources_removed)?'CONFIRMED':'UNCONFIRMED';
    if(cleanupFailed)failed=true;
  }
  report.state=failed?(observerUnknown?'INCONCLUSIVE':'FAILED'):report.cleanup.state==='CONFIRMED'?'PASS':'INCONCLUSIVE';
  if(lock){if(outputCreated){try{await save();}catch{failed=true;report.state='FAILED';}}await lock.close();await unlink(lockPath).catch(()=>{});}
}
if(failed||report.state!=='PASS')process.exitCode=1;
else console.log(JSON.stringify({state:'PASS',run,steps:report.events.length,report:output+'/report.json',view:output+'/index.html',fixture_stopped:true}));
