import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';import {PassThrough,Writable} from 'node:stream';import {attachJsonLineRpc} from './actor-rpc.mjs';
let checks=0;
async function bridge(stage){const child=new EventEmitter();child.stdout=new PassThrough();child.kill=()=>child.emit('exit',1);child.stdin=new Writable({write(bytes,encoding,done){const q=JSON.parse(String(bytes));queueMicrotask(()=>{child.stdout.write(JSON.stringify({id:q.id,event:stage})+'\n');child.stdout.write(JSON.stringify({id:q.id,ok:true,data:{confirmed:true}})+'\n');});done();}});setImmediate(()=>child.stdout.write('{"ready":true}\n'));return attachJsonLineRpc(child);}
const call=await bridge('nonce_received'),events=[];assert.deepEqual(await call('example',{},e=>events.push(e)),{confirmed:true});assert.deepEqual(events,['nonce_received']);checks+=2;
assert.deepEqual(await call('example',{},()=>{throw Error('observer failure');}),{confirmed:true});checks++;
const invalid=await bridge('unapproved-stage');await assert.rejects(invalid('example'));checks++;
console.log(JSON.stringify({suite:'actor-progress',checks,passed:true,scope:'bounded local RPC fixtures, no network requests'}));