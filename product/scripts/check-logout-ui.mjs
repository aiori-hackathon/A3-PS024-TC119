// Focused example-UI regression: actual main.ts, synthetic SDK/session transport.
// This is not native-browser, Rust-server, TLS, or cryptographic acceptance.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {setImmediate as nextTurn} from 'node:timers/promises';

const require=createRequire(new URL('../web/package.json',import.meta.url));
const {build}=require('esbuild');
const fixtures=JSON.parse(await readFile(new URL('../fixtures/holder-v2-golden.json',import.meta.url),'utf8'));
const compiled=await build({entryPoints:[fileURLToPath(new URL('../web/example/main.ts',import.meta.url))],
  bundle:true,write:false,format:'iife',platform:'browser',target:'es2022',plugins:[{
    name:'synthetic-wallet',setup(build){
      build.onResolve({filter:/\/src\/sdk\.ts$/},()=>({path:'sdk',namespace:'fixture'}));
      build.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:`
        export class TokenForgeError extends Error {constructor(code){super(code);this.code=code;}}
        export async function createClient({onState}){return fixtureClient(onState);}
      `}));
    },
  }]});
let checks=0;
const check=(name,condition)=>{assert.ok(condition,name);checks++;};

async function scenario(mode){
  const ids=['state','balance','window','acquire','retry','read','signout','signin','login','code','resource','message'];
  const elements=Object.fromEntries(ids.map(id=>[id,{textContent:'',value:'',hidden:false,disabled:false,
    handlers:{},addEventListener(event,handler){this.handlers[event]=handler;}}]));
  let serverSession=true,created=0,disposed=0,logoutCalls=0,logoutSignal,clientState;
  const wire=Buffer.from(fixtures.canonical_messages.Policy,'hex');
  const calls=[];
  const syntheticFetch=async(path,options)=>{
    calls.push({path,options});
    if(path==='/app/config')return new Response(wire);
    if(path==='/app/session')return new Response(JSON.stringify(serverSession?{csrf:'fixture-csrf'}:{}),{status:serverSession?200:401});
    if(path==='/app/login'){serverSession=true;return new Response('{}');}
    if(path==='/app/logout'){
      logoutCalls++;logoutSignal=options.signal;
      if(mode==='403'||mode==='500')return new Response('{}',{status:Number(mode)});
      if(mode==='network-before')throw new TypeError('synthetic transport loss');
      if(mode==='timeout')throw new DOMException('synthetic deadline','TimeoutError');
      serverSession=false;
      if(mode==='network-after')throw new TypeError('synthetic reply loss after revocation');
      return new Response('{"signed_out":true}');
    }
    throw new Error('unexpected UI request');
  };
  const context={document:{getElementById:id=>elements[id]},fetch:syntheticFetch,Response,AbortSignal,
    TextDecoder,TextEncoder,Uint8Array,ArrayBuffer,atob,btoa,URL,structuredClone,
    Date:class extends Date{static now(){return fixtures.now_ms;}},setInterval(){},
    fixtureClient(onState){created++;clientState={state:'usable',available:3,pending:false};
      return {get status(){return clientState;},dispose(){disposed++;clientState={state:'disposed',available:0,pending:false};onState?.(clientState);},
        async acquire(){throw new Error('acquisition must not run during logout');}};},
  };
  runInNewContext(compiled.outputFiles[0].text,context,{timeout:1000});
  await nextTurn();
  check(`${mode}: session initialized`,elements.login.hidden&&!elements.signout.disabled);
  elements.resource.textContent='fixture private resource';
  elements.signout.handlers.click();await nextTurn();
  check(`${mode}: one explicit logout request`,logoutCalls===1);
  check(`${mode}: logout is bounded and retains request protections`,logoutSignal instanceof AbortSignal&&
    calls.at(-1).options.credentials==='same-origin'&&calls.at(-1).options.redirect==='error'&&
    calls.at(-1).options.cache==='no-store'&&calls.at(-1).options.headers['x-tokenforge-csrf']==='fixture-csrf');
  if(mode==='success'){
    check('success: acknowledged server revocation',!serverSession);
    check('success: wallet disposed and resource removed',disposed===1&&elements.balance.textContent==='0'&&elements.resource.textContent==='');
    check('success: truthful signed-out controls',!elements.login.hidden&&elements.signout.disabled&&elements.state.textContent==='Signed out'&&elements.message.textContent.startsWith('Signed out.'));
    check('success: logout makes no new client/config request',created===1&&calls.at(-1).path==='/app/logout');
    elements.code.value='synthetic-code';elements.signin.handlers.click();await nextTurn();
    check('success: next sign-in creates fresh client',created===2&&serverSession&&elements.login.hidden);
  }else{
    check(`${mode}: unconfirmed logout preserves wallet`,disposed===0&&created===1&&elements.balance.textContent==='3');
    check(`${mode}: no false signed-out success`,elements.login.hidden&&!elements.signout.disabled&&!elements.message.textContent.startsWith('Signed out.'));
    check(`${mode}: explicit uncertainty/refusal message`,elements.message.textContent.includes('unconfirmed')||elements.message.textContent.includes('not confirmed'));
    check(`${mode}: no resource disposal or automatic retry`,elements.resource.textContent==='fixture private resource'&&logoutCalls===1);
    const session=await syntheticFetch('/app/session',{});
    check(`${mode}: session query distinguishes real state`,session.ok===(mode!=='network-after'));
    // Re-execute the actual UI as a reload: session truth comes from the server,
    // not the previous local signedIn flag or an assumed failure outcome.
    runInNewContext(compiled.outputFiles[0].text,context,{timeout:1000});await nextTurn();
    check(`${mode}: reload reflects actual session`,elements.login.hidden===(mode!=='network-after'));
  }
}
for(const mode of ['success','403','500','network-before','network-after','timeout'])await scenario(mode);
console.log(JSON.stringify({suite:'logout-ui-truthfulness',checks,passed:true,
  scope:'actual example main.ts with synthetic wallet, DOM and session transport; not browser/TLS/server acceptance'}));
