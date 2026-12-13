// Read-only, finite metadata inventory of this runtime's explicitly owned containers.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {docker,root} from './separated-runtime.mjs';
export async function auditFiveTopology(runtime,{configFile=root+'product/deploy/nginx-separated.conf'}={}){
  const checks=[],check=(name,v)=>{assert.ok(v,name);checks.push(name);};
  const services=['issuer','a','b','app','origin','redis','coordinator','proxy','tls'];
  const actors=[...services.map(role=>({role,item:runtime[role]})),...runtime.clients.map((item,i)=>({role:'client-'+i,item}))];
  const canaries=[...runtime.seed.codes,runtime.seed.alias,'11'.repeat(16)];let inspected=0,logs=0,disabled=0;
  for(const {role,item}of actors){
    const info=await runtime.inspect(item.name);inspected++;
    check(role+': non-root readonly and no privileges',info.Config.User==='10001:10001'&&info.HostConfig.ReadonlyRootfs&&info.HostConfig.CapDrop.includes('ALL')&&!info.HostConfig.Privileged);
    check(role+': no Docker mount',info.Mounts.every(m=>!m.Destination.includes('docker.sock')&&!m.Source.includes('docker.sock')));
    check(role+': no bootstrap in inspection',canaries.every(v=>!JSON.stringify(info).includes(v)));
    const destinations=info.Mounts.map(m=>m.Destination);
    if(['a','b','origin','proxy','tls'].includes(role)||role.startsWith('client-'))check(role+': no issuer state or signing key',!destinations.includes('/state')&&!destinations.includes('/issuer-key'));
    if(role==='origin')check('resource has no admission or holder key',!destinations.includes('/admission')&&!destinations.includes('/holder'));
    if(['coordinator','proxy','tls'].includes(role)||role.startsWith('client-')){check(role+': private RPC logs disabled',info.HostConfig.LogConfig.Type==='none');disabled++;}
    else{
      check(role+': bounded local service logs',info.HostConfig.LogConfig.Type==='local'&&info.HostConfig.LogConfig.Config['max-size']==='1m'&&info.HostConfig.LogConfig.Config['max-file']==='1');
      const observed=await docker('logs','--tail','100',item.name);logs++;check(role+': scanned inputs absent from bounded logs',canaries.every(v=>!(observed.stdout+observed.stderr).includes(v)));
    }
  }
  const config=await readFile(configFile,'utf8');check('TLS access logs disabled',/access_log off;/.test(config)&&/error_log \/dev\/null emerg;/.test(config));
  check('all fourteen roles inspected',inspected===14);check('private RPC logs disabled for eight actors',disabled===8);check('six aggregate service logs read',logs===6);
  return {state:'PASS',containers:inspected,private_rpc_logs_disabled:disabled,service_logs_scanned:logs,canary_inputs:canaries.length,checks,
    scope:'finite live mount/inspection/log inventory; six access codes/alias plus one known synthetic principal; not a finalized-token canary or forensic deletion audit'};
}
