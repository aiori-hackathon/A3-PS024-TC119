// This file is installed at the offline kit root as start-ip-baseline.mjs.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {verifyFinalDelivery} from './product/scripts/verify-final-delivery.mjs';
import {RegionalLab} from './runtime/regional-backend.mjs';
import {startPortal} from './src/services/portal/src/serve.mjs';
const root=fileURLToPath(new URL('.',import.meta.url)),exec=promisify(execFile);
const kit=await verifyFinalDelivery(root);
const ctx=process.platform==='win32'?['--context','desktop-linux']:[];
const validateImages=async()=>{
 for(const image of kit.regional_images){
   const actual=JSON.parse((await exec('docker',[...ctx,'image','inspect',image.reference])).stdout)[0].Id;
   assert.equal(actual,image.id,'Run import-final-delivery.mjs: missing or changed '+image.reference);
 }
};
await validateImages();await mkdir(join(root,'.runtime'),{recursive:true});
if(!existsSync(join(root,'.runtime/secrets')))await exec(process.execPath,[join(root,'infra/scripts/provision-secrets.mjs')],{cwd:root,timeout:30000});
const lab=new RegionalLab(root,{prepareImages:validateImages});
await lab.prepare();
// Keep this purpose-specific launcher IP-only even if a custom HTTP client calls it.
const backend=new Proxy(lab,{get(target,key){
 const value=Reflect.get(target,key);
 if(typeof value!=='function')return value;
 if(key==='execute')return async command=>{if(command?.action==='start_run'&&command.profile!=='ip')throw Error('IP baseline only');return value.call(target,command);};
 return value.bind(target);
}});
const {server,port}=await startPortal({port:4174,backend});
console.log('IP baseline: http://127.0.0.1:'+port+' (local prebuilt images; no build/download)');
let stopping=false;
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,async()=>{
 if(stopping)return;stopping=true;
 try{await lab.close();}finally{server.closeAllConnections();server.close();}
});
