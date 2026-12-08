// Verify local evidence integrity and recompute reported primitive statistics.
import assert from'node:assert/strict';import{readFile}from'node:fs/promises';import{resolve,join}from'node:path';import{createHash}from'node:crypto';
import{summary,paired}from'./benchmark-stats.mjs';
const directory=process.argv[2];if(!directory)throw Error('usage: node product/scripts/verify-benchmark.mjs DIRECTORY [--require-pass]');
const root=resolve(directory),manifest=JSON.parse(await readFile(join(root,'manifest.json'),'utf8'));
assert.equal(manifest.schema,'tf-benchmark-manifest-1');
assert.deepEqual(manifest.files.map(f=>f.file).sort(),['clock.json','pilot.json','frozen-plan.json','results.json','report.json','report.md'].sort());
for(const file of manifest.files){assert.match(file.sha256,/^[a-f0-9]{64}$/);const bytes=await readFile(join(root,file.file));assert.equal(createHash('sha256').update(bytes).digest('hex'),file.sha256,'artifact hash mismatch');}
const raw=await readFile(join(root,'report.json'),'utf8'),report=JSON.parse(raw),results=JSON.parse(await readFile(join(root,'results.json'),'utf8'));
assert.equal(report.schema,'tf-benchmark-evidence-1');assert.deepEqual(report.results,results);assert.ok(['PASS','INCONCLUSIVE'].includes(results.state));
assert.deepEqual(report.clock,JSON.parse(await readFile(join(root,'clock.json'),'utf8')));
assert.equal(report.clock.state,report.clock.rollbacks.length?'FAIL':'PASS');
assert.ok(!/"(?:voucher_b64url|token_b64url|signature_b64url|holder_key_spki_b64url|admission_principal|blinded_requests_b64url|private_key)"\s*:/.test(raw),'forbidden credential field');
for(const value of Object.values(report.artifact.binaries))assert.match(value,/^[a-f0-9]{64}$/);
assert.deepEqual(report.artifact.binaries,report.build.binaries);assert.equal(report.artifact.rust_source_hash,report.build.rust_source_hash);
if(results.primitive){
 const p=results.primitive;assert.equal(p.pairs.length,5);
 for(const [i,pair]of p.pairs.entries()){
  assert.equal(pair.index,i);assert.deepEqual(pair.order,i%2?['rust','ts']:['ts','rust']);
  for(const stage of['verify','sign'])for(const impl of['ts','rust']){
   const v=pair[stage][impl],expected=summary(v.samples_ms),observed=Object.fromEntries(Object.keys(expected).map(k=>[k,v[k]]));
   assert.equal(v.count,stage==='verify'?1000:50);assert.deepEqual(observed,expected,'statistic recomputation mismatch');
  }assert.equal(pair.sign.ts.response_digest,pair.sign.rust.response_digest);
 }
 for(const stage of['verify','sign'])assert.deepEqual(p[stage+'_ratio'],paired(p.pairs.map(x=>x[stage].ts.p50_ms),p.pairs.map(x=>x[stage].rust.p50_ms)));
}
if(report.clock.state==='FAIL'){assert.equal(results.state,'INCONCLUSIVE');assert.equal(results.batches.length,0);assert.equal(results.hostile,null);}
for(const b of results.batches){
 assert.equal(b.records.length,b.prepared);assert.equal(b.accepted,b.records.filter(x=>x.status===200).length);assert.equal(b.evidence.origin_arrivals,b.accepted);assert.equal(b.evidence.spends,b.accepted);
 assert.deepEqual(b.successful_access_ms,summary(b.records.filter(x=>x.status===200).map(x=>x.actual_ms)));
 if(results.state==='PASS')assert.ok(b.complete&&!b.generator_limited);
}
console.log(JSON.stringify({verified:true,state:results.state,primitive_pairs:results.primitive?.pairs.length??0,scored_batches:results.batches.length,scope:'file integrity and statistic reconciliation; not a signed attestation or independent workload execution'}));
if(process.argv.includes('--require-pass')&&results.state!=='PASS')process.exitCode=2;
