// Synthetic receipt regressions, never measured performance values.
import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import {validatePilot} from './verify-issuer-storage-pilot.mjs';
import {attributionSchema,unmeasured,summarizeAttribution,validateRecord} from './issuer-storage-attribution.mjs';
const report=JSON.parse(await readFile(new URL('../docs/t07-sqlite-pilot-receipt.json',import.meta.url),'utf8'));
report.schema=attributionSchema;report.unmeasured=unmeasured;
report.instrumentation={schema:attributionSchema,feature:'storage-measurement',binary_sha256:'a'.repeat(64),records:[],invalid:false,overflow:false,normal_binary_unchanged:true,summary:null};
report.instrumentation.build={schema:'tf-storage-attribution-build-1',rust_source_sha256:'a'.repeat(64),binary_sha256:'a'.repeat(64),toolchain_image:report.images['tokenforge-product-toolchain:rust-1.89.0'],profile:'dev unoptimized; optional storage-measurement feature',normal_binary_sha256:report.binary_sha256};
const span=(stage,outcome='ok')=>({stage,outcome,elapsed_us:100});
const record=(phase,spans)=>({schema:'tf-issuer-stage-1',operation:report.instrumentation.records.length+1,phase,outcome:'ok',elapsed_us:1000,queue_us:10,stages:spans,dropped:0});
for(const s of report.samples){
  const records=report.instrumentation.records;s.issuer_operations=[];
  for(const [phase,spans]of [['register',[span('registration_transaction')]],['issue',[span('reservation_transaction'),span('completed_lookup','empty'),span('rsa_signing'),span('completion_transaction')]],['issue',[span('reservation_transaction'),span('completed_lookup','hit')]]]){const row=record(phase,spans);records.push(row);s.issuer_operations.push(row.operation);}
  s.cached_retry={accepted:true,status:200,identical_response:true,reason:null,duration_ms:10};
}
report.instrumentation.summary=summarizeAttribution(report);let checks=0;
await validatePilot(report,{requirePass:true});checks++;
const reject=async change=>{const copy=structuredClone(report);change(copy);await assert.rejects(validatePilot(copy,{requirePass:true}));checks++;};
await reject(x=>x.instrumentation.records.pop());
await reject(x=>x.instrumentation.records[0].dropped=1);
await reject(x=>x.instrumentation.records[2].stages.push(span('rsa_signing')));
await reject(x=>x.instrumentation.records[1].stages.pop());
await reject(x=>x.instrumentation.records[0].queue_us=null);
await reject(x=>x.samples[0].cached_retry.identical_response=false);
await reject(x=>x.samples[0].issuer_operations=[1,2,4]);
await reject(x=>x.instrumentation.records[0].operation=2);
await reject(x=>x.instrumentation.records[1].elapsed_us=1);
await reject(x=>x.instrumentation.summary.rsa_signing.p95_ms=999);
await reject(x=>x.instrumentation.normal_binary_unchanged=false);
await reject(x=>x.instrumentation.records[0].private_key='forbidden');
const incomplete=structuredClone(report);incomplete.state='INCONCLUSIVE';incomplete.samples[0].cached_retry=null;incomplete.instrumentation.summary=null;await validatePilot(incomplete);checks++;
assert.throws(()=>validateRecord({...report.instrumentation.records[0],elapsed_us:-1}));checks++;
console.log(JSON.stringify({suite:'issuer-storage-attribution-verifier',checks,passed:true,synthetic:true}));
