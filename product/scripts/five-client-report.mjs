import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const phases=['baseline','paths','allowance-a','exhaust-a','refill-a','alias-a','client-b','client-c','client-d','client-e'];
const counts=[0,0,0,5,5,5,6,7,8,9];
const exact=(value,keys)=>assert.deepEqual(Object.keys(value).sort(),[...keys].sort());
const integer=value=>assert.ok(Number.isSafeInteger(value)&&value>=0);
export function validateFiveClientReport(r,{requirePass=false}={}){
  exact(r,['schema','at','state','source','topology','controls','routing','events','assertions','cleanup','failure']);
  assert.equal(r.schema,'tf-five-clients-1');assert.equal(new Date(r.at).toISOString(),r.at);
  assert.ok(['RUNNING','PASS','FAIL','INCONCLUSIVE'].includes(r.state));
  exact(r.source,['commit','hash','dirty','binaries']);assert.match(r.source.commit,/^[a-f0-9]{40}$/);assert.match(r.source.hash,/^[a-f0-9]{64}$/);
  assert.equal(typeof r.source.dirty,'boolean');exact(r.source.binaries,['admin','gateway','example-app','fixture']);
  for(const value of Object.values(r.source.binaries))assert.match(value,/^[a-f0-9]{64}$/);
  assert.ok(Array.isArray(r.events)&&r.events.length<=phases.length);
  for(const [i,e]of r.events.entries()){
    exact(e,['phase','origin_arrivals','origin_served','origin_active','spends']);assert.equal(e.phase,phases[i]);
    for(const key of ['origin_arrivals','origin_served','origin_active','spends'])integer(e[key]);
  }
  assert.ok(Array.isArray(r.assertions)&&r.assertions.every(v=>typeof v==='string'&&v.length<160));
  exact(r.topology,['clients','client_networks','proxies','gateways','separate_roles','direct_blocked','proxy_client_peers','common_egress']);
  for(const k of ['clients','client_networks','proxies','gateways','direct_blocked','proxy_client_peers'])integer(r.topology[k]);
  for(const k of ['separate_roles','common_egress'])assert.equal(typeof r.topology[k],'boolean');
  exact(r.controls,['route_all','proxy_outage','proxy_resume','unexpected_target','wrong_ca','wrong_sni','preflight','a_refill','alias_refill','anonymous_credentials']);
  for(const value of Object.values(r.controls))assert.equal(typeof value,'boolean');
  exact(r.routing,['a','b','cross_gateway_reads']);for(const value of Object.values(r.routing))integer(value);
  exact(r.cleanup,['fence','resources_removed']);for(const value of Object.values(r.cleanup))assert.equal(typeof value,'boolean');
  assert.ok(r.failure===null||(typeof r.failure==='string'&&r.failure.length<=160));
  if(r.state==='PASS'||requirePass){
    assert.equal(r.state,'PASS');assert.equal(r.failure,null);assert.equal(r.events.length,phases.length);
    assert.deepEqual(r.topology,{clients:5,client_networks:5,proxies:1,gateways:2,separate_roles:true,direct_blocked:5,proxy_client_peers:5,common_egress:true});
    assert.ok(Object.values(r.controls).every(Boolean));assert.ok(r.cleanup.fence&&r.cleanup.resources_removed);
    for(const [i,e]of r.events.entries()){assert.equal(e.origin_arrivals,counts[i]);assert.equal(e.origin_served,counts[i]);assert.equal(e.spends,counts[i]);assert.equal(e.origin_active,0);}
    assert.ok(r.routing.a>0&&r.routing.b>0&&r.routing.cross_gateway_reads>0);assert.equal(r.routing.a+r.routing.b,9);
  }
  return r;
}
const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export async function writeFiveClientReport(directory,r){
  validateFiveClientReport(r);await mkdir(directory,{recursive:true});const data=JSON.stringify(r,null,2)+'\n';
  const css='body{background:#071423;color:#edf7ff;font:18px system-ui;margin:4vw}main{max-width:1100px;margin:auto}table{border-collapse:collapse;width:100%}td,th{padding:12px;border-bottom:1px solid #345;text-align:left}small{color:#adc0d5}';
  const csp=createHash('sha256').update(css).digest('base64');
  const html=`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'sha256-${csp}';base-uri 'none';form-action 'none'"><title>TokenForge five-client evidence</title><style>${css}</style></head><body><main><h1>Five clients. One shared exit.</h1><p>A–E → shared CONNECT proxy → verified TLS → separate Rust gateways A/B → protected resource</p><p>Separate Rust issuer · durable allocation ledger · shared replay Redis</p><h2>${escape(r.state)}</h2><table><tr><th>Observed phase</th><th>Origin arrivals</th><th>Resource handling</th><th>Spends</th></tr>${r.events.map(e=>`<tr><td>${escape(e.phase)}</td><td>${e.origin_arrivals}</td><td>${e.origin_served}</td><td>${e.spends}</td></tr>`).join('')}</table><p>Accepted responses routed through gateway A: ${r.routing.a}; B: ${r.routing.b}. Cross-gateway reads: ${r.routing.cross_gateway_reads}.</p><small>${escape(r.at)} · source ${r.source.commit}<br>Recorded local container/Node-SDK evidence. Native-browser CORS, public VPNs and HA are outside this receipt. Routing labels come from Nginx's actual upstream socket; independent origin and Redis observations are reconciled separately. Raw client addresses and credentials are not exported.</small></main></body></html>`;
  for(const [name,body]of [['report.json',data],['report.sha256',createHash('sha256').update(data).digest('hex')+'\n'],['index.html',html]]){
    await writeFile(directory+'/'+name+'.tmp',body,{mode:0o600});await rename(directory+'/'+name+'.tmp',directory+'/'+name);
  }
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  try{const path=process.argv[2];assert.ok(path?.endsWith('/report.json')||path?.endsWith('\\report.json'));
    const raw=await readFile(path,'utf8');assert.ok(Buffer.byteLength(raw)<=65536);
    validateFiveClientReport(JSON.parse(raw),{requirePass:true});
    assert.equal(createHash('sha256').update(raw).digest('hex'),(await readFile(path.slice(0,-5)+'.sha256','utf8')).trim());console.log('Five-client receipt PASS; checksum matches');
  }catch{console.error('Five-client receipt refused');process.exitCode=1;}
}
