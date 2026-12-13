import assert from 'node:assert/strict';import {unlink,readFile} from 'node:fs/promises';import {createHash} from 'node:crypto';
import {FiveCompose,composeService} from './five-compose.mjs';import {common,docker,root,node} from './separated-runtime.mjs';import {parseServiceEvent} from './demo-events.mjs';
let checks=0;const check=(n,v)=>{assert.ok(v,n);checks++;};
const spec=composeService([...common(true),'--stop-signal=SIGINT','--env','TF_DEMO_SERVICE=a','--mount','type=volume,source=test-state,target=/config,volume-subpath=config,readonly'],node,['node','--version']);
check('empty arguments preserve image CMD',!Object.hasOwn(composeService(common(),node,[]).service,'command'));
check('private role has no network',spec.service.network_mode==='none');check('readonly root',spec.service.read_only===true);check('caps removed',spec.service.cap_drop.includes('ALL'));check('no new privileges',spec.service.security_opt.includes('no-new-privileges:true'));check('numeric process bound',spec.service.pids_limit===128);check('memory bound',spec.service.mem_limit==='512m');check('bounded readable logs',spec.service.logging.driver==='local'&&spec.service.logging.options['max-file']==='1');check('subpath readonly preserved',spec.service.volumes[0].read_only&&spec.service.volumes[0].volume.subpath==='config');
assert.throws(()=>composeService(['--unexpected','value'],node,[]));checks++;
const prefix='tokenforge-compose-unit-'+createHash('sha256').update(String(Date.now())).digest('hex').slice(0,8),calls=[],project=new FiveCompose({prefix,root,docker:async(...args)=>{calls.push(args);return {stdout:''};}});
try{
 await project.create(prefix+'-a',[...common(true),'--mount','type=volume,source=test-state,target=/config,volume-subpath=config,readonly'],node,['node','--version']);
 const raw=JSON.parse(await readFile(project.file,'utf8'));check('real Compose create command used',calls.some(c=>c[0]==='compose'&&c.includes('create')));check('external volume ownership retained',raw.volumes['test-state'].external===true);check('owner label preserved',raw.services.a.labels['tokenforge.owner']===prefix);
 await docker('compose','--project-name',prefix,'--file',project.file,'config','--quiet');checks++;
 const event={schema:'tf-demo-event-1',at_ms:1,seq:1,dropped:0,service:'a',step:'proof_verified'};
 check('fixed native event accepted',parseServiceEvent(JSON.stringify(event),'a')?.step==='proof_verified');check('arbitrary fields refused',parseServiceEvent(JSON.stringify({...event,token:'secret'}),'a')===null);check('wrong source refused',parseServiceEvent(JSON.stringify(event),'b')===null);
 console.log(JSON.stringify({suite:'compose-and-event-contract',checks,passed:true,scope:'configuration translation, installed Compose config validation and fixed event parser; no services started'}));
}finally{await unlink(project.file).catch(()=>{});}
