// Optional evaluation extension; numeric local operation IDs never leave the
// issuer/collector boundary. This module does not implement a storage backend.
import assert from 'node:assert/strict';
import {summary} from './benchmark-stats.mjs';
export const attributionSchema='tf-issuer-storage-attribution-1';
export const unmeasured=['full_http_handler_time','isolated_fsync_time','saturated_throughput','power_loss_durability'];
const exact=(o,keys)=>assert.deepEqual(Object.keys(o).sort(),keys.slice().sort());
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const stages=['registration_transaction','reservation_transaction','completion_transaction','completed_lookup','rsa_signing'];
export function validateRecord(record){
  exact(record,['schema','operation','phase','outcome','elapsed_us','queue_us','stages','dropped']);
  assert.equal(record.schema,'tf-issuer-stage-1');assert.ok(integer(record.operation)&&record.operation>0);
  assert.ok(['register','issue'].includes(record.phase));assert.ok(['ok','error'].includes(record.outcome));
  assert.ok(integer(record.elapsed_us)&&integer(record.dropped));assert.ok(record.queue_us===null||integer(record.queue_us));
  assert.ok(Array.isArray(record.stages)&&record.stages.length<=5);
  for(const span of record.stages){exact(span,['stage','outcome','elapsed_us']);assert.ok(stages.includes(span.stage));assert.ok(['ok','error','hit','empty'].includes(span.outcome));assert.ok(integer(span.elapsed_us));}
  return record;
}
export function summarizeAttribution(report){
  const records=report.instrumentation.records,register=records.filter(r=>r.phase==='register'),fresh=records.filter(r=>r.stages.some(s=>s.stage==='rsa_signing')),cached=records.filter(r=>r.stages.some(s=>s.stage==='completed_lookup'&&s.outcome==='hit'));
  const ms=xs=>summary(xs.map(x=>x/1000));
  const result={};for(const stage of stages)result[stage]=ms(records.flatMap(r=>r.stages.filter(s=>s.stage===stage).map(s=>s.elapsed_us)));
  result.register_core=ms(register.map(r=>r.elapsed_us));result.fresh_issue_core=ms(fresh.map(r=>r.elapsed_us));result.cached_issue_core=ms(cached.map(r=>r.elapsed_us));result.queue_wait=ms(records.map(r=>r.queue_us));
  // Paired stage sums from the same operation; never subtract percentiles.
  result.fresh_sql_transactions=ms(fresh.map(r=>r.stages.filter(s=>s.stage.endsWith('_transaction')).reduce((n,s)=>n+s.elapsed_us,0)));
  result.cached_retry_http=summary(report.samples.map(s=>s.cached_retry.duration_ms));
  return result;
}
export function validateAttribution(report){
  const a=report.instrumentation;
  exact(a,['schema','feature','binary_sha256','build','records','invalid','overflow','normal_binary_unchanged','summary']);
  assert.equal(a.schema,attributionSchema);assert.equal(a.feature,'storage-measurement');assert.match(a.binary_sha256,/^[a-f0-9]{64}$/);
  exact(a.build,['schema','rust_source_sha256','binary_sha256','toolchain_image','profile','normal_binary_sha256']);assert.equal(a.build.schema,'tf-storage-attribution-build-1');assert.match(a.build.rust_source_sha256,/^[a-f0-9]{64}$/);assert.equal(a.build.binary_sha256,a.binary_sha256);assert.equal(a.build.profile,'dev unoptimized; optional storage-measurement feature');assert.deepEqual(a.build.normal_binary_sha256,report.binary_sha256);assert.equal(a.build.toolchain_image,report.images['tokenforge-product-toolchain:rust-1.89.0']);
  assert.equal(typeof a.invalid,'boolean');assert.equal(typeof a.overflow,'boolean');assert.equal(typeof a.normal_binary_unchanged,'boolean');
  assert.ok(Array.isArray(a.records)&&a.records.length<=128);a.records.forEach(validateRecord);
  for(const s of report.samples){
    assert.ok(Array.isArray(s.issuer_operations)&&s.issuer_operations.length<=3&&s.issuer_operations.every(integer));
    const retry=s.cached_retry;if(retry===null){assert.notEqual(report.state,'PASS');continue;}
    exact(retry,['accepted','status','identical_response','reason','duration_ms']);
    assert.equal(typeof retry.accepted,'boolean');assert.equal(typeof retry.identical_response,'boolean');assert.ok(Number.isFinite(retry.duration_ms)&&retry.duration_ms>=0);
    assert.ok([null,'RETRY_UNCONFIRMED','RETRY_UNCERTAIN'].includes(retry.reason));assert.ok(retry.status===null||(Number.isInteger(retry.status)&&retry.status>=100&&retry.status<=599));
  }
  if(report.state!=='PASS')return;
  assert.equal(a.invalid,false);assert.equal(a.overflow,false);assert.equal(a.normal_binary_unchanged,true);assert.equal(a.records.length,45);
  a.records.forEach((r,i)=>{assert.equal(r.operation,i+1);assert.equal(r.dropped,0);assert.equal(r.outcome,'ok');assert.ok(integer(r.queue_us));assert.ok(r.stages.reduce((n,s)=>n+s.elapsed_us,0)<=r.elapsed_us+5);});
  for(const [i,s]of report.samples.entries()){
    assert.deepEqual(s.issuer_operations,[i*3+1,i*3+2,i*3+3]);const [registration,fresh,cached]=s.issuer_operations.map(id=>a.records[id-1]);
    const labels=r=>r.stages.map(s=>[s.stage,s.outcome]);
    assert.equal(registration.phase,'register');assert.equal(fresh.phase,'issue');assert.equal(cached.phase,'issue');
    assert.deepEqual(labels(registration),[['registration_transaction','ok']]);
    assert.deepEqual(labels(fresh),[['reservation_transaction','ok'],['completed_lookup','empty'],['rsa_signing','ok'],['completion_transaction','ok']]);
    assert.deepEqual(labels(cached),[['reservation_transaction','ok'],['completed_lookup','hit']]);
    assert.deepEqual({...s.cached_retry,duration_ms:0},{accepted:true,status:200,identical_response:true,reason:null,duration_ms:0});
    assert.ok((registration.elapsed_us+registration.queue_us)/1000<=s.measurement.http.find(h=>h.route==='/app/admit').duration_ms+2);
    assert.ok((fresh.elapsed_us+fresh.queue_us)/1000<=s.measurement.http.find(h=>h.route==='/v2/holder/issue').duration_ms+2);
    assert.ok((cached.elapsed_us+cached.queue_us)/1000<=s.cached_retry.duration_ms+2);
  }
  assert.deepEqual(a.summary,summarizeAttribution(report));
}
