// Display an existing, complete local component receipt; never execute a scenario.
import {readFile,stat} from 'node:fs/promises';import {createHash} from 'node:crypto';import {join} from 'node:path';
const expected=[
 ['Holder proof checked before spend','healthy: invalid proof leaves original owner usable'],
 ['Cross-gateway nonce and redemption','healthy: nonce from A redeemed by B'],
 ['One shared concurrent winner','healthy: concurrent A/B one winner'],
 ['Reuse adds no origin arrival','healthy: refusal adds no origin arrival'],
 ['Exact issuer response recovery','healthy: durable identical response retained'],
 ['Both gateway drains and retirement','healthy: both gateway drains and durable retirement']
];
export async function readSecurityReceipt(directory){
 try{
  const path=join(directory,'two-gateways.json');if((await stat(path)).size>262144)return {recorded:false};const raw=await readFile(path);
  if(createHash('sha256').update(raw).digest('hex')!==(await readFile(join(directory,'two-gateways.sha256'),'utf8')).trim())return {recorded:false};
  const r=JSON.parse(raw);if(r.schema!=='tf-two-gateways-2'||r.status!=='PASS'||r.campaign_complete!==true||!/^[a-f0-9]{40}$/.test(r.git_head)||r.cases?.length!==9||r.cases.some(c=>c.status!=='PASS')||!Array.isArray(r.checks)||r.checks.length>512||!expected.every(([,name])=>r.checks.includes(name)))return {recorded:false};
  return {recorded:true,at:r.at,source_commit:r.git_head,scope:'recorded local component/UDS validation; not live browser actions or a formal audit',checks:expected.map(([name])=>name)};
 }catch{return {recorded:false};}
}
