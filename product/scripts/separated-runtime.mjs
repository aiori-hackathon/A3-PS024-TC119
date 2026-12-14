// Shared private component runtime. No top-level startup on import.
import assert from 'node:assert/strict';
import privateContract from '../contracts/lifecycle-2g.json' with {type:'json'};
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {packaged} from './five-package-config.mjs';
import {parseServiceEvent} from './demo-events.mjs';
const execute=promisify(execFile);
export const context=process.platform==='win32'?['--context','desktop-linux']:[];
export const docker=(...args)=>execute('docker',[...context,...args],{timeout:45000,maxBuffer:131072});
export const root=fileURLToPath(new URL('../../',import.meta.url));
export const rust=packaged?.images.runtime.reference??'tokenforge-product-toolchain:rust-1.89.0',node=packaged?.images.node.reference??'node:24.22.1-bookworm-slim';
export const redis=packaged?.images.redis.reference??'redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe';
export const bind=(source,target)=>['--mount',`type=bind,source=${root+source},target=${target},readonly`];
export const bin=(binariesDir=null)=>packaged?[]:bind(binariesDir??'product/rust/target/debug','/binaries');
export const common=(logs=false)=>['--pull=never','--network=none',...(logs?['--log-driver=local','--log-opt=max-size=1m','--log-opt=max-file=1','--log-opt=compress=false']:['--log-driver=none']),'--read-only','--user','10001:10001','--cap-drop=ALL','--security-opt=no-new-privileges:true','--pids-limit=128','--memory=512m','--tmpfs','/tmp:rw,nosuid,size=32m,uid=10001,gid=10001,mode=0700'];
const version=privateContract.version;
export class SeparatedRuntime {
  constructor(label,{onCheck=(name,ok)=>assert.ok(ok,name),provision='provision-separated',appOrigin='https://app.example',issuerStorage='sqlite',binariesDir=null}={}){assert.ok(['provision-separated','provision-network','provision-network-rolling'].includes(provision));assert.ok(['https://app.example','https://app.localhost:8443'].includes(appOrigin));assert.ok(['sqlite','redis'].includes(issuerStorage),'unsupported issuerStorage: '+issuerStorage);if(packaged&&packaged.schema!=='tf-five-runtime-2'&&issuerStorage!=='sqlite')throw Error('packaged release kit does not support opt-in redis issuer backend');if(binariesDir!==null){assert.ok(typeof binariesDir==='string'&&!binariesDir.startsWith('/')&&!binariesDir.includes('..')&&binariesDir.startsWith('product/rust/target/'),'isolated binariesDir must stay inside product/rust/target/');}this.check=onCheck;this.provision=provision;this.appOrigin=appOrigin;this.issuerStorage=issuerStorage;this.binariesDir=binariesDir??process.env.TOKENFORGE_PRODUCT_BINARIES??null;this.label=label;this.prefix='tokenforge-t03-'+randomBytes(5).toString('hex');this.volume=this.prefix+'-state';
    this.names=[];this.children=[];this.supervising=false;this.cleanup=false;}
  bin(){return bin(this.binariesDir);}
  storageArgs(){return this.issuerStorage==='redis'?['--storage-backend','redis','--redis-socket','/issuer-redis/redis.sock']:[];}
  sub(name,target,ro=false){if(this.activeCandidateDir)name=({config:`${this.activeCandidateDir}/config`,'issuer-key':`${this.activeCandidateDir}/issuer-key`,holder:`${this.activeCandidateDir}/holder`})[name]??name;else if(this.nextGeneration)name=({config:'next-config','issuer-key':'next-issuer-key',holder:'next-holder'})[name]??name;return ['--mount',`type=volume,source=${this.volume},target=${target},volume-subpath=${name}${ro?',readonly':''}`];}
  async helper(action,mounts,args=[]){return docker('run','--rm',...common(),...this.bin(),...mounts,packaged?.images.operator.reference??rust,'/binaries/examples/separated-fixture',action,...args);}
  async start(role,image,mounts,command,marker,interactive=false,{alias=null,suffix=''}={}){
    const genTag=this.generationIndex?`-g${this.generationIndex}`:'';
    const name=this.prefix+'-'+role+(this.nextGeneration?'-next':'')+genTag+suffix;this.names.push(name);
    const demo=this.demoEvents&&['a','b','issuer','origin'].includes(role)?['--env','TF_DEMO_SERVICE='+role]:[];
    const options=['--stop-signal=SIGINT',...(interactive?['-i']:[]),...common(!interactive),...(alias?['--network-alias',alias]:[]),...demo,...mounts];
    if(this.compose)await this.compose.create(name,options,image,command);
    const child=spawn('docker',[...context,...(this.compose?['start','--attach',...(interactive?['--interactive']:[]),name]:['run','--name',name,'--label','tokenforge.owner='+this.prefix,...options,image,...command])],{stdio:[interactive?'pipe':'ignore','pipe','pipe']});
    if(demo.length)createInterface({input:child.stderr}).on('line',line=>{const event=parseServiceEvent(line,role);if(event)try{this.onServiceEvent?.(event);}catch{/* Telemetry is optional. */}});
    this.children.push(child);let out='';
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error(role+' readiness timeout')),30000);
      const read=b=>{out=(out+b.toString()).slice(-8192);if(out.includes(marker)){clearTimeout(timer);resolve();}};
      child.stdout.on('data',read);child.stderr.on('data',read);
      child.once('error',()=>{clearTimeout(timer);reject(Error(role+' spawn failed'));});
      child.once('exit',code=>{clearTimeout(timer);reject(Error(role+' exited '+code));});
    });
    return {name,child};
  }
  channel(child,coordinator=false){
    let pending,chain=Promise.resolve(),closed=false;
    createInterface({input:child.stdout}).on('line',line=>{
      if(!pending)return;const p=pending;pending=undefined;clearTimeout(p.timer);
      try{const r=JSON.parse(line);assert.ok(!r.error);if(coordinator)assert.equal(r.operation,p.operation);p.resolve(r);}
      catch{p.reject(Error('private action refused'));}
    });
    const fail=()=>{closed=true;if(pending){clearTimeout(pending.timer);pending.reject(Error('private channel closed'));pending=undefined;}};
    child.on('error',fail);child.on('exit',fail);child.stdin.on('error',fail);
    return input=>{
      const next=chain.then(()=>new Promise((resolve,reject)=>{
        if(closed){reject(Error('channel already closed'));return;}
        const value=coordinator?{version,action:input.action,operation:randomBytes(16).toString('hex'),
          challenge:input.challenge??null,sequence:input.sequence??0}:input;
        const timer=setTimeout(()=>{pending=undefined;reject(Error('private action deadline'));},20000);
        pending={resolve,reject,timer,operation:value.operation};
        child.stdin.write((coordinator?JSON.stringify(value,Object.keys(value).sort()):JSON.stringify(value))+'\n');
      }));chain=next.catch(()=>{});return next;
    };
  }
  issuerMounts(){return [...this.bin(),...this.sub('config','/config',true),...this.sub('state','/state'),...this.sub('issuer-key','/issuer-key',true),
    ...this.sub('issuer-public','/issuer-public'),...this.sub('admission','/admission'),...this.sub('issuer-control','/role-control'),
    ...(this.issuerStorage==='redis'?this.sub('issuer-redis','/issuer-redis'):[])];}
  gatewayMounts(slot){return [...this.bin(),...this.sub('config','/config',true),...this.sub('holder','/holder',true),...this.sub(slot==='b'&&this.label==='claim-ack-loss'?'redis-relay-b':'redis','/redis'),
    ...this.sub('origin','/origin',true),...this.sub(slot==='a'?'gateway':'gateway-b','/gateway'),
    ...this.sub(slot==='b'&&this.label==='grant-ack-loss'?'b-control-real':slot+'-control','/role-control')];}
  coordinatorMounts(){return [...this.bin(),...this.sub('config','/config',true),...this.sub('redis','/redis'),...this.sub('coordinator','/coordinator'),
    ...this.sub('issuer-control','/issuer-control',true),...this.sub('a-control','/a-control',true),...this.sub('b-control','/b-control',true),
    ...this.sub('origin-observer','/origin-observer',true),
    ...(this.issuerStorage==='redis'?[...this.sub('issuer-redis','/issuer-redis'),...this.sub('state','/issuer-state',true)]:[])];}
  async startIssuerRedis(){
    this.issuerRedis=await this.start('issuer-redis',redis,[...this.sub('issuer-redis','/issuer-redis'),'--tmpfs','/data:rw,size=1m,uid=10001,gid=10001'],
      ['redis-server','--port','0','--unixsocket','/issuer-redis/redis.sock','--unixsocketperm','600','--save','','--appendonly','no',
        '--maxmemory','33554432','--maxmemory-policy','noeviction','--databases','1','--protected-mode','yes','--loglevel','notice'],'Ready to accept connections');
    return this.issuerRedis;
  }
  async provisionState(){
    await docker('volume','create','--label','tokenforge.owner='+this.prefix,this.volume);
    assert.equal(JSON.parse((await docker('volume','inspect',this.volume)).stdout)[0].Labels?.['tokenforge.owner'],this.prefix);this.volumeOwned=true;
    await docker('run','--rm','--pull=never','--network=none','--user','0','--mount',`type=volume,source=${this.volume},target=/fixture`,
      '--entrypoint','sh',redis,'-euc','chmod 700 /fixture; chown 10001:10001 /fixture');
    if(this.issuerStorage==='redis'){
      await docker('run','--rm',...common(),'--mount',`type=volume,source=${this.volume},target=/fixture`,
        '--entrypoint','sh',rust,'-euc','mkdir -m 700 /fixture/issuer-redis');
      await this.startIssuerRedis();
    }
    this.seed=JSON.parse((await this.helper(this.provision,['--mount',`type=volume,source=${this.volume},target=/fixture`,...(this.issuerStorage==='redis'?this.sub('issuer-redis','/issuer-redis'):[])],this.storageArgs())).stdout);
    if(this.label==='grant-ack-loss')await docker('run','--rm',...common(),'--mount',`type=volume,source=${this.volume},target=/fixture`,
      '--entrypoint','sh',rust,'-euc','mkdir -m 700 /fixture/b-control-real');
    if(this.label==='claim-ack-loss')await docker('run','--rm',...common(),'--mount',`type=volume,source=${this.volume},target=/fixture`,
      '--entrypoint','sh',rust,'-euc','mkdir -m 700 /fixture/redis-relay-b');
    let refused=false;
    try {await docker('run','--rm',...common(),...this.bin(),...this.sub('config','/config',true),...this.sub('state','/state'),...(this.issuerStorage==='redis'?this.sub('issuer-redis','/issuer-redis'):[]),rust,
      '/binaries/tokenforge-admin','recover-retire','--policy','/config/policy.json','--state-dir','/state',...this.storageArgs());}
    catch(e){refused=e.code===78;}
    this.check(this.label+': legacy retirement refuses format3',refused);
  }
  async setup(){
    await this.provisionState();
    await this.startGeneration();
    const actorName=this.prefix+'-actor';this.names.push(actorName);
    const actor=spawn('docker',[...context,'run','-i','--name',actorName,'--label','tokenforge.owner='+this.prefix,...common(),...this.sub('app','/app',true),
      ...this.sub('gateway','/gateway-a',true),...this.sub('gateway-b','/gateway-b',true),
      ...bind('product/web','/client/web'),...bind('product/contracts','/client/contracts'),
      ...bind('product/scripts/separated-actor.mjs','/client/scripts/separated-actor.mjs'),node,'node','/client/scripts/separated-actor.mjs'],
      {stdio:['pipe','pipe','pipe']});actor.stderr.resume();this.children.push(actor);this.actor=this.channel(actor);
    this.check(this.label+': SDK ready',(await this.actor({op:'setup',...this.seed,directGateways:true})).ready);
    this.check(this.label+': both gateways ready',JSON.stringify((await this.actor({op:'gateway-ready'})).statuses)==='[200,200]');
  }
  async startGeneration(){
    if(!this.redis)this.redis=await this.start('redis',redis,[...this.sub('redis','/redis'),'--tmpfs','/data:rw,size=1m,uid=10001,gid=10001'],
      ['redis-server','--port','0','--unixsocket','/redis/redis.sock','--unixsocketperm','600','--save','','--appendonly','no',
        '--maxmemory','33554432','--maxmemory-policy','noeviction','--loglevel','notice'],'Ready to accept connections');
    this.origin=await this.start('origin',rust,[...this.bin(),...this.sub('origin','/origin'),...this.sub('origin-observer','/origin-observer')],
      ['/binaries/tokenforge-example-app','serve-origin','--origin-dir','/origin','--observer-dir','/origin-observer'],'resource-local-started');
    this.issuer=await this.start('issuer',rust,this.issuerMounts(),['/binaries/tokenforge-admin','serve-separated-role','--role','issuer',...this.storageArgs()],'issuer-managed-started');
    if(this.label==='claim-ack-loss')this.replayRelay=await this.start('replay-relay',node,[...this.sub('redis-relay-b','/relay-front'),
      ...this.sub('redis','/relay-back',true),...bind('product/scripts/test-replay-relay.mjs','/test.mjs')],['node','/test.mjs'],'replay-relay-ready');
    for(const slot of ['a','b'])this[slot]=await this.start(slot,rust,this.gatewayMounts(slot),
      ['/binaries/tokenforge-admin','serve-separated-role','--role',slot],'gateway-managed-started');
    if(this.label==='grant-ack-loss')this.relay=await this.start('relay',node,[...this.sub('b-control','/relay-front'),
      ...this.sub('b-control-real','/relay-back',true),...bind('product/scripts/test-control-relay.mjs','/test.mjs')],
      ['node','/test.mjs'],'control-relay-ready',true);
    this.app=await this.start('app',rust,[...this.bin(),...this.sub('config','/config',true),...this.sub('inventory','/inventory',true),
      ...this.sub('admission','/admission',true),...this.sub('issuer-public','/issuer-public',true),...this.sub('gateway','/gateway',true),
      ...this.sub('app','/app'),...bind('product/web/dist','/assets')],
      ['/binaries/tokenforge-example-app','serve-app','--policy','/config/policy.json','--app-origin',this.appOrigin,
        '--inventory','/inventory/accounts.json','--assets','/assets','--admission-socket','/admission/admission.sock',
        '--issuer-socket','/issuer-public/issuer.sock','--gateway-socket','/gateway/gateway.sock','--public-dir','/app'],'example-app-started');
    if(!this.deferCoordinator)await this.startCoordinator();
  }
  async startCoordinator(){
    this.coordinator=await this.start('coordinator',rust,this.coordinatorMounts(),['/binaries/tokenforge-admin','serve-separated-coordinator',...this.storageArgs()],
      'separated-coordinator-started',true);
    this.control=this.channel(this.coordinator.child,true);
    this.challenge=await this.control({action:'hello'});await this.supervise();this.supervising=true;
    this.heartbeat=(async()=>{while(this.supervising){await sleep(200);if(!this.supervising)break;
      try{await this.supervise();}catch{this.supervising=false;}}})();
    this.check(this.label+': explicit activation',(await this.control({action:'activate'})).state==='ACTIVE');
  }
  maintenanceMounts(){return [...this.bin(),...this.sub('config','/config',true),...this.sub('state','/state'),...this.sub('coordinator','/coordinator'),
    ...this.sub('issuer-control','/issuer-control'),...this.sub('a-control','/a-control'),...this.sub('b-control','/b-control'),...this.sub('origin-observer','/origin-observer'),
    ...(this.issuerStorage==='redis'?this.sub('issuer-redis','/issuer-redis'):[])];}
  async offline(action,extra=[]){return docker('run','--rm',...common(),...this.maintenanceMounts(),...extra,rust,'/binaries/tokenforge-admin',action,...this.storageArgs());}
  async supervise(){const {challenge,sequence}=this.challenge;this.challenge=await this.control({action:'supervise',challenge,sequence});}
  async stop(item){await docker('stop','--time','3',item.name);this.check(this.label+': confirmed stopped '+item.name.slice(this.prefix.length+1),
    (await docker('inspect','--format','{{.State.Running}}',item.name)).stdout.trim()==='false');}
  async removeSockets(mounts,command){await docker('run','--rm',...common(),...mounts,'--entrypoint','sh',rust,'-euc',command);}
  async observe(){return JSON.parse((await this.helper('observe',this.sub('origin','/origin',true))).stdout);}
  async acquired(){await this.actor({op:'acquire-drop'});this.check(this.label+': acquired exact retry batch',(await this.actor({op:'retry'})).acquired===5);}
  async finish(){
    this.supervising=false;await this.heartbeat?.catch(()=>{});
    for(const child of this.children)child.stdin?.end();
    const removed=await Promise.allSettled(this.names.map(async name=>{
      let item;try{item=JSON.parse((await docker('container','inspect',name)).stdout)[0];}
      catch{assert.equal((await docker('container','ls','--all','--quiet','--filter','name=^/'+name+'$')).stdout.trim(),'');return;}
      assert.equal(item.Config.Labels?.['tokenforge.owner'],this.prefix,'owned container required');
      await docker('rm','-f','-v',name);
      assert.equal((await docker('container','ls','--all','--quiet','--filter','name=^/'+name+'$')).stdout.trim(),'');}));
    this.cleanup=removed.every(r=>r.status==='fulfilled');
    this.cleanupErrors=removed.filter(r=>r.status==='rejected').map(r=>String(r.reason.message).split(/\r?\n/).slice(-1)[0].slice(0,180));
    try{if(this.volumeOwned)await docker('volume','rm',this.volume);}catch(e){this.cleanup=false;this.cleanupErrors.push(String(e.stderr??e.message).trim().slice(-180));}
    for(const child of this.children){child.stdout?.destroy();child.stderr?.destroy();}
    this.check(this.label+': cleanup',this.cleanup);
  }
}
