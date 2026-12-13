// Finite acceptance of the supervised presentation features on local containers.
import assert from 'node:assert/strict';import {mkdir,writeFile,readFile} from 'node:fs/promises';import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {createHash} from 'node:crypto';
import {FiveClientController} from './five-client-controller.mjs';import {FiveClientRuntime} from './five-client-runtime.mjs';import {docker,root} from './separated-runtime.mjs';import {parseServiceEvent} from './demo-events.mjs';
const exec=promisify(execFile),report={schema:'tf-five-presentation-1',state:'INCONCLUSIVE',at:new Date().toISOString(),checks:[],scope:'controlled local wallet negative-proof check and real origin evidence; no extraction of third-party credentials or arbitrary targets'};
const controller=new FiveClientController({runtimeFactory:()=>new FiveClientRuntime({rolling:true})});let stage='source';
const check=(n,v)=>{assert.ok(v,n);report.checks.push(n);};
const sources=async()=>{const files=(await exec('rg',['--files','product/rust','product/scripts','product/contracts','product/control','product/web/src'],{cwd:root})).stdout.trim().split(/\r?\n/).map(p=>p.replaceAll('\\','/')).filter(p=>/\.(rs|mjs|ts|js|json|css|html|lua|toml|lock)$/.test(p)).sort();const h=createHash('sha256');for(const p of files){h.update(p+'\0');h.update(await readFile(root+p));}return h.digest('hex');};
async function act(action){controller.submit(action);await controller.job;await controller.diagnostics;const s=controller.snapshot();assert.equal(s.phase,'RUNNING');return s;}
try{
 report.source={commit:(await exec('git',['rev-parse','HEAD'],{cwd:root})).stdout.trim(),dirty:(await exec('git',['status','--porcelain','--','product'],{cwd:root})).stdout.trim()!=='',sha256:await sources()};
 stage='start';await act({action:'start'});const r=controller.runtime,identity=await r.serviceIdentity();
 const lines=(await docker('container','inspect','--format','{{json .Config.Labels}}',...r.names)).stdout.trim().split(/\r?\n/).map(JSON.parse);
 check('fourteen actual Compose services',lines.length===14&&lines.every(l=>l['com.docker.compose.project']===r.prefix&&l['tokenforge.owner']===r.prefix));
 check('Compose project does not create an implicit public network',Object.values(r.compose.project.services).filter(s=>s.network_mode==='none').length===7);
 stage='resource';await act({action:'acquire',client:'A'});let s=await act({action:'access',client:'A',count:1});
 check('resource panel carries the actual origin response',s.resource.body==='TokenForge protected research brief'&&s.observation.origin_served===1&&s.observation.spends===1);
 const acquisitionStages=s.events.filter(e=>e.source==='client').map(e=>e.result);
 check('client protocol stages observed',acquisitionStages.includes('request_blinded')&&acquisitionStages.includes('tokens_finalized')&&acquisitionStages.includes('holder_proof_created'));
 stage='holder check';s=await act({action:'holder-check'});const first=structuredClone(s.holder_check);
 check('controlled unrelated-key request refused without spending',first.state==='PASS'&&first.evidence.after_probe.origin_arrivals===first.evidence.before.origin_arrivals&&first.evidence.after_probe.spends===first.evidence.before.spends);
 check('same credential remains usable by owner',first.owner==='DELIVERED'&&s.clients[4].available===4&&s.clients[4].delivered===1);
 stage='repeat';s=await act({action:'holder-check'});
 check('warm repeat uses next owned token without a new allowance',s.holder_check.state==='PASS'&&s.clients[4].available===3&&s.clients[4].delivered===2);
 check('independent counts reflect only the three legitimate deliveries',s.observation.origin_arrivals===3&&s.observation.origin_served===3&&s.observation.spends===3&&s.observation.origin_active===0);
 check('all clients share the proxy exit',s.observation.common_egress===true);check('backend identities retained across both checks',await r.serviceIdentity()===identity);
 const native=[];for(const role of ['a','b','issuer','origin']){const value=await docker('logs','--tail','100',r[role].name);native.push(...(value.stdout+'\n'+value.stderr).split(/\r?\n/).map(line=>parseServiceEvent(line,role)).filter(Boolean));}
 const steps=new Set(native.map(e=>e.step));check('real gateway decision events in Docker logs',['challenge_prepared','nonce_prepared','proof_verified','claim_confirmed','request_refused'].every(step=>steps.has(step)));
 check('real issuer and resource events in Docker logs',['grant_registered','issuance_completed','origin_request_received','resource_prepared'].every(step=>steps.has(step)));
 check('service events also reach the control timeline',s.events.some(e=>e.action==='service'&&e.result==='request_refused')&&s.events.some(e=>e.action==='service'&&e.result==='claim_confirmed'));
 check('no observed event drop in this finite run',native.every(e=>e.dropped===0));
 report.observed={holder:first,repeated:s.holder_check,counts:s.observation,compose_services:lines.length,native_event_count:native.length,native_steps:[...steps].sort()};
 check('source unchanged during run',await sources()===report.source.sha256);report.state='PASS';
}catch(e){report.state='FAIL';report.failure={stage,reason:e.code==='ERR_ASSERTION'?'assertion-failed':'local-check-unavailable'};report.diagnostic=controller.snapshot();}
finally{try{await controller.close();report.cleanup=controller.snapshot().cleanup;if(!report.cleanup.fence||!report.cleanup.removed)report.state='INCONCLUSIVE';}catch{report.state='INCONCLUSIVE';report.failure={stage:'cleanup',reason:'not-confirmed'};}}
const directory=root+'product/evidence/five-presentation-'+Date.now();await mkdir(directory,{recursive:true});const body=JSON.stringify(report,null,2)+'\n';await writeFile(directory+'/report.json',body);await writeFile(directory+'/report.sha256',createHash('sha256').update(body).digest('hex')+'\n');console.log(JSON.stringify({state:report.state,checks:report.checks.length,report:directory+'/report.json',failure:report.failure??null}));if(report.state!=='PASS')process.exitCode=1;