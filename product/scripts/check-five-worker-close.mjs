// Focused cancellation checks for the TEST harness controller process.
import assert from 'node:assert/strict';import {readFile,writeFile} from 'node:fs/promises';
import {isolatedFiveControl} from './five-control-isolated.mjs';import {docker,root} from './separated-runtime.mjs';
const kit=process.argv[2],runs=[];let checks=0;
for(const phase of ['preparation','active']){
 let service,prefix,preparation;
 service=await isolatedFiveControl(kit,{native:phase==='preparation',onPrepare:input=>{prefix=input.run;preparation=input;service.child.disconnect();return new Promise(()=>{});}});
 service.controller.submit({action:'start'});
 if(phase==='preparation'){await assert.rejects(()=>service.controller.job);assert.equal(preparation.coordinator_started,false);checks++;}
 else{await service.controller.job;assert.equal(service.controller.snapshot().phase,'RUNNING');prefix=service.controller.snapshot().run;checks++;service.child.disconnect();}
 const result=await service.exited;assert.equal(result.code,0);checks++;
 const close=JSON.parse(await readFile(service.receipt,'utf8'));assert.equal(close.removed,true);assert.equal(close.prefix,prefix);checks++;
 for(const args of [['container','ls','--all','--quiet'],['network','ls','--quiet'],['volume','ls','--quiet']]){assert.equal((await docker(...args,'--filter','label=tokenforge.owner='+prefix)).stdout.trim(),'');checks++;}
 runs.push({phase,state:'PASS',worker_exit:result.code,resources_removed:true});
}
const report={schema:'tf-five-worker-close-1',state:'PASS',at:new Date().toISOString(),checks,runs,scope:'test worker parent-IPC disconnection during preparation and active service; existing runtime authority unchanged'};
const path=root+'product/evidence/five-worker-close-'+Date.now()+'.json';await writeFile(path,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({state:report.state,checks,report:path}));
