import assert from'node:assert/strict';import{readFile}from'node:fs/promises';import{resolve,join}from'node:path';
import{fileHash}from'./benchmark-artifacts.mjs';import{summary,paired}from'./benchmark-stats.mjs';
const directory=process.argv[2];if(!directory)throw Error('usage: node product/scripts/verify-paired-benchmark.mjs DIRECTORY [--require-pass]');
const root=resolve(directory),manifest=JSON.parse(await readFile(join(root,'manifest.json'),'utf8'));
assert.deepEqual(manifest.files.map(x=>x.file).sort(),['report.json','report.md','paired-results.json'].sort());for(const f of manifest.files)assert.equal(await fileHash(join(root,f.file)),f.sha256);
const report=JSON.parse(await readFile(join(root,'report.json'),'utf8')),r=JSON.parse(await readFile(join(root,'paired-results.json'),'utf8'));
assert.equal(report.schema,'tf-paired-evidence-1');assert.deepEqual(report.results,r);assert.equal(report.clock.state,'PASS');assert.equal(report.clock.requested_seconds,300);assert.equal(report.clock.rollbacks.length,0);
assert.equal(r.schema,'tf-current-protocol-pairs-1');assert.equal(r.pairs.length,r.pilot?1:5);assert.equal(r.checks.length,12);assert.ok(r.checks.every(c=>c.passed===true));
const checkStats=(v,raw)=>{const s=summary(raw);for(const k of Object.keys(s))assert.deepEqual(v[k],s[k]);};
for(const [i,p]of r.pairs.entries()){
 assert.equal(p.index,i);assert.deepEqual(p.order,i%2?['rust','ts']:['ts','rust']);
 for(const stage of['issuance','retry'])for(const lane of['rust','ts']){assert.equal(p[stage][lane].count,r.pilot?2:10);checkStats(p[stage][lane],p[stage][lane].samples_ms);}
 assert.deepEqual(p.loads.map(l=>l.concurrency),[1,8]);
 for(const l of p.loads){let accepted=0;for(const lane of['rust','ts']){const v=l.lanes[lane],success=v.records.filter(x=>x.status===200);assert.equal(v.offered,v.records.length);assert.equal(v.accepted,success.length);accepted+=v.accepted;checkStats(v.successful_access_ms,success.map(x=>x.actual_ms));if(r.state==='PASS')assert.ok(v.accepted===v.offered&&!v.generator_limited);}
  const{before:a,after:b}=l.evidence;assert.equal(b.origin_arrivals-a.origin_arrivals,accepted);assert.equal(b.spends-a.spends,l.lanes.rust.accepted);assert.equal(b.reference_spends-a.reference_spends,l.lanes.ts.accepted);
 }
}
if(!r.pilot){const checkRatio=(key,a,b)=>{const expected={...paired(a,b),direction:'TS/Rust paired p50; current-protocol implementations in this fixture only'};assert.deepEqual(r[key],expected);};checkRatio('issuance_ratio',r.pairs.map(p=>p.issuance.ts.p50_ms),r.pairs.map(p=>p.issuance.rust.p50_ms));for(const c of[1,8])checkRatio('access_ratio_c'+c,r.pairs.map(p=>p.loads.find(l=>l.concurrency===c).lanes.ts.successful_access_ms.p50_ms),r.pairs.map(p=>p.loads.find(l=>l.concurrency===c).lanes.rust.successful_access_ms.p50_ms));}
console.log(JSON.stringify({verified:true,state:r.state,pilot:r.pilot,pairs:r.pairs.length,scope:'integrity and statistic reconciliation; not an independent attestation'}));
if(process.argv.includes('--require-pass')&&(r.pilot||r.state!=='PASS'))process.exitCode=2;
