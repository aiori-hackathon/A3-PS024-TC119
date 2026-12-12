// Test-only delayed origin adapter, with an independent private fence observer.
import http from 'node:http';
import {chmodSync} from 'node:fs';
let received=0,served=0,active=0,closed=false;
const evidence=()=>({acceptance_closed:closed,active_work:active,protected_requests_received:received,resources_served:served});
const json=(res,status,value)=>{const bytes=JSON.stringify(value,Object.keys(value).sort());res.writeHead(status,{'content-type':'application/json','content-length':Buffer.byteLength(bytes),'connection':'close'});res.end(bytes);};
const resource=http.createServer((req,res)=>{
  if(req.method!=='GET'||req.url!=='/v2/private/resource'||req.headers.host!=='protected-origin.local'){res.writeHead(403);res.end();return;}
  received++;active++;console.log('resource-arrival');res.once('close',()=>active--);
  setTimeout(()=>{
    if(closed){res.writeHead(403,{'content-type':'text/plain','connection':'close'});res.end('ACCESS_DENIED');return;}
    served++;res.writeHead(200,{'content-type':'text/plain','content-length':35,'connection':'close'});res.end('TokenForge protected research brief');
  },900);
});
const observer=http.createServer((req,res)=>{
  if(req.method==='POST'&&req.url==='/v2/private/fence'){closed=true;json(res,active?503:200,evidence());}
  else if(req.method==='GET'&&req.url==='/v2/private/evidence')json(res,200,evidence());
  else {res.writeHead(403);res.end();}
});
resource.listen('/origin/resource.sock',()=>{chmodSync('/origin/resource.sock',0o600);
  observer.listen('/origin-observer/resource.sock',()=>{chmodSync('/origin-observer/resource.sock',0o600);console.log('delayed-origin-ready');});});
