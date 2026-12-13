// Private five-client network fixture; reusable by the local demo controller.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {readFile,mkdir,unlink} from 'node:fs/promises';
import {SeparatedRuntime,docker,context,root,node,common,bind} from './separated-runtime.mjs';
import {attachJsonLineRpc} from './actor-rpc.mjs';
import {packaged} from './five-package-config.mjs';
import {FiveCompose} from './five-compose.mjs';
const tlsImage=packaged?.images.tls.reference??'tokenforge-product-tls:finals',cryptoImage=packaged?.images.runtime.reference??'tokenforge-product:finals';
export class FiveClientRuntime extends SeparatedRuntime {
  constructor(options={}) {
    super('five-clients',{...options,provision:options.rolling===true?'provision-network-rolling':'provision-network',appOrigin:'https://app.localhost:8443'});
    this.deferCoordinator=true; // Stage network actors before starting safety leases.
    this.demoEvents=options.demoEvents!==false;
    this.nativeBrowserProbe=options.nativeBrowserProbe===true;this.beforeActivate=options.beforeActivate;
    this.prefix=this.prefix.replace('t03','t04');this.volume=this.prefix+'-state';
    if(options.compose!==false)this.compose=new FiveCompose({prefix:this.prefix,root,docker});
    this.networks=[];this.clients=[];this.bundle='product/.runtime/'+this.prefix+'-client.mjs';
    if(packaged)this.bundle='product/control/client-bundle.mjs';
  }
  async network(label,{internal=true}={}) {
    const name=this.prefix+'-net-'+label;
    await docker('network','create',...(internal?['--internal']:[]),'--label','tokenforge.owner='+this.prefix,name);
    this.networks.push(name);return name;
  }
  async inspect(name) {
    const value=JSON.parse((await docker('container','inspect',name)).stdout)[0];
    assert.equal(value.Config.Labels?.['tokenforge.owner'],this.prefix);return value;
  }
  async createNetworkService(role,network,image,mounts,args,{interactive=false,alias=role}={}) {
    const name=this.prefix+'-'+role;this.names.push(name);
    const limits=common().filter(value=>value!=='--network=none');
    const options=[...(interactive?['-i']:[]),...limits,...(role==='proxy'&&this.nativeBrowserProbe?['--publish','127.0.0.1::8080']:[]),'--network',network,'--network-alias',alias,...mounts];
    if(this.compose)await this.compose.create(name,options,image,args);
    else await docker('create','--name',name,'--label','tokenforge.owner='+this.prefix,...options,image,...args);
    if(!interactive){await docker('start',name);return {name};}
    const child=spawn('docker',[...context,'start','--attach','--interactive',name],{stdio:['pipe','pipe','pipe']});
    child.stderr.resume();this.children.push(child);
    return {name,child};
  }
  async actor(label,network,script,args=[],sidecar=false) {
    const actor=await this.createNetworkService(label,network,node,bind(script,'/fixture.mjs'),
      ['node','/fixture.mjs',...args],{interactive:true,alias:sidecar?'proxy':label});
    actor.call=await attachJsonLineRpc(actor.child,{role:sidecar?'proxy':null});return actor;
  }
  async certificates() {
    await docker('image','inspect',cryptoImage);
    const script=`umask 077
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 30 -subj '/CN=TokenForge Network Fixture CA' -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout /operator/ca.key -out /operator/ca.crt
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=app.localhost' -keyout /tls/server.key -out /operator/server.csr
printf '%s\\n' 'basicConstraints=critical,CA:FALSE' 'keyUsage=critical,digitalSignature,keyEncipherment' 'extendedKeyUsage=serverAuth' 'subjectAltName=DNS:app.localhost,DNS:issuer.localhost,DNS:gateway.localhost' > /operator/leaf.ext
openssl x509 -req -in /operator/server.csr -CA /operator/ca.crt -CAkey /operator/ca.key -CAcreateserial -days 7 -sha256 -extfile /operator/leaf.ext -out /tls/server.crt`;
    await docker('run','--rm',...common(),...this.sub('tls','/tls'),...this.sub('operator','/operator'),
      '--entrypoint','sh',cryptoImage,'-euc',script);
    this.ca=(await docker('run','--rm',...common(),...this.sub('operator','/operator',true),
      '--entrypoint','cat',cryptoImage,'/operator/ca.crt')).stdout;
  }
  async startNetwork() {
    if(packaged)for(const image of Object.values(packaged.images)){
      const actual=JSON.parse((await docker('image','inspect',image.reference)).stdout)[0];assert.equal(actual.Id,image.id,'frozen image identity');
    }
    for(const image of [node,tlsImage])await docker('image','inspect',image);
    await mkdir(root+'product/.runtime',{recursive:true});
    if(!packaged){const require=createRequire(new URL('../web/package.json',import.meta.url));
    await require('esbuild').build({entryPoints:[root+'product/scripts/egress-client.mjs'],outfile:root+this.bundle,
      bundle:true,platform:'browser',external:['node:*'],format:'esm',target:'es2022',legalComments:'eof'});}
    this.stage='provision';await this.provisionState();assert.equal(this.seed.codes.length,5);assert.equal(new Set(this.seed.codes).size,5);
    this.stage='certificates';await this.certificates();this.stage='backend';await this.startGeneration();
    this.stage='networks';
    this.egress=await this.network('egress');
    this.clientNetworks=[];for(const name of ['a','b','c','d','e'])this.clientNetworks.push(await this.network('client-'+name));
    this.stage='tls';const tlsMounts=[...this.sub('tls','/tls',true),...this.sub('app','/app',true),
      ...this.sub('gateway','/gateway-a',true),...this.sub('gateway-b','/gateway-b',true),...bind('product/deploy/nginx-separated.conf','/etc/nginx/nginx.conf')];
    await docker('run','--rm',...common(),...tlsMounts,'--entrypoint','nginx',tlsImage,'-t');
    this.tls=await this.createNetworkService('tls',this.egress,tlsImage,tlsMounts,[]);
    await docker('exec',this.tls.name,'nginx','-t');
    const proxyNetwork=this.nativeBrowserProbe?await this.network('native-browser-probe',{internal:false}):this.clientNetworks[0];
    this.stage='proxy';this.proxy=await this.actor('proxy',proxyNetwork,'product/scripts/egress-network.mjs',['proxy','--direct-tls'],true);
    const connect=(network,alias)=>this.compose?this.compose.connect(this.proxy.name,network,alias):docker('network','connect',...(alias?['--alias',alias]:[]),network,this.proxy.name);
    if(this.nativeBrowserProbe)await connect(this.clientNetworks[0],'proxy');
    await connect(this.egress);
    for(const net of this.clientNetworks.slice(1))await connect(net,'proxy');
    this.stage='clients';for(const [i,name]of ['a','b','c','d','e'].entries())this.clients.push(await this.actor('client-'+name,this.clientNetworks[i],this.bundle));
    this.tlsIp=(await this.inspect(this.tls.name)).NetworkSettings.Networks[this.egress].IPAddress;
    this.proxyIp=(await this.inspect(this.proxy.name)).NetworkSettings.Networks[this.egress].IPAddress;
    this.clientIps=[];
    for(const [i,client]of this.clients.entries()){
      const info=await this.inspect(client.name);
      assert.deepEqual(Object.keys(info.NetworkSettings.Networks),[this.clientNetworks[i]]);
      assert.deepEqual(info.Mounts.map(m=>m.Destination),['/fixture.mjs']);
      assert.equal(info.Config.User,'10001:10001');assert.equal(info.HostConfig.ReadonlyRootfs,true);
      assert.equal(Object.keys(info.HostConfig.PortBindings??{}).length,0);
      this.clientIps.push(info.NetworkSettings.Networks[this.clientNetworks[i]].IPAddress);
      await client.call('transport-init',{ca:this.ca,policy:this.seed.policy});
    }
    if(this.nativeBrowserProbe){const port=(await this.inspect(this.proxy.name)).NetworkSettings.Ports['8080/tcp'];assert.equal(port.length,1);assert.equal(port[0].HostIp,'127.0.0.1');this.nativeProxyPort=Number(port[0].HostPort);}
    if(this.beforeActivate)await this.beforeActivate(this);
    this.stage='activation';await this.startCoordinator();
    this.identity=await this.serviceIdentity();this.coreIdentity=await this.coreServiceIdentity();this.stage=null;
  }
  async coreServiceIdentity() {
    const roles=[this.a,this.b,this.origin,this.redis,this.coordinator];const values=[];
    for(const role of roles){const item=await this.inspect(role.name);assert.ok(item.State.Running);
      assert.equal(item.HostConfig.NetworkMode,'none');assert.equal(Object.keys(item.HostConfig.PortBindings??{}).length,0);
      values.push([item.Id,item.State.StartedAt,item.State.Pid]);}
    return JSON.stringify(values);
  }
  async serviceIdentity() {
    const roles=[this.issuer,this.a,this.b,this.origin,this.redis,...(this.issuerRedis?[this.issuerRedis]:[]),this.coordinator];const values=[];
    for(const role of roles){const item=await this.inspect(role.name);assert.ok(item.State.Running);
      assert.equal(item.HostConfig.NetworkMode,'none');assert.equal(Object.keys(item.HostConfig.PortBindings??{}).length,0);
      values.push([item.Id,item.State.StartedAt,item.State.Pid]);}
    return JSON.stringify(values);
  }
  async observeNetwork({allowIssuerOutage=false}={}) {
    if(allowIssuerOutage)assert.equal(await this.coreServiceIdentity(),this.coreIdentity,'core service continuity');
    else assert.equal(await this.serviceIdentity(),this.identity,'service continuity');
    const origin=await this.observe();
    const prefix=`tf:holder:separated:${this.seed.policy.service_id}:${this.seed.policy.generation_id}:spent:*`;
    const value=(await docker('exec',this.redis.name,'redis-cli','-s','/redis/redis.sock','--raw','EVAL',
      "return #redis.call('KEYS',ARGV[1])",'0',prefix)).stdout.trim();assert.match(value,/^(0|[1-9][0-9]*)$/);
    return {origin_arrivals:origin.protected_requests_received,origin_served:origin.resources_served,
      origin_active:origin.active_work,spends:Number(value)};
  }
  async fence() {
    this.supervising=false;await this.heartbeat;
    const reply=await this.control({action:'fence'});this.fenceResult=reply.fence;return reply.fence;
  }
  async finish() {
    let failed;
    if(this.control&&!this.fenceResult){try{await this.fence();}catch(e){failed=e;}}
    try{await super.finish();}catch(e){console.error(JSON.stringify({cleanup_error:this.cleanupErrors??[String(e.message).slice(0,120)]}));failed??=e;}
    for(const name of [...this.networks].reverse()){
      try{const info=JSON.parse((await docker('network','inspect',name)).stdout)[0];
        assert.equal(info.Labels?.['tokenforge.owner'],this.prefix);await docker('network','rm',name);
      }catch(e){failed??=e;}
    }
    if(!packaged)await unlink(root+this.bundle).catch(()=>{});
    if(failed){this.cleanup=false;throw failed;}
  }
}
