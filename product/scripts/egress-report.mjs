import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {writeFile,readFile,rename,unlink} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assessPreflight} from './preflight.mjs';
const names=['topology','route-controls','shared-access','client-a-exhaustion','alias-refusal','client-b-independent'];
const expected=[0,0,0,5,5,6];
const exact=(o,fields)=>{assert.ok(o&&typeof o==='object'&&!Array.isArray(o));assert.deepEqual(Object.keys(o).sort(),[...fields].sort());};
const integer=n=>assert.ok(Number.isSafeInteger(n)&&n>=0);
export function validateEgress(r,{requirePass=false}={}){
  exact(r,['schema','run','at','state','controller','deployment','sdk_bundle_hash','topology','controls','events','preflight','cleanup']);
  assert.equal(r.schema,'tf-shared-egress-1');assert.match(r.run,/^[a-f0-9]{12}$/);assert.equal(new Date(r.at).toISOString(),r.at);assert.ok(['RUNNING','PASS','FAILED','INCONCLUSIVE'].includes(r.state));
  exact(r.controller,['commit','source_hash','dirty']);assert.match(r.controller.commit,/^[a-f0-9]{40}$/);assert.match(r.controller.source_hash,/^[a-f0-9]{64}$/);assert.equal(typeof r.controller.dirty,'boolean');assert.match(r.sdk_bundle_hash,/^[a-f0-9]{64}$/);
  if(r.deployment!==null){exact(r.deployment,['commit','images','generation']);assert.match(r.deployment.commit,/^[a-f0-9]{40}$/);assert.match(r.deployment.generation,/^[a-f0-9]{32}$/);
    assert.deepEqual(r.deployment.images.map(i=>i.reference).sort(),['tokenforge-product:finals','tokenforge-product-redis:finals','tokenforge-product-tls:finals'].sort());
    for(const i of r.deployment.images){exact(i,['reference','id']);assert.match(i.id,/^sha256:[a-f0-9]{64}$/);}}
  if(r.topology!==null){exact(r.topology,['isolated_clients','one_expected_proxy_peer','direct_tcp_blocked']);for(const v of Object.values(r.topology))assert.equal(typeof v,'boolean');}
  if(r.controls!==null){exact(r.controls,['proxy_outage_blocks_both','resume_restores_both','unexpected_target_refused','wrong_ca_refused','wrong_sni_refused','anonymous_credentials_absent','a_reallocation_refused','fresh_alias_refused']);for(const v of Object.values(r.controls))assert.equal(typeof v,'boolean');}
  assert.ok(Array.isArray(r.events)&&r.events.length<=names.length);
  for(let i=0;i<r.events.length;i++){const e=r.events[i];exact(e,['name','spends','deliveries','witness_connections','proxy_upstreams','authority']);assert.equal(e.name,names[i]);for(const k of ['spends','deliveries','witness_connections','proxy_upstreams'])integer(e[k]);assert.match(e.authority,/^[a-f0-9]{64}$/);
    if(i){assert.equal(e.authority,r.events[0].authority);assert.ok(e.witness_connections>=r.events[i-1].witness_connections);assert.ok(e.proxy_upstreams>=r.events[i-1].proxy_upstreams);}}
  if(r.preflight!==null){exact(r.preflight,['state','remaining_ms','storage','grant_usage','generation_usage']);assert.ok(['CHECKS_PASS_WITH_LIMITS','NOT_READY','UNAVAILABLE'].includes(r.preflight.state));integer(r.preflight.remaining_ms);assert.equal(r.preflight.grant_usage,'UNKNOWN');assert.equal(r.preflight.generation_usage,'UNKNOWN');
    exact(r.preflight.storage,['database','wal','shm','other','total','filesystem_free']);for(const v of Object.values(r.preflight.storage))integer(v);const s=r.preflight.storage;assert.equal(s.total,s.database+s.wal+s.shm+s.other);}
  exact(r.cleanup,['fence_acknowledged','resources_removed']);assert.equal(typeof r.cleanup.fence_acknowledged,'boolean');assert.equal(typeof r.cleanup.resources_removed,'boolean');
  if(r.state==='PASS'||requirePass){assert.equal(r.state,'PASS');assert.ok(r.deployment&&r.topology&&r.controls&&r.preflight);assert.ok(Object.values(r.topology).every(v=>v===true));assert.ok(Object.values(r.controls).every(v=>v===true));
    assert.equal(r.preflight.state,'CHECKS_PASS_WITH_LIMITS');assert.equal(r.cleanup.fence_acknowledged,true);assert.equal(r.cleanup.resources_removed,true);assert.equal(r.events.length,6);
    assert.equal(assessPreflight({active:true,remaining_ms:r.preflight.remaining_ms,storage:r.preflight.storage}),'CHECKS_PASS_WITH_LIMITS');
    for(let i=0;i<6;i++){assert.equal(r.events[i].spends,expected[i]);assert.equal(r.events[i].deliveries,expected[i]);}
    for(const i of [1,2,3,4,5]){assert.ok(r.events[i].witness_connections>r.events[i-1].witness_connections);assert.ok(r.events[i].proxy_upstreams>r.events[i-1].proxy_upstreams);}
  }return r;
}
export async function writeEgress(dir,report){validateEgress(report);const data=JSON.stringify(report,null,2)+'\n';
  const css='body{font:18px system-ui;background:#071423;color:#eaf5ff;padding:4vw}main{max-width:1100px;margin:auto}table{width:100%;border-collapse:collapse;background:#10243b}td,th{padding:14px;text-align:left;border-bottom:1px solid #31506a}small{line-height:1.8;color:#bad0e5}.PASS{color:#72e6b1}';
  const hash=createHash('sha256').update(css).digest('base64');
  const labels=['Two isolated clients, one proxy path','Proxy and TLS controls','Both clients connected through proxy','A uses all five admitted tokens','Fresh alias cannot refill A','B still receives its resource'];
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'"><title>TokenForge shared egress</title><style>${css}</style></head><body><main><h1>Same network exit. Independent allowances.</h1><h2 class="${report.state}">${report.state}</h2><p>Actual TypeScript SDK in isolated Node clients → fixed CONNECT proxy → TCP witness → verified TLS/Nginx → Rust gateway.</p><table><tr><th>Observed step</th><th>Spends</th><th>Origin deliveries</th><th>Witness connections</th></tr>${report.events.map((e,i)=>`<tr><td>${labels[i]}</td><td>${e.spends}</td><td>${e.deliveries}</td><td>${e.witness_connections}</td></tr>`).join('')}</table><small>Run ${report.run} · ${report.at}<br>Controller ${report.controller.commit}; service image build ${report.deployment?.commit??'unavailable'}<br>Recorded fixture evidence, not a live readiness indicator. The witness observes the proxy's common peer; Nginx observes the witness. No TLS interception. This is not native-browser proxy/CORS acceptance or a public VPN test.<br>Preflight: ${report.preflight?.state??'unavailable'}; grant/generation utilization UNKNOWN. No pruning or quota reset. File hashes are not independent attestations.</small></main></body></html>\n`;
  for(const [name,body] of [['report.json',data],['report.sha256',createHash('sha256').update(data).digest('hex')+'\n'],['index.html',html]]){
    const temporary=dir+'/'+name+'.'+randomBytes(6).toString('hex')+'.tmp';try{await writeFile(temporary,body,{mode:0o600,flag:'wx'});await rename(temporary,dir+'/'+name);}finally{await unlink(temporary).catch(()=>{});}}
}
if(process.argv[1]&&resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()){
  try{if(process.argv.length!==3||!process.argv[2].endsWith('.json'))throw Error('usage');const raw=await readFile(process.argv[2],'utf8');assert.ok(Buffer.byteLength(raw)<=65536);const report=validateEgress(JSON.parse(raw),{requirePass:true});assert.equal(createHash('sha256').update(raw).digest('hex'),(await readFile(process.argv[2].slice(0,-5)+'.sha256','utf8')).trim());console.log(JSON.stringify({state:'PASS',run:report.run,steps:report.events.length}));}
  catch{console.error('Shared-egress receipt refused: incomplete, invalid evidence or checksum.');process.exitCode=1;}
}
