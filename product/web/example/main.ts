import { createClient,TokenForgeError,type TokenForgeClient } from '../src/sdk.ts';
import * as c from '../src/protocol.ts';
import type { Policy,GrantDescriptor,GrantAck } from '../src/models.ts';
const $=(id:string)=>document.getElementById(id)!;
let client:TokenForgeClient|undefined,policy:Policy,csrf='',signedIn=false,working=false;
async function app(path:string,body?:unknown,signal?:AbortSignal):Promise<Response>{
  return fetch(path,{method:body?'POST':'GET',body:body?c.canonical(body):undefined,
    headers:body?{'content-type':'application/json','x-tokenforge-csrf':csrf}:undefined,credentials:'same-origin',cache:'no-store',redirect:'error',signal});
}
function render(){const status=client?.status;
  $('state').textContent=status?.state==='disposed'?'Signed out':status?.state.replaceAll('-',' ')??'Connecting';$('balance').textContent=String(status?.available??0);
  const left=policy?Math.max(0,Math.ceil((policy.window_end_ms-Date.now())/1000)):0;
  $('window').textContent=`${Math.floor(left/60)}:${String(left%60).padStart(2,'0')}`;
  ($('acquire') as HTMLButtonElement).disabled=working||!signedIn||!!status?.available||!!status?.pending||left===0;
  ($('retry') as HTMLButtonElement).disabled=working||!signedIn||status?.state!=='issuance-retry-available'||left===0;
  ($('read') as HTMLButtonElement).disabled=working||!signedIn||!status?.available||left===0;
  ($('signout') as HTMLButtonElement).disabled=working||!signedIn;
  ($('signin') as HTMLButtonElement).disabled=working||signedIn;
  $('login').hidden=signedIn;
}
function message(text:string){$('message').textContent=text;}
async function action(work:()=>Promise<void>){working=true;render();try{await work();}catch(error){
  message(error instanceof TokenForgeError?error.code.replaceAll('_',' ').toLowerCase():'Request unavailable. Keep this tab open and retry the same allowance if offered.');
}finally{working=false;render();}}
const admit=async(descriptor:Readonly<GrantDescriptor>):Promise<GrantAck>=>{
  const response=await app('/app/admit',descriptor);
  if(response.status===401){signedIn=false;csrf='';throw new TokenForgeError('SIGN_IN_REQUIRED','same-issuance');}
  if(!response.ok)throw new TokenForgeError(response.status>=500?'ADMISSION_UNCERTAIN':response.status===401?'SIGN_IN_REQUIRED':'ADMISSION_DENIED',response.status>=500?'same-issuance':'none');
  return c.decode<GrantAck>('GrantAck',new Uint8Array(await response.arrayBuffer()));
};
async function session(){const response=await app('/app/session');if(!response.ok){signedIn=false;csrf='';return;}
  const info=await response.json() as {csrf:string};csrf=info.csrf;signedIn=true;}
$('signin').addEventListener('click',()=>void action(async()=>{
  if(client?.status.state==='disposed')client=await createClient({policy,onState:()=>render()});
  const input=$('code') as HTMLInputElement,response=await app('/app/login',{code:input.value.trim()});input.value='';
  if(!response.ok)throw new TokenForgeError('SIGN_IN_REFUSED');await session();message('Signed in. Get your allowance to begin.');
}));
const acquire=()=>action(async()=>{await client!.acquire({admit});message('Your allowance is ready.');});
$('acquire').addEventListener('click',()=>void acquire());$('retry').addEventListener('click',()=>void acquire());
$('read').addEventListener('click',()=>void action(async()=>{$('resource').textContent=await client!.readResource();message('Protected resource received.');}));
$('signout').addEventListener('click',()=>void action(async()=>{
  let response:Response;
  try{response=await app('/app/logout',{},AbortSignal.timeout(5000));}
  catch{message('Sign out unconfirmed. Your session may still be active. This tab’s wallet was kept; retry sign out.');return;}
  // A refusal does not confirm session revocation, including an expired session.
  // Keep the wallet until an acknowledged logout; never refill it on uncertainty.
  void response.body?.cancel().catch(()=>{});
  if(!response.ok){message('Sign out was not confirmed by the server. This tab’s wallet was kept; retry sign out or reload to check your session.');return;}
  client?.dispose();signedIn=false;csrf='';$('resource').textContent='';message('Signed out. This tab’s wallet was discarded.');
}));
void action(async()=>{
  const response=await app('/app/config');if(!response.ok)throw new TokenForgeError('CONFIG_UNAVAILABLE');
  policy=c.decode<Policy>('Policy',new Uint8Array(await response.arrayBuffer()));
  client=await createClient({policy,onState:()=>render()});await session();message(signedIn?'Signed in. Get your allowance to begin.':'Sign in with your assigned access code.');
});
setInterval(render,1000);
