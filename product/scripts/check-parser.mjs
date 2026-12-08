import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {randomBytes,createHash} from 'node:crypto';
import {promisify} from 'node:util';
import * as c from '../web/src/protocol.ts';
import {sourceHash} from './check-lifecycle.mjs';
const context=process.platform==='win32'?['--context','desktop-linux']:[];
const name=`tokenforge-parser-${randomBytes(8).toString('hex')}`;
const child=spawn('docker',[...context,'run','--rm','-i','--name',name,'--pull=never','--network=none','--read-only','--cpus','1','--memory','512m',
 '--mount',`type=bind,source=${fileURLToPath(new URL('../rust',import.meta.url))},target=/workspace,readonly`,
 'tokenforge-product-toolchain:rust-1.89.0','/workspace/target/debug/examples/parser-harness'],{stdio:['pipe','pipe','pipe']});
let pending,failure,stderr=0,checks=0,focus=0,mutations=0;
child.stderr.on('data',b=>{stderr+=b.length;});
const fail=e=>{failure??=e;if(pending){clearTimeout(pending.timer);pending.reject(failure);pending=undefined;}};
child.once('error',()=>fail(new Error('parser tool spawn failed')));child.stdin.on('error',()=>fail(new Error('parser tool input closed')));
child.once('close',code=>{if(code!==0||pending)fail(new Error(`parser tool closed ${code}; diagnostic bytes=${stderr}`));});
const lines=createInterface({input:child.stdout});lines.on('line',line=>{if(!pending)return;const p=pending;pending=undefined;clearTimeout(p.timer);try{p.resolve(JSON.parse(line));}catch{p.reject(new Error('invalid parser reply'));}});
function call(cases){if(failure)throw failure;return new Promise((resolve,reject)=>{assert.ok(!pending);pending={resolve,reject,timer:setTimeout(()=>fail(new Error('bounded parser deadline')),15000)};child.stdin.write(JSON.stringify({cases})+'\n');});}
const hash=b=>createHash('sha256').update(b).digest('hex');
const fixture=JSON.parse(await readFile(new URL('../fixtures/holder-v2-golden.json',import.meta.url),'utf8'));
const originals=Object.entries(fixture.messages).map(([kind,v])=>({kind,bytes:c.encode(kind,v)}));
let batch=[];
async function compare(kind,bytes,expected){
 let accepted=false;try{c.decode(kind,bytes);accepted=true;}catch{}
 if(expected!==undefined)assert.equal(accepted,expected,`TS focused case ${kind}`);
 batch.push({kind,wire:Buffer.from(bytes).toString('base64url'),accepted});
 if(batch.length===16||JSON.stringify(batch).length>60000)await flush();
}
async function flush(){if(!batch.length)return;const current=batch;batch=[];
 const result=await call(current.map(({kind,wire})=>({kind,wire})));
 assert.deepEqual(result.accepted,current.map(v=>v.accepted),'Rust/TS canonical parser disagreement');checks+=current.length;
}
try{
 const source_hash=await sourceHash();
 for(const {kind,bytes} of originals){
  const valid=Buffer.from(bytes);const object=structuredClone(fixture.messages[kind]);const key=Object.keys(object)[0];
  const missing=structuredClone(object);delete missing[key];
  const unknown={...object,unknown:true};
  const cases=[valid,Buffer.concat([valid,Buffer.from(' ')]),Buffer.concat([Buffer.from([239,187,191]),valid]),Buffer.from(JSON.stringify(missing)),Buffer.from(c.canonical(unknown)),
   Buffer.from('{"'+key+'":null,'+valid.toString().slice(1)),Buffer.from(valid.toString().replaceAll(':',': ')),Buffer.concat([valid,Buffer.from([255])]),Buffer.from('null'),Buffer.from('[]'),Buffer.from('{}'),Buffer.from('"not-an-object"')];
  for(let i=0;i<cases.length;i++){await compare(kind,cases[i],i===0);focus++;}
 }
 for(const bytes of [Buffer.alloc(65537,32),Buffer.from('['.repeat(150)+'0'+']'.repeat(150)),Buffer.from('{"n":9007199254740992}'),Buffer.from([0xff,0xfe])]){await compare('Error',bytes,false);focus++;}
 await flush();
 for(const initial of [0x51c21f,0xc0ffee]){
  let seed=initial;
  for(let i=0;i<10000;i++){
   seed=(Math.imul(seed,1664525)+1013904223)>>>0;const source=originals[seed%originals.length];let bytes=Buffer.from(source.bytes);
   seed=(Math.imul(seed,1664525)+1013904223)>>>0;const index=seed%bytes.length;
   switch((seed>>>16)%4){case 0:bytes[index]^=(seed>>>24)|1;break;case 1:bytes=Buffer.concat([bytes.subarray(0,index),bytes.subarray(index+1)]);break;case 2:bytes=Buffer.concat([bytes.subarray(0,index),Buffer.from([seed>>>24]),bytes.subarray(index)]);break;default:bytes=bytes.subarray(0,index);}
   await compare(source.kind,bytes);mutations++;
  }
 }await flush();
 const corpusRaw=await readFile(new URL('../fixtures/wycheproof/ecdsa_secp256r1_sha256_p1363_test.json',import.meta.url));
 const provenance=JSON.parse(await readFile(new URL('../fixtures/wycheproof/provenance.json',import.meta.url),'utf8'));
 assert.equal(hash(corpusRaw),provenance.sha256);const corpus=JSON.parse(corpusRaw);let vectors=0;
 for(const group of corpus.testGroups){
  const key=await crypto.subtle.importKey('spki',Buffer.from(group.publicKeyDer,'hex'),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  for(const test of group.tests){const sig=Buffer.from(test.sig,'hex');const accepted=sig.length===64&&await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,sig,Buffer.from(test.msg,'hex'));assert.equal(accepted,test.result==='valid',`public Wycheproof ${test.tcId}`);vectors++;}
 }assert.equal(vectors,262);assert.equal(await sourceHash(),source_hash,'source changed during parser campaign');
 const repo=fileURLToPath(new URL('../../',import.meta.url));const git=promisify(execFile);
 const source_commit=(await git('git',['rev-parse','HEAD'],{cwd:repo})).stdout.trim();
 const working_tree_dirty=Boolean((await git('git',['status','--porcelain','--','product'],{cwd:repo})).stdout.trim());
 const report={schema:'tf-parser-1',state:'PASS',at:new Date().toISOString(),source_commit,working_tree_dirty,source_hash,focused_cases:focus,mutations,parser_agreements:checks,wycheproof_webcrypto:vectors,corpus_sha256:provenance.sha256,seeds:[0x51c21f,0xc0ffee],scope:'canonical decoder differential and Node WebCrypto corpus; not authorization or browser/TLS proof'};
 const directory=new URL('../evidence/',import.meta.url);await mkdir(directory,{recursive:true});const out=new URL('parser.json',directory),temp=new URL(`parser-${randomBytes(8).toString('hex')}.tmp`,directory);await writeFile(temp,JSON.stringify(report,null,2)+'\n',{flag:'wx'});await rename(temp,out);
 console.log(JSON.stringify(report));
}finally{
 child.stdin.end();lines.close();
 await promisify(execFile)('docker',[...context,'rm','-f',name],{timeout:10000}).catch(()=>{});
}
