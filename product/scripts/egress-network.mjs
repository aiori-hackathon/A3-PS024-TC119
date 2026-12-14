// Synthetic Docker fixture only: fixed-route CONNECT proxy or TCP witness.
// No TLS termination, public host port, arbitrary destination or credential log.
import {createServer as httpServer} from 'node:http';
import {createServer,connect} from 'node:net';
import {createInterface} from 'node:readline';
const role=process.argv[2];if(!['proxy','witness'].includes(role))process.exit(78);
if(process.argv.length>3&&!(process.argv.length===4&&role==='proxy'&&process.argv[3]==='--direct-tls'))process.exit(78);
const direct=process.argv[3]==='--direct-tls';
const allowed=new Set(['app.localhost:8443','issuer.localhost:8443','gateway.localhost:8443',...(direct?['gateway.localhost:8444','gateway.localhost:8445']:[])]);
let enabled=true,accepted=0,refused=0,upstream=0,active=0;const peers=new Set(),sockets=new Set();
function relay(incoming,head=Buffer.alloc(0),targetPort=8443){
  if(!enabled||active>=32){refused++;incoming.destroy();return;}
  accepted++;peers.add(incoming.remoteAddress);active++;
  const out=connect({host:role==='proxy'&&!direct?'witness':'tls',port:role==='proxy'&&!direct?9443:targetPort});sockets.add(incoming);sockets.add(out);
  let done=false;const end=()=>{if(done)return;done=true;active--;sockets.delete(incoming);sockets.delete(out);incoming.destroy();out.destroy();};
  incoming.on('error',end);out.on('error',end);incoming.on('close',end);out.on('close',end);
  incoming.setTimeout(6000,end);out.setTimeout(6000,end);
  out.once('connect',()=>{upstream++;if(role==='proxy')incoming.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)out.write(head);incoming.pipe(out);out.pipe(incoming);});
}
const server=role==='proxy'?httpServer({maxHeaderSize:2048},(_q,r)=>{refused++;r.writeHead(403);r.end();}):createServer(s=>relay(s));
if(role==='proxy'){
  server.headersTimeout=2000;server.requestTimeout=3000;server.keepAliveTimeout=1;server.maxHeadersCount=8;
  server.on('connect',(req,socket,head)=>{
    if(!enabled||!allowed.has(req.url)||head.length||req.headers.authorization||req.headers['proxy-authorization']){refused++;socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');return;}
    relay(socket,Buffer.alloc(0),Number(req.url.split(':')[1]));
  });server.on('clientError',(_error,socket)=>{refused++;socket.destroy();});
}
const listenPort=role==='proxy'&&process.env.TOKENFORGE_PROXY_PORT!==undefined?Number(process.env.TOKENFORGE_PROXY_PORT):role==='proxy'?8080:9443;
if(!Number.isInteger(listenPort)||listenPort<0||listenPort>65535)process.exit(78);
server.listen(listenPort,'0.0.0.0',()=>console.log(JSON.stringify({ready:true,role,port:server.address().port})));
createInterface({input:process.stdin}).on('line',line=>{
  try{const input=JSON.parse(line);if(Object.keys(input).sort().join(',')!=='id,op'||!Number.isSafeInteger(input.id))throw Error('invalid');
    if(input.op==='pause'){enabled=false;for(const s of sockets)s.destroy();}
    else if(input.op==='resume')enabled=true;
    else if(input.op!=='stats')throw Error('invalid');
    console.log(JSON.stringify({id:input.id,ok:true,data:{enabled,accepted,refused,upstream,active,peers:[...peers]}}));
  }catch{console.log(JSON.stringify({ok:false,error:'invalid-control'}));}
});
process.stdin.on('end',()=>{for(const s of sockets)s.destroy();server.close();});
