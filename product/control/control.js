const $=id=>document.getElementById(id);let snapshot,csrf,busy=false,delta=0,streamHealthy=true;
const explain={SERVICES_RUNNING:'Services running. Acquire an allowance for A, then send six requests.',ALLOWANCE_ACQUIRED:'Allowance acquired.',ALLOWANCE_REFUSED:'This principal’s allocation is exhausted for this window.',NO_TOKEN:'Wallet empty. No additional redemption was sent.',RESOURCE_DELIVERED:'Protected resource received.',ACCESS_UNCERTAIN:'Access outcome uncertain; no automatic retry.',OPERATION_UNCERTAIN:'Operation could not be confirmed. Inspect observations before continuing.',OBSERVATION_UNAVAILABLE:'Independent observations unavailable. Counters remain unknown.',ALIAS_READY_SAME_PRINCIPAL:'A’s fresh alias wallet is ready; its principal allowance is unchanged.',STOPPED:'Services stopped and owned lab resources removed. Restart the controller for a new synthetic lab service.',AUTHORITY_CLOSED:'Authorization is closed; inspect service status.',ISSUANCE_UNCERTAIN:'Issuance outcome uncertain. Retry only the retained issuance when available.'};
function text(tag,value,className){const el=document.createElement(tag);el.textContent=value;if(className)el.className=className;return el;}
async function api(path,options={}){const r=await fetch(path,{...options,cache:'no-store',credentials:'same-origin'});const data=await r.json();if(!r.ok)throw Error(data.error??'CONTROL_UNAVAILABLE');return data;}
async function action(value){if(busy)return;busy=true;try{await api('/api/action',{method:'POST',headers:{'content-type':'application/json','x-tokenforge-csrf':csrf},body:JSON.stringify(value)});await refresh();}catch(error){$('notice').textContent=error.message;}finally{busy=false;}}
function render(s){if(snapshot&&s.revision<snapshot.revision)return;snapshot=s;csrf=s.csrf;delta=s.server_now-Date.now();$('phase').textContent=s.phase+(s.busy?' · working':'');
  $('start').disabled=!streamHealthy||s.phase!=='IDLE'||s.busy;$('stop').disabled=!streamHealthy||['IDLE','STOPPED'].includes(s.phase)||s.busy||s.cleanup.removed;
  $('observe').disabled=!streamHealthy||!['RUNNING','EXPIRED','FENCED'].includes(s.phase)||s.busy;
  const live=streamHealthy&&s.phase==='RUNNING'&&!s.busy;$('access').disabled=!live;$('alias').disabled=!live||s.clients[0].available!==0;
  for(const [id,key]of [['arrivals','origin_arrivals'],['served','origin_served'],['spends','spends']])$(id).textContent=s.observation?.[key]??'—';
  $('egress').textContent=s.observation?(s.observation.common_egress?'Same for A–E':'Unconfirmed'):'—';
  $('observation-age').textContent=s.observed_at?'Observed '+new Date(s.observed_at).toLocaleTimeString()+'. Counters show the last independent observation.':'Independent observations unavailable';
  $('notice').textContent=explain[s.last]??(s.phase==='STARTING'?'Starting the separate services and five clients…':s.phase==='IDLE'?'Start creates a fresh synthetic lab service. Five tokens per principal per quota period; services stay running.':s.last??'');
  $('clients').replaceChildren(...s.clients.map(c=>{const card=text('article','','client');card.append(text('h2','Client '+c.label),text('div',c.available??'—','wallet'),text('small','Tokens available · '+c.state),text('small',c.delivered+' delivered · '+c.refused+' refused'+(c.uncertain?' · '+c.uncertain+' uncertain':'')));
    const b=text('button',c.pending&&c.state==='issuance-retry-available'?'Retry retained issuance':'Get allowance');b.disabled=!live||c.state==='unavailable';b.addEventListener('click',()=>action({action:'acquire',client:c.label}));card.append(b);return card;}));
  const names={a:'Gateway A',b:'Gateway B',issuer:'Rust issuer',origin:'Protected resource',redis:'Shared replay Redis',coordinator:'Lifecycle coordinator'};
  $('members').replaceChildren(...(s.members?[...Object.entries(s.members.processes).map(([k,v])=>{const row=text('div','');row.append(text('span',names[k]),text('span',v?'Process running':'Unavailable',v?'good':'warn'));return row;}),text('p','Observed authority: '+s.members.authority+' · issuer '+(s.members.issuer_available?'available':'unavailable'))]:[text('p','No current service observation')]));
  $('events').replaceChildren(...[...s.events].reverse().map(e=>{const row=text('tr','');for(const v of [new Date(e.at).toLocaleTimeString(),e.client??'—',e.action,e.result+(e.request?' ('+e.request+'/'+e.total+')':'')])row.append(text('td',v));return row;}));tick();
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
  $('remaining').textContent=horizonLeft?(r?'Next quota period in ':'Allowance window ')+duration(left)+(r?' · automatic rollover':' remaining'):'Generation expired · services stay running';
  $('clocks').textContent=r?'Quota: '+r.quota_period_ms/1000+'s · Voucher: '+r.voucher_ttl_ms/1000+'s after registration · Token: '+r.token_ttl_ms/1000+'s from preparation. Old valid tokens can overlap a new allowance.':'Legacy fixed window';
  snapshot.clients.forEach((c,i)=>{if(c.available!==null&&c.token_expiries_ms){const count=c.token_expiries_ms.filter(t=>t>now).length;const wallet=document.querySelectorAll('.client .wallet')[i];if(wallet)wallet.textContent=String(count);if(i===0&&streamHealthy&&snapshot.phase==='RUNNING'&&!snapshot.busy)$('alias').disabled=count!==0;}});
  if(r&&streamHealthy&&snapshot.phase==='RUNNING'&&!snapshot.busy&&snapshot.last==='ALLOWANCE_REFUSED'&&Date.parse(snapshot.events.at(-1)?.at??'')<boundary-r.quota_period_ms)$('notice').textContent='New quota period active. Get allowance to continue.';
  if(!horizonLeft){$('access').disabled=true;$('alias').disabled=true;for(const button of document.querySelectorAll('.client button'))button.disabled=true;}
}
async function refresh(){try{render(await api('/api/state'));}catch(error){$('notice').textContent=error.message;for(const id of ['start','stop','observe','access','alias'])$(id).disabled=true;}}
$('start').addEventListener('click',()=>action({action:'start'}));$('stop').addEventListener('click',()=>action({action:'stop'}));$('observe').addEventListener('click',()=>action({action:'observe'}));
$('alias').addEventListener('click',()=>action({action:'alias',client:'A'}));$('access').addEventListener('click',()=>{if(!$('count').reportValidity())return;action({action:'access',client:$('selected').value,count:Number($('count').value)});});
$('receipt').addEventListener('click',async()=>{try{const r=await api('/api/receipt');$('receipt-result').hidden=false;$('receipt-result').textContent=r.recorded?'RECORDED · '+r.at+'\nSource '+r.source.commit+' (development receipt)\nFive clients / one proxy / two gateways\nGateway A: '+r.routing.a+' · B: '+r.routing.b+' delivered\nFinal origin / handled / spends: '+[r.events.at(-1).origin_arrivals,r.events.at(-1).origin_served,r.events.at(-1).spends].join(' / '):'No verified complete topology receipt available.';}catch(error){$('notice').textContent=error.message;}});
$('security').addEventListener('click',async()=>{try{const r=await api('/api/security');$('security-result').hidden=false;$('security-result').textContent=r.recorded?'RECORDED COMPONENT VALIDATION\n'+r.at+' · source '+r.source_commit+'\n'+r.scope+'\n\n'+r.checks.map(n=>'PASS · '+n).join('\n'):'No complete, checksum-verified component receipt available.';}catch(error){$('notice').textContent=error.message;}});
try{const key=location.hash.slice(1);if(key){history.replaceState(null,'','/');await api('/api/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key})});}await refresh();}catch{$('notice').textContent='Open the private operator link printed by the controller.';}
// Commands remain explicit POSTs. Reconnection only obtains the current snapshot;
// it never repeats an acquisition or resource request.
const updates=new EventSource('/api/events');
updates.addEventListener('state',event=>{try{streamHealthy=true;render(JSON.parse(event.data));}catch{updates.onerror();}});
updates.onerror=()=>{streamHealthy=false;$('notice').textContent='Live updates reconnecting…';for(const id of ['start','stop','observe','access','alias'])$(id).disabled=true;for(const button of document.querySelectorAll('.client button'))button.disabled=true;};
window.addEventListener('pagehide',()=>updates.close(),{once:true});
setInterval(tick,1000);
