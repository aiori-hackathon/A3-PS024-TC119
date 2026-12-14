// Fixed vocabulary only: never forward arbitrary protocol bodies into the UI.
export const clientStages=new Set(['voucher_prepared','voucher_admitted','voucher_expired_detected','voucher_bind_sent','holder_key_prepared','challenge_received','request_blinded','allowance_registered','issuance_response_received','tokens_finalized','nonce_received','holder_proof_created','unrelated_proof_created','unrelated_proof_refused','resource_response_received']);
export const serviceStages=new Set(['request_received','challenge_prepared','nonce_prepared','proof_verified','claim_confirmed','request_refused','origin_request_received','resource_prepared','resource_received','grant_registered','voucher_registered','voucher_bound','issuance_completed']);
export function parseServiceEvent(line,role){
  try{if(line.length>1024)return null;const e=JSON.parse(line);
    if(Object.keys(e).sort().join(',')!=='at_ms,dropped,schema,seq,service,step'||e.schema!=='tf-demo-event-1'||e.service!==role||!serviceStages.has(e.step)
      ||![e.at_ms,e.seq,e.dropped].every(n=>Number.isSafeInteger(n)&&n>=0))return null;
    return e;
  }catch{return null;}
}
