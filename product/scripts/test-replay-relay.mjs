// Test-only local RESP relay: discard one actual successful claim reply.
// Fixed private socket destinations; never installed in runtime images.
import net from 'node:net';
import {chmodSync} from 'node:fs';
let dropped=false;
function frame(bytes,offset=0,depth=0){
  if(depth>8)throw Error('depth');
  const end=bytes.indexOf('\r\n',offset);if(end<0){if(bytes.length-offset>8192)throw Error('header');return null;}
  const tag=String.fromCharCode(bytes[offset]),text=bytes.subarray(offset+1,end).toString();let cursor=end+2;
  if(['+', '-', ':'].includes(tag))return {end:cursor,value:tag===':'?Number(text):text};
  const count=Number(text);if(!Number.isSafeInteger(count)||count< -1)throw Error('count');
  if(count===-1)return {end:cursor,value:null};
  if(tag==='$'){
    if(count>1048576)throw Error('bulk');if(bytes.length<cursor+count+2)return null;
    if(bytes[cursor+count]!==13||bytes[cursor+count+1]!==10)throw Error('suffix');
    return {end:cursor+count+2,value:bytes.subarray(cursor,cursor+count).toString()};
  }
  if(tag!=='*'||count>256)throw Error('array');const values=[];
  for(let i=0;i<count;i++){const part=frame(bytes,cursor,depth+1);if(!part)return null;values.push(part.value);cursor=part.end;}
  return {end:cursor,value:values};
}
const server=net.createServer(front=>{
  const back=net.createConnection('/relay-back/redis.sock');let input=Buffer.alloc(0),output=Buffer.alloc(0);const pending=[];
  const fail=()=>{front.destroy();back.destroy();};front.on('error',fail);back.on('error',fail);front.on('close',()=>back.destroy());
  front.on('data',chunk=>{try{
    input=Buffer.concat([input,chunk]);if(input.length>1048576)throw Error('input');
    for(;;){const part=frame(input);if(!part)break;if(pending.length>=32)throw Error('queue');
      pending.push(Array.isArray(part.value)&&part.value[0]==='EVAL'&&part.value[5]==='claim');
      back.write(input.subarray(0,part.end));input=input.subarray(part.end);}
  }catch{fail();}});
  back.on('data',chunk=>{try{
    output=Buffer.concat([output,chunk]);if(output.length>1048576)throw Error('output');
    for(;;){const part=frame(output);if(!part)break;if(!pending.length)throw Error('unsolicited');const claim=pending.shift();
      if(claim&&!dropped&&part.value===1){dropped=true;console.log('claim-ack-dropped');fail();return;}
      front.write(output.subarray(0,part.end));output=output.subarray(part.end);}
  }catch{fail();}});
});
server.listen('/relay-front/redis.sock',()=>{chmodSync('/relay-front/redis.sock',0o600);console.log('replay-relay-ready');});
