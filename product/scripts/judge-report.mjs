import assert from 'node:assert/strict';
import {readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const names=['issuance','token-theft','holder-substitution','owner-redemption','request-replay','copied-proof-race'];
const states=['RUNNING','PASS','FAILED','INCONCLUSIVE'];
const exact=(v,fields)=>{assert.ok(v&&typeof v==='object'&&!Array.isArray(v));assert.deepEqual(Object.keys(v).sort(),[...fields].sort());};
const integer=n=>assert.ok(Number.isSafeInteger(n)&&n>=0);
const hex=(s,n)=>assert.ok(typeof s==='string'&&new RegExp(`^[a-f0-9]{${n}}$`).test(s));
const instant=s=>assert.ok(typeof s==='string'&&new Date(s).toISOString()===s);
function snapshot(o){exact(o,['at','spends','origin','authority']);instant(o.at);integer(o.spends);integer(o.origin);hex(o.authority,64);}
export function validateReport(r,{requirePass=false}={}){
  exact(r,['schema','run','started','updated','state','mode','controller','deployment','issued','events','cleanup']);
  assert.equal(r.schema,'tf-judge-demo-1');hex(r.run,12);instant(r.started);instant(r.updated);assert.ok(states.includes(r.state));assert.ok(['auto','interactive'].includes(r.mode));
  exact(r.controller,['commit','source_hash','dirty']);hex(r.controller.commit,40);hex(r.controller.source_hash,64);assert.equal(typeof r.controller.dirty,'boolean');
  if(r.deployment!==null){exact(r.deployment,['commit','images','generation']);hex(r.deployment.commit,40);hex(r.deployment.generation,32);
    assert.equal(r.deployment.images.length,3);const refs=['tokenforge-product:finals','tokenforge-product-tls:finals','tokenforge-product-redis:finals'];
    assert.deepEqual(r.deployment.images.map(i=>i.reference).sort(),refs.sort());
    for(const i of r.deployment.images){exact(i,['reference','id']);assert.match(i.id,/^sha256:[a-f0-9]{64}$/);}}
  integer(r.issued);assert.ok([0,5].includes(r.issued));
  exact(r.cleanup,['state','fence_acknowledged','resources_removed']);assert.ok(['PENDING','CONFIRMED','UNCONFIRMED'].includes(r.cleanup.state));
  assert.equal(typeof r.cleanup.fence_acknowledged,'boolean');assert.equal(typeof r.cleanup.resources_removed,'boolean');
  assert.ok(Array.isArray(r.events)&&r.events.length<=names.length);
  for(let i=0;i<r.events.length;i++){
    const e=r.events[i];exact(e,['name','state','http_status','code','resource','before','after','race']);assert.equal(e.name,names[i]);
    assert.ok(['PASS','FAILED','UNKNOWN'].includes(e.state));
    assert.ok(e.http_status===null||[200,400,403,422,500,502,503].includes(e.http_status));
    assert.ok(e.code===null||['ACCESS_DENIED','ALREADY_SPENT','BUSY','EXPIRED','GENERATION_RETIRED','DEPENDENCY_UNCERTAIN','INVALID_REQUEST'].includes(e.code));
    assert.equal(typeof e.resource,'boolean');if(e.before!==null)snapshot(e.before);if(e.after!==null)snapshot(e.after);
    if(e.race!==null){exact(e.race,['attempts','accepted','replays','busy']);for(const n of Object.values(e.race))integer(n);assert.equal(e.race.attempts,20);}
    if(e.state==='PASS'){
      assert.ok(r.deployment&&e.before&&e.after);assert.equal(e.before.authority,e.after.authority);
      if(i===0){assert.equal(e.before.spends,0);assert.equal(e.before.origin,0);assert.equal(r.issued,5);}
      else{const previous=r.events[i-1];assert.equal(previous.state,'PASS');for(const k of ['spends','origin','authority'])assert.equal(e.before[k],previous.after[k]);}
      const delivered=['owner-redemption','copied-proof-race'].includes(e.name)?1:0;
      assert.equal(e.after.spends-e.before.spends,delivered);assert.equal(e.after.origin-e.before.origin,delivered);
      if(e.name==='issuance'){assert.equal(e.http_status,null);assert.equal(e.code,null);assert.equal(e.resource,false);assert.equal(e.race,null);}
      if(['token-theft','holder-substitution'].includes(e.name)){assert.equal(e.http_status,403);assert.equal(e.code,'ACCESS_DENIED');assert.equal(e.resource,false);assert.equal(e.race,null);}
      if(e.name==='owner-redemption'){assert.equal(e.http_status,200);assert.equal(e.code,null);assert.equal(e.resource,true);assert.equal(e.race,null);}
      if(e.name==='request-replay'){assert.equal(e.http_status,403);assert.equal(e.code,'ALREADY_SPENT');assert.equal(e.resource,false);assert.equal(e.race,null);}
      if(e.name==='copied-proof-race'){assert.ok(e.race);assert.equal(e.race.accepted,1);assert.equal(e.race.accepted+e.race.replays+e.race.busy,20);assert.equal(e.http_status,null);assert.equal(e.code,null);assert.equal(e.resource,true);}
    }
  }
  if(r.state==='PASS'||requirePass){assert.equal(r.state,'PASS');assert.ok([5,6].includes(r.events.length));assert.ok(r.events.every(e=>e.state==='PASS'));
    assert.equal(r.cleanup.state,'CONFIRMED');assert.equal(r.cleanup.fence_acknowledged,true);assert.equal(r.cleanup.resources_removed,true);}
  return r;
}
const labels={'issuance':'Owner receives five blind-signed tokens','token-theft':'Thief copies an unused token: wrong signing key','holder-substitution':'Thief tries replacing the bound public key','owner-redemption':'Original owner receives the protected resource','request-replay':'Copied accepted request cannot redeem again','copied-proof-race':'20 concurrent copies: at most one accepted'};
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
export function renderReport(r){validateReport(r);const count=o=>o?`${o.spends} / ${o.origin}`:'Unavailable';
  const css=`body{background:#071423;color:#edf5ff;font:18px system-ui;margin:0;padding:4vw}main{max-width:1200px;margin:auto}h1{font-size:40px;margin-bottom:8px}p{color:#b4c8df}table{width:100%;border-collapse:collapse;background:#10243b}th,td{padding:16px;text-align:left;border-bottom:1px solid #29425b}th{color:#9bbedf}.PASS{color:#72e6b1}.FAILED{color:#ff8c8c}.UNKNOWN,.INCONCLUSIVE{color:#ffd389}small{display:block;line-height:1.8;color:#a2bdd5;margin-top:20px}code{overflow-wrap:anywhere}`;
  const styleHash=createHash('sha256').update(css).digest('base64');
  const statusNote=r.state==='RUNNING'?'Refreshes every two seconds; CLI controls the real steps.':`${r.state==='PASS'?'Completed receipt':'Stopped receipt'}; this is recorded evidence, not a live service status.`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${styleHash}'; base-uri 'none'; form-action 'none'"><title>TokenForge security demonstration</title>${r.state==='RUNNING'?'<meta http-equiv="refresh" content="2">':''}<style>${css}</style></head><body><main><h1>TokenForge · Proof before spend</h1><p>Real packaged Rust services over verified TLS · isolated Node/WebCrypto actors</p><h2 class="${r.state}">${r.state==='RUNNING'?'Demonstration running':r.state}</h2><table><thead><tr><th>Observed step</th><th>Result</th><th>HTTP / reason</th><th>Spends / deliveries<br>before → after</th></tr></thead><tbody>${r.events.map(e=>`<tr><td>${labels[e.name]}</td><td class="${e.state}">${e.state}</td><td>${escape(e.http_status??'—')} ${escape(e.code??'')}${e.race?` · ${e.race.accepted} accepted, ${e.race.replays} replays, ${e.race.busy} busy`:''}</td><td>${count(e.before)} → ${count(e.after)}</td></tr>`).join('')}</tbody></table><p>The thief has copied token bytes and public context, never the owner's private key. Independent Redis spends and protected-origin deliveries must agree.</p><small>Run ${r.run} · Updated ${r.updated} · ${statusNote}<br>Controller <code>${r.controller.commit}</code> · ${r.controller.dirty?'source changes present':'clean source'}<br>Actual service build <code>${r.deployment?.commit??'not available'}</code> · Cleanup ${r.cleanup.state}<br>This demonstrates token-only theft resistance and single redemption. It does not prevent malicious same-origin signing or guarantee the owner wins a copied valid-request race. Checksums provide integrity, not independent attestation.</small></main></body></html>\n`;
}
async function replace(path,data){const temp=path+'.'+randomBytes(6).toString('hex')+'.tmp';try{await writeFile(temp,data,{mode:0o600,flag:'wx'});await rename(temp,path);}finally{await unlink(temp).catch(()=>{});}}
export async function writeReport(directory,report){validateReport(report);const data=JSON.stringify(report,null,2)+'\n';
  await replace(directory+'/report.json',data);await replace(directory+'/report.sha256',createHash('sha256').update(data).digest('hex')+'\n');await replace(directory+'/index.html',renderReport(report));}
if(process.argv[1]&&fileURLToPath(import.meta.url).toLowerCase()===resolve(process.argv[1]).toLowerCase()){
  try{const args=process.argv.slice(2);if(args.length!==1||!args[0].endsWith('.json'))throw Error('usage');const raw=await readFile(args[0],'utf8');if(Buffer.byteLength(raw)>65536)throw Error('oversize');
    const report=validateReport(JSON.parse(raw),{requirePass:true});const expected=(await readFile(args[0].slice(0,-5)+'.sha256','utf8')).trim();assert.equal(createHash('sha256').update(raw).digest('hex'),expected);
    console.log(JSON.stringify({state:'PASS',run:report.run,steps:report.events.length,scope:'receipt invariants and checksum; not an independent execution attestation'}));
  }catch{console.error('Judge receipt refused: schema, evidence, completion or checksum invalid.');process.exitCode=1;}}
