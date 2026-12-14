// Trusted local operator. No client-supplied commands, addresses or identity inputs.
import {performance} from 'node:perf_hooks';
import {FiveClientRuntime} from './five-client-runtime.mjs';
import {classifyEventStatus,classifyEventCategory} from './demo-events.mjs';
const labels=['A','B','C','D','E'];
const emptyVoucher=()=>({state:'NONE',authorizedCount:0,expiresMs:null,expiredTestable:false});
const emptyClient=label=>({label,available:null,state:'not-started',pending:false,voucher:emptyVoucher(),delivered:0,refused:0,uncertain:0,observed_at:null});
const allowedStates=new Set(['ready','acquiring','usable','issuance-retry-available','expired','refused','resource-outcome-uncertain','disposed']);
export class ControlError extends Error {constructor(code,status=400){super(code);this.status=status;}}
export function validateAction(value){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new ControlError('INVALID_ACTION');
  const keys=Object.keys(value).sort().join(',');
  if(['start','stop','observe','holder-check','kill-issuer','restart-issuer','lose-replay-redis','recover-generation'].includes(value.action)&&keys==='action')return value;
  if(['acquire','get-voucher','get-tokens','same-token-race','test-retired'].includes(value.action)&&keys==='action,client'&&labels.includes(value.client))return value;
  if(value.action==='get-tokens'&&keys==='action,client,count'&&labels.includes(value.client)&&Number.isInteger(value.count)&&value.count>=1&&value.count<=100)return value;
  if(value.action==='alias'&&keys==='action,client'&&value.client==='A')return value;
  if(value.action==='access'&&keys==='action,client,count'&&labels.includes(value.client)&&Number.isInteger(value.count)&&value.count>=1&&value.count<=51)return value;
  throw new ControlError('INVALID_ACTION');
}
export class FiveClientController {
  constructor({issuerStorage='sqlite',binariesDir=null,runtimeFactory=()=>new FiveClientRuntime({rolling:true,issuerStorage,binariesDir}),now=()=>Date.now(),monotonicNow=()=>performance.now()}={}){
    if(!['sqlite','redis'].includes(issuerStorage))throw Error('invalid issuerStorage');
    this.issuerStorage=issuerStorage;this.binariesDir=binariesDir;
    this.factory=runtimeFactory;this.now=now;this.monotonicNow=monotonicNow;this.phase='IDLE';this.started=false;this.busy=false;this.operation=0;
    this.clients=labels.map(emptyClient);this.events=[];this.droppedEvents=0;this.sourceDropped={};this.currentOpRef=null;this.currentOpStartedMono=null;this.observation=null;this.members=null;this.runtime=null;
    this.policy=null;this.observedAt=null;this.last=null;this.job=Promise.resolve();this.sequence=0;this.run=null;
    this.cleanup={fence:false,removed:false};
    this.resource=null;this.holderCheck=null;this.raceResult=null;this.recoveryState={phase:'IDLE',issuer_outage:null,issuer_restart:null,replay_loss:null,recovery:null,retired_test:null};
    this.listeners=new Set();this.diagnostics=Promise.resolve();this.observing=false;this.diagnosticsAgain=false;
  }
  subscribe(listener){this.listeners.add(listener);return ()=>this.listeners.delete(listener);}
  changed(){for(const listener of this.listeners)try{listener();}catch{/* An observer cannot interrupt an action. */}}
  event(action,client,result,details={}){
    const source=details.source??(client?'client':'controller');
    const isService=['a','b','issuer','origin','coordinator'].includes(source);
    const status=classifyEventStatus({action,result,source});
    const category=classifyEventCategory({action,result,source});
    const demo_ref=isService?null:(details.demo_ref??this.currentOpRef??null);
    const elapsed_ms=(!isService&&!details.informational&&this.currentOpStartedMono!==null&&!['STARTED','STARTING','FENCING'].includes(result))?Math.max(0,Math.round(this.monotonicNow()-this.currentOpStartedMono)):null;
    if(isService&&Number.isSafeInteger(details.dropped)&&details.dropped>=0){
      this.sourceDropped[source]=Math.max(this.sourceDropped[source]??0,details.dropped);
    }
    this.events.push({id:++this.sequence,at:new Date(this.now()).toISOString(),action,client:isService?null:(client??null),source,result,status,category,...(demo_ref?{demo_ref}:{}),...(elapsed_ms!==null?{elapsed_ms}:{}),...details});
    while(this.events.length>200){this.events.shift();this.droppedEvents++;}
    if(!details.informational)this.last=result;this.changed();
  }
  call(index,op,input={}){return this.runtime.clients[index].call(op,input,stage=>this.event('protocol',labels[index],stage,{source:'client',informational:true}));}
  snapshot(){
    const expired=this.policy&&this.now()>=this.policy.end&&['RUNNING','FENCED'].includes(this.phase);
    return structuredClone({phase:expired&&this.phase==='RUNNING'?'EXPIRED':this.phase,busy:this.busy,operation:this.operation,
      run:this.run,server_now:this.now(),policy:this.policy,clients:this.clients.map(c=>expired?{...c,available:c.available===null?null:0,state:c.state==='unavailable'?'unavailable':'expired'}:{...c,available:c.available!==null&&c.token_expiries_ms?c.token_expiries_ms.filter(t=>t>this.now()).length:c.available}),
      observation:this.observation,observed_at:this.observedAt,members:this.members,events:this.events,events_dropped:this.droppedEvents,source_events_dropped:{...this.sourceDropped},events_total:this.sequence,last:this.last,startup_failure:this.startupFailure??null,cleanup:this.cleanup,resource:this.resource,holder_check:this.holderCheck,race_result:this.raceResult,recovery_state:this.recoveryState,compose_project:this.runtime?.compose?this.run:null,issuer_storage:this.issuerStorage});
  }
  submit(input){
    const action=validateAction(input);if(this.busy)throw new ControlError('ACTION_IN_PROGRESS',409);
    if(action.action==='start'&&this.started)throw new ControlError('RUN_ALREADY_CREATED',409);
    if(action.action==='stop'&&(!this.runtime||this.phase==='STOPPED'||this.cleanup.removed))throw new ControlError('NO_ACTIVE_RUN',409);
    if(!['start','stop'].includes(action.action)&&!['RUNNING','FENCED','REPLAY_LOST','ISSUER_OUTAGE','ISSUER_FAULTED_TERMINAL'].includes(this.phase))throw new ControlError('RUN_NOT_AVAILABLE',409);
    if(['acquire','get-voucher','get-tokens','access','alias','holder-check','same-token-race','test-retired'].includes(action.action)&&(!['RUNNING','ISSUER_OUTAGE'].includes(this.phase)||this.now()>=this.policy.end))throw new ControlError('ALLOWANCE_CLOSED',409);
    if(action.action==='alias'&&this.snapshot().clients[0].available!==0)throw new ControlError('ALIAS_REQUIRES_EMPTY_A',409);
    this.busy=true;const operation=++this.operation;this.currentOpRef='op-'+String(operation).padStart(3,'0');this.currentOpStartedMono=this.monotonicNow();this.changed();
    this.job=this.execute(action).catch(()=>{
      this.observation=null;this.observedAt=null;this.members=null;
      if(action.client){const c=this.clients[labels.indexOf(action.client)];c.available=null;c.state='unavailable';c.observed_at=null;c.uncertain++;}
      else if(action.action!=='observe')this.phase='UNCERTAIN';
      this.event(action.action,action.client,'OPERATION_UNCERTAIN');
    }).finally(()=>{this.currentOpRef=null;this.currentOpStartedMono=null;this.busy=false;this.changed();});
    return {operation};
  }
  async clientStatus(index){
    const status=await this.runtime.clients[index].call('status');
    const max=this.policy.rolling?this.policy.quota*(Math.ceil(this.policy.rolling.token_ttl_ms/this.policy.rolling.quota_period_ms)+1):this.policy.quota;
    if(!Number.isInteger(status.available)||status.available<0||status.available>max||!allowedStates.has(status.state)||typeof status.pending!=='boolean')throw Error('bad status');
    if(status.tokenExpiriesMs!==undefined&&(!Array.isArray(status.tokenExpiriesMs)||status.tokenExpiriesMs.length!==status.available||status.tokenExpiriesMs.some(t=>!Number.isSafeInteger(t)||t<0||t>this.policy.end)))throw Error('bad expiry status');
    const voucher=status.voucher??emptyVoucher();
    Object.assign(this.clients[index],{available:status.available,retired_tokens:status.retiredTokens??0,state:status.state,pending:status.pending,voucher,token_expiries_ms:status.tokenExpiriesMs??null,expires_ms:status.expiresMs??null,voucher_expires_ms:voucher.expiresMs??status.voucherExpiresMs??null,observed_at:new Date(this.now()).toISOString()});
    this.changed();
  }
  refreshDiagnostics(){
    if(this.observing){this.diagnosticsAgain=true;return this.diagnostics;}
    if(!this.runtime||!['RUNNING','FENCED','ISSUER_OUTAGE','REPLAY_LOST'].includes(this.phase))return this.diagnostics;
    this.observing=true;
    this.diagnostics=this.observe(false).finally(()=>{this.observing=false;this.changed();
      const again=this.diagnosticsAgain;this.diagnosticsAgain=false;
      if(again&&['RUNNING','FENCED'].includes(this.phase))return this.refreshDiagnostics();
    });
    return this.diagnostics;
  }
  async observe(refreshActors=true){
    try{
      const status=await this.runtime.control({action:'status'}),observation=await this.runtime.observeNetwork({allowIssuerOutage:true});
      const roleList=['a','b','issuer','origin','redis',...(this.issuerStorage==='redis'?['issuerRedis']:[]),'coordinator'];
      const roles=Object.fromEntries(await Promise.all(roleList.map(async role=>[role==='issuerRedis'?'issuer-redis':role,(await this.runtime.inspect(this.runtime[role].name)).State.Running===true])));
      let common=this.observation?.common_egress??false;
      if(refreshActors){common=true;for(const actor of this.runtime.clients){const path=await actor.call('path-stats');if(path.egress_peers.length!==1||path.egress_peers[0]!==this.runtime.proxyIp)common=false;}}
      this.observation={...observation,common_egress:common};this.observedAt=new Date(this.now()).toISOString();
      this.members={processes:roles,authority:status.state,issuer_available:status.issuer_available===true};
      if(status.state!=='ACTIVE'&&this.phase==='RUNNING'&&this.now()<this.policy.end)this.phase='FENCED';
    }catch{this.observation=null;this.observedAt=null;this.members=null;this.event('observe',null,'OBSERVATION_UNAVAILABLE');}
    if(refreshActors)for(let i=0;i<5;i++){
      try{await this.clientStatus(i);}catch{Object.assign(this.clients[i],{available:null,state:'unavailable',pending:false,observed_at:null});}
    }
    this.changed();
  }
  async execute(input){
    const {action,client:label}=input;
    if(action==='start'){
      this.started=true;this.phase='STARTING';this.runtime=this.factory();this.run=this.runtime.prefix;
      this.runtime.onServiceEvent=e=>this.event('service',null,e.step,{source:e.service,emitted_at:e.at_ms,service_sequence:e.seq,dropped:e.dropped,informational:true});
      this.event(action,null,'STARTING');
      try{
        await this.runtime.startNetwork();const policy=this.runtime.seed.policy;
        this.policy={quota:policy.quota,start:policy.window_start_ms,end:policy.window_end_ms,...(policy.rolling?{rolling:policy.rolling}:{})};
        for(let i=0;i<5;i++)await this.runtime.clients[i].call('setup',{ca:this.runtime.ca,policy,code:this.runtime.seed.codes[i]});
        this.phase='RUNNING';this.recoveryState={phase:'ACTIVE',issuer_outage:null,issuer_restart:null,replay_loss:null,recovery:null,retired_test:null};await this.observe();this.event(action,null,this.phase==='RUNNING'?'SERVICES_RUNNING':'AUTHORITY_CLOSED');
      }catch(error){
        this.startupFailure={stage:this.runtime.stage??'startup',code:typeof error.code==='number'?error.code:null};
        try{await this.runtime.finish();this.cleanup.removed=this.runtime.cleanup===true;}catch{/* retain uncertainty */}
        this.phase='UNCERTAIN';throw Error('start unavailable');
      }
      return;
    }
    if(action==='stop'){
      this.phase='FENCING';this.event(action,null,'FENCING');
      await this.diagnostics;
      try{const fence=await this.runtime.fence();this.cleanup.fence=fence.fence_complete===true;}
      finally{await this.runtime.finish();this.cleanup.removed=this.runtime.cleanup===true;}
      if(!this.cleanup.fence&&!(this.runtime.replayLost&&!this.runtime.recovered))throw Error('stop incomplete');
      if(!this.cleanup.removed)throw Error('stop incomplete');
      this.phase='STOPPED';this.members=null;this.observation=null;this.observedAt=null;this.resource=null;
      for(const c of this.clients)Object.assign(c,{available:null,state:'stopped',pending:false,observed_at:null});
      this.event(action,null,'STOPPED');return;
    }
    if(action==='kill-issuer'){
      this.event(action,null,'STARTED');
      const out=await this.runtime.killIssuer();
      this.phase='ISSUER_OUTAGE';await this.observe();
      this.recoveryState={...this.recoveryState,phase:'ISSUER_OUTAGE',issuer_outage:{before:out.before,issuer_available:out.status.issuer_available,authority:out.status.state}};
      this.event(action,null,'ISSUER_OUTAGE');return;
    }
    if(action==='restart-issuer'){
      this.event(action,null,'STARTED');
      if(this.phase!=='ISSUER_OUTAGE'){
        const out=await this.runtime.killIssuer();
        this.phase='ISSUER_OUTAGE';await this.observe();
        this.recoveryState={...this.recoveryState,phase:'ISSUER_OUTAGE',issuer_outage:{before:out.before,issuer_available:out.status.issuer_available,authority:out.status.state}};
        this.event(action,null,'ISSUER_OUTAGE');
      }
      const res=await this.runtime.restartIssuer();
      await this.observe();
      const confirmedFault=res.status?.issuer_store_faulted===true;
      const reattached=!confirmedFault&&res.status?.issuer_available===true&&res.status?.state==='ACTIVE';
      if(confirmedFault){
        this.phase='ISSUER_FAULTED_TERMINAL';
        this.recoveryState={...this.recoveryState,phase:'ISSUER_FAULTED_TERMINAL',issuer_restart:{status:res.status.state,issuer_available:false,issuer_store_faulted:true,cause:'CONFIRMED_STORE_FAULT',identity:res.identity??null}};
        this.event(action,null,'ISSUER_FAULTED_TERMINAL');return;
      }
      if(reattached){
        this.phase='RUNNING';
        this.recoveryState={...this.recoveryState,phase:'REATTACHED',issuer_restart:{status:res.status.state,issuer_available:true,issuer_store_faulted:false,cause:'REATTACHED',identity:res.identity??null}};
        this.event(action,null,'ISSUER_REATTACHED');return;
      }
      this.phase='ISSUER_OUTAGE';
      const cause=res.status?.status_unavailable?'STATUS_UNAVAILABLE':'ISSUER_UNAVAILABLE';
      this.recoveryState={...this.recoveryState,phase:'ISSUER_UNAVAILABLE',issuer_restart:{status:res.status?.state??'UNKNOWN',issuer_available:res.status?.issuer_available===true,issuer_store_faulted:false,cause,identity:res.identity??null}};
      this.event(action,null,'ISSUER_RESTART_UNAVAILABLE');return;
    }
    if(action==='lose-replay-redis'){
      this.event(action,null,'STARTED');
      const res=await this.runtime.loseReplayRedis();
      this.phase='REPLAY_LOST';this.observation=null;this.members={processes:{...this.members?.processes,redis:true},authority:res.status.state,issuer_available:res.status.issuer_available===true};
      this.recoveryState={...this.recoveryState,phase:'REPLAY_LOST',replay_loss:{before_id:res.before_id,before_run_id:res.before_run_id,after_id:res.after_id,after_run_id:res.after_run_id,authority:res.status.state,online_fence_complete:res.online_fence_complete,fence_reason:res.online_fence_complete?null:'replay-guard-lost'}};
      this.event(action,null,'REPLAY_LOST');return;
    }
    if(action==='recover-generation'){
      const prevPhase=this.phase;
      this.event(action,null,'STARTED');
      this.recoveryState={...this.recoveryState,phase:'RECOVERING'};this.changed();
      let res;
      try{
        res=await this.runtime.recoverGeneration();
      }catch(error){
        this.phase=this.runtime.replayLost?'REPLAY_LOST':prevPhase;
        this.recoveryState={...this.recoveryState,phase:'RECOVERY_INCOMPLETE',recovery_error:String(error?.message||'recovery-failed').slice(0,80)};
        this.event(action,null,'RECOVERY_FAILED');
        return;
      }
      this.policy={quota:this.runtime.seed.policy.quota,start:this.runtime.seed.policy.window_start_ms,end:this.runtime.seed.policy.window_end_ms,...(this.runtime.seed.policy.rolling?{rolling:this.runtime.seed.policy.rolling}:{})};
      this.phase='RUNNING';await this.observe(true);
      this.recoveryState={...this.recoveryState,phase:'RECOVERED',recovery:res};
      this.event(action,null,'GENERATION_RECOVERED');return;
    }
    if(action==='test-retired'){
      const index=labels.indexOf(label);
      this.event(action,label,'STARTED');
      await this.diagnostics;await this.observe(false);
      const before=this.observation;
      if(!before){
        this.recoveryState={...this.recoveryState,retired_test:{client:label,state:'INCONCLUSIVE',reason:'OBSERVATION_UNAVAILABLE',tested:false,has_spent:false,has_unspent:false,has_voucher:false,spent_status:'INCONCLUSIVE',unspent_nonce_status:'INCONCLUSIVE',old_voucher_status:'INCONCLUSIVE',spent_token:null,unspent_token:null,old_voucher:null,deltas:null}};
        this.event(action,label,'OBSERVATION_UNAVAILABLE');return;
      }
      const res=await this.call(index,'test-retired');
      await this.observe(false);const after=this.observation;
      const deltas=after?{spends:after.spends-before.spends,origin_arrivals:after.origin_arrivals-before.origin_arrivals,origin_served:after.origin_served-before.origin_served}:null;
      if(!res?.tested||(!res.has_spent&&!res.has_unspent&&!res.has_voucher)){
        this.recoveryState={...this.recoveryState,retired_test:{client:label,state:'NOT_TESTED',reason:'NO_RETIRED_MATERIAL',tested:false,has_spent:false,has_unspent:false,has_voucher:false,spent_status:'NOT_TESTED',unspent_nonce_status:'NOT_TESTED',old_voucher_status:'NOT_TESTED',spent_token:null,unspent_token:null,old_voucher:null,deltas}};
        this.event(action,label,'RETIRED_CREDENTIALS_NOT_TESTED');return;
      }
      const anyAccepted=res.spent_token?.delivered===true||res.unspent_token?.delivered===true||res.old_voucher?.delivered===true;
      const positiveEffect=Boolean(deltas&&(deltas.spends>0||deltas.origin_arrivals>0||deltas.origin_served>0));
      const zeroEffect=Boolean(deltas&&deltas.spends===0&&deltas.origin_arrivals===0&&deltas.origin_served===0);
      const refusalCodes=['ACCESS_DENIED','ALREADY_SPENT','EXPIRED','GENERATION_RETIRED','INVALID_REQUEST'];
      const spentOk=!res.has_spent||Boolean(res.spent_token&&!res.spent_token.delivered&&!res.spent_token.transport_error&&res.spent_token.refused===true&&res.spent_token.status!==null&&refusalCodes.includes(res.spent_token.code));
      const unspentOk=!res.has_unspent||Boolean(res.unspent_token&&res.unspent_token.stage==='nonce'&&!res.unspent_token.delivered&&!res.unspent_token.transport_error&&res.unspent_token.refused===true&&res.unspent_token.status!==null&&refusalCodes.includes(res.unspent_token.code));
      const voucherOk=!res.has_voucher||Boolean(res.old_voucher&&!res.old_voucher.delivered&&!res.old_voucher.transport_error&&res.old_voucher.refused===true&&res.old_voucher.status===410&&res.old_voucher.code==='GENERATION_RETIRED');
      const spent_status=!res.has_spent?'NOT_TESTED':res.spent_token?.delivered?'UNEXPECTED_ACCEPTANCE':spentOk?'REFUSED':'INCONCLUSIVE';
      const unspent_nonce_status=!res.has_unspent?'NOT_TESTED':res.unspent_token?.delivered?'UNEXPECTED_ACCEPTANCE':unspentOk?'REFUSED':'INCONCLUSIVE';
      const old_voucher_status=!res.has_voucher?'NOT_TESTED':res.old_voucher?.delivered?'UNEXPECTED_ACCEPTANCE':voucherOk?'REFUSED_410':'INCONCLUSIVE';
      let state='INCONCLUSIVE',evt='RETIRED_CREDENTIALS_INCONCLUSIVE';
      if(anyAccepted||positiveEffect){state='FAIL';evt='RETIRED_CREDENTIALS_FAILED';}
      else if(zeroEffect&&spentOk&&unspentOk&&voucherOk){state='PASS';evt='RETIRED_CREDENTIALS_REFUSED';}
      this.recoveryState={...this.recoveryState,retired_test:{client:label,state,reason:state==='PASS'?null:state==='FAIL'?'UNEXPECTED_ACCEPTANCE_OR_EFFECT':(!after?'OBSERVATION_UNAVAILABLE':'TRANSPORT_OR_INVALID_RESPONSE'),...res,spent_status,unspent_nonce_status,old_voucher_status,deltas}};
      this.event(action,label,evt);return;
    }
    if(action==='observe'){await this.diagnostics;await this.observe();return;}
    if(action==='holder-check'){
      this.holderCheck={state:'RUNNING',client:'E',attacker:'D',probe:null,owner:null};this.changed();
      await this.clientStatus(4);
      if(this.clients[4].available===0){
        if(this.clients[4].voucher?.state!=='AVAILABLE'){
          this.event('get-voucher','E','STARTED');
          const v=await this.call(4,'get-voucher');
          const vEvt=v.accepted?'VOUCHER_ACQUIRED':v.reason==='DEPENDENCY_UNCERTAIN'&&v.retry==='none'?'TERMINAL_STORE_FAULT':'ALLOWANCE_REFUSED';
          this.event('get-voucher','E',vEvt);await this.clientStatus(4);
          if(!v.accepted){this.holderCheck.state='UNAVAILABLE';this.changed();return;}
        }
        this.event('get-tokens','E','STARTED');
        const t=await this.call(4,'get-tokens');
        const tEvt=t.accepted?'TOKENS_ISSUED':t.reason==='EXPIRED'?'EXPIRED':'ISSUANCE_REFUSED';
        this.event('get-tokens','E',tEvt);await this.clientStatus(4);
        if(!t.accepted){this.holderCheck.state='UNAVAILABLE';this.changed();return;}
      }
      await this.diagnostics;await this.observe();
      const before=this.observation;
      if(!before){this.holderCheck.state='INCONCLUSIVE';this.event(action,'E','OBSERVATION_UNAVAILABLE');return;}
      this.event(action,'E','STARTED');
      // Controlled token-only copy travels solely over private actor RPC, never events/snapshots.
      // Client D sends the real negative request from its own container and shared-proxy path.
      let probe={refused:false,reason:'UNAVAILABLE'};
      const copy=await this.runtime.clients[4].call('prepare-token-copy');
      try{
        this.event(action,'D','TOKEN_COPY_ATTEMPT');
        probe=await this.call(3,'try-token-copy',copy);
      }finally{
        await this.runtime.clients[4].call('settle-token-copy',{refused:probe.refused===true&&probe.reason==='ACCESS_DENIED'});
      }
      if(probe.refused)this.clients[3].refused++;
      await this.observe();const after=this.observation;await this.clientStatus(4);
      const probeViolated=probe.reason==='PROOF_CHECK_UNEXPECTED_ACCEPTANCE'||(after&&(after.origin_arrivals!==before.origin_arrivals||after.origin_served!==before.origin_served||after.spends!==before.spends));
      const unchanged=after&&after.origin_arrivals===before.origin_arrivals&&after.origin_served===before.origin_served&&after.spends===before.spends;
      this.holderCheck.probe=probeViolated?'INVARIANT_VIOLATION':probe.refused&&unchanged?'REFUSED_WITHOUT_SPEND':'INCONCLUSIVE';this.changed();
      if(probeViolated){this.holderCheck.state='FAIL';this.event(action,'E','HOLDER_CHECK_FAILED');return;}
      if(!probe.refused||!unchanged){this.holderCheck.state='INCONCLUSIVE';this.event(action,'E','HOLDER_CHECK_INCONCLUSIVE');return;}
      const owner=await this.call(4,'try-read');await this.observe();const final=this.observation;await this.clientStatus(4);
      const ownerViolated=final&&(final.origin_arrivals>after.origin_arrivals+1||final.spends>after.spends+1);
      const delivered=owner.delivered&&final&&final.origin_arrivals===after.origin_arrivals+1&&final.origin_served===after.origin_served+1&&final.spends===after.spends+1;
      const claimOnceOriginUncertain=!owner.delivered&&final&&final.spends===after.spends+1&&final.origin_served===after.origin_served;
      if(owner.delivered)this.clients[4].delivered++;else if(claimOnceOriginUncertain)this.clients[4].uncertain++;else this.clients[4].refused++;
      this.holderCheck.owner=ownerViolated?'INVARIANT_VIOLATION':delivered?'DELIVERED':claimOnceOriginUncertain?'CLAIM_ONCE_ORIGIN_UNCERTAIN':'INCONCLUSIVE';
      this.holderCheck.state=ownerViolated?'FAIL':delivered?'PASS':claimOnceOriginUncertain?'CLAIM_ONCE_ORIGIN_UNCERTAIN':'INCONCLUSIVE';
      this.holderCheck.evidence={before,after_probe:after,after_owner:final};
      if(owner.delivered)this.received('E',owner);
      this.event(action,'E',ownerViolated?'HOLDER_CHECK_FAILED':delivered?'HOLDER_CHECK_PASSED':claimOnceOriginUncertain?'CLAIM_ONCE_ORIGIN_UNCERTAIN':'HOLDER_CHECK_INCONCLUSIVE');return;
    }
    if(action==='same-token-race'){
      const index=labels.indexOf(label),c=this.clients[index];
      this.raceResult={state:'RUNNING',client:label,a:null,b:null,deltas:null};this.changed();
      await this.clientStatus(index);
      if(c.available===0){
        if(c.voucher?.state!=='AVAILABLE'){
          this.event('get-voucher',label,'STARTED');
          const v=await this.call(index,'get-voucher');
          const vEvt=v.accepted?'VOUCHER_ACQUIRED':v.reason==='DEPENDENCY_UNCERTAIN'&&v.retry==='none'?'TERMINAL_STORE_FAULT':'ALLOWANCE_REFUSED';
          this.event('get-voucher',label,vEvt);await this.clientStatus(index);
          if(!v.accepted){this.raceResult={state:'UNAVAILABLE',client:label,a:null,b:null,deltas:null,reason:vEvt};this.changed();return;}
        }
        this.event('get-tokens',label,'STARTED');
        const t=await this.call(index,'get-tokens');
        const tEvt=t.accepted?'TOKENS_ISSUED':t.reason==='EXPIRED'?'EXPIRED':'ISSUANCE_REFUSED';
        this.event('get-tokens',label,tEvt);await this.clientStatus(index);
        if(!t.accepted){this.raceResult={state:'UNAVAILABLE',client:label,a:null,b:null,deltas:null,reason:tEvt};this.changed();return;}
      }
      await this.diagnostics;await this.observe();
      const before=this.observation;
      if(!before){this.raceResult={state:'INCONCLUSIVE',client:label,a:null,b:null,deltas:null,reason:'OBSERVATION_UNAVAILABLE'};this.event(action,label,'OBSERVATION_UNAVAILABLE');return;}
      this.event(action,label,'RACE_DISPATCHED');
      const race=await this.call(index,'same-token-race');
      await this.observe();const after=this.observation;await this.clientStatus(index);
      const deltas=after?{spends:after.spends-before.spends,origin_arrivals:after.origin_arrivals-before.origin_arrivals,origin_served:after.origin_served-before.origin_served}:null;
      const aSummary=race.a?{status:race.a.status,gateway:race.a.gateway,delivered:race.a.delivered,code:race.a.code}:null;
      const bSummary=race.b?{status:race.b.status,gateway:race.b.gateway,delivered:race.b.delivered,code:race.b.code}:null;
      const bothRouted=race.ok&&race.a?.gateway==='a'&&race.b?.gateway==='b';
      const winners=race.ok?[race.a,race.b].filter(x=>x?.delivered&&x.status===200&&x.code==='RESOURCE_DELIVERED'&&x.resource==='TokenForge protected research brief'):[];
      const anyDelivered=race.ok?[race.a,race.b].filter(x=>x?.delivered):[];
      const spentRefusals=race.ok?[race.a,race.b].filter(x=>x&&!x.delivered&&x.status===403&&x.code==='ALREADY_SPENT'):[];
      let state='INCONCLUSIVE',evt='RACE_INCONCLUSIVE';
      if(!race.ok){state='UNAVAILABLE';evt=race.reason??'RACE_INCONCLUSIVE';}
      else if(anyDelivered.length>1||winners.length>1||(deltas&&(deltas.spends>1||deltas.origin_arrivals>1||deltas.origin_served>1))){state='FAIL';evt='RACE_DUPLICATE_CLAIM';}
      else if(bothRouted&&winners.length===1&&anyDelivered.length===1&&spentRefusals.length===1&&deltas&&deltas.spends===1&&deltas.origin_arrivals===1&&deltas.origin_served===1){
        state='PASS';evt='RACE_SINGLE_CLAIM';c.delivered++;c.refused++;this.received(label,{resource:winners[0].resource});
      }else if(bothRouted&&deltas&&deltas.spends===1&&anyDelivered.length===0&&spentRefusals.length===1){
        state='CLAIM_ONCE_ORIGIN_UNCERTAIN';evt='CLAIM_ONCE_ORIGIN_UNCERTAIN';c.uncertain++;c.refused++;
      }
      this.raceResult={state,client:label,a:aSummary,b:bSummary,deltas,before,after};
      this.event(action,label,evt);return;
    }
    const index=labels.indexOf(label),actor=this.runtime.clients[index],c=this.clients[index];
    this.event(action,label,'STARTED');
    if(action==='get-voucher'){
      const result=await this.call(index,'get-voucher');
      const evt=result.accepted?'VOUCHER_ACQUIRED':result.reason==='DEPENDENCY_UNCERTAIN'&&result.retry==='none'?'TERMINAL_STORE_FAULT':result.admission_status===403||result.reason==='ADMISSION_DENIED'||result.reason==='PENDING_OPERATION_REFUSED'?'ALLOWANCE_REFUSED':result.reason==='EXPIRED'?'EXPIRED':'ISSUANCE_UNCERTAIN';
      this.event(action,label,evt);
    }else if(action==='get-tokens'){
      if(input.count!==undefined&&input.count>this.policy.quota)throw new ControlError('INVALID_COUNT',400);
      const result=await this.call(index,'get-tokens',input.count===undefined?{}:{count:input.count});
      const evt=result.accepted?'TOKENS_ISSUED':result.reason==='DEPENDENCY_UNCERTAIN'&&result.retry==='none'?'TERMINAL_STORE_FAULT':result.reason==='EXPIRED'?'EXPIRED':['ISSUANCE_CONFLICT','ADMISSION_DENIED','GENERATION_RETIRED','PENDING_OPERATION_REFUSED','NO_VOUCHER','VOUCHER_EXPIRED','INSUFFICIENT_VOUCHERS','INVALID_COUNT','VOUCHER_MODE_CONFLICT'].includes(result.reason)?'ISSUANCE_REFUSED':'ISSUANCE_UNCERTAIN';
      this.event(action,label,evt);
    }else if(action==='acquire'){
      const result=await this.call(index,'acquire');
      this.event(action,label,result.accepted?'ALLOWANCE_ACQUIRED':result.reason==='DEPENDENCY_UNCERTAIN'&&result.retry==='none'?'TERMINAL_STORE_FAULT':result.admission_status===403||result.reason==='ADMISSION_DENIED'||result.reason==='PENDING_OPERATION_REFUSED'?'ALLOWANCE_REFUSED':result.reason==='EXPIRED'?'EXPIRED':'ISSUANCE_UNCERTAIN');
    }else if(action==='alias'){
      await this.clientStatus(index);
      if(label!=='A'||c.available!==0)throw new ControlError('ALIAS_REQUIRES_EMPTY_A',409);
      await actor.call('alias',{code:this.runtime.seed.alias});this.event(action,label,'ALIAS_READY_SAME_PRINCIPAL');
    }else if(action==='access'){
      for(let i=0;i<input.count;i++){
        const result=await this.call(index,'try-read');
        const outcome=result.delivered?'RESOURCE_DELIVERED':result.reason==='WALLET_EMPTY'?'NO_TOKEN':result.reason==='VOUCHER_EXPIRED'?'VOUCHER_EXPIRED':
          result.reason==='EXPIRED'?'EXPIRED':['ACCESS_DENIED','ALREADY_SPENT','GENERATION_RETIRED'].includes(result.reason)?'ACCESS_REFUSED':'ACCESS_UNCERTAIN';
        if(outcome==='RESOURCE_DELIVERED')c.delivered++;else if(outcome==='ACCESS_UNCERTAIN')c.uncertain++;else c.refused++;
        if(result.delivered)this.received(label,result);else this.resource={...(this.resource??{}),last_client:label,last_outcome:outcome};
        this.event(action,label,outcome,{request:i+1,total:input.count});
        await this.clientStatus(index);
        if(outcome==='ACCESS_UNCERTAIN')break; // Never automatically retry an uncertain dispatch.
      }
    }
    // Publish the confirmed wallet/action result before slow Docker diagnostics.
    if(action!=='access')await this.clientStatus(index);
    this.changed();this.refreshDiagnostics();
  }
  received(client,result){
    this.resource={client,body:typeof result.resource==='string'&&result.resource.length<=4096?result.resource:null,received_at:new Date(this.now()).toISOString(),last_client:client,last_outcome:'RESOURCE_DELIVERED'};
  }
  async close(){
    await this.job;
    if(this.runtime&&this.phase!=='STOPPED'&&!this.cleanup.removed){
      this.busy=true;try{await this.execute({action:'stop'});}finally{this.busy=false;}
    }
  }
}
