// Evaluation receipt checks. This does not implement an issuer storage backend.
import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import contract from '../contracts/issuer-storage-evaluation-1.json' with {type:'json'};
import {clientStages} from './demo-events.mjs';
import {epochId} from '../web/src/protocol.ts';
import {summary} from './benchmark-stats.mjs';
import {attributionSchema,unmeasured,validateAttribution} from './issuer-storage-attribution.mjs';
const finite=n=>Number.isFinite(n)&&n>=0;
const exact=(o,keys)=>assert.deepEqual(Object.keys(o).sort(),keys.slice().sort());
export async function validatePilot(report,{requirePass=false}={}){
  const rootKeys=new Set(['schema','contract','profile','state','scored_comparison','at','samples','rounds','unmeasured','source','machine','binary_sha256','images','actor_bundle_sha256','policy','clocks','issuer_limits','issuer_cgroup_before','issuer_cgroup_after','driver_cpu','measured_span_ms','identities_unchanged','common_egress','ledger','source_unchanged','summary','cleanup','elapsed_ms','failure']);
  const attribution=report.schema===attributionSchema;if(attribution)rootKeys.add('instrumentation');
  assert.ok(Object.keys(report).every(k=>rootKeys.has(k)));
  const scan=(v,depth=0)=>{assert.ok(depth<=12);if(v&&typeof v==='object')for(const [key,item]of Object.entries(v)){assert.ok(!/token_b64|private_key|cookie|voucher_b64|nonce_b64|admission_principal|authorization|password|secret/i.test(key));scan(item,depth+1);}};scan(report);
  assert.ok(['tf-issuer-storage-pilot-1',attributionSchema].includes(report.schema));assert.equal(report.contract,contract.version);
  assert.ok(['PASS','FAIL','INCONCLUSIVE'].includes(report.state));assert.ok(Array.isArray(report.samples)&&report.samples.length<=15);
  assert.equal(report.profile,'S');assert.equal(report.scored_comparison,false);
  for(const sample of report.samples){
    exact(sample,['round','client','measurement','control_delivered',...(attribution?['cached_retry','issuer_operations']:[])]);assert.ok(contract.pilot.clients.includes(sample.client));assert.ok([1,2,3].includes(sample.round));
    const m=sample.measurement;if(m===null){assert.notEqual(report.state,'PASS');continue;}exact(m,['accepted','count','reason','duration_ms','http','milestones','quota_epoch_id','overflow','cpu_user_us','cpu_system_us','rss_after_bytes']);
    assert.equal(typeof m.accepted,'boolean');assert.equal(typeof sample.control_delivered,'boolean');assert.ok(finite(m.duration_ms));assert.ok(Number.isInteger(m.count)&&m.count>=0&&m.count<=5);
    assert.ok([null,'ADMISSION_DENIED','EXPIRED','TRANSPORT_UNCERTAIN','ACQUISITION_UNCERTAIN','ACQUISITION_UNCONFIRMED'].includes(m.reason));
    assert.equal(typeof m.overflow,'boolean');assert.ok(m.http.length<=12&&m.milestones.length<=32);
    assert.ok([m.cpu_user_us,m.cpu_system_us,m.rss_after_bytes].every(n=>Number.isSafeInteger(n)&&n>=0));
    for(const row of m.http){exact(row,['route','status','duration_ms','outcome']);assert.ok(['/v2/holder/prepare','/app/admit','/v2/holder/issue','other'].includes(row.route));assert.ok(finite(row.duration_ms));assert.ok(row.status===null||(Number.isInteger(row.status)&&row.status>=100&&row.status<=599));assert.ok(['offered','response-ok','response-refused','transport-uncertain'].includes(row.outcome));}
    for(const row of m.milestones){exact(row,['stage','elapsed_ms']);assert.ok(clientStages.has(row.stage)&&finite(row.elapsed_ms)&&row.elapsed_ms<=m.duration_ms+1);}
  }
  const omitted=report.unmeasured;
  assert.deepEqual(omitted,attribution?unmeasured:contract.unmeasured_in_initial_pilot);
  if(attribution)validateAttribution(report);
  if(report.state==='PASS'){
    assert.equal(report.source.dirty,false);assert.match(report.source.commit,/^[a-f0-9]{40}$/);assert.match(report.source.sha256,/^[a-f0-9]{64}$/);
    exact(report.binary_sha256,['admin','issuer','gateway','example-app']);assert.ok(Object.values(report.binary_sha256).every(x=>/^[a-f0-9]{64}$/.test(x)));
    assert.equal(Object.keys(report.images).length,5);assert.ok(Object.values(report.images).every(x=>/^sha256:[a-f0-9]{64}$/.test(x)));assert.match(report.actor_bundle_sha256,/^[a-f0-9]{64}$/);
    assert.equal(report.machine.docker_os,'linux');assert.ok(report.machine.docker_cpus>0&&report.machine.docker_memory_bytes>0);assert.deepEqual(report.issuer_limits,{memory_bytes:536870912,pids_limit:128,cgroup_namespace:'private'});
    exact(report.policy,['service_id','policy_digest','generation_id']);assert.match(report.policy.policy_digest,/^[a-f0-9]{64}$/);assert.match(report.policy.generation_id,/^[a-f0-9]{32}$/);
    assert.equal(report.samples.length,15);assert.equal(report.rounds.length,3);assert.equal(report.cleanup.fence,true);assert.equal(report.cleanup.removed,true);
    assert.equal(report.identities_unchanged,true);assert.equal(report.common_egress,true);assert.equal(report.source_unchanged,true);
    assert.ok(finite(report.elapsed_ms)&&report.elapsed_ms<=contract.pilot.maximum_run_ms);
    for(let i=0;i<3;i++){
      const round=report.rounds[i];assert.equal(round.round,i+1);assert.equal(round.end_ms-round.start_ms,60000);
      if(i)assert.equal(round.start_ms,report.rounds[i-1].end_ms);
      const samples=report.samples.filter(s=>s.round===i+1);assert.deepEqual(samples.map(s=>s.client).sort(),contract.pilot.clients);
      for(const s of samples){const m=s.measurement;assert.equal(m.accepted,true);assert.equal(m.count,5);assert.equal(m.reason,null);assert.equal(m.overflow,false);assert.equal(s.control_delivered,true);assert.equal(m.quota_epoch_id,await epochId(report.policy.service_id,round.start_ms,round.end_ms));assert.equal(m.http.length,7);assert.equal(m.http.filter(r=>r.route==='/v2/holder/prepare').length,5);assert.equal(m.http.filter(r=>r.route==='/app/admit').length,1);assert.equal(m.http.filter(r=>r.route==='/v2/holder/issue').length,1);assert.ok(m.http.every(r=>r.status===200&&r.outcome==='response-ok'));assert.ok(m.http.reduce((a,r)=>a+r.duration_ms,0)<=m.duration_ms+2);}
      for(const key of ['origin_arrivals','origin_served','spends']){assert.equal(round.before[key],i*5);assert.equal(round.after[key],(i+1)*5);}assert.equal(round.after.origin_active,0);assert.equal(round.authority,'ACTIVE');
    }
    assert.deepEqual(report.ledger,{journal_mode:'wal',writer_synchronous_policy:'FULL (2)',writer_policy_evidence:'frozen-source-storage-rs-enforced',grants:15,allocated_tokens:75,grant_tokens:75,completed_operations:15,reserved_operations:0,allocation_rows:15,generation_rows:1});
    assert.equal(report.clocks.quota_period_ms,60000);assert.equal(report.clocks.voucher_ttl_ms,30000);assert.equal(report.clocks.token_ttl_ms,120000);assert.equal(report.clocks.generation_ms,3600000);
    assert.deepEqual(report.summary,{sdk_acquisition:summary(report.samples.map(s=>s.measurement.duration_ms)),prepare_http:summary(report.samples.flatMap(s=>s.measurement.http.filter(h=>h.route==='/v2/holder/prepare').map(h=>h.duration_ms))),admission_http:summary(report.samples.flatMap(s=>s.measurement.http.filter(h=>h.route==='/app/admit').map(h=>h.duration_ms))),issuance_http:summary(report.samples.flatMap(s=>s.measurement.http.filter(h=>h.route==='/v2/holder/issue').map(h=>h.duration_ms)))});
  }
  if(requirePass)assert.equal(report.state,'PASS');return report;
}
if(process.argv[1]?.replaceAll('\\','/').endsWith('/verify-issuer-storage-pilot.mjs')){
  const path=process.argv[2];if(!path)throw Error('Usage: node product/scripts/verify-issuer-storage-pilot.mjs FILE');
  const r=await validatePilot(JSON.parse(await readFile(path,'utf8')),{requirePass:process.argv.includes('--require-pass')});console.log(JSON.stringify({state:r.state,samples:r.samples.length,verified:true}));
}
