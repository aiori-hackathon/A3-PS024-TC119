// Benchmark fixture only. Identical TLS termination for both private backends.
import{createServer}from'node:https';import{request}from'node:http';
import{readFile}from'node:fs/promises';
const root=process.env.TF_BENCH_ROOT,servers=[];
if(!/^\/tmp\/tokenforge-issuer-[a-f0-9]{32}$/.test(root??''))throw Error('synthetic root required');
const key=await readFile('/bench-certs/key.pem'),cert=await readFile('/bench-certs/cert.pem');
for(const lane of['rust','ts']){
 const s=createServer({key,cert,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',maxHeaderSize:8192},(req,res)=>{
  const role={'issuer.example':'issuer','gateway.example':'gateway'}[req.headers.host];
  if(!role||req.method!=='POST'){res.writeHead(400);res.end();return;}
  const suffix=lane==='ts'?`/reference/${role}.sock`:role==='issuer'?'/public/issuer.sock':'/gateway/gateway.sock';
  const upstream=request({socketPath:root+suffix,method:req.method,path:req.url,agent:false,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});
  upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});
  upstream.setTimeout(10000,()=>upstream.destroy());req.on('aborted',()=>upstream.destroy());req.pipe(upstream);
 });
 s.on('tlsClientError',()=>{});await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve);});servers.push(s);
}
console.log(JSON.stringify({ready:true,pid:process.pid,ports:Object.fromEntries(['rust','ts'].map((l,i)=>[l,servers[i].address().port]))}));
process.stdin.resume();process.stdin.on('end',()=>{for(const s of servers)s.close();});
