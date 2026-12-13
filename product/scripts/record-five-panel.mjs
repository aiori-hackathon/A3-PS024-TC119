// Captures only the operator document; never the private bootstrap URL/address bar.
import {mkdir,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {join} from 'node:path';
const exec=promisify(execFile);
export async function recordFivePanel(page,directory){
  const frames=join(directory,'frames');await mkdir(frames,{recursive:true});let enabled=true,busy=false,count=0,job=Promise.resolve(),failed=false,skipped=0;
  const tick=()=>{if(!enabled||busy)return;busy=true;job=(async()=>{
    const ready=await page.evaluate(()=>{if(!document.body||document.readyState!=='complete')return false;if(!document.getElementById('recorded-badge')){const b=document.createElement('div');b.id='recorded-badge';b.textContent='RECORDED LOCAL DEMO · accelerated playback';b.style.cssText='position:fixed;right:12px;top:8px;z-index:9999;background:#182b3d;color:#8df2db;padding:6px 10px;font:12px system-ui;border-radius:4px;pointer-events:none';document.body.append(b);}return true;});
    if(!ready){skipped++;return;}
    await writeFile(join(frames,'frame-'+String(count).padStart(5,'0')+'.jpg'),await page.screenshot({type:'jpeg',quality:70}));count++;
  })().catch(error=>{if(/Execution context was destroyed|Cannot find context|navigat|Frame was detached/i.test(error.message))skipped++;else failed=true;}).finally(()=>{busy=false;});};
  tick();const timer=setInterval(tick,500);
  const stop=async()=>{enabled=false;clearInterval(timer);await job;if(failed||count<10)throw Error('recording incomplete');
    const output=join(directory,'fallback.mp4');
    await exec('C:/Program Files (x86)/Labcenter Electronics/Proteus 8 Professional/BIN/ffmpeg.exe',
      ['-y','-framerate','2','-i',join(frames,'frame-%05d.jpg'),'-vf','setpts=0.5*PTS,scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',output],{timeout:180000,maxBuffer:131072});
    return {file:output,frames:count,skipped_navigation_frames:skipped,label:'recorded actual local operator panel; accelerated playback with navigation gaps omitted; no narration'};
  };
  stop.diagnostics=()=>({frames:count,skipped_navigation_frames:skipped,fatal_capture_error:failed});return stop;
}
