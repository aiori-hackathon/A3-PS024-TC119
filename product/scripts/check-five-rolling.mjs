// Finite local acceptance of independent clocks on the real separated topology.
import assert from 'node:assert/strict';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {createHash} from 'node:crypto';import {setTimeout as sleep} from 'node:timers/promises';
import {FiveClientController} from './five-client-controller.mjs';
import {FiveClientRuntime} from './five-client-runtime.mjs';
import {root} from './separated-runtime.mjs';
const exec=promisify(execFile),report={schema:'tf-five-rolling-1',state:'INCONCLUSIVE',at:new Date().toISOString(),checks:[],scope:'local five SDK containers, shared proxy, two Rust gateways; finite rollover acceptance, no availability/SLO claim'};
const check=(name,ok)=>{assert.ok(ok,name);report.checks.push(name);};
const source=async()=>{const files=(await exec('rg',['--files','product/rust','product/web/src','product/contracts','product/scripts','product/control'],{cwd:root})).stdout.trim().split(/\r?\n/).map(p=>p.replaceAll('\\','/')).filter(p=>/\.(rs|lua|json|ts|mjs|js|html|css|toml|lock)$/.test(p)).sort();const h=createHash('sha256');for(const p of files){h.update(p+'\0');h.update(await readFile(root+p));}return h.digest('hex');};
const controller=new FiveClientController({runtimeFactory:()=>new FiveClientRuntime({rolling:true})});let stage='source';
async function act(action){controller.submit(action);await controller.job;await controller.diagnostics;const s=controller.snapshot();assert.equal(s.phase,'RUNNING');return s;}
try{
 report.source={commit:(await exec('git',['rev-parse','HEAD'],{cwd:root})).stdout.trim(),dirty:(await exec('git',['status','--porcelain','--','product'],{cwd:root})).stdout.trim()!=='',sha256:await source()};
 stage='start';await act({action:'start'});const r=controller.runtime,p=r.seed.policy,q=p.rolling;report.clocks={quota_period_ms:q.quota_period_ms,voucher_ttl_ms:q.voucher_ttl_ms,token_ttl_ms:q.token_ttl_ms,generation_ms:p.window_end_ms-p.window_start_ms};
 const identity=await r.serviceIdentity(),epochEnd=now=>q.quota_anchor_ms+(Math.floor((now-q.quota_anchor_ms)/q.quota_period_ms)+1)*q.quota_period_ms;
 // Avoid starting the first quota assertion just before its boundary.
 let remaining=epochEnd(Date.now())-Date.now();if(remaining<40000)await sleep(remaining+100);
 stage='first period';await act({action:'acquire',client:'A'});let s=await act({action:'access',client:'A',count:6});
 check('A delivers five and sixth has no token',s.clients[0].delivered===5&&s.clients[0].refused===1);
 s=await act({action:'acquire',client:'A'});check('same-period extra allowance denied',s.last==='ALLOWANCE_REFUSED');
 await act({action:'alias',client:'A'});s=await act({action:'acquire',client:'A'});check('alias does not reset same-principal allowance',s.last==='ALLOWANCE_REFUSED');
 s=await act({action:'acquire',client:'B'});check('honest B independent allowance',s.clients[1].available===5);
 const boundary=epochEnd(Date.now());report.boundary_ms=boundary;
 stage='automatic boundary';await sleep(Math.max(0,boundary-Date.now()+100));
 s=await act({action:'acquire',client:'A'});check('new allowance without restart or policy replacement',s.clients[0].available===5&&s.last==='ALLOWANCE_ACQUIRED');
 s=await act({action:'access',client:'B',count:1});check('previous-period token still delivers after quota rollover',s.clients[1].available===4&&s.clients[1].delivered===1);
 s=await act({action:'acquire',client:'B'});check('new quota overlaps existing valid wallet',s.clients[1].available===9);
 s=await act({action:'access',client:'B',count:6});check('old and new valid tokens deliver',s.clients[1].available===3&&s.clients[1].delivered===7);
 s=await act({action:'access',client:'A',count:1});check('new A allowance usable',s.clients[0].available===4&&s.clients[0].delivered===6);
 check('independent origin and spend counts agree',s.observation.origin_arrivals===13&&s.observation.origin_served===13&&s.observation.spends===13);
 check('common proxy exit retained',s.observation.common_egress===true);
 check('all backend process identities unchanged',await r.serviceIdentity()===identity);
 report.observed={clients:s.clients,counts:s.observation,authority:s.members.authority};
 check('source unchanged during run',await source()===report.source.sha256);report.state='PASS';
}catch(error){report.state='FAIL';report.failure={stage,reason:error.code==='ERR_ASSERTION'?'assertion-failed':'local-acceptance-unavailable'};report.diagnostic=controller.snapshot();delete report.diagnostic.csrf;}
finally{try{await controller.close();report.cleanup=controller.snapshot().cleanup;if(!report.cleanup.fence||!report.cleanup.removed){report.state='INCONCLUSIVE';report.failure={stage:'cleanup',reason:'not-confirmed'};}}catch{report.state='INCONCLUSIVE';report.failure={stage:'cleanup',reason:'not-confirmed'};}}
const dir=root+'product/evidence/five-rolling-'+Date.now();await mkdir(dir,{recursive:true});const body=JSON.stringify(report,null,2)+'\n';await writeFile(dir+'/report.json',body);await writeFile(dir+'/report.sha256',createHash('sha256').update(body).digest('hex')+'\n');
console.log(JSON.stringify({state:report.state,checks:report.checks.length,report:dir+'/report.json',failure:report.failure??null}));if(report.state!=='PASS')process.exitCode=1;