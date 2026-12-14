const $=id=>document.getElementById(id);let snapshot,csrf,busy=false,delta=0,streamHealthy=true;
let retainedEvents=new Map(),eventsDropped=0,sourceEventsDropped={},autoScrollPaused=false,lastTimelineSig='';
const explain={
  SERVICES_RUNNING:'Services running. Click 1. Get voucher for A, then 2. Get tokens or 3. Access resource.',
  VOUCHER_ACQUIRED:'Vouchers acquired. Each voucher issues one token. Choose how many tokens you want.',
  TOKENS_ISSUED:'Tokens issued and verified in wallet (0 extra quota charged).',
  ALLOWANCE_ACQUIRED:'Allowance acquired.',
  ALLOWANCE_REFUSED:'This principal’s allocation is exhausted for this quota period. Existing valid voucher/tokens stay intact.',
  ISSUANCE_REFUSED:'Issuance refused by issuer; no tokens created and no quota refunded.',
  TERMINAL_STORE_FAULT:'Terminal issuer store fault (DEPENDENCY_UNCERTAIN, retry:none). Ordinary retry forbidden.',
  NO_TOKEN:'Wallet empty and no AVAILABLE voucher. Click 1. Get voucher first.',
  VOUCHER_EXPIRED:'Retained voucher expired locally. Click 2. Get tokens to verify authoritative 410 EXPIRED at issuer, or wait for next quota period.',
  RESOURCE_DELIVERED:'Protected resource received.',
  ACCESS_UNCERTAIN:'Access outcome uncertain; no automatic retry.',
  OPERATION_UNCERTAIN:'Operation could not be confirmed. Inspect observations before continuing.',
  OBSERVATION_UNAVAILABLE:'Independent observations unavailable. Counters remain unknown.',
  ALIAS_READY_SAME_PRINCIPAL:'A’s fresh alias wallet is ready; its principal allowance is unchanged.',
  STOPPED:'Services stopped and owned lab resources removed. Restart the controller for a new synthetic lab service.',
  AUTHORITY_CLOSED:'Authorization is closed; inspect service status.',
  ISSUANCE_UNCERTAIN:'Issuance outcome uncertain. Retry only the retained operation when available.',
  HOLDER_CHECK_PASSED:'Holder protection verified: Thief refused -> Owner accepted.',
  HOLDER_CHECK_FAILED:'Holder protection FAILED: invariant violation detected.',
  HOLDER_CHECK_INCONCLUSIVE:'Holder protection inconclusive; inspect observations.',
  RACE_DISPATCHED:'Concurrent same-token redemption dispatched to Gateway A and Gateway B…',
  RACE_SINGLE_CLAIM:'Same-token race verified: 1 claim delivered, 1 ALREADY_SPENT refused.',
  RACE_DUPLICATE_CLAIM:'Same-token race FAILED: duplicate claim or arrival observed.',
  CLAIM_ONCE_ORIGIN_UNCERTAIN:'Claim succeeded once in Redis, but origin delivery was uncertain.',
  RACE_INCONCLUSIVE:'Same-token race inconclusive; inspect gateway and observation counters.',
  ISSUER_OUTAGE:'Issuer process stopped; existing valid wallet tokens remain redeemable while acquisition is unavailable.',
  ISSUER_REATTACHED:'Issuer restarted and reattached cleanly with preserved store and authority.',
  ISSUER_FAULTED_TERMINAL:'Issuer restart refused: terminal store fault or continuity mismatch (ISSUER_FAULTED_TERMINAL).',
  ISSUER_RESTART_UNAVAILABLE:'Issuer restart unavailable or status uncertain; existing tokens stay redeemable.',
  RETIRED_CREDENTIALS_INCONCLUSIVE:'Retired-credential check inconclusive (transport or invalid response); refusal not confirmed.',
  RETIRED_CREDENTIALS_NOT_TESTED:'No retired credential material available for this client.',
  RECOVERY_FAILED:'Generation recovery interrupted; candidate state preserved safely for retry.',
  REPLAY_LOST:'Replay Redis history lost; old generation closed. Run Recover generation to stage a fresh successor.',
  GENERATION_RECOVERED:'Successor generation staged and activated with preserved quota accounting.',
  RETIRED_CREDENTIALS_REFUSED:'Old-generation credentials refused under new generation (zero spend/origin effect).',
  RETIRED_CREDENTIALS_FAILED:'Retired-credential check failed; inspect observations.'
};
function text(tag,value,className){const el=document.createElement(tag);el.textContent=value;if(className)el.className=className;return el;}
async function api(path,options={}){const r=await fetch(path,{...options,cache:'no-store',credentials:'same-origin'});const data=await r.json();if(!r.ok)throw Error(data.error??'CONTROL_UNAVAILABLE');return data;}
async function action(value){
  if(busy)return;
  busy=true;document.body.dataset.actionSubmitting='true';syncSelectedControls();
  let failure=null;
  try{await api('/api/action',{method:'POST',headers:{'content-type':'application/json','x-tokenforge-csrf':csrf},body:JSON.stringify(value)});}
  catch(error){failure=error;}
  finally{busy=false;document.body.dataset.actionSubmitting='false';if(snapshot)render(snapshot);}
  if(failure){$('notice').textContent=failure.message;return;}
  await refresh();
}

function selectedClient(){return $('selected')?.value||'A';}
function voucherBadge(v,now){
  if(!v||v.state==='NONE')return 'Vouchers: 0';
  if(v.availableCount>0&&v.state==='AVAILABLE')return 'Vouchers: '+v.availableCount+' available - '+Math.max(0,Math.ceil((v.expiresMs-now)/1000))+'s';
  if(v.state==='AVAILABLE'){const sec=v.expiresMs?Math.max(0,Math.ceil((v.expiresMs-now)/1000)):0;return sec>0?'Voucher: AVAIL ('+sec+'s)':'Voucher: EXPIRED';}
  if(v.state==='EXPIRED')return 'Voucher: EXPIRED (test 410)';
  if(v.state==='PENDING_ADMISSION')return 'Voucher: PENDING';
  if(v.state==='BOUND_PENDING')return 'Voucher: BOUND_PENDING';
  if(v.state==='TERMINAL_UNCERTAIN')return 'Voucher: TERMINAL_UNCERTAIN';
  return 'Voucher: '+v.state;
}
function ensureClientCards(){
  const container=$('clients');
  if(container.children.length===5)return;
  const labels=['A','B','C','D','E'];
  container.replaceChildren(...labels.map(label=>{
    const card=text('article','','client');card.dataset.client=label;
    const head=text('div','','client-head');
    head.append(text('h2','Client '+label),text('span','SELECT','client-tag'));
    card.append(head,text('div','—','wallet'),text('div','Voucher: NONE','voucher-line'),text('small','Tokens · not-started','state-line'),text('small','0 delivered · 0 refused','counts-line'));
    card.append(text('small','','retired-line'));
    card.addEventListener('click',()=>{$('selected').value=label;syncSelectedControls();});
    return card;
  }));
}
function syncSelectedControls(){
  const sel=selectedClient();
  $('selected-label').textContent='Client '+sel;
  for(const card of $('clients').children){
    const active=card.dataset.client===sel;
    card.classList.toggle('selected',active);
    const tag=card.querySelector('.client-tag');if(tag)tag.textContent=active?'ACTIVE':'SELECT';
  }
  if(!snapshot)return;
  const s=snapshot,now=Date.now()+delta;
  const live=streamHealthy&&['RUNNING','ISSUER_OUTAGE'].includes(s.phase)&&!busy&&!s.busy&&(!s.policy||now<s.policy.end);
  const c=s.clients.find(x=>x.label===sel);
  const v=c?.voucher;
  const availVoucher=v&&v.state==='AVAILABLE'&&v.expiresMs&&now<v.expiresMs;
  const expVoucher=v&&(v.state==='EXPIRED'||(v.state==='AVAILABLE'&&v.expiresMs&&now>=v.expiresMs))&&(v.state!=='EXPIRED'||v.expiredTestable!==false);
  const boundPending=v&&v.state==='BOUND_PENDING';
  $('get-voucher').disabled=!live||c?.state==='unavailable';
  $('get-voucher').textContent=v?.state==='PENDING_ADMISSION'?'1. Retry pending voucher':'1. Get vouchers';
  $('token-count').max=String(s.policy?.quota??5);
  $('token-count').disabled=!live||boundPending;
  if(boundPending&&v.pendingTokens)$('token-count').value=String(v.pendingTokens);
  $('get-tokens').disabled=!live||c?.state==='unavailable'||(!availVoucher&&!expVoucher&&!boundPending);
  $('get-tokens').textContent=expVoucher&&!availVoucher?'2. Test expired voucher (410)':boundPending?'2. Retry pending tokens':'2. Get tokens';
  $('voucher-hint').textContent=v?.state==='PENDING_ADMISSION'?'Pending admission response retained for exact retry.':availVoucher?'Voucher AVAILABLE — click 2. Get tokens or 3. Access resource.':'Admission authorization only · 0 tokens · 45s deadline';
  $('tokens-hint').textContent=expVoucher&&!availVoucher?'Expired voucher: verify issuer refusal.':boundPending?'Retry the same pending exchange.':'1 voucher = 1 token. Token validity: 10 minutes.';
  $('access').disabled=!live||c?.state==='unavailable';
  $('same-token-race').disabled=!live||c?.state==='unavailable';
  $('race-scope').textContent='Client '+sel+': the SAME token goes to both gateways at once. Each request has its own valid nonce and holder proof. Only one can spend it.';
  const canRecover=streamHealthy&&['RUNNING','FENCED','REPLAY_LOST','ISSUER_OUTAGE'].includes(s.phase)&&!busy&&!s.busy;
  $('restart-issuer').disabled=!live;
  $('lose-replay-redis').disabled=!live;
  $('recover-generation').disabled=!canRecover;
  $('test-retired').disabled=!live||!(s.recovery_state?.recovery);
  if(busy)for(const id of ['start','stop','observe','get-voucher','get-tokens','access','alias','holder-check','same-token-race','restart-issuer','lose-replay-redis','recover-generation','test-retired'])$(id).disabled=true;
}
function render(s){if(snapshot&&s.revision<snapshot.revision)return;snapshot=s;csrf=s.csrf;delta=s.server_now-Date.now();$('phase').textContent=s.phase+(s.busy?' · working':'');
  $('start').disabled=!streamHealthy||s.phase!=='IDLE'||s.busy;$('stop').disabled=!streamHealthy||['IDLE','STOPPED'].includes(s.phase)||s.busy||s.cleanup.removed;
  $('observe').disabled=!streamHealthy||!['RUNNING','EXPIRED','FENCED','ISSUER_OUTAGE','REPLAY_LOST'].includes(s.phase)||s.busy;
  const live=streamHealthy&&['RUNNING','ISSUER_OUTAGE'].includes(s.phase)&&!busy&&!s.busy;$('alias').disabled=!live||s.clients[0].available!==0;
  $('holder-check').disabled=!live;
  const resource=s.resource;
  $('resource-body').hidden=!resource?.body;$('resource-body').textContent=resource?.body??'';
  $('resource-status').textContent=resource?.body?(resource.last_outcome==='RESOURCE_DELIVERED'?'Received by client '+resource.client+' at '+new Date(resource.received_at).toLocaleTimeString():'Previously received by client '+resource.client+' · latest attempt: '+resource.last_outcome):'No resource response received yet.';
  const hc=s.holder_check;
  $('compose-project').hidden=!s.compose_project;$('compose-project').textContent=s.compose_project?'Docker Compose project: '+s.compose_project:'';
  const isRedis=s.issuer_storage==='redis';
  if($('backend-mode'))$('backend-mode').textContent='Issuer backend: '+(isRedis?'separate memory-only Redis (15 roles · terminal closure on store loss · one active issuer)':'durable SQLite WAL/FULL (14 roles · intact-ledger recovery · one active issuer)');
  if($('topology-summary'))$('topology-summary').textContent='Five SDK containers · one proxy · separate issuer and resource · two Rust gateways · shared replay Redis · '+(isRedis?'separate issuer Redis':'issuer SQLite');
  $('holder-result').textContent=hc?(hc.state==='PASS'?'PASS · Thief refused -> Owner accepted':hc.state)+'\nClient D (token copy): '+(hc.probe??'pending')+'\nClient E (owner): '+(hc.owner??'pending')+(hc.evidence?'\n\nOrigin arrivals / spends\nBefore: '+hc.evidence.before.origin_arrivals+' / '+hc.evidence.before.spends+'\nAfter probe: '+hc.evidence.after_probe.origin_arrivals+' / '+hc.evidence.after_probe.spends+'\nAfter owner: '+(hc.evidence.after_owner?.origin_arrivals??'?')+' / '+(hc.evidence.after_owner?.spends??'?'):''):'Ready when services are running.';
  const rr=s.race_result;
  const fmtSlot=slot=>slot?('HTTP '+(slot.status??'ERR')+' · GW '+(slot.gateway??'?')+'\n'+slot.code):'Not run';
  $('race-gw-a').textContent=rr?fmtSlot(rr.a):'Not run';
  $('race-gw-b').textContent=rr?fmtSlot(rr.b):'Not run';
  $('race-result').textContent=rr?(rr.state+(rr.client?' (Client '+rr.client+')':'')+(rr.deltas?'\nDeltas: spends +' +rr.deltas.spends+' · arrivals +'+rr.deltas.origin_arrivals+' · handled +'+rr.deltas.origin_served:rr.reason?'\nReason: '+rr.reason:'')):'Ready when services are running.';
  const rec=s.recovery_state;
  if(rec&&rec.phase!=='IDLE'){
    const lines=['Phase: '+rec.phase+' · Authority: '+(s.members?.authority??s.phase)+' · Issuer: '+(s.members?.issuer_available?'available':'unavailable')];
    if(rec.issuer_restart)lines.push('Issuer restart: '+(rec.issuer_restart.issuer_store_faulted?'ISSUER_FAULTED_TERMINAL':rec.issuer_restart.issuer_available?'REATTACHED (store & authority preserved)':'UNAVAILABLE'));
    if(rec.replay_loss)lines.push(rec.recovery?'Previous replay-store loss: old generation retired offline.':'Replay history lost: old generation closed; recovery required.');
    if(rec.recovery)lines.push('Recovery: '+rec.recovery.marker_phase+' · generations '+rec.recovery.generation_history.length);
    if(rec.retired_test){const rt=rec.retired_test;lines.push('Retired check ('+rt.client+'): '+rt.state+(rt.old_voucher?' · old voucher HTTP '+(rt.old_voucher.status??'ERR')+' '+rt.old_voucher.code:'')+(rt.deltas?' · deltas '+rt.deltas.spends+'/'+rt.deltas.origin_arrivals+'/'+rt.deltas.origin_served:''));}
    $('recovery-result').textContent=lines.join('\n');
  }else{$('recovery-result').textContent='Ready when services are running.';}
  for(const [id,key]of [['arrivals','origin_arrivals'],['served','origin_served'],['spends','spends']])$(id).textContent=s.observation?.[key]??'—';
  $('egress').textContent=s.observation?(s.observation.common_egress?'Same for A–E':'Unconfirmed'):'—';
  $('observation-age').textContent=s.observed_at?'Observed '+new Date(s.observed_at).toLocaleTimeString()+'. Counters show the last independent observation.':'Independent observations unavailable';
  $('notice').textContent=(s.phase==='UNCERTAIN'&&s.startup_failure)?('Startup failed at '+s.startup_failure.stage+(s.startup_failure.code?' (exit '+s.startup_failure.code+')':'')+'. Inspect Docker/prerequisites and restart the controller.'):(explain[s.last]??(s.phase==='STARTING'?'Starting the separate services and five clients…':s.phase==='IDLE'?'Start creates a fresh synthetic lab service. Five tokens per principal per quota period; services stay running.':s.last??''));
  ensureClientCards();
  const now=Date.now()+delta;
  s.clients.forEach((c,i)=>{
    const card=$('clients').children[i];if(!card)return;
    const tokCount=c.available!==null&&c.token_expiries_ms?c.token_expiries_ms.filter(t=>t>now).length:c.available;
    card.querySelector('.wallet').textContent='Wallet: '+(tokCount??'unknown')+' tokens';
    card.querySelector('.voucher-line').textContent=voucherBadge(c.voucher,now);
    const retired=card.querySelector('.retired-line');retired.hidden=!(c.retired_tokens>0);retired.textContent='Retired: '+(c.retired_tokens??0)+' (invalidated by recovery)';
    card.querySelector('.state-line').textContent='Status: '+c.state;
    card.querySelector('.counts-line').textContent=c.delivered+' delivered · '+c.refused+' refused'+(c.uncertain?' · '+c.uncertain+' uncertain':'');
  });
  syncSelectedControls();
  const names={a:'Gateway A',b:'Gateway B',issuer:'Issuer','issuer-redis':'Separate issuer Redis',origin:'Protected resource',redis:'Shared replay Redis',coordinator:'Lifecycle coordinator'};
  $('members').replaceChildren(...(s.members?[...Object.entries(s.members.processes).map(([k,v])=>{const row=text('div','');row.append(text('span',names[k]),text('span',v?'Process running':'Unavailable',v?'good':'warn'));return row;}),text('p','Observed authority: '+s.members.authority+' · issuer '+(s.members.issuer_available?'available':'unavailable'))]:[text('p','No current service observation')]));
  mergeEvents(s);
  renderTimeline();tick();
}
const stages={race_nonce_a:'Same token: redemption nonce from Gateway A',race_nonce_b:'Same token: redemption nonce from Gateway B',race_proof_a:'Same token: holder proof prepared for Gateway A',race_proof_b:'Same token: holder proof prepared for Gateway B',TOKEN_COPY_ATTEMPT:'Client D tries a copy of Client E token',TOKENS_ISSUED:'Requested tokens issued',RACE_DISPATCHED:'Preparing same-token race across both gateways',race_dispatched:'Same token sent concurrently to Gateway A and Gateway B',RACE_SINGLE_CLAIM:'Same token: one accepted, one already-spent refusal',voucher_prepared:'Voucher secret & commitment prepared',voucher_admitted:'Voucher authorized (0 tokens)',voucher_expired_detected:'Testing expired voucher at issuer',voucher_bind_sent:'Sending BindIssueRequest to issuer',voucher_registered:'Voucher registered (unbound)',voucher_bound:'Voucher bound to one token request',holder_key_prepared:'Fresh holder key prepared',challenge_received:'Gateway challenge received',request_blinded:'Token request blinded',allowance_registered:'Allowance registered',issuance_response_received:'Issuer response received',tokens_finalized:'Token added to wallet',nonce_received:'Fresh redemption nonce received',holder_proof_created:'Owner proof signed',unrelated_proof_created:'Unrelated-key proof created',unrelated_proof_refused:'Unrelated-key proof refused',resource_response_received:'Resource response received',request_received:'Request received',challenge_prepared:'Challenge prepared',nonce_prepared:'Fresh redemption nonce prepared',proof_verified:'Holder proof verified',claim_confirmed:'Atomic spend confirmed',request_refused:'Request refused',origin_request_received:'Protected request received',resource_prepared:'Resource response prepared',resource_received:'Origin response received',grant_registered:'Grant registered',issuance_completed:'Issuance completed'};
const statusClasses={PENDING:'ev-pending',CONFIRMED:'ev-confirmed',REFUSED:'ev-refused',FAILED:'ev-failed',UNCERTAIN:'ev-uncertain',INFO:'ev-info'};
const roleNames={a:'Gateway A',b:'Gateway B',issuer:'Issuer',origin:'Protected resource',coordinator:'Coordinator',controller:'Controller'};
function mergeEvents(s){
  if(Array.isArray(s.events)){
    for(const e of s.events){if(e&&Number.isSafeInteger(e.id))retainedEvents.set(e.id,e);}
    const sorted=[...retainedEvents.values()].sort((a,b)=>a.id-b.id);
    while(sorted.length>200){const old=sorted.shift();retainedEvents.delete(old.id);}
  }
  if(Number.isSafeInteger(s.events_dropped))eventsDropped=Math.max(eventsDropped,s.events_dropped);
  if(s.source_events_dropped&&typeof s.source_events_dropped==='object'){
    for(const [k,v] of Object.entries(s.source_events_dropped))if(Number.isSafeInteger(v))sourceEventsDropped[k]=Math.max(sourceEventsDropped[k]??0,v);
  }
}
function matchesFilter(e){
  if(!$('show-details')?.checked&&e.result==='tokens_finalized'&&e.demo_ref&&[...retainedEvents.values()].some(x=>x.demo_ref===e.demo_ref&&x.result==='TOKENS_ISSUED'))return false;
  if(!$('show-details')?.checked&&(e.action==='get-voucher'||['voucher_prepared','voucher_admitted','voucher_registered'].includes(e.result))&&!['VOUCHER_ACQUIRED','ALLOWANCE_REFUSED','ISSUANCE_UNCERTAIN','TERMINAL_STORE_FAULT','EXPIRED','OPERATION_UNCERTAIN'].includes(e.result))return false;
  const src=$('filter-source')?.value??'all',cat=$('filter-category')?.value??'all';
  if(src==='services'){if(!['a','b','issuer','origin','coordinator'].includes(e.source))return false;}
  else if(src==='controller'){if(e.source&&e.source!=='controller')return false;}
  else if(['A','B','C','D','E'].includes(src)){if(e.client!==src)return false;}
  else if(src!=='all'){if(e.source!==src)return false;}
  if(cat==='all')return true;
  if(cat==='refusals')return e.status==='REFUSED';
  if(cat==='failures')return e.status==='FAILED';
  return e.category===cat;
}
function renderTimeline(){
  const all=[...retainedEvents.values()].sort((a,b)=>a.id-b.id);
  const shown=all.filter(matchesFilter);
  const srcDropSum=Object.values(sourceEventsDropped).reduce((a,b)=>a+b,0);
  $('timeline-counts').textContent='Showing '+shown.length+' / '+all.length+' · Dropped: '+eventsDropped+(srcDropSum?' · Service drops: '+srcDropSum:'');
  const sig=shown.map(e=>e.id).join(',')+'|'+($('filter-source')?.value??'all')+'|'+($('filter-category')?.value??'all')+'|'+Boolean($('show-details')?.checked);
  const box=$('timeline-scroll');
  const prevTop=box?box.scrollTop:0;
  if(sig!==lastTimelineSig){
    lastTimelineSig=sig;
    $('events').replaceChildren(...shown.map(e=>{
      const row=text('tr','');
      row.append(text('td',String(e.id)));
      const tdTime=text('td',new Date(e.at).toLocaleTimeString());
      if(e.emitted_at!==undefined)tdTime.append(text('span','svc '+new Date(e.emitted_at).toLocaleTimeString(),'svc-time'));
      row.append(tdTime);
      const srcLabel=e.client?'Client '+e.client:(roleNames[e.source]??e.source??'Controller');
      row.append(text('td',srcLabel));
      const actLabel=e.action+(e.demo_ref?' - '+e.demo_ref:'');
      row.append(text('td',actLabel));
      const stgLabel=(e.result==='VOUCHER_ACQUIRED'?'Vouchers acquired':(stages[e.result]??e.result))+(e.request?' ('+e.request+'/'+e.total+')':'')+(e.dropped?' · svc dropped '+e.dropped:'');
      row.append(text('td',stgLabel));
      const tdSt=text('td','');const st=e.status??'INFO';
      tdSt.append(text('span',st,'ev-badge '+(statusClasses[st]??'ev-info')));
      row.append(tdSt);
      return row;
    }));
  }
  if(box){
    const follow=Boolean($('auto-scroll')?.checked)&&!autoScrollPaused;
    $('resume-scroll').hidden=!($('auto-scroll')?.checked&&autoScrollPaused);
    if(follow)box.scrollTop=box.scrollHeight;
    else box.scrollTop=prevTop;
  }
}
function tick(){
  const now=Date.now()+delta;
  if(snapshot?.observed_at){const age=Math.max(0,Math.floor((now-Date.parse(snapshot.observed_at))/1000));$('observation-age').textContent='Observed '+age+'s ago'+(age>30?' · STALE':'')+' · last independent counters';}
  if(!snapshot?.policy)return;
  if(snapshot.phase==='STOPPED'){$('remaining').textContent='Lab run ended';return;}
  const p=snapshot.policy,r=p.rolling,horizonLeft=Math.max(0,p.end-now);
  const boundary=r?r.quota_anchor_ms+(Math.floor((now-r.quota_anchor_ms)/r.quota_period_ms)+1)*r.quota_period_ms:p.end;
  const left=Math.max(0,Math.min(boundary,p.end)-now);
  const duration=ms=>Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
  $('remaining').textContent=horizonLeft?(r?'Quota period: '+duration(left):'Window: '+duration(left)):'Quota closed';
  $('clocks').textContent=r?'Quota: '+r.quota_period_ms/1000+'s · Voucher: '+r.voucher_ttl_ms/1000+'s · Token: '+r.token_ttl_ms/1000+'s. Old valid tokens overlap a new quota period.':'Legacy fixed window';
  snapshot.clients.forEach((c,i)=>{
    const card=$('clients').children[i];if(!card)return;
    if(c.available!==null&&c.token_expiries_ms){const count=c.token_expiries_ms.filter(t=>t>now).length;card.querySelector('.wallet').textContent='Wallet: '+count+' tokens';if(i===0&&streamHealthy&&snapshot.phase==='RUNNING'&&!snapshot.busy)$('alias').disabled=count!==0;}
    card.querySelector('.voucher-line').textContent=voucherBadge(c.voucher,now);
  });
  syncSelectedControls();
  if(r&&streamHealthy&&snapshot.phase==='RUNNING'&&!snapshot.busy&&snapshot.last==='ALLOWANCE_REFUSED'&&Date.parse(snapshot.events.at(-1)?.at??'')<boundary-r.quota_period_ms)$('notice').textContent='New quota period active. Click 1. Get voucher to continue.';
  if(!horizonLeft){$('access').disabled=true;$('alias').disabled=true;$('holder-check').disabled=true;$('same-token-race').disabled=true;$('get-voucher').disabled=true;$('get-tokens').disabled=true;$('restart-issuer').disabled=true;$('lose-replay-redis').disabled=true;$('recover-generation').disabled=true;$('test-retired').disabled=true;}
}
async function refresh(){try{render(await api('/api/state'));}catch(error){$('notice').textContent=error.message;for(const id of ['start','stop','observe','get-voucher','get-tokens','access','alias','holder-check','same-token-race','restart-issuer','lose-replay-redis','recover-generation','test-retired'])$(id).disabled=true;}}
$('selected').addEventListener('change',syncSelectedControls);
$('filter-source').addEventListener('change',renderTimeline);
$('show-details').addEventListener('change',renderTimeline);
$('filter-category').addEventListener('change',renderTimeline);
$('auto-scroll').addEventListener('change',()=>{autoScrollPaused=false;renderTimeline();});
$('resume-scroll').addEventListener('click',()=>{autoScrollPaused=false;renderTimeline();});
$('timeline-scroll').addEventListener('scroll',()=>{const b=$('timeline-scroll');if(!b)return;const atBottom=b.scrollHeight-b.scrollTop-b.clientHeight<=24;if($('auto-scroll').checked){autoScrollPaused=!atBottom;$('resume-scroll').hidden=!autoScrollPaused;}});
$('start').addEventListener('click',()=>action({action:'start'}));$('stop').addEventListener('click',()=>action({action:'stop'}));$('observe').addEventListener('click',()=>action({action:'observe'}));
$('get-voucher').addEventListener('click',()=>action({action:'get-voucher',client:selectedClient()}));
$('get-tokens').addEventListener('click',()=>{const el=$('token-count');if(!el.reportValidity())return;action({action:'get-tokens',client:selectedClient(),count:Number(el.value)});});
$('alias').addEventListener('click',()=>action({action:'alias',client:'A'}));$('access').addEventListener('click',()=>{if(!$('count').reportValidity())return;action({action:'access',client:selectedClient(),count:Number($('count').value)});});
$('holder-check').addEventListener('click',()=>action({action:'holder-check'}));
$('same-token-race').addEventListener('click',()=>action({action:'same-token-race',client:selectedClient()}));
$('restart-issuer').addEventListener('click',()=>action({action:'restart-issuer'}));
$('lose-replay-redis').addEventListener('click',()=>action({action:'lose-replay-redis'}));
$('recover-generation').addEventListener('click',()=>action({action:'recover-generation'}));
$('test-retired').addEventListener('click',()=>action({action:'test-retired',client:selectedClient()}));
$('receipt').addEventListener('click',async()=>{try{const r=await api('/api/receipt');$('receipt-result').hidden=false;$('receipt-result').textContent=r.recorded?'RECORDED · '+r.at+'\nSource '+r.source.commit+' (development receipt)\nFive clients / one proxy / two gateways\nGateway A: '+r.routing.a+' · B: '+r.routing.b+' delivered\nFinal origin / handled / spends: '+[r.events.at(-1).origin_arrivals,r.events.at(-1).origin_served,r.events.at(-1).spends].join(' / '):'No verified complete topology receipt available.';}catch(error){$('notice').textContent=error.message;}});
$('security').addEventListener('click',async()=>{try{const r=await api('/api/security');$('security-result').hidden=false;$('security-result').textContent=r.recorded?'RECORDED COMPONENT VALIDATION\n'+r.at+' · source '+r.source_commit+'\n'+r.scope+'\n\n'+r.checks.map(n=>'PASS · '+n).join('\n'):'No complete, checksum-verified component receipt available.';}catch(error){$('notice').textContent=error.message;}});
try{const key=location.hash.slice(1);if(key){history.replaceState(null,'','/');await api('/api/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key})});}await refresh();}catch{$('notice').textContent='Open the private operator link printed by the controller.';}
const updates=new EventSource('/api/events');
updates.addEventListener('state',event=>{try{streamHealthy=true;render(JSON.parse(event.data));}catch{updates.onerror();}});
updates.onerror=()=>{streamHealthy=false;$('notice').textContent='Live updates reconnecting…';for(const id of ['start','stop','observe','get-voucher','get-tokens','access','alias','holder-check','same-token-race','restart-issuer','lose-replay-redis','recover-generation','test-retired'])$(id).disabled=true;};
window.addEventListener('pagehide',()=>updates.close(),{once:true});
setInterval(tick,1000);
