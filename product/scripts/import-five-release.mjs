import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {verifyFiveRelease} from './verify-five-release.mjs';
const exec=promisify(execFile),context=process.platform==='win32'?['--context','desktop-linux']:[];
const kit=await verifyFiveRelease(process.argv[2]??'.');
await exec('docker',[...context,'image','load','--input',join(kit.directory,'images.tar')],{timeout:600000,maxBuffer:131072});
for(const v of Object.values(kit.images)){
  const info=JSON.parse((await exec('docker',[...context,'image','inspect',v.reference],{maxBuffer:131072})).stdout)[0];if(info.Id!==v.id)throw Error('imported image identity mismatch');
}
console.log(JSON.stringify({imported:true,images:5,source_commit:kit.source_commit,scope:'trusted local kit integrity; no private state restored'}));
