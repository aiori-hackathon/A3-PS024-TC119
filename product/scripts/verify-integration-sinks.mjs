// Small offline verifier for F04 integration & canary sink receipts.
// Verifies schema, expected check names, source/image bindings, and SHA-256 checksum.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const expectedChecks=[
  'public TLS refuses direct protected-origin and evidence routes',
  'CORS preflight matches app origin without credentials and refuses evil origin',
  'createClient pins approved policy against issuer /v2/holder/config',
  'login sets host-only Secure/HttpOnly/Strict cookie and session omits principal',
  'exact issuance retry recovers five-token wallet without double debit',
  'server rejects browser-supplied principal and invalid CSRF',
  'five resources delivered and sixth admission denied',
  'confirmed logout revokes session and disposes tab wallet',
  'alias account shares server principal and cannot refill quota',
  'live container logs are free of canary secrets and principals',
  'Nginx disables access logs and restricts error log to /dev/null emerg',
  'operator metrics reconcile counts and contain zero canary markers',
  'Redis holds only expected guard and 5 spend keys/values with no canary markers',
  'shutdown container logs after stop are free of canary secrets and principals',
  'quiescent SQLite ledger enforces 0700/0600, 1 grant/5 allocated, and no plaintext voucher/code/token',
  'confirmed fencing and verified fixture volume cleanup',
];

const exact=(v,fields)=>{assert.ok(v&&typeof v==='object'&&!Array.isArray(v));assert.deepEqual(Object.keys(v).sort(),[...fields].sort());};
const integer=n=>assert.ok(Number.isSafeInteger(n)&&n>=0);
const hex=(s,n)=>assert.ok(typeof s==='string'&&new RegExp(`^[a-f0-9]{${n}}$`).test(s));

export function validateIntegrationReport(r,{requirePass=false}={}){
  exact(r,['schema','run','at','state','phase','reason','controller','sdk_bundle_hash','deployment','checks','metrics_observed','sink_audit','scope']);
  assert.equal(r.schema,'tf-f04-integration-sinks-1');
  hex(r.run,12);
  assert.equal(new Date(r.at).toISOString(),r.at);
  assert.ok(['PASS','FAILED','INCONCLUSIVE'].includes(r.state));
  assert.equal(typeof r.phase,'string');
  assert.ok(r.reason===null||typeof r.reason==='string');
  exact(r.controller,['commit','source_hash','source_scope','dirty']);
  hex(r.controller.commit,40);
  hex(r.controller.source_hash,64);
  assert.equal(typeof r.controller.source_scope,'string');
  assert.equal(typeof r.controller.dirty,'boolean');
  hex(r.sdk_bundle_hash,64);
  if(r.deployment!==null){
    exact(r.deployment,['commit','generation','images']);
    hex(r.deployment.commit,40);
    hex(r.deployment.generation,32);
    assert.deepEqual(r.deployment.images.map(i=>i.reference).sort(),['tokenforge-product:finals','tokenforge-product-redis:finals','tokenforge-product-tls:finals'].sort());
    for(const i of r.deployment.images){exact(i,['reference','id']);assert.match(i.id,/^sha256:[a-f0-9]{64}$/);}
  }
  assert.ok(Array.isArray(r.checks));
  for(const item of r.checks){exact(item,['name','passed']);assert.equal(typeof item.name,'string');assert.equal(item.passed,true);}
  if(r.metrics_observed!==null){
    exact(r.metrics_observed,['issuance_fresh_tokens_confirmed','issuance_cached_batches_returned','resource_success_responses_prepared','admission_denied','redis_keys','sqlite_allocations','sqlite_allocated_total','sqlite_grants']);
    for(const v of Object.values(r.metrics_observed))integer(v);
  }
  if(r.sink_audit!==null){
    exact(r.sink_audit,['live_logs_checked','shutdown_logs_checked','nginx_config_checked','metrics_socket_checked','redis_keys_and_values_checked','redis_guard_fields_valid','redis_spent_values_valid','quiescent_ledger_checked_after_stop','canary_markers_checked','canary_hits']);
    for(const k of ['live_logs_checked','shutdown_logs_checked','nginx_config_checked','metrics_socket_checked','redis_keys_and_values_checked','redis_guard_fields_valid','redis_spent_values_valid','quiescent_ledger_checked_after_stop'])assert.equal(typeof r.sink_audit[k],'boolean');
    integer(r.sink_audit.canary_markers_checked);
    integer(r.sink_audit.canary_hits);
  }
  assert.equal(typeof r.scope,'string');
  if(r.state==='PASS'||requirePass){
    assert.equal(r.state,'PASS');
    assert.equal(r.reason,null);
    assert.ok(r.deployment&&r.metrics_observed&&r.sink_audit);
    assert.deepEqual(r.checks.map(c=>c.name),expectedChecks);
    assert.equal(r.metrics_observed.issuance_fresh_tokens_confirmed,5);
    assert.equal(r.metrics_observed.issuance_cached_batches_returned,1);
    assert.equal(r.metrics_observed.resource_success_responses_prepared,5);
    assert.equal(r.metrics_observed.admission_denied,2);
    assert.equal(r.metrics_observed.redis_keys,6);
    assert.equal(r.metrics_observed.sqlite_allocations,1);
    assert.equal(r.metrics_observed.sqlite_allocated_total,5);
    assert.equal(r.metrics_observed.sqlite_grants,1);
    for(const k of ['live_logs_checked','shutdown_logs_checked','nginx_config_checked','metrics_socket_checked','redis_keys_and_values_checked','redis_guard_fields_valid','redis_spent_values_valid','quiescent_ledger_checked_after_stop'])assert.equal(r.sink_audit[k],true);
    assert.ok(r.sink_audit.canary_markers_checked>=8);
    assert.equal(r.sink_audit.canary_hits,0);
  }
  return r;
}

async function selfTest(){
  const at='2026-12-11T14:15:00.000Z';
  const sample={
    schema:'tf-f04-integration-sinks-1',run:'a'.repeat(12),at,state:'PASS',phase:'complete',reason:null,
    controller:{commit:'b'.repeat(40),source_hash:'c'.repeat(64),source_scope:'controller,sdk,protocol,contracts',dirty:false},
    sdk_bundle_hash:'d'.repeat(64),
    deployment:{commit:'e'.repeat(40),generation:'f'.repeat(32),images:['tokenforge-product:finals','tokenforge-product-tls:finals','tokenforge-product-redis:finals'].map(reference=>({reference,id:'sha256:'+'1'.repeat(64)}))},
    checks:expectedChecks.map(name=>({name,passed:true})),
    metrics_observed:{issuance_fresh_tokens_confirmed:5,issuance_cached_batches_returned:1,resource_success_responses_prepared:5,admission_denied:2,redis_keys:6,sqlite_allocations:1,sqlite_allocated_total:5,sqlite_grants:1},
    sink_audit:{live_logs_checked:true,shutdown_logs_checked:true,nginx_config_checked:true,metrics_socket_checked:true,redis_keys_and_values_checked:true,redis_guard_fields_valid:true,redis_spent_values_valid:true,quiescent_ledger_checked_after_stop:true,canary_markers_checked:10,canary_hits:0},
    scope:'synthetic self-test'
  };
  let n=0;
  const check=(name,ok)=>{assert.ok(ok,name);n++;};
  const refuses=(name,fn)=>{const v=structuredClone(sample);fn(v);assert.throws(()=>validateIntegrationReport(v,{requirePass:true}),undefined,name);n++;};
  check('valid PASS receipt accepted',validateIntegrationReport(sample,{requirePass:true})===sample);
  refuses('missing check refused',r=>r.checks.pop());
  refuses('canary hit refused',r=>r.sink_audit.canary_hits=1);
  refuses('missing metrics refused',r=>r.metrics_observed=null);
  refuses('missing sink audit refused',r=>r.sink_audit=null);
  refuses('failed receipt refused under requirePass',r=>{r.state='FAILED';r.reason='canary-detected';r.metrics_observed=null;});
  refuses('extra secret field refused',r=>r.cookie='synthetic');
  refuses('extra nested metrics field refused',r=>r.metrics_observed.principal='11'.repeat(16));
  refuses('extra nested controller field refused',r=>r.controller.extra='secret');
  const failed={...sample,state:'FAILED',phase:'live-sinks',reason:'canary-detected',metrics_observed:null,sink_audit:null,checks:sample.checks.slice(0,3)};
  check('incomplete FAILED receipt retained cleanly',validateIntegrationReport(failed).state==='FAILED');
  const dir=await mkdtemp(join(tmpdir(),'tokenforge-f04-verify-'));
  try{
    const json=JSON.stringify(sample,null,2)+'\n';
    await writeFile(dir+'/report.json',json);
    await writeFile(dir+'/report.sha256',createHash('sha256').update(json).digest('hex')+'\n');
    const raw=await readFile(dir+'/report.json','utf8');
    assert.equal(createHash('sha256').update(raw).digest('hex'),(await readFile(dir+'/report.sha256','utf8')).trim());
    n++;
    await writeFile(dir+'/report.json',json.replace('"dirty": false','"dirty": true'));
    assert.notEqual(createHash('sha256').update(await readFile(dir+'/report.json','utf8')).digest('hex'),(await readFile(dir+'/report.sha256','utf8')).trim());
    n++;
  }finally{await rm(dir,{recursive:true,force:true});}
  console.log(JSON.stringify({suite:'f04-integration-report-verifier',checks:n,passed:true}));
}

if(process.argv[1]&&resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()){
  if(process.argv[2]==='--self-test'){await selfTest();}
  else{
    try{
      if(process.argv.length!==3||!process.argv[2].endsWith('.json'))throw Error('usage');
      const raw=await readFile(process.argv[2],'utf8');
      assert.ok(Buffer.byteLength(raw)<=65536);
      const r=validateIntegrationReport(JSON.parse(raw),{requirePass:true});
      const expected=(await readFile(process.argv[2].slice(0,-5)+'.sha256','utf8')).trim();
      assert.equal(createHash('sha256').update(raw).digest('hex'),expected);
      console.log(JSON.stringify({state:'PASS',run:r.run,checks:r.checks.length,scope:'checksum and invariant reconciliation; not third-party execution attestation'}));
    }catch{console.error('Integration receipt refused: schema, evidence, completion or checksum invalid.');process.exitCode=1;}
  }
}
