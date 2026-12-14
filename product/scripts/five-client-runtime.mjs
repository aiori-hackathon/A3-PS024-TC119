// Private five-client network fixture; reusable by the local demo controller.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {readFile,mkdir,unlink} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {SeparatedRuntime,docker,context,root,node,rust,redis,common,bind} from './separated-runtime.mjs';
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
    this.replayLost=false;this.recovered=false;this.generationIndex=0;this.issuerRestartCount=0;this.replayLossCount=0;this.activeCandidateDir=null;this.generationHistory=[];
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
    assert.ok(typeof this.bundle === 'string' && this.bundle.startsWith('product/') && !this.bundle.includes('undefined'), 'invalid client bundle path');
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
    this.identity=await this.serviceIdentity();this.coreIdentity=await this.coreServiceIdentity();this.generationHistory.push(this.seed.policy.generation_id);this.stage=null;
  }
  async redisRunId(containerName, sock) {
    return (await docker('exec', containerName, 'redis-cli', '-s', sock, '--raw', 'INFO', 'server')).stdout.match(/run_id:([a-f0-9]+)/)?.[1] ?? null;
  }
  async runtimeIdentity() {
    const idOf = async item => item ? (await this.inspect(item.name)).Id : null;
    return {
      generation_id: this.seed.policy.generation_id,
      service_id: this.seed.policy.service_id,
      issuer_id: await idOf(this.issuer),
      issuer_redis_id: await idOf(this.issuerRedis),
      issuer_redis_run_id: this.issuerRedis ? await this.redisRunId(this.issuerRedis.name, '/issuer-redis/redis.sock') : null,
      replay_redis_id: await idOf(this.redis),
      replay_redis_run_id: this.redis ? await this.redisRunId(this.redis.name, '/redis/redis.sock') : null,
      a_id: await idOf(this.a),
      b_id: await idOf(this.b),
      origin_id: await idOf(this.origin),
      coordinator_id: await idOf(this.coordinator),
    };
  }
  async killIssuer() {
    const before = await this.runtimeIdentity();
    await this.stop(this.issuer);
    const deadline = Date.now() + 10000;
    let status = await this.control({ action: 'status' });
    while (status.issuer_available && Date.now() < deadline) {
      await sleep(150);
      status = await this.control({ action: 'status' });
    }
    assert.equal(status.issuer_available, false, 'coordinator must observe issuer outage');
    return { before, status };
  }
  async restartIssuer() {
    await this.removeSockets([...this.sub('issuer-public', '/issuer-public'), ...this.sub('admission', '/admission'), ...this.sub('issuer-control', '/issuer-control')],
      'rm -f /issuer-public/issuer.sock /admission/admission.sock /issuer-control/control.sock');
    const suffix = `-r${++this.issuerRestartCount}`;
    try {
      this.issuer = await this.start('issuer', rust, this.issuerMounts(),
        ['/binaries/tokenforge-admin', 'serve-separated-role', '--role', 'issuer', ...this.storageArgs()],
        'issuer-managed-started', false, { suffix });
    } catch {
      const status = await this.control({ action: 'status' }).catch(() => null);
      return {
        refused: true,
        status: status ?? { state: 'UNKNOWN', issuer_available: false, issuer_store_faulted: false, status_unavailable: true },
        identity: await this.runtimeIdentity().catch(() => null),
      };
    }
    const deadline = Date.now() + 12000;
    let status = await this.control({ action: 'status' }).catch(() => null);
    while (status && !status.issuer_available && !status.issuer_store_faulted && status.state === 'ACTIVE' && Date.now() < deadline) {
      await sleep(150);
      status = await this.control({ action: 'status' }).catch(() => null);
    }
    if (!status) {
      return {
        refused: false,
        status: { state: 'UNKNOWN', issuer_available: false, issuer_store_faulted: false, status_unavailable: true },
        identity: await this.runtimeIdentity().catch(() => null),
      };
    }
    if (status.issuer_available && status.state === 'ACTIVE') {
      this.identity = await this.serviceIdentity();
    }
    return { status, identity: await this.runtimeIdentity() };
  }
  async loseReplayRedis() {
    const beforeId = (await this.inspect(this.redis.name)).Id;
    const beforeRunId = await this.redisRunId(this.redis.name, '/redis/redis.sock');
    await docker('stop', '--time', '2', this.redis.name).catch(() => {});
    await docker('rm', '-f', this.redis.name).catch(() => {});
    await this.removeSockets(this.sub('redis', '/redis'), 'rm -f /redis/redis.sock');
    this.redis = await this.start('redis', redis, [...this.sub('redis', '/redis'), '--tmpfs', '/data:rw,size=1m,uid=10001,gid=10001'],
      ['redis-server', '--port', '0', '--unixsocket', '/redis/redis.sock', '--unixsocketperm', '600', '--save', '', '--appendonly', 'no',
        '--maxmemory', '33554432', '--maxmemory-policy', 'noeviction', '--loglevel', 'notice'],
      'Ready to accept connections', false, { suffix: `-lost${++this.replayLossCount}` });
    const afterId = (await this.inspect(this.redis.name)).Id;
    const afterRunId = await this.redisRunId(this.redis.name, '/redis/redis.sock');
    assert.notEqual(afterId, beforeId, 'replay Redis container must be replaced');
    assert.notEqual(afterRunId, beforeRunId, 'replay Redis run_id must change');
    this.replayLost = true;
    const deadline = Date.now() + 10000;
    let status = await this.control({ action: 'status' });
    while (status.state === 'ACTIVE' && Date.now() < deadline) {
      await sleep(150);
      status = await this.control({ action: 'status' });
    }
    assert.notEqual(status.state, 'ACTIVE', 'authority must close on replay Redis loss');
    let onlineFenceComplete = false;
    try {
      const f = await this.fence();
      onlineFenceComplete = f?.fence_complete === true;
    } catch {
      onlineFenceComplete = false;
      this.fenceResult = { fence_complete: false, reason: 'replay-lost' };
    }
    return { before_id: beforeId, before_run_id: beforeRunId, after_id: afterId, after_run_id: afterRunId, status, online_fence_complete: onlineFenceComplete };
  }
  async recoverGeneration({ faultInject = null } = {}) {
    const readMarker = async () => {
      const raw = (await docker('run', '--rm', ...common(), '--mount', `type=volume,source=${this.volume},target=/fixture,readonly`,
        '--entrypoint', 'sh', rust, '-euc', 'if [ -f /fixture/recovery-candidate.json ]; then cat /fixture/recovery-candidate.json; fi')).stdout.trim();
      return raw ? JSON.parse(raw) : null;
    };
    const writeMarker = async obj => {
      const b64 = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
      await docker('run', '--rm', ...common(), '--mount', `type=volume,source=${this.volume},target=/fixture`,
        '--entrypoint', 'node', node, '-e',
        `const fs=require('fs');const d=Buffer.from(${JSON.stringify(b64)},'base64');const tmp='/fixture/recovery-candidate.json.tmp';const fd=fs.openSync(tmp,'w',0o600);fs.writeSync(fd,d);fs.fsyncSync(fd);fs.closeSync(fd);fs.renameSync(tmp,'/fixture/recovery-candidate.json');const dfd=fs.openSync('/fixture','r');fs.fsyncSync(dfd);fs.closeSync(dfd);`);
    };
    const hashCandidateFiles = async dir => {
      const out = (await docker('run', '--rm', ...common(),
        ...this.sub(`${dir}/config`, '/cfg', true),
        ...this.sub(`${dir}/issuer-key`, '/ik', true),
        ...this.sub(`${dir}/holder`, '/hl', true),
        '--entrypoint', 'node', node, '-e',
        `const fs=require('fs'),c=require('crypto');const h=b=>c.createHash('sha256').update(b).digest('hex');const pol=fs.readFileSync('/cfg/policy.json');const keys=Buffer.concat([fs.readFileSync('/ik/issuer-key.der'),fs.readFileSync('/hl/context.key'),fs.readFileSync('/hl/nonce.key')]);console.log(JSON.stringify({policy_sha256:h(pol),key_sha256:h(keys),policy:JSON.parse(pol.toString('utf8'))}));`)).stdout.trim();
      return JSON.parse(out);
    };
    const checkStaged = async dir => docker('run', '--rm', ...common(), ...this.bin(), ...this.sub(`${dir}/config`, '/config', true),
      ...this.sub('state', '/state'), ...(this.issuerStorage === 'redis' ? this.sub('issuer-redis', '/issuer-redis') : []),
      rust, '/binaries/examples/separated-fixture', 'allocation', ...this.storageArgs()).then(() => true, () => false);
    const removeSocketsAll = () => this.removeSockets(
      [...this.sub('app', '/app'), ...this.sub('gateway', '/gateway'), ...this.sub('gateway-b', '/gateway-b'),
        ...this.sub('issuer-public', '/issuer-public'), ...this.sub('admission', '/admission'),
        ...this.sub('issuer-control', '/issuer-control'), ...this.sub('a-control', '/a-control'), ...this.sub('b-control', '/b-control'),
        ...this.sub('coordinator', '/coordinator'), ...this.sub('origin', '/origin'), ...this.sub('origin-observer', '/origin-observer')],
      'rm -f /app/app.sock /gateway/gateway.sock /gateway-b/gateway.sock /issuer-public/issuer.sock /admission/admission.sock /issuer-control/control.sock /a-control/control.sock /b-control/control.sock /coordinator/control.sock /origin/resource.sock /origin-observer/resource.sock',
    );

    let marker = await readMarker();
    const validPhases = ['PREPARED', 'STAGED', 'SERVICES_STARTED', 'ACTIVATED', 'SYNCHRONIZED'];
    if (marker !== null) {
      if (!marker || typeof marker !== 'object' || marker.schema !== 'tf-recovery-candidate-1'
        || !validPhases.includes(marker.phase)
        || typeof marker.old_generation_id !== 'string' || !marker.old_generation_id
        || typeof marker.candidate_generation_id !== 'string' || !marker.candidate_generation_id
        || typeof marker.candidate_policy_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(marker.candidate_policy_sha256)
        || typeof marker.candidate_key_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(marker.candidate_key_sha256)
        || !Number.isSafeInteger(marker.candidate_gen_index) || marker.candidate_gen_index < 1) {
        throw Error('RECOVERY_MARKER_MISMATCH');
      }
    }

    const hasResumableCandidate = Boolean(marker && marker.phase !== 'SYNCHRONIZED');
    const prevPolicy = this.seed.policy;
    const prevCandidateDir = this.activeCandidateDir;
    const prevGenIndex = this.generationIndex;
    const oldGen = hasResumableCandidate ? marker.old_generation_id : prevPolicy.generation_id;
    let candDir, candGenIndex, nextPolicy, alreadyStaged = false;

    if (hasResumableCandidate) {
      candDir = `candidates/${marker.candidate_generation_id}`;
      candGenIndex = marker.candidate_gen_index;
      let candInfo;
      try { candInfo = await hashCandidateFiles(candDir); } catch { throw Error('RECOVERY_MARKER_MISMATCH'); }
      if (candInfo.policy.generation_id !== marker.candidate_generation_id
        || candInfo.policy_sha256 !== marker.candidate_policy_sha256
        || candInfo.key_sha256 !== marker.candidate_key_sha256) {
        throw Error('RECOVERY_MARKER_MISMATCH');
      }
      nextPolicy = candInfo.policy;
      if (marker.phase !== 'ACTIVATED') {
        const remHorizon = nextPolicy.window_end_ms - Date.now();
        if (remHorizon < (nextPolicy.rolling?.token_ttl_ms??120000)) throw Error('HORIZON_EXHAUSTED');
      }
      alreadyStaged = await checkStaged(candDir);
    } else {
      if (marker && marker.candidate_generation_id !== prevPolicy.generation_id) {
        throw Error('RECOVERY_MARKER_MISMATCH');
      }
      const remHorizon = prevPolicy.window_end_ms - Date.now();
      if (remHorizon < (prevPolicy.rolling?.token_ttl_ms??120000)) throw Error('HORIZON_EXHAUSTED');
      if (faultInject === 'after-seed-select') throw Error('INJECTED_INTERRUPTION_AFTER_SEED_SELECT');

      // 1. Stop all old authority-serving processes (keep issuer-redis running in R).
      this.supervising = false;
      await this.heartbeat?.catch(() => {});
      for (const item of [this.coordinator, this.a, this.b, this.issuer, this.origin, this.app, this.tls]) {
        if (!item) continue;
        const running = (await docker('inspect', '--format', '{{.State.Running}}', item.name)).stdout.trim() === 'true';
        if (running) await this.stop(item);
      }
      // 2. Acquire kernel locks & offline-retire old generation in intact ledger.
      await this.offline('retire-separated-after-stop');
      // 3. Prepare successor candidate into candidates/<candidate_generation_id>/
      await docker('run', '--rm', ...common(), '--mount', `type=volume,source=${this.volume},target=/fixture`,
        '--entrypoint', 'sh', rust, '-euc', 'rm -rf /fixture/next-config /fixture/next-issuer-key /fixture/next-holder');
      await this.helper('prepare-successor', ['--mount', `type=volume,source=${this.volume},target=/fixture`]);
      const rawNextPol = (await docker('run', '--rm', ...common(), ...this.sub('next-config', '/cfg', true),
        '--entrypoint', 'cat', rust, '/cfg/policy.json')).stdout;
      nextPolicy = JSON.parse(rawNextPol);
      const candId = nextPolicy.generation_id;
      candDir = `candidates/${candId}`;
      candGenIndex = prevGenIndex + 1;
      await docker('run', '--rm', ...common(), '--mount', `type=volume,source=${this.volume},target=/fixture`,
        '--entrypoint', 'sh', rust, '-euc',
        `mkdir -m 700 -p /fixture/candidates /fixture/${candDir} && mv /fixture/next-config /fixture/${candDir}/config && mv /fixture/next-issuer-key /fixture/${candDir}/issuer-key && mv /fixture/next-holder /fixture/${candDir}/holder`);
      const candInfo = await hashCandidateFiles(candDir);
      marker = {
        schema: 'tf-recovery-candidate-1',
        old_generation_id: oldGen,
        candidate_generation_id: candId,
        candidate_gen_index: candGenIndex,
        candidate_policy_sha256: candInfo.policy_sha256,
        candidate_key_sha256: candInfo.key_sha256,
        phase: 'PREPARED',
        created_at_ms: Date.now(),
      };
      await writeMarker(marker);
    }

    if (faultInject === 'after-prepare') throw Error('INJECTED_INTERRUPTION_AFTER_PREPARE');

    if (marker.phase === 'PREPARED') {
      if (!alreadyStaged) {
        // Ensure old roles are stopped and old generation retired before staging.
        this.supervising = false;
        await this.heartbeat?.catch(() => {});
        for (const item of [this.coordinator, this.a, this.b, this.issuer, this.origin, this.app, this.tls]) {
          if (!item) continue;
          const running = (await docker('inspect', '--format', '{{.State.Running}}', item.name)).stdout.trim() === 'true';
          if (running) await this.stop(item);
        }
        await this.offline('retire-separated-after-stop');
        try {
          await this.offline('stage-separated-successor-after-stop', [
            ...this.sub(`${candDir}/config`, '/next-config'),
            ...this.sub(`${candDir}/issuer-key`, '/next-issuer-key'),
            ...this.sub(`${candDir}/holder`, '/next-holder'),
          ]);
        } catch (e) {
          if (!(await checkStaged(candDir))) throw e;
          alreadyStaged = true;
        }
      }
      if (faultInject === 'after-ledger-stage') throw Error('INJECTED_INTERRUPTION_AFTER_LEDGER_STAGE');
      marker = { ...marker, phase: 'STAGED', staged_at_ms: Date.now(), reconciled: alreadyStaged };
      await writeMarker(marker);
    }

    // Check if coordinator is already ACTIVE on this exact candidate (e.g. interrupted after activation before marker write).
    let alreadyActivated = marker.phase === 'ACTIVATED';
    if (!alreadyActivated && marker.phase === 'SERVICES_STARTED' && this.coordinator?.name?.includes(`-g${candGenIndex}`) && this.control) {
      const st = await this.control({ action: 'status' }).catch(() => null);
      if (st?.state === 'ACTIVE') {
        alreadyActivated = true;
        this.activeCandidateDir = candDir;
        this.generationIndex = candGenIndex;
        this.seed.policy = nextPolicy;
        this.replayLost = false;
        this.fenceResult = null;
        marker = { ...marker, phase: 'ACTIVATED', activated_at_ms: Date.now(), reconciled_activation: true };
        await writeMarker(marker);
      }
    }

    if (!alreadyActivated) {
      // Stop/remove any partial candidate containers from an interrupted startup before retrying.
      this.supervising = false;
      await this.heartbeat?.catch(() => {});
      const partialNames = (await docker('ps', '-a', '--filter', `label=tokenforge.owner=${this.prefix}`, '--format', '{{.Names}}')).stdout
        .trim().split(/\r?\n/).filter(n => n && n.includes(`-g${candGenIndex}`));
      for (const n of partialNames) {
        await docker('stop', '--time', '2', n).catch(() => {});
        await docker('rm', '-f', '-v', n).catch(() => {});
      }
      this.names = this.names.filter(x => !partialNames.includes(x));
      await removeSocketsAll();

      marker = { ...marker, phase: 'SERVICES_STARTED', services_started_at_ms: Date.now() };
      await writeMarker(marker);

      this.activeCandidateDir = candDir;
      this.generationIndex = candGenIndex;
      this.seed.policy = nextPolicy;
      this.replayLost = false;
      this.fenceResult = null;
      try {
        if (faultInject === 'after-partial-start') {
          this.origin = await this.start('origin', rust, [...this.bin(), ...this.sub('origin', '/origin'), ...this.sub('origin-observer', '/origin-observer')],
            ['/binaries/tokenforge-example-app', 'serve-origin', '--origin-dir', '/origin', '--observer-dir', '/origin-observer'], 'resource-local-started');
          this.issuer = await this.start('issuer', rust, this.issuerMounts(),
            ['/binaries/tokenforge-admin', 'serve-separated-role', '--role', 'issuer', ...this.storageArgs()], 'issuer-managed-started');
          this.a = await this.start('a', rust, this.gatewayMounts('a'),
            ['/binaries/tokenforge-admin', 'serve-separated-role', '--role', 'a'], 'gateway-managed-started');
          throw Error('INJECTED_INTERRUPTION_AFTER_PARTIAL_START');
        }
        await this.startGeneration();
        const tlsMounts = [...this.sub('tls', '/tls', true), ...this.sub('app', '/app', true),
          ...this.sub('gateway', '/gateway-a', true), ...this.sub('gateway-b', '/gateway-b', true), ...bind('product/deploy/nginx-separated.conf', '/etc/nginx/nginx.conf')];
        this.tls = await this.createNetworkService(`tls-g${this.generationIndex}`, this.egress, tlsImage, tlsMounts, [], { alias: 'tls' });
        await docker('exec', this.tls.name, 'nginx', '-t');
        await this.startCoordinator();
      } catch (e) {
        // Restore in-memory policy/dir only if coordinator did not activate; marker remains authoritative on disk.
        const st = await this.control?.({ action: 'status' }).catch(() => null);
        if (st?.state !== 'ACTIVE') {
          this.activeCandidateDir = prevCandidateDir;
          this.generationIndex = prevGenIndex;
          this.seed.policy = prevPolicy;
        }
        throw e;
      }
      if (faultInject === 'after-activation-before-marker') throw Error('INJECTED_INTERRUPTION_AFTER_ACTIVATION_BEFORE_MARKER');
      marker = { ...marker, phase: 'ACTIVATED', activated_at_ms: Date.now() };
      await writeMarker(marker);
    }

    this.recovered = true;
    this.identity = await this.serviceIdentity();
    this.coreIdentity = await this.coreServiceIdentity();
    if (!this.generationHistory.includes(nextPolicy.generation_id)) {
      this.generationHistory.push(nextPolicy.generation_id);
    }

    for (const [i, client] of this.clients.entries()) {
      const ack = await client.call('adopt-successor', { ca: this.ca, policy: nextPolicy, code: this.seed.codes[i] });
      assert.equal(ack?.adopted, true, `client ${i} adopt ack`);
      assert.equal(ack?.ready, true, `client ${i} adopt ready`);
      assert.equal(ack?.generation_id, nextPolicy.generation_id, `client ${i} adopt generation mismatch`);
      assert.match(String(ack?.policy_digest ?? ''), /^[a-f0-9]{64}$/, `client ${i} policy_digest`);
      const st = await client.call('status');
      assert.equal(st?.adopted, true, `client ${i} status not adopted`);
      assert.equal(st?.generation_id, nextPolicy.generation_id, `client ${i} status generation mismatch`);
      assert.equal(st?.policy_digest, ack.policy_digest, `client ${i} status policy_digest mismatch`);
      if (faultInject === 'after-partial-adopt' && i === 0) throw Error('INJECTED_INTERRUPTION_AFTER_PARTIAL_ADOPT');
    }
    marker = { ...marker, phase: 'SYNCHRONIZED', synchronized_at_ms: Date.now() };
    await writeMarker(marker);

    return {
      old_generation_id: oldGen,
      new_generation_id: nextPolicy.generation_id,
      candidate_dir: candDir,
      candidate_policy_sha256: marker.candidate_policy_sha256,
      candidate_key_sha256: marker.candidate_key_sha256,
      marker_phase: marker.phase,
      generation_history: [...this.generationHistory],
      identity: await this.runtimeIdentity(),
    };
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
    if(!this.replayLost){
      if(allowIssuerOutage)assert.equal(await this.coreServiceIdentity(),this.coreIdentity,'core service continuity');
      else assert.equal(await this.serviceIdentity(),this.identity,'service continuity');
    }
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
    if(this.control&&!this.fenceResult){
      try{await this.fence();}
      catch(e){
        if(this.replayLost&&!this.recovered){this.fenceResult={fence_complete:false,reason:'replay-lost'};}
        else{failed=e;}
      }
    }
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
