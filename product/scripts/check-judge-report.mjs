import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateReport,renderReport,writeReport} from './judge-report.mjs';
import {policiesEqual,signProof} from './judge-actor.mjs';
import * as c from '../web/src/protocol.ts';

const exec=promisify(execFile);
const at='2026-12-11T10:00:00.000Z',authority='a'.repeat(64),snap=n=>({at,spends:n,origin:n,authority});
const event=(name,before,after,status,code,resource=false)=>({name,state:'PASS',http_status:status,code,resource,before:snap(before),after:snap(after),race:null});
const sample={schema:'tf-judge-demo-1',run:'a'.repeat(12),started:at,updated:at,state:'PASS',mode:'auto',
  controller:{commit:'b'.repeat(40),source_hash:'c'.repeat(64),dirty:false},
  deployment:{commit:'d'.repeat(40),generation:'e'.repeat(32),images:['tokenforge-product:finals','tokenforge-product-tls:finals','tokenforge-product-redis:finals'].map(reference=>({reference,id:'sha256:'+'f'.repeat(64)}))},
  issued:5,events:[event('issuance',0,0,null,null),event('token-theft',0,0,403,'ACCESS_DENIED'),event('holder-substitution',0,0,403,'ACCESS_DENIED'),event('owner-redemption',0,1,200,null,true),event('request-replay',1,1,403,'ALREADY_SPENT')],
  cleanup:{state:'CONFIRMED',fence_acknowledged:true,resources_removed:true}};
let checks=0;const check=(name,test)=>{assert.ok(test,name);checks++;};

// Regression: policy comparison must compare canonical bytes rather than Uint8Array object identity.
const goldenPolicy=JSON.parse(await readFile(new URL('../fixtures/holder-v2-golden.json',import.meta.url),'utf8')).messages.Policy;
const reorderedPolicy=Object.fromEntries(Object.entries(goldenPolicy).reverse());
check('canonical returns distinct Uint8Array instances',c.canonical(goldenPolicy)!==c.canonical(reorderedPolicy));
check('policiesEqual accepts identical canonical policies with distinct key order',policiesEqual(goldenPolicy,reorderedPolicy));
check('policiesEqual rejects changed quota',!policiesEqual(goldenPolicy,{...goldenPolicy,quota:goldenPolicy.quota+1}));
check('policiesEqual rejects changed generation',!policiesEqual(goldenPolicy,{...goldenPolicy,generation_id:'0'.repeat(32)}));
check('policiesEqual rejects changed window',!policiesEqual(goldenPolicy,{...goldenPolicy,window_end_ms:goldenPolicy.window_end_ms+1}));
check('policiesEqual rejects changed origin',!policiesEqual(goldenPolicy,{...goldenPolicy,issuer_origin:'https://other.localhost:8443'}));

// Regression: signProof signs with a nonextractable P-256 private CryptoKey directly.
const kp=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
const sampleBytes=new TextEncoder().encode('tokenforge-proof-regression');
const sigB64=await signProof(kp.privateKey,sampleBytes);
check('signProof produces verifiable 64-byte P1363 signature',await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},kp.publicKey,c.unb64(sigB64,64),sampleBytes));

check('valid sequence accepted',validateReport(sample,{requirePass:true})===sample);
const refuses=(name,change)=>{const v=structuredClone(sample);change(v);assert.throws(()=>validateReport(v,{requirePass:true}),undefined,name);checks++;};
refuses('missing before observer never becomes zero',r=>r.events[1].before=null);
refuses('missing after observer never becomes zero',r=>r.events[1].after=null);
refuses('missing deployment cannot yield PASS',r=>r.deployment=null);
refuses('zero issued tokens cannot yield PASS',r=>r.issued=0);
refuses('unknown observation cannot pass',r=>r.events[1].state='UNKNOWN');
refuses('attacker spend invalidates theft result',r=>r.events[1].after.spends=1);
refuses('attacker origin delivery invalidates theft result',r=>r.events[1].after.origin=1);
refuses('holder substitution cannot return ALREADY_SPENT',r=>r.events[2].code='ALREADY_SPENT');
refuses('holder substitution cannot return 200',r=>{r.events[2].http_status=200;r.events[2].code=null;});
refuses('owner success needs origin evidence',r=>r.events[3].after.origin=0);
refuses('owner success needs spend evidence',r=>r.events[3].after.spends=0);
refuses('owner success requires delivered resource flag',r=>r.events[3].resource=false);
refuses('owner failure cannot pass',r=>{r.events[3].http_status=503;r.events[3].code='BUSY';r.events[3].resource=false;});
refuses('expired replay cannot pass as replay protection',r=>r.events[4].code='EXPIRED');
refuses('proof rejection cannot pass as replay protection',r=>r.events[4].code='ACCESS_DENIED');
refuses('replay returning 200 cannot pass',r=>{r.events[4].http_status=200;r.events[4].code=null;r.events[4].resource=true;});
refuses('replay may not add another delivery',r=>r.events[4].after.origin=2);
refuses('authority restart invalidates attribution',r=>r.events[3].after.authority='0'.repeat(64));
refuses('unrelated traffic between phases invalidates attribution',r=>r.events[3].before.origin=1);
refuses('incomplete steps cannot pass',r=>r.events.pop());
refuses('failed fencing cannot yield accepted final receipt',r=>r.cleanup.fence_acknowledged=false);
refuses('unremoved fixture cannot yield accepted receipt',r=>r.cleanup.resources_removed=false);
refuses('actor death cannot be a green receipt',r=>{r.state='FAILED';r.events[1].state='UNKNOWN';});
refuses('unexpected token field refused',r=>r.events[1].token_b64url='synthetic');
refuses('unexpected nested controller field refused',r=>r.controller.extra='secret');
refuses('unexpected nested snapshot field refused',r=>r.events[1].before.nonce='secret');
refuses('unexpected nested cleanup field refused',r=>r.cleanup.voucher='secret');
refuses('HTML injection refused by allowlisted labels',r=>r.events[1].code='<script>');
refuses('arbitrary secret-bearing error refused',r=>r.failure='sensitive transport data');
const raced=structuredClone(sample);raced.events.push({...event('copied-proof-race',1,2,null,null,true),race:{attempts:20,accepted:1,replays:3,busy:16}});
check('race distinguishes replays and BUSY',validateReport(raced,{requirePass:true})===raced);
assert.throws(()=>validateReport({...raced,events:[...sample.events,{...raced.events[5],race:{attempts:20,accepted:0,replays:4,busy:16}}]}));checks++;
assert.throws(()=>validateReport({...raced,events:[...sample.events,{...raced.events[5],race:{attempts:20,accepted:1,replays:3,busy:15}}]}));checks++;
assert.throws(()=>validateReport({...raced,events:[...sample.events,{...raced.events[5],after:snap(1)}]}));checks++;
const unknown=structuredClone(sample);unknown.state='INCONCLUSIVE';unknown.events=unknown.events.slice(0,2);unknown.events[1]={...unknown.events[1],state:'UNKNOWN',before:null,after:null};unknown.cleanup={state:'UNCONFIRMED',fence_acknowledged:false,resources_removed:false};
check('unknown retained honestly',validateReport(unknown).state==='INCONCLUSIVE');
check('unknown viewer says Unavailable',renderReport(unknown).includes('Unavailable'));
const running=structuredClone(sample);running.state='RUNNING';running.cleanup={state:'PENDING',fence_acknowledged:false,resources_removed:false};
check('running viewer refreshes and says running',renderReport(running).includes('<meta http-equiv="refresh" content="2">')&&renderReport(running).includes('Demonstration running'));
const failedView=structuredClone(sample);failedView.state='FAILED';failedView.events=failedView.events.slice(0,1);failedView.events[0]={...failedView.events[0],state:'FAILED',after:null};
check('failed viewer stops refresh and says stopped receipt',!renderReport(failedView).includes('http-equiv="refresh"')&&renderReport(failedView).includes('Stopped receipt; this is recorded evidence, not a live service status.'));
check('completed viewer labelled recorded',!renderReport(sample).includes('http-equiv="refresh"')&&renderReport(sample).includes('Completed receipt; this is recorded evidence, not a live service status.'));
check('HTML has no scripts or network resource tags',!/<script|<iframe|<img|<link/i.test(renderReport(sample)));
const reportScript=fileURLToPath(new URL('./judge-report.mjs',import.meta.url));
const failedArtifact=fileURLToPath(new URL('../evidence/judge-d5e72389b9e5/report.json',import.meta.url));
await assert.rejects(()=>exec(process.execPath,[reportScript,failedArtifact]));checks++;
const directory=await mkdtemp(join(tmpdir(),'tokenforge-judge-report-'));
try{await writeReport(directory,sample);const prior=await readFile(directory+'/report.json','utf8');
  const html=await readFile(directory+'/index.html','utf8');
  const sensitive=/(?:token_b64url|signature_b64url|voucher_b64url|private_key|access_code|cookie|secret|proof_body)/i;
  check('exported JSON/HTML contain no sensitive field names',!sensitive.test(prior)&&!sensitive.test(html));
  const verifiedCli=await exec(process.execPath,[reportScript,directory+'/report.json']);
  check('judge-report CLI verifies valid receipt',JSON.parse(verifiedCli.stdout).state==='PASS');
  const bad=structuredClone(sample);bad.events[4].code='EXPIRED';await assert.rejects(()=>writeReport(directory,bad));checks++;
  check('invalid write preserves accepted snapshot',await readFile(directory+'/report.json','utf8')===prior);
  await writeFile(directory+'/report.json',prior.replace('"dirty": false','"dirty": true'));
  await assert.rejects(()=>exec(process.execPath,[reportScript,directory+'/report.json']));checks++;
}finally{await rm(directory,{recursive:true,force:true});}
console.log(JSON.stringify({suite:'judge-evidence-invariants',checks,passed:true,scope:'synthetic receipt invariants and policy regression; real execution verified separately'}));
