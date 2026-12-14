// Fixed vocabulary only: never forward arbitrary protocol bodies into the UI.
export const clientStages=new Set(['voucher_prepared','voucher_admitted','voucher_expired_detected','voucher_bind_sent','holder_key_prepared','challenge_received','request_blinded','allowance_registered','issuance_response_received','tokens_finalized','nonce_received','holder_proof_created','unrelated_proof_created','unrelated_proof_refused','resource_response_received','race_nonce_a','race_nonce_b','race_proof_a','race_proof_b','race_dispatched']);
export const serviceStages=new Set(['request_received','challenge_prepared','nonce_prepared','proof_verified','claim_confirmed','request_refused','origin_request_received','resource_prepared','resource_received','grant_registered','voucher_registered','voucher_bound','issuance_completed']);
export const EVENT_STATUSES=['PENDING','CONFIRMED','REFUSED','FAILED','UNCERTAIN','INFO'];
export const EVENT_CATEGORIES=['all','acquisition','access','holder-race','recovery','refusals','failures'];

const PENDING_RESULTS=new Set(['STARTED','RACE_DISPATCHED','race_dispatched','TOKEN_COPY_ATTEMPT','voucher_prepared','voucher_bind_sent','request_blinded']);
const FAILED_RESULTS=new Set(['HOLDER_CHECK_FAILED','RACE_DUPLICATE_CLAIM','RETIRED_CREDENTIALS_FAILED']);
const REFUSED_RESULTS=new Set(['ALLOWANCE_REFUSED','ISSUANCE_REFUSED','NO_TOKEN','VOUCHER_EXPIRED','EXPIRED','AUTHORITY_CLOSED','ISSUER_FAULTED_TERMINAL','TERMINAL_STORE_FAULT','RETIRED_CREDENTIALS_REFUSED','request_refused','unrelated_proof_refused']);
const UNCERTAIN_RESULTS=new Set(['OPERATION_UNCERTAIN','ACCESS_UNCERTAIN','ISSUANCE_UNCERTAIN','OBSERVATION_UNAVAILABLE','HOLDER_CHECK_INCONCLUSIVE','CLAIM_ONCE_ORIGIN_UNCERTAIN','RACE_INCONCLUSIVE','ISSUER_RESTART_UNAVAILABLE','RETIRED_CREDENTIALS_INCONCLUSIVE','RECOVERY_FAILED']);
const CONFIRMED_RESULTS=new Set(['SERVICES_RUNNING','VOUCHER_ACQUIRED','TOKENS_ISSUED','ALLOWANCE_ACQUIRED','RESOURCE_DELIVERED','ALIAS_READY_SAME_PRINCIPAL','STOPPED','HOLDER_CHECK_PASSED','RACE_SINGLE_CLAIM','ISSUER_REATTACHED','GENERATION_RECOVERED','claim_confirmed','resource_received']);

export function classifyEventStatus({result}={}){
  if(PENDING_RESULTS.has(result))return 'PENDING';
  if(FAILED_RESULTS.has(result))return 'FAILED';
  if(REFUSED_RESULTS.has(result))return 'REFUSED';
  if(UNCERTAIN_RESULTS.has(result))return 'UNCERTAIN';
  if(CONFIRMED_RESULTS.has(result))return 'CONFIRMED';
  return 'INFO';
}

export function classifyEventCategory({action,result}={}){
  if(/^race_(nonce|proof)_[ab]$/.test(String(result))||result==='TOKEN_COPY_ATTEMPT'||result==='race_dispatched')return 'holder-race';
  if(['acquire','get-voucher','get-tokens','alias'].includes(action)||['VOUCHER_ACQUIRED','TOKENS_ISSUED','ALLOWANCE_ACQUIRED','ALLOWANCE_REFUSED','ISSUANCE_REFUSED','VOUCHER_EXPIRED','EXPIRED','ISSUANCE_UNCERTAIN','TERMINAL_STORE_FAULT','ALIAS_READY_SAME_PRINCIPAL','voucher_prepared','voucher_admitted','voucher_expired_detected','voucher_bind_sent','holder_key_prepared','challenge_received','request_blinded','allowance_registered','issuance_response_received','tokens_finalized','grant_registered','voucher_registered','voucher_bound','issuance_completed'].includes(result))return 'acquisition';
  if(['access','try-read','read'].includes(action)||['RESOURCE_DELIVERED','ACCESS_UNCERTAIN','NO_TOKEN','nonce_prepared','nonce_received','holder_proof_created','proof_verified','claim_confirmed','origin_request_received','resource_prepared','resource_received','resource_response_received'].includes(result))return 'access';
  if(['holder-check','same-token-race'].includes(action)||['HOLDER_CHECK_PASSED','HOLDER_CHECK_FAILED','HOLDER_CHECK_INCONCLUSIVE','RACE_DISPATCHED','RACE_SINGLE_CLAIM','RACE_DUPLICATE_CLAIM','CLAIM_ONCE_ORIGIN_UNCERTAIN','RACE_INCONCLUSIVE','unrelated_proof_created','unrelated_proof_refused'].includes(result))return 'holder-race';
  if(['kill-issuer','restart-issuer','lose-replay-redis','recover-generation','test-retired'].includes(action)||/^(ISSUER_|REPLAY_|GENERATION_|RECOVERY_|RETIRED_)/.test(String(result??'')))return 'recovery';
  return 'system';
}

export function matchesEventFilters(ev,{source='all',category='all'}={}){
  if(source==='services'){
    if(!['a','b','issuer','origin','coordinator'].includes(ev.source))return false;
  }else if(source==='controller'){
    if(ev.source&&ev.source!=='controller')return false;
  }else if(['A','B','C','D','E'].includes(source)){
    if(ev.client!==source)return false;
  }else if(source!=='all'){
    if(ev.source!==source)return false;
  }
  if(category==='all')return true;
  if(category==='refusals')return ev.status==='REFUSED';
  if(category==='failures')return ev.status==='FAILED';
  return ev.category===category;
}

export function parseServiceEvent(line,role){
  try{if(line.length>1024)return null;const e=JSON.parse(line);
    if(Object.keys(e).sort().join(',')!=='at_ms,dropped,schema,seq,service,step'||e.schema!=='tf-demo-event-1'||e.service!==role||!serviceStages.has(e.step)
      ||![e.at_ms,e.seq,e.dropped].every(n=>Number.isSafeInteger(n)&&n>=0))return null;
    return e;
  }catch{return null;}
}
