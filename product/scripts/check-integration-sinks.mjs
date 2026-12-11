// Minimal executable createClient integration + canary metadata-sink check
// against the packaged Rust/TLS/Redis deployment. No runtime image changes.
import assert from 'node:assert/strict';
import {request as httpsRequest} from 'node:https';
import {createHash,randomBytes} from 'node:crypto';
import {mkdir,readFile,writeFile,mkdtemp,open,rm,unlink} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createServer} from 'node:net';
import {validateIntegrationReport} from './verify-integration-sinks.mjs';
import * as c from '../web/src/protocol.ts';

if(process.argv.length!==2){console.error('Usage: node product/scripts/check-integration-sinks.mjs');process.exit(78);}
const exec=promisify(execFile);
const run=randomBytes(6).toString('hex');
process.env.TOKENFORGE_DEPLOY_PROJECT='tokenforge-check-'+run;
const d=await import('./deploy.mjs');
assert.equal(d.project,'tokenforge-check-'+run);

const root=fileURLToPath(new URL('../',import.meta.url));
const repo=resolve(root,'..');
const lockPath=root+'.runtime/judge-controller.lock';
const outDir=root+'evidence/integration-sinks-'+run;
const require=createRequire(new URL('../web/package.json',import.meta.url));
const hash=x=>createHash('sha256').update(x).digest('hex');

const sourceFiles=['scripts/check-integration-sinks.mjs','scripts/verify-integration-sinks.mjs','scripts/deploy.mjs','web/src/sdk.ts','web/src/protocol.ts','web/src/sdk-clock.ts','web/package-lock.json','contracts/holder-v2.json'];
async function sourceHash(){
  const items=[];
  for(const p of sourceFiles)items.push([p,hash(await readFile(root+p))]);
  return hash(JSON.stringify(items));
}

let lock,owned=false,started=false,outputCreated=false,tempDir,step='startup',failReason=null,failed=false;
const checks=[];
const check=(name,ok)=>{assert.ok(ok,name);checks.push({name,passed:true});};
const report={
  schema:'tf-f04-integration-sinks-1',
  run,
  at:new Date().toISOString(),
  state:'FAILED',
  phase:'startup',
  reason:null,
  controller:{commit:'0'.repeat(40),source_hash:'0'.repeat(64),source_scope:sourceFiles.join(','),dirty:true},
  sdk_bundle_hash:'0'.repeat(64),
  deployment:null,
  checks:[],
  metrics_observed:null,
  sink_audit:null,
  scope:'minimal Node createClient TLS 1.3 integration and live/quiescent synthetic canary sink audit against packaged 9c8a6f3 services'
};

function scanCanaries(text,canaries){
  let hits=0;
  for(const canary of canaries){if(text.includes(canary))hits++;}
  return hits;
}

function tlsFetchFactory({ca,canaries,dropIssueOnceRef}){
  return async function tlsFetch(url,options={}){
    const u=new URL(url);
    assert.ok(['app.localhost','issuer.localhost','gateway.localhost'].includes(u.hostname),'approved origin');
    assert.equal(u.port,'8443');
    if(options.redirect&&options.redirect!=='error')throw Error('redirect policy refused');
    const headers=new Headers(options.headers);
    if(u.hostname!=='app.localhost'&&(headers.has('cookie')||headers.has('authorization'))){
      throw Error('anonymous route credential forbidden');
    }
    headers.set('host',u.host);
    if(!headers.has('origin'))headers.set('origin','https://app.localhost:8443');
    headers.set('connection','close');
    const body=options.body===undefined?undefined:Buffer.from(options.body);
    if(body){
      headers.set('content-length',String(body.length));
      if(u.pathname==='/v2/holder/issue'){
        const parsed=JSON.parse(body.toString('utf8'));
        if(typeof parsed.voucher_b64url==='string')canaries.add(parsed.voucher_b64url);
      }
      if(u.pathname==='/v2/holder/redeem'){
        const parsed=JSON.parse(body.toString('utf8'));
        if(typeof parsed.token_b64url==='string')canaries.add(parsed.token_b64url);
        if(typeof parsed.signature_b64url==='string')canaries.add(parsed.signature_b64url);
        if(typeof parsed.nonce?.body?.random_b64url==='string')canaries.add(parsed.nonce.body.random_b64url);
      }
    }
    return new Promise((resolvePromise,rejectPromise)=>{
      const req=httpsRequest({
        hostname:'127.0.0.1',port:8443,servername:u.hostname,ca,agent:false,
        minVersion:'TLSv1.3',maxVersion:'TLSv1.3',
        path:u.pathname+u.search,method:options.method??'GET',
        headers:Object.fromEntries(headers),signal:options.signal
      },res=>{
        const chunks=[];let size=0;
        res.on('data',b=>{size+=b.length;if(size>65536)req.destroy(Error('response bound'));else chunks.push(b);});
        res.on('error',rejectPromise);
        res.on('close',()=>{if(!res.complete)rejectPromise(Error('response incomplete'));});
        res.on('end',()=>{
          if(u.pathname==='/v2/holder/issue'&&res.statusCode===200&&dropIssueOnceRef.drop){
            dropIssueOnceRef.drop=false;
            rejectPromise(Error('simulated-lost-issuance-response'));
            return;
          }
          const h=new Headers();
          for(const [k,v] of Object.entries(res.headers)){
            if(v===undefined)continue;
            h.set(k,Array.isArray(v)?v.join(', '):v);
          }
          resolvePromise(new Response([204,304].includes(res.statusCode)?null:Buffer.concat(chunks),{status:res.statusCode,headers:h}));
        });
      });
      req.setTimeout(5000,()=>req.destroy(Error('request deadline')));
      req.on('error',rejectPromise);
      req.end(body);
    });
  };
}

try{
  await mkdir(root+'.runtime',{recursive:true});
  try{lock=await open(lockPath,'wx',0o600);}catch{failReason='controller-lock-held';throw Error('lock');}
  await lock.writeFile(JSON.stringify({pid:process.pid,run})+'\n');
  const port=createServer();
  try{await new Promise((resolvePort,rejectPort)=>{port.once('error',rejectPort);port.listen(8443,'127.0.0.1',()=>port.close(resolvePort));});}
  catch{failReason='port-8443-occupied';throw Error('port');}

  tempDir=await mkdtemp(join(tmpdir(),'tokenforge-f04-sdk-'));
  const sdkBundle=join(tempDir,'sdk.bundle.mjs');
  await require('esbuild').build({
    entryPoints:[root+'web/src/sdk.ts'],outfile:sdkBundle,bundle:true,
    platform:'browser',format:'esm',target:'es2022',legalComments:'eof'
  });
  report.sdk_bundle_hash=hash(await readFile(sdkBundle));
  report.controller={
    commit:(await exec('git',['rev-parse','HEAD'],{cwd:repo})).stdout.trim(),
    source_hash:await sourceHash(),
    source_scope:sourceFiles.join(','),
    dirty:!!(await exec('git',['status','--porcelain','--','product'],{cwd:repo})).stdout.trim()
  };

  await mkdir(root+'evidence',{recursive:true});
  await mkdir(outDir,{recursive:false,mode:0o700});
  outputCreated=true;

  try{await d.docker('image','inspect','node:24.22.1-bookworm-slim');}catch{failReason='missing-prereq-image';throw Error('image');}
  const build=await d.identity();

  const remaining=900000-Date.now()%900000;
  if(remaining<300000){failReason='insufficient-quota-window';throw Error('window');}

  step='provision';
  owned=true;
  await d.init();
  const policy=JSON.parse(await d.operator('/config/policy.json',{raw:true}));
  await c.validatePolicy(policy);
  report.deployment={commit:build.commit,generation:policy.generation_id,images:build.images.map(({reference,id})=>({reference,id}))};
  const ca=await readFile(d.directory+'/ca.crt','utf8');
  const codes=JSON.parse(await d.operator('/operator/access-codes.json',{raw:true}));
  const accounts=JSON.parse(await d.operator('/inventory/accounts.json',{raw:true})).accounts;
  const p1=accounts.find(a=>a.code_hash===hash(codes['client-1']))?.principal;
  const p1Alias=accounts.find(a=>a.code_hash===hash(codes['client-1-alias']))?.principal;
  assert.ok(p1&&p1===p1Alias);

  step='activate';
  await d.start();
  started=true;
  await d.main('activate');

  step='sdk-flow';
  const {createClient,TokenForgeError}=await import(pathToFileURL(sdkBundle).href);
  // Canary secrets stay strictly in test memory; never printed or exported.
  const canaries=new Set([codes['client-1'],codes['client-1-alias'],codes['client-2'],p1]);
  const dropIssueOnceRef={drop:true};
  globalThis.fetch=tlsFetchFactory({ca,canaries,dropIssueOnceRef});

  for(const host of ['app.localhost','gateway.localhost']){
    assert.equal((await fetch(`https://${host}:8443/v2/private/resource`)).status,403);
  }
  assert.equal((await fetch('https://app.localhost:8443/v2/private/evidence')).status,403);
  check('public TLS refuses direct protected-origin and evidence routes',true);

  const corsOk=await fetch('https://gateway.localhost:8443/v2/holder/redeem',{
    method:'OPTIONS',
    headers:{'access-control-request-method':'POST','access-control-request-headers':'content-type'}
  });
  assert.equal(corsOk.status,204);
  assert.equal(corsOk.headers.get('access-control-allow-origin'),'https://app.localhost:8443');
  assert.equal(corsOk.headers.get('access-control-allow-credentials'),null);
  const corsEvil=await fetch('https://gateway.localhost:8443/v2/holder/redeem',{
    method:'OPTIONS',
    headers:{origin:'https://evil.localhost:8443','access-control-request-method':'POST','access-control-request-headers':'content-type'}
  });
  assert.equal(corsEvil.status,403);
  assert.equal(corsEvil.headers.get('access-control-allow-origin'),null);
  check('CORS preflight matches app origin without credentials and refuses evil origin',true);

  const cfgResp=await fetch('https://app.localhost:8443/app/config');
  assert.equal(cfgResp.status,200);
  const appPolicy=c.decode('Policy',new Uint8Array(await cfgResp.arrayBuffer()));
  const client=await createClient({policy:appPolicy});
  check('createClient pins approved policy against issuer /v2/holder/config',client.status.state==='ready');

  const loginResp=await fetch('https://app.localhost:8443/app/login',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({code:codes['client-1']})
  });
  assert.equal(loginResp.status,200);
  const setCookie=loginResp.headers.get('set-cookie')??'';
  assert.ok(setCookie.includes('Secure')&&setCookie.includes('HttpOnly')&&setCookie.includes('SameSite=Strict')&&!setCookie.includes('Domain='));
  const cookiePair=setCookie.split(';')[0];
  canaries.add(cookiePair.split('=')[1]);
  const sessResp=await fetch('https://app.localhost:8443/app/session',{headers:{cookie:cookiePair}});
  assert.equal(sessResp.status,200);
  const sessJson=await sessResp.json();
  assert.equal(sessJson.principal,undefined);
  canaries.add(sessJson.csrf);
  check('login sets host-only Secure/HttpOnly/Strict cookie and session omits principal',true);

  let lastDescriptor;
  const admit=async descriptor=>{
    lastDescriptor=descriptor;
    const r=await fetch('https://app.localhost:8443/app/admit',{
      method:'POST',
      headers:{cookie:cookiePair,'content-type':'application/json','x-tokenforge-csrf':sessJson.csrf},
      body:c.encode('GrantDescriptor',descriptor)
    });
    if(r.status===403)throw new TokenForgeError('ADMISSION_DENIED','none');
    if(!r.ok)throw new TokenForgeError('ADMISSION_UNCERTAIN','same-issuance');
    return c.decode('GrantAck',new Uint8Array(await r.arrayBuffer()));
  };

  await assert.rejects(()=>client.acquire({admit}),e=>e instanceof TokenForgeError&&e.retry==='same-issuance');
  assert.equal(client.status.state,'issuance-retry-available');
  const issuedCount=await client.acquire({admit});
  assert.equal(issuedCount,5);
  assert.equal(client.status.available,5);
  check('exact issuance retry recovers five-token wallet without double debit',true);

  const spoofed={...lastDescriptor,admission_principal:'ff'.repeat(16)};
  const spoofResp=await fetch('https://app.localhost:8443/app/admit',{
    method:'POST',
    headers:{cookie:cookiePair,'content-type':'application/json','x-tokenforge-csrf':sessJson.csrf},
    body:JSON.stringify(spoofed,Object.keys(spoofed).sort())
  });
  assert.equal(spoofResp.status,400);
  const badCsrfResp=await fetch('https://app.localhost:8443/app/admit',{
    method:'POST',
    headers:{cookie:cookiePair,'content-type':'application/json','x-tokenforge-csrf':'00'.repeat(32)},
    body:c.encode('GrantDescriptor',lastDescriptor)
  });
  assert.equal(badCsrfResp.status,403);
  check('server rejects browser-supplied principal and invalid CSRF',true);

  for(let i=0;i<5;i++){
    assert.equal(await client.readResource(),'TokenForge protected research brief');
  }
  assert.equal(client.status.available,0);
  await assert.rejects(()=>client.acquire({admit}),e=>e instanceof TokenForgeError&&e.code==='ADMISSION_DENIED');
  check('five resources delivered and sixth admission denied',true);

  const logoutResp=await fetch('https://app.localhost:8443/app/logout',{
    method:'POST',
    headers:{cookie:cookiePair,'content-type':'application/json','x-tokenforge-csrf':sessJson.csrf},
    body:'{}'
  });
  assert.equal(logoutResp.status,200);
  client.dispose();
  assert.equal(client.status.state,'disposed');
  assert.equal((await fetch('https://app.localhost:8443/app/session',{headers:{cookie:cookiePair}})).status,401);
  check('confirmed logout revokes session and disposes tab wallet',true);

  const aliasLogin=await fetch('https://app.localhost:8443/app/login',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({code:codes['client-1-alias']})
  });
  assert.equal(aliasLogin.status,200);
  const aliasCookie=aliasLogin.headers.get('set-cookie').split(';')[0];
  canaries.add(aliasCookie.split('=')[1]);
  const aliasSess=await (await fetch('https://app.localhost:8443/app/session',{headers:{cookie:aliasCookie}})).json();
  canaries.add(aliasSess.csrf);
  const aliasClient=await createClient({policy:appPolicy});
  await assert.rejects(()=>aliasClient.acquire({admit:async desc=>{
    const r=await fetch('https://app.localhost:8443/app/admit',{
      method:'POST',
      headers:{cookie:aliasCookie,'content-type':'application/json','x-tokenforge-csrf':aliasSess.csrf},
      body:c.encode('GrantDescriptor',desc)
    });
    if(r.status===403)throw new TokenForgeError('ADMISSION_DENIED','none');
    throw new Error('unexpected admission status');
  }}),e=>e instanceof TokenForgeError&&e.code==='ADMISSION_DENIED');
  aliasClient.dispose();
  check('alias account shares server principal and cannot refill quota',true);

  step='live-sinks';
  let canaryHits=0;
  const liveLogs=[];
  for(const svc of ['tls','app','managed','redis']){
    const r=await d.compose('logs','--no-color',svc);
    liveLogs.push(r.stdout+'\n'+r.stderr);
  }
  canaryHits+=scanCanaries(liveLogs.join('\n'),canaries);
  if(canaryHits>0){failReason='canary-detected';throw Error('canary');}
  check('live container logs are free of canary secrets and principals',true);

  const nginxConf=(await d.compose('exec','-T','tls','cat','/etc/nginx/nginx.conf')).stdout;
  assert.ok(nginxConf.includes('access_log off;')&&nginxConf.includes('error_log /dev/null emerg;'));
  check('Nginx disables access logs and restricts error log to /dev/null emerg',true);

  const metricsJson=(await d.compose('exec','-T','managed','/usr/local/bin/tokenforge-admin','metrics','--socket','/admin/metrics.sock')).stdout;
  const metricsHits=scanCanaries(metricsJson,canaries);
  canaryHits+=metricsHits;
  if(metricsHits>0){failReason='canary-detected';throw Error('canary');}
  const metricsParsed=JSON.parse(metricsJson);
  const metricsCounters=metricsParsed.metrics.recent.counters;
  assert.equal(metricsCounters.issuance_fresh_tokens_confirmed,5);
  assert.equal(metricsCounters.issuance_cached_batches_returned,1);
  assert.equal(metricsCounters.resource_success_responses_prepared,5);
  assert.equal(metricsCounters.admission_denied,2);
  check('operator metrics reconcile counts and contain zero canary markers',true);

  // Bounded read-only Redis keys AND values inspection inside Redis container.
  const redisScript=`
    local keys = redis.call('KEYS', '*')
    local guard_key = ARGV[1]
    local spent_prefix = ARGV[2]
    local guard_ok = 0
    local spent_ok = 0
    local dump_chunks = {}
    for _, k in ipairs(keys) do
      table.insert(dump_chunks, k)
      if k == guard_key then
        if redis.call('TYPE', k).ok == 'hash' then
          local vals = redis.call('HGETALL', k)
          local map = {}
          for i = 1, #vals, 2 do
            map[vals[i]] = vals[i+1]
            table.insert(dump_chunks, vals[i] .. '=' .. vals[i+1])
          end
          if map['phase'] == 'ACTIVE' and map['generation'] == ARGV[3] and map['policy'] == ARGV[4] and map['run_id'] ~= nil and map['owner'] ~= nil then
            guard_ok = 1
          end
        end
      elseif string.sub(k, 1, #spent_prefix) == spent_prefix then
        if redis.call('TYPE', k).ok == 'string' then
          local v = redis.call('GET', k)
          local ttl = redis.call('PTTL', k)
          table.insert(dump_chunks, v)
          if v == '1' and ttl > 0 and ttl <= tonumber(ARGV[5]) then
            spent_ok = spent_ok + 1
          end
        end
      end
    end
    return cjson.encode({total=#keys, guard_ok=guard_ok, spent_ok=spent_ok, raw=table.concat(dump_chunks, '\\n')})
  `;
  const policyDigestHex=await c.policyDigest(policy);
  const expectedPrefix=`tf:holder:product:${policy.service_id}:${policy.generation_id}:`;
  const maxSpentTtlMs=Math.max(1,policy.window_end_ms+30000-Date.now()+5000);
  const redisInspect=JSON.parse((await d.compose(
    'exec','-T','redis','redis-cli','--raw','-s','/redis/redis.sock','EVAL',redisScript,'0',
    expectedPrefix+'guard',expectedPrefix+'spent:'+policy.generation_id+':',policy.generation_id,policyDigestHex,String(maxSpentTtlMs)
  )).stdout);
  assert.equal(redisInspect.total,6);
  assert.equal(redisInspect.guard_ok,1);
  assert.equal(redisInspect.spent_ok,5);
  const redisHits=scanCanaries(redisInspect.raw,canaries);
  canaryHits+=redisHits;
  if(redisHits>0){failReason='canary-detected';throw Error('canary');}
  check('Redis holds only expected guard and 5 spend keys/values with no canary markers',true);

  // Fence and stop services BEFORE reading shutdown logs and inspecting quiescent SQLite ledger.
  step='stop-and-shutdown-logs';
  const stopped=await d.stop();
  assert.equal(stopped.fence_acknowledged,true);
  const shutdownLogs=[];
  for(const svc of ['tls','app','managed','redis']){
    const r=await d.compose('logs','--no-color',svc);
    shutdownLogs.push(r.stdout+'\n'+r.stderr);
  }
  const shutHits=scanCanaries(shutdownLogs.join('\n'),canaries);
  canaryHits+=shutHits;
  if(shutHits>0){failReason='canary-detected';throw Error('canary');}
  check('shutdown container logs after stop are free of canary secrets and principals',true);

  await d.compose('down');
  assert.equal((await d.compose('ps','-q')).stdout.trim(),'','all writers stopped before ledger inspection');

  // Inspect quiescent SQLite ledger after stop/down via read-only node:sqlite on tmp copy.
  step='quiescent-ledger';
  const inspectCode=`
    const fs=require('fs'),{DatabaseSync}=require('node:sqlite');
    const stDir=fs.statSync('/ledger/state'),stDb=fs.statSync('/ledger/state/ledger.sqlite3');
    const dirMode=stDir.mode&0o777,dbMode=stDb.mode&0o777;
    fs.mkdirSync('/tmp/ro');
    for(const name of fs.readdirSync('/ledger/state')){
      if(name.startsWith('ledger.sqlite3'))fs.copyFileSync('/ledger/state/'+name,'/tmp/ro/'+name);
    }
    const db=new DatabaseSync('/tmp/ro/ledger.sqlite3',{readOnly:true});
    const alloc=db.prepare('SELECT count(*) AS n, SUM(allocated) AS total FROM allocations').get();
    const grants=db.prepare('SELECT count(*) AS n FROM grants').get();
    const ops=db.prepare('SELECT requests_json, response_json FROM issuance_operations').all();
    console.log(JSON.stringify({dirMode,dbMode,alloc,grants,opCount:ops.length,opStrings:ops.map(o=>o.requests_json.toString('utf8')+o.response_json.toString('utf8'))}));
  `;
  const sqliteOut=JSON.parse((await d.docker(
    'run','--rm','--pull=never','--network=none','--read-only','--user','10001:10001',
    '--cap-drop','ALL','--security-opt','no-new-privileges:true',
    '--tmpfs','/tmp:rw,nosuid,noexec,size=32m,uid=10001,gid=10001,mode=0700',
    '--mount',`type=volume,source=${d.project}_ledger,target=/ledger,readonly`,
    'node:24.22.1-bookworm-slim','node','-e',inspectCode
  )).stdout);
  assert.equal(sqliteOut.dirMode,0o700);
  assert.equal(sqliteOut.dbMode,0o600);
  assert.equal(sqliteOut.alloc.n,1);
  assert.equal(sqliteOut.alloc.total,5);
  assert.equal(sqliteOut.grants.n,1);
  assert.equal(sqliteOut.opCount,1);
  const opsHits=scanCanaries(sqliteOut.opStrings.join('\n'),canaries);
  canaryHits+=opsHits;
  if(opsHits>0){failReason='canary-detected';throw Error('canary');}
  check('quiescent SQLite ledger enforces 0700/0600, 1 grant/5 allocated, and no plaintext voucher/code/token',true);

  step='cleanup';
  for(const name of d.volumes){
    const volume=d.project+'_'+name;
    const meta=JSON.parse((await d.docker('volume','inspect',volume)).stdout)[0];
    assert.equal(meta.Labels?.['com.docker.compose.project'],d.project);
    await d.docker('volume','rm',volume);
  }
  owned=false;
  check('confirmed fencing and verified fixture volume cleanup',true);

  assert.equal(await sourceHash(),report.controller.source_hash);
  report.at=new Date().toISOString();
  report.state='PASS';
  report.phase='complete';
  report.reason=null;
  report.checks=checks;
  report.metrics_observed={
    issuance_fresh_tokens_confirmed:metricsCounters.issuance_fresh_tokens_confirmed,
    issuance_cached_batches_returned:metricsCounters.issuance_cached_batches_returned,
    resource_success_responses_prepared:metricsCounters.resource_success_responses_prepared,
    admission_denied:metricsCounters.admission_denied,
    redis_keys:redisInspect.total,
    sqlite_allocations:sqliteOut.alloc.n,
    sqlite_allocated_total:sqliteOut.alloc.total,
    sqlite_grants:sqliteOut.grants.n
  };
  report.sink_audit={
    live_logs_checked:true,
    shutdown_logs_checked:true,
    nginx_config_checked:true,
    metrics_socket_checked:true,
    redis_keys_and_values_checked:true,
    redis_guard_fields_valid:redisInspect.guard_ok===1,
    redis_spent_values_valid:redisInspect.spent_ok===5,
    quiescent_ledger_checked_after_stop:true,
    canary_markers_checked:canaries.size,
    canary_hits:canaryHits
  };
  validateIntegrationReport(report,{requirePass:true});
  const json=JSON.stringify(report,null,2)+'\n';
  assert.equal(scanCanaries(json,canaries),0,'canary absent from saved report');
  await writeFile(outDir+'/report.json',json,{mode:0o600});
  await writeFile(outDir+'/report.sha256',hash(json)+'\n',{mode:0o600});
  console.log(JSON.stringify({state:'PASS',run,checks:checks.length,report:outDir+'/report.json'}));
}catch{
  failed=true;
  const reason=failReason??'fixture-or-invariant-failed';
  report.at=new Date().toISOString();
  report.state='FAILED';
  report.phase=step;
  report.reason=reason;
  report.checks=checks;
  console.error(JSON.stringify({state:'FAILED',phase:step,reason}));
  process.exitCode=1;
}finally{
  if(owned){
    await d.stop().catch(()=>{});
    await d.compose('down').catch(()=>{});
    for(const name of d.volumes){
      try{
        const volume=d.project+'_'+name;
        const exists=(await d.docker('volume','ls','--quiet','--filter','name=^'+volume+'$')).stdout.trim();
        if(!exists)continue;
        const meta=JSON.parse((await d.docker('volume','inspect',volume)).stdout)[0];
        if(meta.Labels?.['com.docker.compose.project']===d.project)await d.docker('volume','rm',volume);
      }catch{}
    }
  }
  if(failed&&outputCreated){
    try{
      validateIntegrationReport(report);
      const json=JSON.stringify(report,null,2)+'\n';
      await writeFile(outDir+'/report.json',json,{mode:0o600});
      await writeFile(outDir+'/report.sha256',hash(json)+'\n',{mode:0o600});
    }catch{}
  }
  if(tempDir)await rm(tempDir,{recursive:true,force:true}).catch(()=>{});
  if(lock){await lock.close().catch(()=>{});await unlink(lockPath).catch(()=>{});}
}
