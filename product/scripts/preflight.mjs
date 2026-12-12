// Read-only observations. Never activates, rotates, deletes or replenishes state.
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import * as c from '../web/src/protocol.ts';

const maxGrants=10000,maxGenerations=256;
export function capacitySnapshot(row){
  const unknown={grant_usage:'UNKNOWN',generation_usage:'UNKNOWN'};
  if(row?.schema_version!==2||!Number.isSafeInteger(row.grants)||row.grants<0||row.grants>maxGrants||
    !Number.isSafeInteger(row.generations)||row.generations<1||row.generations>maxGenerations)return unknown;
  return {grant_usage:row.grants,generation_usage:row.generations};
}

export function assessPreflight({active,remaining_ms,storage}){
  if(typeof active!=='boolean'||!Number.isSafeInteger(remaining_ms)||remaining_ms<0||!storage)return 'UNAVAILABLE';
  for(const key of ['database','wal','shm','other','total','filesystem_free'])if(!Number.isSafeInteger(storage[key])||storage[key]<0)return 'UNAVAILABLE';
  if(storage.total!==storage.database+storage.wal+storage.shm+storage.other)return 'UNAVAILABLE';
  return active&&remaining_ms>=300000&&storage.database>0&&storage.filesystem_free>=67108864?'CHECKS_PASS_WITH_LIMITS':'NOT_READY';
}
export async function collectPreflight(d){
  // Docker otherwise creates missing named volumes when a read-only observer
  // starts. Refuse an unprovisioned deployment before any operator container.
  for(const name of d.volumes)await d.docker('volume','inspect',d.project+'_'+name);
  const images=await d.identity(),policy=JSON.parse(await d.operator('/config/policy.json',{raw:true}));await c.validatePolicy(policy);
  const authority=JSON.parse(await d.operator('status'));
  if(!['STAGED','ACTIVE','REVOKING','RETIRED'].includes(authority.state))throw Error('authority observation unavailable');
  const code=`const fs=require('fs');let seen=0,other=0,database=0,wal=0,shm=0;function walk(p){for(const n of fs.readdirSync(p)){if(++seen>4096)throw Error('bound');const f=p+'/'+n,s=fs.lstatSync(f);if(s.isSymbolicLink())throw Error('symlink');if(s.isDirectory())walk(f);else if(s.isFile()){if(f==='/ledger/state/ledger.sqlite3')database+=s.size;else if(f==='/ledger/state/ledger.sqlite3-wal')wal+=s.size;else if(f==='/ledger/state/ledger.sqlite3-shm')shm+=s.size;else other+=s.size;}else throw Error('unsupported');}}walk('/ledger');const st=fs.statfsSync('/ledger');console.log(JSON.stringify({database,wal,shm,other,total:database+wal+shm+other,filesystem_free:st.bsize*st.bavail}));`;
  const storage=JSON.parse((await d.docker('run','--rm','--pull=never','--network=none','--read-only','--user','10001:10001','--cap-drop','ALL','--security-opt','no-new-privileges:true',
    '--mount',`type=volume,source=${d.project}_ledger,target=/ledger,readonly`,'node:24.22.1-bookworm-slim','node','-e',code)).stdout);
  const probe=`const h=require('http');const q=h.request({socketPath:'/gateway/gateway.sock',path:'/health/ready',headers:{host:'gateway.localhost:8443',connection:'close'},agent:false},r=>{let b='';r.on('data',x=>{b+=x;if(b.length>4096)q.destroy();});r.on('end',()=>{try{if(!r.complete)throw Error();console.log(JSON.stringify({ready:r.statusCode===200&&JSON.parse(b).ready===true}));}catch{process.exitCode=1;}});});q.on('error',()=>process.exitCode=1);q.setTimeout(2000,()=>q.destroy());q.end();`;
  const live=JSON.parse((await d.docker('run','--rm','--pull=never','--network=none','--read-only','--user','10001:10001','--cap-drop','ALL','--security-opt','no-new-privileges:true',
    '--mount',`type=volume,source=${d.project}_gateway,target=/gateway,readonly`,'node:24.22.1-bookworm-slim','node','-e',probe)).stdout);
  if(typeof live.ready!=='boolean')throw Error('live readiness unavailable');
  let usage=capacitySnapshot(null);
  try{
    // One SQL statement uses one SQLite snapshot. The read-only mount also
    // prevents sidecar creation. If SQLite cannot read the WAL, report unknown.
    const counts=`const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/ledger/state/ledger.sqlite3',{readOnly:true});try{const row=db.prepare('SELECT schema_version,(SELECT count(*) FROM grants) AS grants,(SELECT count(*) FROM generations) AS generations FROM metadata WHERE singleton=1 AND current_generation=?').get(process.argv[1]);console.log(JSON.stringify(row??null));}finally{db.close();}`;
    const result=await d.docker('run','--rm','--pull=never','--network=none','--read-only','--user','10001:10001','--cap-drop','ALL','--security-opt','no-new-privileges:true',
      '--mount',`type=volume,source=${d.project}_ledger,target=/ledger,readonly`,'node:24.22.1-bookworm-slim','node','-e',counts,policy.generation_id);
    usage=capacitySnapshot(JSON.parse(result.stdout));
  }catch{/* Capacity is advisory and unavailable when the snapshot cannot open. */}
  const remaining_ms=Math.max(0,policy.window_end_ms-Date.now()),active=authority.state==='ACTIVE'&&live.ready;
  const state=assessPreflight({active,remaining_ms,storage});
  const ca=await readFile(d.directory+'/ca.crt');
  return {schema:'tf-preflight-1',at:new Date().toISOString(),state,active,authority_state:authority.state,live_ready:live.ready,remaining_ms,storage,
    limits:{max_grants:maxGrants,max_generations:maxGenerations,...usage,automatic_pruning:false},
    clock:'CURRENT_AUTHORITY_OBSERVATION_NOT_A_NEW_CLOCK_PROBE',browser_trust:'MANUAL_CHECK_REQUIRED',
    ca_sha256:createHash('sha256').update(ca).digest('hex'),image_build:images.commit,
    scope:'sampled storage and read-only ledger counts; no checkpoint or future-write guarantee and no authority mutation'};
}
if(process.argv[1]&&resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()){
  try{if(process.argv.length!==2)throw Error('usage');const result=await collectPreflight(await import('./deploy.mjs'));console.log(JSON.stringify(result,null,2));if(result.state!=='CHECKS_PASS_WITH_LIMITS')process.exitCode=2;}
  catch{console.error(JSON.stringify({state:'UNAVAILABLE',reason:'read-only-preflight-unavailable',authority_changed:false}));process.exitCode=1;}
}
