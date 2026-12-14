import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {verifyFinalDelivery} from './verify-final-delivery.mjs';
const exec=promisify(execFile),ctx=process.platform==='win32'?['--context','desktop-linux']:[];
const verified=await verifyFinalDelivery(process.argv[2]??'.');
console.log('Verified archive; importing cached images (no registry access).');
await exec('docker',[...ctx,'image','load','--input',join(verified.directory,'images.tar')],{timeout:1800000,maxBuffer:1048576});
for(const image of [...Object.values(verified.images),...verified.regional_images]){
 const actual=JSON.parse((await exec('docker',[...ctx,'image','inspect',image.reference])).stdout)[0].Id;
 assert.equal(actual,image.id,'image identity mismatch: '+image.reference);
}
console.log('All finals and IP-baseline images imported and matched.');
