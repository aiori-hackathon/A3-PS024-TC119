// Exact sample statistics for private benchmark evidence. No runtime authority.
export const edgesMs = [0.1,0.25,0.5,1,2,5,10,20,50,100,200,500,1000,2000,5000,10000];
export function summary(values) {
  if (!Array.isArray(values) || values.some(x=>!Number.isFinite(x)||x<0)) throw Error('invalid timing samples');
  const sorted=[...values].sort((a,b)=>a-b),n=sorted.length;
  const quantile=q=>n?sorted[Math.ceil(n*q)-1]:null;
  const bins=Array(edgesMs.length+1).fill(0);
  for(const x of values){const i=edgesMs.findIndex(e=>x<=e);bins[i<0?edgesMs.length:i]++;}
  return {count:n,min_ms:n?sorted[0]:null,p50_ms:quantile(.5),p95_ms:quantile(.95),p99_ms:n>=10000?quantile(.99):null,max_ms:n?sorted[n-1]:null,
    histogram:{upper_bounds_ms:edgesMs,counts:bins},quantile_method:'exact nearest rank; p99 suppressed below 10000 successes'};
}
export function paired(ts,rust) {
  if(ts.length!==5||rust.length!==5||[...ts,...rust].some(x=>!Number.isFinite(x)||x<=0))throw Error('five positive pairs required');
  const ratios=ts.map((x,i)=>x/rust[i]).sort((a,b)=>a-b);
  return {direction:'TS/Rust primitive p50; >1 means Rust faster in this scope only',median:ratios[2],min:ratios[0],max:ratios[4]};
}
export function admissionDecision(active,limit,lagMs,maxLagMs) {
  if(lagMs>maxLagMs)return 'scheduler_late';
  if(active>=limit)return 'capacity';
  return 'start';
}
export async function waitUntil(deadline,now=()=>performance.now(),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))) {
  let remaining;
  while((remaining=deadline-now())>0)await pause(remaining);
}
