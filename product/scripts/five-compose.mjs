// Actual Compose creation, with the existing controller retaining lifecycle ownership.
import assert from 'node:assert/strict';
import {mkdir,writeFile,rename} from 'node:fs/promises';
import {dirname} from 'node:path';
export function composeService(options,image,command){
  const service={image,pull_policy:'never',...(command.length?{command}:{}),labels:{},volumes:[],logging:{driver:'none'}},volumes={},networks={};let primary,alias;
  for(let i=0;i<options.length;i++){
    const raw=options[i],split=raw.indexOf('='),flag=split<0?raw:raw.slice(0,split);
    if(flag==='--read-only'){service.read_only=true;continue;}
    if(flag==='-i'){service.stdin_open=true;continue;}
    const value=split<0?options[++i]:raw.slice(split+1);assert.equal(typeof value,'string');
    switch(flag){
      case '--pull':assert.equal(value,'never');break;
      case '--network':primary=value;break;
      case '--network-alias':alias=value;break;
      case '--stop-signal':service.stop_signal=value;break;
      case '--user':service.user=value;break;
      case '--cap-drop':(service.cap_drop??=[]).push(value);break;
      case '--security-opt':(service.security_opt??=[]).push(value);break;
      case '--pids-limit':service.pids_limit=Number(value);break;
      case '--memory':service.mem_limit=value;break;
      case '--tmpfs':(service.tmpfs??=[]).push(value);break;
      case '--env':{const p=value.indexOf('=');assert.ok(p>0);(service.environment??={})[value.slice(0,p)]=value.slice(p+1);break;}
      case '--log-driver':service.logging.driver=value;break;
      case '--log-opt':{const p=value.indexOf('=');assert.ok(p>0);(service.logging.options??={})[value.slice(0,p)]=value.slice(p+1);break;}
      case '--publish':{const [host,published,target]=value.split(':');assert.equal(host,'127.0.0.1');(service.ports??=[]).push({host_ip:host,target:Number(target),...(published?{published}:{})});break;}
      case '--mount':{
        const m=Object.fromEntries(value.split(',').map(p=>{const n=p.indexOf('=');return n<0?[p,true]:[p.slice(0,n),p.slice(n+1)];}));
        assert.ok(['bind','volume'].includes(m.type));assert.equal(typeof m.source,'string');assert.equal(typeof m.target,'string');
        assert.ok(Object.keys(m).every(k=>['type','source','target','readonly','volume-subpath'].includes(k)));
        service.volumes.push({type:m.type,source:m.source,target:m.target,...(m.readonly?{read_only:true}:{}),...(m['volume-subpath']?{volume:{subpath:m['volume-subpath']}}:{})});
        if(m.type==='volume')volumes[m.source]={external:true,name:m.source};break;
      }
      default:throw Error('unsupported Compose option: '+flag);
    }
  }
  if(primary==='none')service.network_mode='none';
  else{assert.ok(primary);networks[primary]={external:true,name:primary};service.networks={[primary]:alias?{aliases:[alias]}:{}};}
  return {service,volumes,networks};
}
export class FiveCompose{
  constructor({prefix,root,docker}){this.prefix=prefix;this.file=root+'product/.runtime/'+prefix+'.compose.json';this.docker=docker;this.project={name:prefix,services:{},volumes:{},networks:{}};}
  async save(){await mkdir(dirname(this.file),{recursive:true});await writeFile(this.file+'.tmp',JSON.stringify(this.project,null,2)+'\n',{mode:0o600});await rename(this.file+'.tmp',this.file);}
  async create(name,options,image,command){
    assert.ok(name.startsWith(this.prefix+'-'));const role=name.slice(this.prefix.length+1),spec=composeService(options,image,command);
    assert.ok(!this.project.services[role]);spec.service.container_name=name;spec.service.labels['tokenforge.owner']=this.prefix;
    this.project.services[role]=spec.service;Object.assign(this.project.volumes,spec.volumes);Object.assign(this.project.networks,spec.networks);await this.save();
    assert.equal((await this.docker('container','ls','--all','--quiet','--filter','name=^/'+name+'$')).stdout.trim(),'','fresh container required');
    await this.docker('compose','--project-name',this.prefix,'--file',this.file,'create','--no-build','--no-recreate','--pull','never',role);
  }
  async connect(name,network,alias){
    const role=name.slice(this.prefix.length+1),service=this.project.services[role];assert.ok(service&&!service.network_mode);
    this.project.networks[network]={external:true,name:network};service.networks[network]=alias?{aliases:[alias]}:{};await this.save();
    await this.docker('network','connect',...(alias?['--alias',alias]:[]),network,name);
  }
}
