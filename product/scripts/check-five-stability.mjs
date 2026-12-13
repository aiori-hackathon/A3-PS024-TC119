// Fixed operational comparison matrix; every attempt retained, no retry-to-green.
import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {writeFile,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';import {root} from './separated-runtime.mjs';import {verifyFiveRelease} from './verify-five-release.mjs';
const exec=promisify(execFile),kit=await verifyFiveRelease(resolve(process.argv[2]));
const matrix=[['baseline',['--baseline']],['native-prepared',[]],['recording-only',['--baseline','--record']],['native-prepared-recording-idle',['--record','--idle']]];
const report={schema:'tf-five-stability-1',at:new Date().toISOString(),source_commit:kit.source_commit,runtime_manifest_sha256:kit.manifest_sha256,
  design:'four predeclared modes, one attempt each, same frozen copied runtime; no automatic repeats and no lease changes',runs:[],state:'RUNNING'};
const path=root+'product/evidence/five-stability-'+Date.now()+'.json';
for(const [mode,flags]of matrix){
 let output;try{output=(await exec(process.execPath,['product/scripts/check-five-control-browser.mjs','--bundle-root',kit.directory,...flags],{cwd:root,timeout:1800000,maxBuffer:131072})).stdout;}catch(error){output=error.stdout??'';}
 let result;try{result=JSON.parse(output.trim().split(/\r?\n/).at(-1));}catch{result={state:'INCONCLUSIVE',report:null,failure:'runner-output-unavailable'};}
 let timing=null;try{timing=JSON.parse(await readFile(result.report,'utf8')).timing;}catch{/* unknown stays null */}
 report.runs.push({mode,...result,timing});await writeFile(path,JSON.stringify(report,null,2)+'\n',{mode:0o600});console.log(JSON.stringify({mode,state:result.state,report:result.report}));
}
report.state=report.runs.every(r=>r.state==='PASS')?'PASS':'FAIL';await writeFile(path,JSON.stringify(report,null,2)+'\n',{mode:0o600});console.log(JSON.stringify({state:report.state,runs:report.runs.length,report:path}));if(report.state!=='PASS')process.exitCode=1;
