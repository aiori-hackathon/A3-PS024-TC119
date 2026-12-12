// Test-only private UDS relay. Drops one real installation ACK after arming.
import net from 'node:net';
import {chmodSync} from 'node:fs';
import {createInterface} from 'node:readline';
let armed=false;
createInterface({input:process.stdin}).on('line',line=>{if(line==='arm'){armed=true;console.log('relay-armed');}});
const server=net.createServer({allowHalfOpen:true},front=>{
  const chunks=[];let size=0;
  front.setTimeout(7000,()=>front.destroy());front.on('error',()=>{});
  front.on('data',chunk=>{size+=chunk.length;if(size>65536)front.destroy();else chunks.push(chunk);});
  front.on('end',()=>{
    let request;try{request=JSON.parse(Buffer.concat(chunks));}catch{front.destroy();return;}
    const back=net.createConnection({path:'/relay-back/control.sock',allowHalfOpen:true});
    const replies=[];let received=0;
    back.setTimeout(7000,()=>back.destroy());
    back.on('error',()=>front.destroy());
    back.on('connect',()=>back.end(Buffer.concat(chunks)));
    back.on('data',chunk=>{received+=chunk.length;if(received>65536)back.destroy();else replies.push(chunk);});
    back.on('end',()=>{
      const bytes=Buffer.concat(replies);let reply;try{reply=JSON.parse(bytes);}catch{front.destroy();return;}
      if(armed&&request.action==='grant'&&reply.state==='ACTIVE'&&reply.remaining_ms>0){
        armed=false;console.log('grant-ack-dropped');front.destroy();
      }else front.end(bytes);
    });
    front.on('close',()=>back.destroy());
  });
});
server.listen('/relay-front/control.sock',()=>{chmodSync('/relay-front/control.sock',0o600);console.log('control-relay-ready');});
