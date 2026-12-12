// Local browser fixture. TLS remains between Chromium and the packaged app.
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {once} from 'node:events';

const authorities=['app.localhost:8443','issuer.localhost:8443','gateway.localhost:8443'];

export async function startBrowserDemoProxy(){
  const sockets=new Set(),counts=Object.fromEntries(authorities.map(host=>[host,0]));
  let available=true;
  const server=createServer({maxHeaderSize:4096},(_request,response)=>{
    response.writeHead(403,{Connection:'close'}).end();
  });
  function track(socket){
    sockets.add(socket);
    socket.on('close',()=>sockets.delete(socket));
    socket.on('error',()=>socket.destroy());
    socket.setTimeout(10000,()=>socket.destroy());
  }
  server.on('connection',track);
  server.maxConnections=32;
  server.on('connect',(request,incoming,head)=>{
    if(!available||!authorities.includes(request.url)||request.headers['proxy-authorization']||head.length){
      incoming.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const upstream=connect(8443,'127.0.0.1');
    track(upstream);
    upstream.once('close',()=>incoming.destroy());
    incoming.once('close',()=>upstream.destroy());
    upstream.once('connect',()=>{
      if(!available||incoming.destroyed){upstream.destroy();return;}
      counts[request.url]++;
      incoming.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      incoming.pipe(upstream).pipe(incoming);
    });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return {
    url:`http://127.0.0.1:${server.address().port}`,
    snapshot:()=>({...counts}),
    setAvailable(value){available=value;if(!value)for(const socket of sockets)socket.destroy();},
    async close(){for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));}
  };
}
