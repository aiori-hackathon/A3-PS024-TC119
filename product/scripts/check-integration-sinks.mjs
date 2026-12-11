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
import * as c from '../web/src/protocol.ts';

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

let lock,owned=false,started=false,tempDir;
const checks=[];
const check=(name,ok)=>{assert.ok(ok,name);checks.push({name,passed:true});};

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
  lock=await open(lockPath,'wx',0o600);
  await lock.writeFile(JSON.stringify({pid:process.pid,run})+'\n');
  const port=createServer();
  await new Promise((resolvePort,rejectPort)=>{port.once('error',rejectPort);port.listen(8443,'127.0.0.1',()=>port.close(resolvePort));});

  const remaining=900000-Date.now()%900000;
  if(remaining<300000)throw Error('insufficient real quota epoch remaining; rerun in next epoch');

  tempDir=await mkdtemp(join(tmpdir(),'tokenforge-f04-sdk-'));
  const sdkBundle=join(tempDir,'sdk.bundle.mjs');
  await require('esbuild').build({
    entryPoints:[root+'web/src/sdk.ts'],outfile:sdkBundle,bundle:true,
    platform:'browser',format:'esm',target:'es2022',legalComments:'eof'
  });
  const {createClient,TokenForgeError}=await import(pathToFileURL(sdkBundle).href);

  owned=true;
  await d.init();
  const policy=JSON.parse(await d.operator('/config/policy.json',{raw:true}));
  await c.validatePolicy(policy);
  const ca=await readFile(d.directory+'/ca.crt','utf8');
  const codes=JSON.parse(await d.operator('/operator/access-codes.json',{raw:true}));
  const accounts=JSON.parse(await d.operator('/inventory/accounts.json',{raw:true})).accounts;
  const p1=accounts.find(a=>a.code_hash===hash(codes['client-1']))?.principal;
  const p1Alias=accounts.find(a=>a.code_hash===hash(codes['client-1-alias']))?.principal;
  assert.ok(p1&&p1===p1Alias);

  await d.start();
  started=true;
  await d.main('activate');

  // Canary secrets kept strictly in test memory; never printed or written to disk.
  const canaries=new Set([codes['client-1'],codes['client-1-alias'],codes['client-2'],p1]);
  const dropIssueOnceRef={drop:true};
  globalThis.fetch=tlsFetchFactory({ca,canaries,dropIssueOnceRef});

  // 1. Direct protected-origin isolation & CORS boundary checks
  for(const host of ['app.localhost','gateway.localhost']){
    const r=await fetch(`https://${host}:8443/v2/private/resource`);
    assert.equal(r.status,403);
  }
  const evPublic=await fetch('https://app.localhost:8443/v2/private/evidence');
  assert.equal(evPublic.status,403);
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

  // 2. Policy acquisition and createClient pinning
  const cfgResp=await fetch('https://app.localhost:8443/app/config');
  assert.equal(cfgResp.status,200);
  const appPolicy=c.decode('Policy',new Uint8Array(await cfgResp.arrayBuffer()));
  const states=[];
  const client=await createClient({policy:appPolicy,onState:s=>states.push(s.state)});
  check('createClient pins approved policy against issuer /v2/holder/config',client.status.state==='ready');

  // 3. Login + session/CSRF + server-derived principal enforcement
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

  // 4. First acquire triggers simulated lost issuance ACK -> exact retry recovers 5 tokens
  await assert.rejects(()=>client.acquire({admit}),e=>e instanceof TokenForgeError&&e.retry==='same-issuance');
  assert.equal(client.status.state,'issuance-retry-available');
  const issuedCount=await client.acquire({admit});
  assert.equal(issuedCount,5);
  assert.equal(client.status.available,5);
  check('exact issuance retry recovers five-token wallet without double debit',true);

  // 5. Browser-supplied admission_principal and bad CSRF refused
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

  // 6. Redeem all 5 tokens
  for(let i=0;i<5;i++){
    const text=await client.readResource();
    assert.equal(text,'TokenForge protected research brief');
  }
  assert.equal(client.status.available,0);
  await assert.rejects(()=>client.acquire({admit}),e=>e instanceof TokenForgeError&&e.code==='ADMISSION_DENIED');
  check('five resources delivered and sixth admission denied',true);

  // 7. Logout + disposal + reload/alias cannot refill
  const logoutResp=await fetch('https://app.localhost:8443/app/logout',{
    method:'POST',
    headers:{cookie:cookiePair,'content-type':'application/json','x-tokenforge-csrf':sessJson.csrf},
    body:'{}'
  });
  assert.equal(logoutResp.status,200);
  client.dispose();
  assert.equal(client.status.state,'disposed');
  const afterLogout=await fetch('https://app.localhost:8443/app/session',{headers:{cookie:cookiePair}});
  assert.equal(afterLogout.status,401);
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

  // 8. Targeted canary sink audit across live containers, metrics, Redis, Nginx, and SQLite
  const logTexts=[];
  for(const svc of ['tls','app','managed','redis']){
    const r=await d.compose('logs','--no-color',svc);
    logTexts.push(r.stdout+'\n'+r.stderr);
  }
  const allLogs=logTexts.join('\n');
  for(const canary of canaries){
    assert.ok(!allLogs.includes(canary),'canary absent from container stdout/stderr');
  }
  check('all container logs are free of canary secrets and principals',true);

  const nginxConf=(await d.compose('exec','-T','tls','cat','/etc/nginx/nginx.conf')).stdout;
  assert.ok(nginxConf.includes('access_log off;')&&nginxConf.includes('error_log /dev/null emerg;'));
  check('Nginx disables access logs and restricts error log to /dev/null emerg',true);

  const metricsJson=(await d.compose('exec','-T','managed','/usr/local/bin/tokenforge-admin','metrics','--socket','/admin/metrics.sock')).stdout;
  for(const canary of canaries){
    assert.ok(!metricsJson.includes(canary),'canary absent from operator metrics export');
  }
  const metricsParsed=JSON.parse(metricsJson);
  const metricsCounters=metricsParsed.metrics.recent.counters;
  assert.equal(metricsCounters.issuance_fresh_tokens_confirmed,5);
  assert.equal(metricsCounters.issuance_cached_batches_returned,1);
  assert.equal(metricsCounters.resource_success_responses_prepared,5);
  assert.equal(metricsCounters.admission_denied,2);
  check('operator metrics reconcile counts and contain zero canary markers',true);

  const redisKeys=(await d.compose('exec','-T','redis','redis-cli','--raw','-s','/redis/redis.sock','KEYS','*')).stdout.trim().split(/\r?\n/).filter(Boolean);
  assert.equal(redisKeys.length,6,'1 guard + 5 spent keys');
  const expectedPrefix=`tf:holder:product:${policy.service_id}:${policy.generation_id}:`;
  for(const k of redisKeys){
    assert.ok(k.startsWith(expectedPrefix),'strict Redis namespace');
    for(const canary of canaries)assert.ok(!k.includes(canary),'canary absent from Redis keys');
  }
  check('Redis holds only expected guard and 5 spend keys with no canary markers',true);

  // Inspect SQLite ledger tables & permissions read-only on a tmp copy inside a network=none container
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
  // Issuance operations retain blinded requests/responses for exact retry, NEVER access codes, cookies, CSRF, tokens, signatures, or vouchers.
  const opsJoined=sqliteOut.opStrings.join('\n');
  for(const canary of canaries){
    assert.ok(!opsJoined.includes(canary),'canary code/cookie/token/voucher/principal absent from blinded operations');
  }
  check('SQLite ledger enforces 0700/0600 permissions, 1 grant/5 allocated, and no plaintext voucher/code/token',true);

  const stopped=await d.stop();
  assert.equal(stopped.fence_acknowledged,true);
  await d.compose('down');
  for(const name of d.volumes){
    const volume=d.project+'_'+name;
    const meta=JSON.parse((await d.docker('volume','inspect',volume)).stdout)[0];
    assert.equal(meta.Labels?.['com.docker.compose.project'],d.project);
    await d.docker('volume','rm',volume);
  }
  owned=false;
  check('confirmed fencing and verified fixture volume cleanup',true);

  const build=await d.identity();
  const report={
    schema:'tf-f04-integration-sinks-1',
    run,
    at:new Date().toISOString(),
    state:'PASS',
    commit:(await exec('git',['rev-parse','HEAD'],{cwd:repo})).stdout.trim(),
    source_hash:hash(await readFile(fileURLToPath(import.meta.url))),
    image_build:build.commit,
    checks,
    metrics_observed:{
      issuance_fresh_tokens_confirmed:metricsCounters.issuance_fresh_tokens_confirmed,
      issuance_cached_batches_returned:metricsCounters.issuance_cached_batches_returned,
      resource_success_responses_prepared:metricsCounters.resource_success_responses_prepared,
      admission_denied:metricsCounters.admission_denied,
      redis_keys:redisKeys.length,
      sqlite_allocations:sqliteOut.alloc.n,
      sqlite_allocated_total:sqliteOut.alloc.total,
      sqlite_grants:sqliteOut.grants.n
    },
    scope:'minimal Node createClient TLS 1.3 integration and live synthetic canary sink audit against packaged 9c8a6f3 services'
  };
  const json=JSON.stringify(report,null,2)+'\n';
  for(const canary of canaries)assert.ok(!json.includes(canary),'canary absent from saved report');
  await mkdir(outDir,{recursive:true,mode:0o700});
  await writeFile(outDir+'/report.json',json,{mode:0o600});
  await writeFile(outDir+'/report.sha256',hash(json)+'\n',{mode:0o600});
  console.log(JSON.stringify({state:'PASS',run,checks:checks.length,report:outDir+'/report.json'}));
}finally{
  if(owned){
    await d.stop().catch(()=>{});
    await d.compose('down').catch(()=>{});
    for(const name of d.volumes)await d.docker('volume','rm',`${d.project}_${name}`).catch(()=>{});
  }
  if(tempDir)await rm(tempDir,{recursive:true,force:true}).catch(()=>{});
  if(lock){await lock.close().catch(()=>{});await unlink(lockPath).catch(()=>{});}
}
