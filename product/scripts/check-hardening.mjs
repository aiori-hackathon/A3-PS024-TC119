import assert from 'node:assert/strict';
import {mkdir,writeFile,rename} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {harness,startRedis,docker,volume,cleanup,post,wallet,proof,sourceHash} from './check-lifecycle.mjs';
import * as c from '../web/src/protocol.ts';
let h,checks=0;const check=(name,ok)=>{assert.ok(ok,name);checks++;};
try{
 const initial=await sourceHash();await docker('volume','create',volume);await startRedis();h=await harness('hardening');
 check('explicit active authority',(await h.call({op:'admin',action:'activate'})).state==='ACTIVE');
 const p=await h.call({op:'policy'}),digest=await c.policyDigest(p);
 const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 const holder=c.b64(new Uint8Array(await crypto.subtle.exportKey('spki',key.publicKey)));
 const prepare={profile:c.spec.profile,policy_digest:digest,holder_key_spki_b64url:holder};
 const before=await h.call({op:'resources'});
 await h.call({op:'slow-open',count:4});const underSlow=await post(h,'PrepareRequest',prepare,'prepare');
 if(process.argv.includes('--slow-probe')){console.log(JSON.stringify({slow_clients:4,prepare_status:underSlow.status}));}
 else {
  check('four incomplete bodies cannot occupy crypto workers',underSlow.status===200);
  await h.call({op:'slow-release'});
  const peer=await h.call({op:'peer-test-open'});
  try {
   const probe=await docker('exec','--user','65534:65534',h.name,'/workspace/target/debug/examples/lifecycle-harness','peer-probe',peer.socket,peer.file);
   const observed=JSON.parse(probe.stdout);check('different UID connects but receives no admin result',observed.connected===true&&observed.reply_bytes===0);
  } finally {await h.call({op:'peer-test-close'});}
  check('unauthorized admin caused no lifecycle change',(await h.call({op:'admin',action:'status'})).state==='ACTIVE');
  await h.call({op:'slow-open',count:1,service:'issuer'});
  const w=await wallet(h,4);await h.call({op:'slow-release'});
  const proofs=[];for(const entry of w.entries)proofs.push(await proof(h,w,entry));
  const host=p.gateway_origin.slice(8),body=new TextDecoder().decode(c.encode('PrepareRequest',prepare));
  const request=(extra='',target='/v2/holder/prepare',payload=body,method='POST',authority=host)=>Buffer.from(`${method} ${target} HTTP/1.1\r\nHost: ${authority}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n${extra}\r\n${payload}`);
  const malformed=[
   request('',undefined,body,'POST','wrong.example'),request(`Host: ${host}\r\n`),request(`Content-Length: ${Buffer.byteLength(body)}\r\n`),request('Content-Length: 1\r\n'),
   request('Transfer-Encoding: chunked\r\n'),request('Cookie: session=forbidden\r\n'),request('Authorization: Bearer forbidden\r\n'),request('Proxy-Authorization: forbidden\r\n'),
   request('Forwarded: host=internal\r\n'),request('X-Forwarded-Host: internal\r\n'),request('Content-Encoding: gzip\r\n'),request('Expect: 100-continue\r\n'),
   request('Content-Type: text/plain\r\n'),request('', '/v2/holder/prepare?resource=private'),request('',`https://${host}/v2/holder/prepare`),request('', '/v2/private/resource'),
   request('', '/v2/holder/prepare',body,'GET'),request('', '/v2/holder/prepare',body,'TRACE'),request('',`${host}:443`,'','CONNECT'),
   request('',undefined,body+' '),request('',undefined,'null'),request('',undefined,'[]'),request('',undefined,'{}'),
   Buffer.from(`POST /v2/holder/prepare HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: 65537\r\n\r\n`),
   Buffer.concat([Buffer.from(`POST /v2/holder/prepare HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: 1\r\n\r\n`),Buffer.from([255])]),
   Buffer.from(`POST /v2/holder/prepare HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: -1\r\n\r\n`),
   Buffer.from(`POST /v2/holder/prepare HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: +2\r\n\r\n{}`),
   Buffer.from(`POST /v2/holder/prepare HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: 02\r\n\r\n{}`),
   Buffer.from(`POST /v2/holder/prepare HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: 2\r\n${Array.from({length:33},(_,i)=>`X-Test-${i}: x\r\n`).join('')}\r\n{}`),
   request('X-Large: '+'x'.repeat(9000)+'\r\n'),request('X-Invalid: a\0b\r\n'),request('',undefined,body).map((v,i)=>i===0?0:v),
  ];
  let httpCases=0;
  for(const service of ['gateway','issuer'])for(const [caseIndex,wire] of malformed.entries()){
   const bytes=service==='gateway'?wire:Buffer.from(wire.toString('binary').replaceAll(host,p.issuer_origin.slice(8)).replaceAll('/v2/holder/prepare','/v2/holder/issue'),'binary');
   const result=await h.call({op:'raw',service,hex:bytes.toString('hex')});
   check(`malformed HTTP cannot succeed service=${service} case=${caseIndex} status=${result.status}`,result.status===0||result.status>=400);httpCases++;
  }
  check('HTTP rejection never reaches origin',(await h.call({op:'stats'})).origin_arrivals===0);
  const original=c.unb64(holder,91),offCurve=Uint8Array.from(original),infinity=Uint8Array.from(original),wrongCurve=Uint8Array.from(original),badBits=Uint8Array.from(original);
  offCurve.fill(0,27);infinity.fill(0,26);wrongCurve[22]^=1;badBits[25]=1;
  for(const keyBytes of [offCurve,infinity,wrongCurve,badBits,Uint8Array.from([...original,0])]){
   const body=new TextDecoder().decode(c.canonical({...prepare,holder_key_spki_b64url:c.b64(keyBytes)}));
   check('malformed holder SPKI rejected',(await h.call({op:'gateway',path:'/v2/holder/prepare',body})).status===400);
  }
  const bad={...proofs[1],signature_b64url:c.b64(Uint8Array.from([...new Uint8Array(31),1,...new Uint8Array(31),1]))};
  for(const value of [bad,{...proofs[1],nonce:{...proofs[1].nonce,mac:'00'.repeat(32)}},{...proofs[1],signature_b64url:c.b64(new Uint8Array(64))}])
   check('bad crypto rejects before spend',(await post(h,'RedeemRequest',value,'redeem')).status>=400);
  const preMix=await h.call({op:'stats'});check('invalid proofs did not claim or forward',preMix.spends===0&&preMix.origin_arrivals===0);
  await h.call({op:'slow-open',count:8});
  check('honest owner works with eight slow peers',(await post(h,'RedeemRequest',proofs[0],'redeem')).status===200);
  const requests=Array.from({length:20},(_,i)=>({method:'POST',path:'/v2/holder/redeem',body:new TextDecoder().decode(c.encode('RedeemRequest',i<3?proofs[i+1]:bad))}));
  const mix=await h.call({op:'mix',requests});const honest=mix.statuses.slice(0,3).filter(s=>s===200).length;
  check('invalid mix never accepted',mix.statuses.slice(3).every(s=>s===403||s===503));
  check('all healthy-transport outcomes explicit',mix.statuses.every(s=>[200,403,503].includes(s)));
  const observed=await h.call({op:'stats'});check('origin agrees with actual honest successes',observed.origin_arrivals===honest+1&&observed.spends===honest+1);
  const during=await h.call({op:'resources'});check('socket growth bounded',during.fds<=before.fds+40);check('observed RSS growth bounded',during.rss_kib<=before.rss_kib+16384);
  await h.call({op:'slow-release'});const after=await h.call({op:'resources'});check('socket slots drain',after.fds<=before.fds+3);
  check('service remains usable after hostile batch',(await post(h,'PrepareRequest',prepare,'prepare')).status===200);
  check('fence succeeds after hostile batch',(await h.call({op:'admin',action:'fence'})).fence_complete===true);
  assert.equal(await sourceHash(),initial,'source changed during hardening run');
  const repo=fileURLToPath(new URL('../../',import.meta.url)),run=promisify(execFile);
  const source_commit=(await run('git',['rev-parse','HEAD'],{cwd:repo})).stdout.trim();
  const working_tree_dirty=Boolean((await run('git',['status','--porcelain','--','product'],{cwd:repo})).stdout.trim());
  const report={schema:'tf-hardening-1',state:'PASS',at:new Date().toISOString(),source_commit,working_tree_dirty,source_hash:initial,checks,http_cases:httpCases,slow_clients:8,mix:{attempts:20,invalid:17,invalid_accepted:0,honest:3,honest_delivered:honest,origin_arrivals:observed.origin_arrivals},resources:{before,during,after},scope:'controlled local HTTP/crypto/slow-body mix; not capacity, native TLS or an audit'};
  const dir=new URL('../evidence/',import.meta.url);await mkdir(dir,{recursive:true});const temp=new URL(`hardening-${randomBytes(8).toString('hex')}.tmp`,dir);await writeFile(temp,JSON.stringify(report,null,2)+'\n',{flag:'wx'});await rename(temp,new URL('hardening.json',dir));console.log(JSON.stringify(report));
 }
}finally{if(h)await h.stop().catch(()=>{});await cleanup();}
