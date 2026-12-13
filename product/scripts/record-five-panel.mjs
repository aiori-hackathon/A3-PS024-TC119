// Edited checkpoint walkthrough of an actual run; never an uninterrupted-video claim.
import {mkdir,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {join} from 'node:path';
const exec=promisify(execFile);
export async function recordFivePanel(page,directory){
 const frames=join(directory,'frames');await mkdir(frames,{recursive:true});let count=0,busy=false,firstError=null;
 async function capture(){
  if(busy)throw Error('checkpoint already in progress');busy=true;
  try{
   await page.waitForLoadState('domcontentloaded');
   await page.evaluate(()=>{if(!document.getElementById('recorded-badge')){const b=document.createElement('div');b.id='recorded-badge';b.textContent='RECORDED AUTOMATED WALKTHROUGH - actual checkpoints, pauses edited';b.style.cssText='position:fixed;right:12px;top:8px;z-index:9999;background:#182b3d;color:#8df2db;padding:6px 10px;font:12px system-ui;border-radius:4px;pointer-events:none';document.body.append(b);}});
   const bytes=await page.screenshot({type:'jpeg',quality:75,animations:'disabled',caret:'hide',timeout:10000});
   await writeFile(join(frames,'frame-'+String(count).padStart(5,'0')+'.jpg'),bytes);count++;
  }catch(error){firstError=String(error.message).split(/\r?\n/)[0].slice(0,160);throw error;}finally{busy=false;}
 }
 await capture();
 const stop=async()=>{
  if(firstError||count<10)throw Error('checkpoint recording incomplete');const output=join(directory,'fallback.mp4');
  await exec('C:/Program Files (x86)/Labcenter Electronics/Proteus 8 Professional/BIN/ffmpeg.exe',
   ['-y','-framerate','1/3','-i',join(frames,'frame-%05d.jpg'),'-vf','scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2','-r','30','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',output],{timeout:180000,maxBuffer:131072});
  return {file:output,frames:count,format:'edited-checkpoint-walkthrough',seconds_per_checkpoint:3,label:'actual successful run checkpoints; edits/holds are not real-time latency; no narration'};
 };
 stop.capture=capture;stop.diagnostics=()=>({frames:count,first_error:firstError});return stop;
}
