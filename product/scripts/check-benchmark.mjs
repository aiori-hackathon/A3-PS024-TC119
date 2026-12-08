import test from 'node:test';import assert from 'node:assert/strict';
import{summary,paired,admissionDecision,waitUntil}from'./benchmark-stats.mjs';
test('empty and failed workloads cannot manufacture success latency',()=>{
 assert.equal(summary([]).p50_ms,null);assert.equal(summary([]).p99_ms,null);
 assert.throws(()=>summary([NaN]));assert.throws(()=>summary([-1]));
});
test('exact nearest-rank quantiles, histogram and p99 reporting threshold',()=>{
 const s=summary([20,1,5,2]);assert.equal(s.p50_ms,2);assert.equal(s.p95_ms,20);assert.equal(s.p99_ms,null);assert.equal(s.histogram.counts.reduce((a,b)=>a+b),4);
 assert.equal(summary(Array(10000).fill(3)).p99_ms,3);assert.equal(summary(Array(9999).fill(3)).p99_ms,null);
});
test('paired ratios use paired batches rather than averages of percentiles',()=>{
 assert.deepEqual(paired([2,6,4,10,15],[1,2,1,2,3]),{direction:'TS/Rust primitive p50; >1 means Rust faster in this scope only',median:4,min:2,max:5});
 assert.throws(()=>paired([1],[1]));
});
test('open-loop admission reports work not started rather than queuing it',()=>{
 assert.equal(admissionDecision(8,8,0,100),'capacity');assert.equal(admissionDecision(0,8,101,100),'scheduler_late');assert.equal(admissionDecision(0,8,100,100),'start');
});
test('early timer wakeup cannot dispatch before the planned send time',async()=>{
 let now=0,wakes=0;await waitUntil(10,()=>now,async()=>{now=++wakes===1?9.5:10;});assert.equal(wakes,2);assert.equal(now,10);
});
