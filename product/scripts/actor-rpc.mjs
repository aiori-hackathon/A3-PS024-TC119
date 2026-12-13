// Bounded host-to-actor RPC; built-in Node dependencies only.
import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
import {clientStages} from './demo-events.mjs';
const exact=(o,keys)=>{assert.ok(o&&typeof o==='object'&&!Array.isArray(o));assert.deepEqual(Object.keys(o).sort(),keys.sort());};
export async function attachJsonLineRpc(child,{startupMs=20000,callMs=30000,role=null}={}){
  let pending,id=0,dead=false,isReady=false,readyResolve,readyReject;
  const ready=new Promise((resolvePromise,rejectPromise)=>{readyResolve=resolvePromise;readyReject=rejectPromise;});
  const timer=setTimeout(()=>{readyReject(Error('sidecar startup deadline'));child.kill();},startupMs);
  const fail=()=>{dead=true;clearTimeout(timer);readyReject(Error('sidecar unavailable'));if(pending){clearTimeout(pending.timer);pending.reject(Error('sidecar unavailable'));pending=undefined;}};
  child.on('error',fail);child.on('exit',fail);child.stdin.on('error',fail);
  createInterface({input:child.stdout}).on('line',line=>{
    try{
      assert.ok(line.length<=4096);const value=JSON.parse(line);
      if(!isReady&&value.ready===true){isReady=true;clearTimeout(timer);readyResolve();return;}
      assert.ok(pending);const p=pending;
      if(Object.hasOwn(value,'event')){exact(value,['id','event']);assert.equal(value.id,p.id);assert.ok(clientStages.has(value.event));try{p.progress?.(value.event);}catch{/* Observers cannot cancel protocol work. */}return;}
      exact(value,['id','ok','data']);assert.equal(value.id,p.id);assert.equal(value.ok,true);
      pending=undefined;clearTimeout(p.timer);p.resolve(value.data);
    }catch{fail();child.kill();}
  });
  await ready;
  return (op,input={},progress)=>{
    if(dead||pending)throw Error('sidecar unavailable');
    return new Promise((resolvePromise,rejectPromise)=>{
      const current=++id,callTimer=setTimeout(()=>{pending=undefined;rejectPromise(Error('sidecar deadline'));child.kill();},callMs);
      pending={id:current,timer:callTimer,resolve:resolvePromise,reject:rejectPromise,progress};
      child.stdin.write(JSON.stringify(role?{id:current,op}:{id:current,op,input})+'\n');
    });
  };
}
