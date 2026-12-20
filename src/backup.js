// Five switches in firmware order. Display preferences are restored separately.
const switchOrder=['monitor','subnet','tools','storage','accel'];
const switchBits=info=>switchOrder.map(id=>info.enabled[id]).join('');
const canRestoreSwitches=()=>location.protocol==='https:'&&device?.settingsRestore===true;
function backupPanel(panel){
 const {id,name,version,metrics}=validate(panel);
 return {id,name,version,metrics};
}
function panelSnapshot(){
 return state.plugins.map(p=>({panel:backupPanel(p),on:!state.off.includes(p.id)}));
}
function sameBrowserState(){
 try{return storedPanels!==undefined&&localStorage.getItem(key)===storedPanels&&!pendingPanels.size}
 catch{return false}
}
function backupDisplay(p){
 const unit=p?.memcheck?.unit,format=p?.uptime?.format;
 if(!['MiB','GiB'].includes(unit)||!['compact','detailed'].includes(format))throw Error();
 return {memcheck:{unit},uptime:{format}};
}
function displayCode(p){
 const {memcheck,uptime}=backupDisplay(p);
 return (memcheck.unit==='MiB'?'M':'G')+(uptime.format==='detailed'?'D':'C');
}
function backupText(switches,panels,display){
 if(switches!==null&&(typeof switches!=='string'||!/^[01]{5}$/.test(switches)))throw Error();
 if(!Array.isArray(panels)||panels.length>20||(!panels.length&&switches===null&&display===undefined))throw Error();
 const ids=new Set();
 const items=panels.map(({panel,on})=>{
  const clean=backupPanel(panel);
  if(typeof on!=='boolean'||ids.has(clean.id))throw Error();
  ids.add(clean.id);
  return {panel:clean,on};
 });
 const doc={format:'gs7-center',schema:display===undefined?1:2,switches,panels:items};
 if(display!==undefined)doc.preferences=backupDisplay(display);
 return JSON.stringify(doc)+'\n';
}
async function packBackup(bits,panels,display){
 const raw=new TextEncoder().encode(backupText(bits,panels,display));
 if(raw.length>8192)throw Error();
 return archiveStream(canonicalTar([['settings.json',raw]]),true);
}
async function unpackBackup(file){
 if(!file.size||file.size>4096||!file.name.toLowerCase().endsWith('.tar.gz'))throw Error();
 const tar=await archiveStream(new Uint8Array(await file.arrayBuffer()),false);
 const size=parseInt(String.fromCharCode(...tar.slice(124,135)),8);
 if(!size||size>8192)throw Error();
 const raw=tar.slice(512,512+size);
 const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);
 const data=JSON.parse(text);
 if(tar[0]===112){ // Earlier single-panel exports use panel.json.
  checkTar(tar,[['panel.json',raw]]);
  return {switches:null,panels:[{panel:backupPanel(data),on:true}],legacy:true};
 }
 checkTar(tar,[['settings.json',raw]]);
 if(text!==backupText(data.switches,data.panels,data.preferences))throw Error();
 return data;
}
function backupDialog(title,subtitle){
 resetDialog();
 $('gsTitle').textContent=title;
 $('gsMeta').textContent=subtitle;
 const view=add($('gsBody'),'div');view.id='backupViewGS';
 const notice=add(view,'output');notice.setAttribute('role','status');
 const stamp=generation;
 const live=()=>stamp===generation&&modal.open;
 function group(name){
  const box=add(view,'section');
  add(box,'h3',name);
  return box;
 }
 function report(message){
  if(!live())return;
  notice.textContent=message;
  modal.scrollTop=0;
 }
 button($('gsActions'),'关闭',()=>modal.close());
 modal.showModal();
 return {view,group,live,report};
}
function createBackup(){
 const {view,group,live,report}=backupDialog('创建备份','选择要带走的设置');
 function choice(name,allowed,hint){
  const section=add(view,'section');
  const line=add(section,'label');
  const input=add(line,'input');input.type='checkbox';input.disabled=!allowed;input.checked=allowed;
  line.append(name);
  add(section,'p',hint);
  return input;
 }
 const settings=choice('内置插件开关',canRestoreSwitches(),canRestoreSwitches()?
  '保存资源监控、存储空间等 5 个开关。不会复制插件程序。':'请使用支持备份的 HTTPS 后台，连接后刷新状态。');
 const display=choice('诊断显示设置',canPrefer(),canPrefer()?
  '保存内存单位和运行时间的显示方式。':'请在支持显示设置的 HTTPS 后台登录并刷新状态。');
 const panels=choice('个人面板 · '+state.plugins.length+' 个',state.plugins.length>0&&sameBrowserState(),
  !sameBrowserState()?'浏览器里的内容可能已经改变，请刷新页面。':state.plugins.length?
  '包括面板名称、显示项目和启用状态，不含历史版本。':'当前浏览器还没有个人面板。');
 add(view,'small','不包含账号密码、域名设置、开机自启授权、操作日志、U 盘文件或虚拟内存。备份没有加密，请妥善保管。');
 const submit=button($('gsActions'),'下载备份',async()=>{
  if(submit.disabled||updating)return;
  submit.disabled=true;
  const target=state,info=device,locked=[settings.disabled,panels.disabled,display.disabled];
  settings.disabled=panels.disabled=display.disabled=true;
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),10000);
  try{
   let bits=null;
   if(settings.checked){
    const current=await postDevice('status',ctl.signal);
    if(!live())return;
    if(current.settingsRestore!==true||switchBits(info)!==switchBits(current))
     return report('路由器状态已改变，请关闭后刷新状态，再创建备份。');
    bits=switchBits(current);
   }
   const prefs=display.checked?await preferences('status',ctl.signal):undefined;
   if(!live())return;
   const data=await packBackup(bits,panels.checked?panelSnapshot():[],prefs);
   if(!live())return;
   if(info!==device||target!==state||!sameBrowserState()&&panels.checked)return report('设置已改变，请关闭后重新创建备份。');
   download('GS7-设置备份-'+new Date().toISOString().slice(0,10)+'.tar.gz',data,'application/gzip');
   record('已创建设置备份');
   report('已请求下载。请在浏览器的下载列表里确认保存，恢复时不用解压。');
  }catch{report('无法创建备份，请检查路由器连接并使用新版浏览器再试。')}
  finally{clearTimeout(timer);[settings.disabled,panels.disabled,display.disabled]=locked;update()}
 });
 submit.className='primaryGS';submit.id='saveBackupGS';
 function update(){submit.disabled=!settings.checked&&!panels.checked&&!display.checked}
 settings.onchange=panels.onchange=display.onchange=update;update();
}
function previewPanels(group,items){
 const box=group('个人面板 · 当前浏览器');
 const target=state,remaining=20-state.plugins.length;
 const fresh=items.filter(({panel})=>!state.plugins.some(p=>p.id===panel.id));
 add(box,'p','可再添加 '+remaining+' 个。本次新增 '+fresh.length+' 个，已有的保留原样。');
 for(const item of items){
  const row=add(box,'div','','row'),p=item.panel;
  const old=state.plugins.find(current=>current.id===p.id);
  add(row,'span',p.name+' · v'+p.version);
  add(row,'small',old?'保留本机 v'+old.version:'新增 · '+label(item.on),old?'':'changedGS');
 }
 const message=add(box,'output');message.setAttribute('role','status');
 if(!sameBrowserState()){message.textContent='请先刷新页面，再选择备份。';return}
 if(!fresh.length)return;
 if(fresh.length>remaining){message.textContent='面板位置不够。请先导出并移除不用的面板。';return}
 const apply=button(box,'添加 '+fresh.length+' 个面板',()=>{
  if(apply.disabled||!confirm('只向当前浏览器添加 '+fresh.length+' 个面板，保留已有面板。继续吗？'))return;
  apply.disabled=true;
  if(target!==state||!sameBrowserState()){
   message.textContent='面板列表已改变，请刷新页面后重新选择备份。';return;
  }
  const ids=new Set(fresh.map(x=>x.panel.id));
  const next={plugins:[...state.plugins,...fresh.map(x=>x.panel)],previous:state.previous,
   off:[...state.off.filter(id=>!ids.has(id)),...fresh.filter(x=>!x.on).map(x=>x.panel.id)]};
  if(!save(next,'已从备份添加 '+fresh.length+' 个面板')){
   message.textContent='没有添加面板。请检查浏览器的可用空间和存储权限。';return;
  }
  apply.textContent='已添加，可在「我的插件」查看';
 });
 apply.className='primaryGS';apply.id='restorePanelsGS';
}
function previewSwitches(group,next,live){
 const box=group('内置插件开关 · 这台路由器');
 const info=device,ready=canRestoreSwitches(),before=ready?switchBits(info):null;
 const room=info?.settingsFreeKiB,need=info?.settingsRequiredKiB;
 const known=Number.isSafeInteger(room)&&room>=0&&Number.isSafeInteger(need)&&need>0;
 for(const [i,id] of switchOrder.entries()){
  const row=add(box,'div','','row'),change=ready&&next[i]!==before[i];
  add(row,'span',builtin.find(p=>p.id===id).name);
  const value=bit=>bit==='1'?'开启':'关闭';
  add(row,'small',change?value(before[i])+' → '+value(next[i]):(ready?'保持':'备份中为')+value(next[i]),change?'changedGS':'');
 }
 const message=add(box,'output');message.setAttribute('role','status');
 if(!ready){message.textContent='只能预览。请在支持恢复的 HTTPS 后台登录并刷新状态。';return}
 if(next===before){message.textContent='开关与当前一致，无需恢复。';return}
 if(!known||room<need){message.textContent='内置空间不足或无法写入。请查看「存储空间」后再试。';return}
 add(box,'p','内置空间够用，恢复后还会保留至少 4 MB。只改上面的开关，不会启动或停止服务。');
 const apply=button(box,'恢复路由器开关',async()=>{
  if(updating||apply.disabled||!confirm('按上方变化修改这台路由器的开关？不会修改无线、上网或域名设置。'))return;
  apply.disabled=true;
  if(device!==info){message.textContent='路由器状态已改变，请重新预览。';return}
  updating=true;render();
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),10000);
  let result;
  try{
   const reply=await postDevice('settings:restore '+before+' '+next,ctl.signal);
   if(switchBits(reply)!==next)throw Error();
   device=reply;
   result='路由器开关已恢复。';
  }catch(err){
   result=({settings_conflict:'开关已被改动，本次未覆盖。请刷新状态后重新选择备份。',
    settings_busy:'路由器正忙，请稍后重新预览。',settings_rejected:'路由器拒绝了恢复，请核对固件和登录状态。',
    settings_storage:'内置空间不足或无法写入，未恢复开关。'})[err.restore]||
    '尚未确认开关是否已恢复，请先刷新状态核对，不要重复提交。';
   device=null;
  }finally{
   clearTimeout(timer);updating=false;render();
  }
  record(result);$('msgGS').textContent=result;
  if(live()){message.textContent=result;apply.hidden=true}
 });
 apply.className='primaryGS';apply.id='restoreSwitchesGS';
}
async function previewDisplay(group,next,live){
 const box=group('诊断显示设置 · 这台路由器');
 const wanted=displayCode(next);
 const message=add(box,'output','正在读取当前设置…');message.setAttribute('role','status');
 let before;
 if(canPrefer()){
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),5000);
  try{before=displayCode(await preferences('status',ctl.signal))}
  catch{message.textContent='当前设置读取失败，只能预览。请检查登录状态后重新选择备份。'}
  finally{clearTimeout(timer)}
 }else message.textContent='只能预览。请在支持显示设置的 HTTPS 后台登录并刷新状态。';
 if(!live())return;
 const names={M:'MiB',G:'GiB',D:'详细',C:'简短'};
 for(const [i,title] of ['内存单位','运行时间'].entries()){
  const row=add(box,'div','','row'),changed=before&&before[i]!==wanted[i];
  add(row,'span',title);
  add(row,'small',(changed?names[before[i]]+' → ':before?'保持':'备份中为')+names[wanted[i]],changed?'changedGS':'');
 }
 if(!before)return;
 if(before===wanted){message.textContent='显示设置与当前一致，无需恢复。';return}
 message.textContent='下次查看诊断结果时生效。';
 const apply=button(box,'恢复显示设置',async()=>{
  if(updating||apply.disabled||!confirm('按上方变化恢复内存单位和运行时间的显示方式？'))return;
  apply.disabled=true;
  if(!canPrefer()){message.textContent='请刷新状态后重新选择备份。';return}
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),10000);
  updating=true;render();
  let result;
  try{
   const reply=await preferences('restore '+before+' '+wanted,ctl.signal);
   if(displayCode(reply)!==wanted)throw Error();
   result='诊断显示设置已恢复。';
  }catch(err){
   result=({preferences_conflict:'显示设置已改变，本次未覆盖。请重新选择备份。',
    preferences_busy:'路由器正忙，请稍后重新选择备份。',
    preferences_storage:'内置空间不足或无法写入，未恢复显示设置。',
    preferences_rejected:'路由器拒绝了恢复，请核对固件和登录状态。'})[err.restore]||
    '尚未确认显示设置是否已恢复，请打开「诊断显示设置」核对，不要重复提交。';
  }finally{clearTimeout(timer);updating=false;render()}
  record(result);$('msgGS').textContent=result;
  if(live()){message.textContent=result;apply.hidden=true}
 });
 apply.className='primaryGS';apply.id='restoreDisplayGS';
}
async function previewBackup(file){
 const {view,group,live,report}=backupDialog('恢复前预览','检查通过后，分别选择要恢复的内容');
 report('正在检查压缩包…');
 try{
  const data=await unpackBackup(file);
  if(!live())return;
  report('');
  $('gsMeta').textContent=data.legacy?'旧版单面板压缩包':'请核对下方变化，再分别确认';
  if(data.switches!==null)previewSwitches(group,data.switches,live);
  if(data.panels.length)previewPanels(group,data.panels);
  if(data.preferences)await previewDisplay(group,data.preferences,live);
  if(!live())return;
  add(view,'small','只恢复自己保存的备份。不会覆盖域名设置或 U 盘里的文件。');
 }catch{
  if(!live())return;
  view.querySelectorAll('section').forEach(section=>section.remove());
  report('无法读取备份。请选择本中心导出的完整 .tar.gz 备份或单个面板压缩包，无需解压。');
 }
}
$('makeBackupGS').onclick=createBackup;
$('openBackupGS').onclick=()=>$('backupFileGS').click();
$('backupFileGS').onchange=e=>{
 const file=e.target.files[0];e.target.value='';
 if(file&&!updating)previewBackup(file);
};
