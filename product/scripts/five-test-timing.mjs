// Test-only bounded timing. Never changes/renews authority or logs control material.
import {performance,monitorEventLoopDelay} from 'node:perf_hooks';
export function instrumentFiveRuntime(runtime){
  const loop=monitorEventLoopDelay({resolution:10}),samples=[];let heartbeatCount=0,lastEnd=null,maxGap=0,maxDueLag=0,maxControl=0,activeStart=null;
  const record=v=>{samples.push(v);if(samples.length>40)samples.shift();};
  const channel=runtime.channel.bind(runtime);runtime.channel=(child,coordinator=false)=>{
    const original=channel(child,coordinator);if(!coordinator)return original;
    return async input=>{const start=performance.now();let ok=false,state=null;try{const value=await original(input);ok=true;state=['ACTIVE','CLOSED','STAGED'].includes(value.state)?value.state:null;return value;}
      finally{const elapsed=performance.now()-start;maxControl=Math.max(maxControl,elapsed);record({kind:'control-queue-inclusive',action:input.action,ms:elapsed,ok,state});}};
  };
  const supervise=runtime.supervise.bind(runtime);runtime.supervise=async()=>{
    const start=performance.now();if(lastEnd!==null){maxGap=Math.max(maxGap,start-lastEnd);maxDueLag=Math.max(maxDueLag,Math.max(0,start-lastEnd-200));}
    let ok=false;try{const value=await supervise();ok=true;return value;}finally{heartbeatCount++;lastEnd=performance.now();if(!ok)record({kind:'supervision-failure',at_ms:lastEnd-activeStart});}
  };
  const coordinator=runtime.startCoordinator.bind(runtime);runtime.startCoordinator=async()=>{activeStart=performance.now();loop.enable();loop.reset();return coordinator();};
  const finish=runtime.finish.bind(runtime);runtime.finish=async()=>{try{return await finish();}finally{loop.disable();}};
  runtime.testTiming=()=>({scope:'test-only monotonic host timing; queue-inclusive, not wire latency or proof of Rust closure cause',heartbeats:heartbeatCount,
    max_between_completion_and_next_invocation_ms:maxGap,max_inferred_due_lag_ms:maxDueLag,max_control_queue_inclusive_ms:maxControl,
    event_loop_max_ms:Number.isFinite(loop.max)?loop.max/1e6:null,samples});
  return runtime;
}
