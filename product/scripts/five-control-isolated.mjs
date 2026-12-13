// Browser/recording parent never owns controller heartbeats.
import {fork} from 'node:child_process';import {fileURLToPath} from 'node:url';
export async function isolatedFiveControl(directory,{native=false,onPrepare}={}){
 const child=fork(fileURLToPath(new URL('./five-control-worker.mjs',import.meta.url)),[],{stdio:['ignore','ignore','ignore','ipc'],execArgv:[]});
 let id=0,cache,startup=null,timing=null,preparation=null;const pending=new Map();
 const exited=new Promise(resolve=>child.once('exit',(code,signal)=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('controller worker exited'));}pending.clear();resolve({code,signal});}));
 const call=(op,fields={})=>new Promise((resolve,reject)=>{const current=++id,timer=setTimeout(()=>{pending.delete(current);reject(Error('controller IPC deadline'));child.disconnect();},180000);
  pending.set(current,{resolve,reject,timer});child.send({id:current,op,...fields},error=>{if(error){clearTimeout(timer);pending.delete(current);reject(Error('controller IPC unavailable'));}});});
 child.on('message',value=>{
  if(value?.event==='prepare'){
   preparation=value;if(onPrepare)Promise.resolve(onPrepare({ca:value.ca,nativeProxyPort:value.port,seed:{codes:[value.code]},run:value.run,coordinator_started:value.coordinator_started})).then(()=>call('prepared')).catch(()=>{if(child.connected)child.disconnect();});return;
  }
  const p=pending.get(value?.id);if(!p)return;clearTimeout(p.timer);pending.delete(value.id);if(value.ok)p.resolve(value.data);else p.reject(Error('controller worker refused'));
 });
 child.on('error',()=>{for(const p of pending.values())p.reject(Error('controller worker unavailable'));});
 const ready=await call('init',{directory,native});cache=ready.snapshot;
 let submission=Promise.resolve();
 const runtime={clients:Array.from({length:5},(_,client)=>({call:op=>{if(op!=='path-stats')throw Error('unsupported adapter');return call('path-stats',{client});}})),
  get prefix(){return cache.run;},get seed(){return {codes:[preparation?.code]};},serviceIdentity:()=>call('identity'),observeNetwork:()=>call('observe'),testTiming:()=>timing};
 const controller={runtime,snapshot:()=>structuredClone(cache),submit:action=>{submission=call('submit',{action});return submission;},
  get startupFailure(){return startup;},get job(){return(async()=>{await submission;const v=await call('wait');cache=v.snapshot;startup=v.startup;})();}};
 return {url:ready.url,origin:ready.origin,controller,child,exited,receipt:ready.receipt,
  async audit(){return call('audit');},
  async close(){if(!child.connected){await exited;return;}try{const v=await call('close');cache=v.snapshot;timing=v.timing;child.disconnect();await exited;if(!v.confirmed)throw Error('worker cleanup uncertain');}catch(error){if(child.connected)child.disconnect();await exited;throw error;}}
 };
}
