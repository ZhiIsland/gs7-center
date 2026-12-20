(function(){
'use strict';
const root=document.getElementById('gs'), $=id=>root.querySelector('#'+id);
const key='GS7.Center.v1', titles={cpu:'CPU 负载',ram:'内存占用',free:'空闲内存'};
const builtin=[
 {id:'monitor',name:'资源监控',version:'1.0',metrics:['cpu','ram','free']},
 {id:'storage',name:'存储空间',version:'1.0'},
 {id:'accel',name:'硬件加速检查',version:'1.0'},
 {id:'subnet',name:'IPv4 子网计算器',version:'1.0'},
 {id:'tools',name:'网络诊断工具箱',version:'1.0'}
];
const example={id:'memory',name:'内存看板',version:'1.0',metrics:['ram','free']};
function validate(p){
 if(!p || !/^[a-z][a-z0-9-]{1,30}$/.test(p.id)||typeof p.id!=='string'||p.id==='memcheck'||builtin.some(b=>b.id===p.id)||
 typeof p.name!=='string'||!p.name.trim()||p.name.length>32||typeof p.version!=='string'||!/^\d{1,4}(\.\d{1,4}){1,2}$/.test(p.version)||
 !Array.isArray(p.metrics)||!p.metrics.length||p.metrics.length>3||new Set(p.metrics).size!==p.metrics.length||
 !p.metrics.every(m=>Object.keys(titles).includes(m))||Object.keys(p).some(k=>!Object.keys(example).includes(k))) throw Error('面板格式无效，请按示例检查 ID、名称、版本和指标。');
 return p;
}
let state={plugins:[],off:[],previous:[]},active=null,last=null,busy=false;
try{
 const data=JSON.parse(localStorage.getItem(key));
 if(data&&Array.isArray(data.off)&&Array.isArray(data.plugins)&&data.plugins.length<=20){
  state={plugins:data.plugins.map(validate),off:data.off,previous:[]};
  // Older browser profiles have no history. A damaged backup must not hide installed panels.
  if(Array.isArray(data.previous)&&data.previous.length<=20){
   for(const entry of data.previous){
    try{validate(entry)}catch(e){continue}
    const current=state.plugins.find(p=>p.id===entry.id);
    if(current&&newer(current.version,entry.version)&&!state.previous.some(p=>p.id===entry.id))state.previous.push(entry);
   }
  }
 }
}catch(e){$('msgGS').textContent='无法恢复浏览器中的插件列表。'}
function save(next,msg){
 try{localStorage.setItem(key,JSON.stringify(next));}
 catch(e){$('msgGS').textContent='无法保存，请检查浏览器存储权限。';return;}
 state=next;record(msg);$('msgGS').textContent=msg;render();
}
function add(el,tag,label,cls){
 const n=document.createElement(tag);if(cls)n.className=cls;
 if(label)n.textContent=label;el.appendChild(n);return n;
}
function button(el,label,fn){
 const b=add(el,'button',label);b.type='button';b.onclick=fn;return b;
}
function subnet(el){
 const line=add(el,'div','','row'),field=add(line,'input'),answer=add(el,'output');
 field.value='192.0.2.1/24';field.setAttribute('aria-label','IPv4 地址及前缀长度');
 function calc(){
  const parts=field.value.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
  if(!parts||parts.slice(1,5).some(n=>+n>255)||+parts[5]>32){answer.textContent='请输入有效 IPv4/CIDR';return;}
  const addr=parts.slice(1,5).reduce((a,n)=>a*256+Number(n),0),size=2**(32-Number(parts[5])),base=Math.floor(addr/size)*size;
  const ip=n=>[24,16,8,0].map(i=>(n>>>i)&255).join('.');
  answer.textContent='地址范围 '+ip(base)+' – '+ip(base+size-1)+' · 掩码 '+ip(2**32-size)+' · 共 '+size+' 个地址';
 }
 field.oninput=calc;calc();
}
let device=null,updating=false;
const memcheck={id:'memcheck',name:'内存诊断',version:'1.0'};
const packageURL='https://zhiisland.github.io/gs7-center/plugins/memcheck-1.0.tar.gz';
const upgradeURL='https://zhiisland.github.io/gs7-center/plugins/memcheck-1.1.tar.gz';
const memoryVersion=()=>device?.memcheckVersion==='1.1'?'1.1':'1.0';
/*BUNDLE*/
let retryPackage=null;
function transferStatus(state,message=''){
 for(const output of root.querySelectorAll('.transferGS')){
  output.dataset.state=state;
  output.textContent=message;
  if(state==='busy')add(output,'progress').setAttribute('aria-label',message);
 }
}
async function packageText(file,signal,progress,upgrade){
 let bytes;
 if(file){
  progress('正在读取本地文件…');
  if(!file.size||file.size>4096)throw Error();
  bytes=new Uint8Array(await file.arrayBuffer());
  if(/\.gs7\.json$/i.test(file.name))return decodeDeviceBundle(bytes,upgrade?'1.1':'1.0');
  if(!upgrade&&/\.sh$/i.test(file.name)){
   if(bytes.some(x=>x>127||x===0))throw Error();
   return String.fromCharCode(...bytes);
  }
  if(!/\.tar\.gz$/i.test(file.name))throw Error();
 }else{
  progress('正在从 GitHub Pages 下载…');
  const response=await fetch(upgrade?upgradeURL:packageURL,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal});
  if(!response.ok)throw Error();
  bytes=await readBytes(response,4096,count=>progress('已下载 '+count+' 字节…'));
 }
 return decodeDeviceArchive(bytes,upgrade?'1.1':'1.0');
}
async function postCenter(body,signal){
 const result=await fetch('/gs7_center.cgi',{method:'POST',headers:{'X-GS7-Center':'1','Content-Type':'text/plain'},credentials:'same-origin',cache:'no-store',redirect:'error',signal,body});
 const info=await result.json();
 if(signal.aborted||!result.ok||info.ok!==true)throw Error();
 return info;
}
async function postDevice(body,signal){
 const info=await postCenter(body,signal);
 if(!info.enabled||!builtin.every(p=>[1,0].includes(info.enabled[p.id])))throw Error();
 return info;
}
let diagnosis;
async function runDiagnostic(signal){
 if(device.memcheckAsync!==1)return postDevice('run:memcheck',signal);
 let info=await postDevice('start:memcheck',signal);
 const id=info.jobId;
 if(typeof id!=='string'||!/^[0-9a-f]{32}$/.test(id))throw Error();
 // One request at a time. Never resubmit a lost start or fall back to run.
 while(info.jobState==='running'){
  if(info.memcheck!=='installed'||!modal.open||signal.aborted)throw Error();
  await new Promise(resolve=>{
   const timer=setTimeout(finish,300);
   function finish(){clearTimeout(timer);signal.removeEventListener('abort',finish);resolve()}
   signal.addEventListener('abort',finish,{once:true});
  });
  if(!modal.open||signal.aborted)throw Error();
  info=await postDevice('poll:memcheck:'+id,signal);
  if(info.jobId!==id)throw Error();
 }
 if(info.jobState!=='done')throw Error();
 return {...info,memcheckAsync:1};
}
async function refreshDevice(operation='status',file){
 if(updating)return;
 const [op,id]=operation.split(':'),plugin=id==='memcheck';
 const action=op==='install'?'安装':op==='repair'?'修复':op==='upgrade'?'升级':op==='rollback'?'回退':'';
 let submitted=false;
 updating=true;
 if(action){
  retryPackage=null;
  $('msgGS').textContent='';
 }
 render();
 const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),10000);
 if(op==='run')diagnosis=abort;
 try{
  let body=operation;
  if(op==='rollback'){
   submitted=true;transferStatus('busy','正在恢复固件内的 v1.0，等待设备校验…');
  }else if(action){
   const script=await packageText(file,abort.signal,stage=>transferStatus('busy',action+' · '+stage),op==='upgrade');
   if(abort.signal.aborted)throw Error();
   transferStatus('busy',action+' · 正在提交 '+script.length+' 字节脚本，等待设备校验和写入…');
   body+='\n'+script;
   submitted=true;
  }
  const info=op==='run'?await runDiagnostic(abort.signal):await postDevice(body,abort.signal);
  if(op==='run'&&(!modal.open||diagnosis!==abort))return;
  if(plugin&&info.memcheck!==(op==='remove'?'absent':'installed'))throw Error();
  if(op==='upgrade'&&info.memcheckVersion!=='1.1'||op==='rollback'&&info.memcheckVersion!=='1.0')throw Error();
  if(op==='run'&&(!Array.isArray(info.memory)||info.memory.length!==4||!info.memory.every(n=>Number.isSafeInteger(n)&&n>=0)))throw Error();
  device=info;
  retryPackage=null;
  transferStatus('idle');
  if(plugin){
   if(op==='install'){active=null;$('querygs').value=''}
   const msg={upgrade:'内存诊断已升级到 v1.1，尚未运行',rollback:'已回退到 v1.0，尚未运行',install:'内存诊断已安装到路由器，尚未运行',repair:'内存诊断已修复，尚未运行',remove:'内存诊断已卸载',run:'内存诊断已完成'}[op];
   if(action)transferStatus('success','设备校验通过 · '+msg);
   record(msg);$('msgGS').textContent=msg;
  }else{
   record(id?builtin.find(p=>p.id===id).name+' · '+label(op==='on'):'已读取路由器状态');
   $('msgGS').textContent=operation==='status'?'':'内置模块状态已保存到路由器';
  }
  return info;
 }catch(e){
  if(op==='run'&&(!modal.open||diagnosis!==abort))return;
  if(!plugin)device=null;
  let msg=plugin?'内存诊断操作失败，请刷新设备状态。':'未能确认路由器状态，请检查登录会话后刷新。';
  if(op==='run')msg=abort.signal.aborted?'诊断超时，请稍后重试。':'诊断失败或任务已过期，请重试。';
  if(action){
   if(submitted&&device)device={...device,memcheck:null,memcheckVersion:'',memcheckRollback:0};
   retryPackage=submitted?null:file?'local':op;
   const reason=submitted?'未确认设备写入结果，请先刷新状态，再决定是否重试。':
    file?'未提交到设备。请重新选择有效的 .tar.gz 文件，最大 4 KiB。':
    '未提交到设备。请检查网络和下载内容后重试。';
   msg=action+(submitted?'结果待确认。':'失败。')+(abort.signal.aborted?'请求超时。':'')+reason;
   transferStatus('failed',msg);
  }else if(!device){
   retryPackage=null;transferStatus('idle');
  }
  record(msg);$('msgGS').textContent=msg;
 }finally{
  if(diagnosis===abort)diagnosis=null;
  clearTimeout(timer);updating=false;render();
 }
}
function confirmRemoval(){
 return confirm(device.memcheck==='invalid'?'从路由器移除校验异常的内存诊断文件？移除后需重新安装。':'从路由器卸载内存诊断？');
}
function showMemory(){
 resetDialog();
 const panel=$('gsBody'),buttons=$('gsActions'),stamp=generation;
 const valid=device.memcheck==='installed';
 $('gsTitle').textContent=memcheck.name;
 $('gsMeta').textContent=valid?'设备插件 · v'+memoryVersion()+' · 按需运行':'设备插件 · 校验异常';
 icon($('gsIcon'),memcheck);
 const remove=button(buttons,'卸载插件',async()=>{
  if(!confirmRemoval())return;
  remove.disabled=run.disabled=true;
  const result=await refreshDevice('remove:memcheck');
  if(stamp!==generation||!modal.open)return;
  if(result)modal.close();
  else{remove.disabled=false;run.disabled=!valid;panel.replaceChildren();add(panel,'p','卸载失败，请刷新设备状态。')}
 });
 remove.className='dangerGS';
 const run=button(buttons,'刷新诊断',async()=>{
  remove.disabled=run.disabled=true;
  panel.replaceChildren();add(panel,'p','正在运行内存诊断…').setAttribute('role','status');
  const result=await refreshDevice('run:memcheck');
  if(stamp!==generation||!modal.open)return;
  remove.disabled=run.disabled=false;
  panel.replaceChildren();
  if(!result){add(panel,'p',$('msgGS').textContent).setAttribute('role','alert');return}
  ['物理内存','可用内存','交换空间','空闲交换空间'].forEach((label,i)=>{
   const item=add(panel,'div','','memoryGS');add(item,'small',label);
   add(item,'b',(result.memory[i]/1024).toFixed(1)+' MiB');
  });
  add(panel,'p',result.memory[2]?'当前已启用交换空间。':'当前未启用交换空间。');
 });
 run.className='primaryGS';run.disabled=!valid;
 button(buttons,'关闭',()=>modal.close());
 modal.showModal();
 if(valid)run.click();
 else add(panel,'p','插件文件未通过校验，无法运行。请到「中心工具」修复或移除异常文件。');
}
$('installGS').onclick=()=>device.memcheck==='absent'?refreshDevice('install:memcheck'):showMemory();
$('verifyGS').onclick=()=>refreshDevice();
$('runGS').onclick=()=>{
 if(!updating&&device&&device.memcheck==='installed')showMemory();
};
$('removeGS').onclick=()=>{
 if(!updating&&device&&['installed','invalid'].includes(device.memcheck)&&confirmRemoval())refreshDevice('remove:memcheck');
};
function repairMemory(file){
 if(updating||!device||device.memcheck!=='invalid')return;
 const source=file?'选择的本地文件':'GitHub Pages 上的原始包';
 if(confirm('使用'+source+'修复路由器上的内存诊断 v'+memcheck.version+'？设备校验通过后将替换异常文件，不会自动运行。')){
  refreshDevice('repair:memcheck',file);
 }
}
function upgradeMemory(file){
 if(updating||device?.memcheck!=='installed'||device.memcheckVersion!=='1.0')return;
 if(confirm('内存诊断 v1.0 → v1.1，兼容未提供交换空间统计的系统。使用'+(file?'选中的本地升级包':'在线升级包')+'替换当前脚本？可离线回退，不自动运行。'))
  refreshDevice('upgrade:memcheck',file);
}
$('upgradeGS').onclick=()=>upgradeMemory();
$('rollbackGS').onclick=()=>{
 if(!updating&&device?.memcheck==='installed'&&device.memcheckVersion==='1.1'&&device.memcheckRollback===1&&
    confirm('从 v1.1 回退到固件内的内存诊断 v1.0？不需要联网，也不会自动运行。'))
  refreshDevice('rollback:memcheck');
};
$('onlineRepairGS').onclick=()=>repairMemory();
$('chooseGS').onclick=()=>$('packageGS').click();
$('packageGS').onchange=e=>{
 const file=e.target.files[0];e.target.value='';
 if(!file||!device||updating)return;
 if(device.memcheck==='absent')refreshDevice('install:memcheck',file);
 else if(device.memcheck==='invalid')repairMemory(file);
 else upgradeMemory(file);
};
function drawDevice(p,panel){
 if(p.id==='storage'){
  const slot=add(panel,'div','','metricDisk'),v=device.jffs;
  add(slot,'small','内置 JFFS 可用空间');
  add(slot,'b',!v||v[0]<0?'无法读取':(v[0]/1024).toFixed(1)+' MiB');
  if(v&&v[1]>0){const bar=add(slot,'progress');bar.max=v[1];bar.value=v[0]}
  const ext=add(panel,'div','','metricDisk');
  add(ext,'small','软件中心运行位置');
  add(ext,'b','内置固件');
  add(ext,'small','无需连接 U 盘');
  if(panel.id==='gsBody'&&v&&v[1]>0&&v[0]>=0&&v[0]<=v[1]){
   const summary=add(panel,'p','内置 JFFS 总容量 '+(v[1]/1024).toFixed(1)+' MiB，可用 '+(100*v[0]/v[1]).toFixed(1)+'%。');
   summary.id='gsCapacity';
   add(panel,'p','插件开关和内存诊断脚本保存在 JFFS。个人面板和上一版备份保存在当前浏览器。');
  }
 }
 if(p.id==='accel'){
  for(const key of ['hnat','wed']){
   const slot=add(panel,'div','','metricDisk');add(slot,'small',key.toUpperCase());
   add(slot,'b',device[key]?'已加载':'未检测到');
  }
  add(panel,'p','模块已加载并不代表每条连接都能使用硬件加速。');
 }
}

const modal=$('gsModal');
const cards={monitor:'CPU 内存',storage:'内置 JFFS',accel:'HNAT WED',subnet:'IPv4 CIDR',tools:'路由表 流量 日志'};
function icon(parent,p){
 const img=add(parent,'img','','glyph');
 img.src='/images/gs7-center/'+(!p?'import':builtin.includes(p)?p.id:'monitor')+'.png';
 img.alt='';
}
let generation=0,interval,closeDdns,closeVolume;
 /*CHART*/
function status(p){
 if(p===memcheck)return device.memcheck==='installed';
 return builtin.includes(p)?(device?!!device.enabled[p.id]:null):!state.off.includes(p.id);
}
const label=on=>on===null?'待确认':on?'已启用':'已停用';
function resetDialog(){
 closeVolume?.();closeVolume=null;
 closeDdns?.();closeDdns=null;
 diagnosis?.abort();diagnosis=null;
 generation++;clearInterval(interval);samples.length=0;
 $('gsBody').replaceChildren();$('gsActions').replaceChildren();$('gsIcon').replaceChildren();last=null;
}
$('gsClose').onclick=()=>modal.close();
modal.onclose=()=>{if(!modal.open)resetDialog()};
modal.onclick=e=>{
 const r=modal.getBoundingClientRect();
 if(e.target===modal&&(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom))modal.close();
};
function showPlugin(p,usbAction){
 resetDialog();
 const panel=$('gsBody'),buttons=$('gsActions'),custom=!builtin.includes(p),on=status(p);
 $('gsTitle').textContent=p.name;
 $('gsMeta').textContent=(custom?'浏览器面板':'路由器内置')+' · v'+p.version+' · '+label(on);
 icon($('gsIcon'),p);
 if(on){
  if(!custom)drawDevice(p,panel);
  if(p.id==='monitor'){
   const legend=add(panel,'div','','legendGS');
   add(legend,'span','CPU').style.borderColor='#29afff';
   add(legend,'span','内存').style.borderColor='#42e4ba';
   const canvas=add(panel,'canvas');canvas.id='gsPlot';canvas.setAttribute('aria-label','本次打开后的 CPU 和内存占用趋势');
  }
  if(p.metrics)for(const m of p.metrics){
   const tile=add(panel,'div','','metric');tile.dataset.metric=m;add(tile,'small',titles[m]);add(tile,'b','采样中');
   if(m!=='free')add(tile,'progress').max=100;
  }
  if(p.id==='subnet')subnet(panel);
  if(p.id==='tools')for(const [name,url] of [['路由表','Main_RouteStatus_Content'],['网络连接','Main_Netstat_Content'],['无线日志','Main_WStatus_Content'],['实时流量','Main_TrafficMonitor_realtime']])add(panel,'a',name).href='/'+url+'.asp';
 }else add(panel,'p',on===null?'暂时无法读取状态，请关闭窗口后刷新。':'此插件已停用，启用后即可使用。');
 if(custom){
  const backup=state.previous.find(item=>item.id===p.id);
  const previous=state.previous.filter(item=>item.id!==p.id);
  if(backup)button(buttons,'回退到 v'+backup.version,()=>{
   if(!confirm('将浏览器面板「'+p.name+'」从 v'+p.version+' 回退到 v'+backup.version+'？保留启用状态，回退后清除这份备份。'))return;
   const plugins=state.plugins.map(item=>item===p?backup:item);
   modal.close();save({...state,plugins,previous},'已回退浏览器面板 · '+backup.name+' v'+backup.version);
  });
  button(buttons,'卸载面板',()=>{
   if(!confirm(backup?'从当前浏览器移除此面板和上一版备份？':'从当前浏览器移除此面板？'))return;
   modal.close();save({plugins:state.plugins.filter(i=>i.id!==p.id),off:state.off.filter(i=>i!==p.id),previous},'已移除面板 · '+p.name);
  }).className='dangerGS';
 }else add(buttons,'small',p.metrics&&on?'每 4 秒更新':'开关只影响本插件');
 const toggle=button(buttons,on?'停用插件':'启用插件',()=>{
  modal.close();
  if(!custom)refreshDevice((on?'off:':'on:')+p.id);
  else save({...state,off:on?[...state.off,p.id]:state.off.filter(i=>i!==p.id)},p.name+' · '+label(!on));
 });
 toggle.disabled=on===null||(!custom&&updating);
 if(!on)toggle.className='primaryGS';
 if(p.id==='storage'&&on&&location.protocol==='https:'&&device?.volumeControl===true)
  volumeControls(panel,toggle,usbAction);
 button(buttons,'关闭',()=>modal.close());
 modal.showModal();
 if(p.metrics&&on){poll();interval=setInterval(poll,4000)}
}
function volumeControls(panel,toggle,usbAction){
 const disk=Array.from(panel.children),tabs=add(panel,'div','','tabsGS');
 tabs.id='volumeTabsGS';panel.prepend(tabs);
 const internal=button(tabs,'内置空间',()=>show(false)),external=button(tabs,'USB 与交换空间',()=>show(true));
 const box=add(panel,'div');box.id='volumeGS';
 const header=add(box,'div','','row');
 add(header,'span','全系统状态');
 const refresh=button(header,'读取状态',()=>submit(true));
 const stats=add(box,'div');stats.id='volumeStatsGS';
 function snapshot(info){
  const kib=n=>Number.isSafeInteger(n)&&n>=0?(n/1024).toFixed(1)+' MiB':'未知';
  const count=info.activeSwaps;
  const rows=[
   ['可用内存',kib(info.memAvailableKiB)],
   ['ext4',info.ext4Registered===1?'已登记':info.ext4Registered===0?'未登记':'未知'],
   ['交换可用 / 总量',kib(info.swapFreeKiB)+' / '+kib(info.swapTotalKiB)],
   ['活动交换项',Number.isSafeInteger(count)&&count>=0?String(count):'未知']
  ];
  stats.replaceChildren();
  for(const [name,value] of rows){
   const pair=add(stats,'div');add(pair,'small',name);add(pair,'span',value);
  }
 }
 add(stats,'small','手动读取内存与交换总量，不扫描 U 盘。');
 const title=add(box,'div','','row');
 add(title,'span','手动操作');
 const help=add(title,'a','专用盘准备指南 ↗');
 help.href='https://github.com/ZhiIsland/gs7-center/blob/main/handbook/reference/usb.md';
 help.target='_blank';help.rel='noopener noreferrer';
 const fields=add(box,'div');fields.id='volumeFieldsGS';
 function field(name,id,example){
  const wrap=add(fields,'label',name),input=add(wrap,example?'input':'select');
  input.id='volume'+id+'GS';input.autocomplete='off';
  if(example){input.placeholder=example;input.spellcheck=false;input.autocapitalize='none'}
  return input;
 }
 const label=field('卷名','Label','仅填卷名'),number=field('设备号','Device','如 8:1');
 const marker=field('卷标识','Marker','离线记录中的 16–64 位标识');
 marker.type='password';marker.autocomplete='new-password';marker.parentElement.className='wideGS';
 const action=field('操作','Action'),plugin=field('插件 ID','Plugin','如 example');
 const size=field('交换文件大小','Size');
 for(const n of [16,32,64,128])add(size,'option',n+' MiB').value=n;
 const options={
  check:['检查插件目录','ready','核对目录和可用空间，不写入。','目录检查通过，未预分配空间。'],
  prepare:['创建插件目录','ready','只创建缺少的目录，不会迁移现有插件。','插件目录已就绪。'],
  'remove-empty':['移除空目录','absent','请先停止相关插件并备份。只移除空目录。','插件目录已不存在。'],
  'swap-prepare':['创建交换文件','ready','写入专用文件，另留 64 MiB。创建后仍需手动启用。','交换文件已就绪，尚未启用。'],
  'swap-on':['启用交换空间','active','请先确认专用盘能持续供电，启用后严禁拔盘。','已启用。请核对活动项，切勿拔盘。'],
  'swap-off':['停用交换空间','inactive','可用内存必须大于文件大小再加 64 MiB。','已停用指定文件。拔盘前仍需核对所有活动项和写入。'],
  'swap-remove':['删除交换文件','absent','须先确认全系统没有活动交换项。删除无法安全擦除残留。','专用交换文件已不存在。']
 };
 for(const [key,[name]] of Object.entries(options))add(action,'option',name).value=key;
 let guide;
 if(device.volumeDdns===true){
  const pool=add(action,'optgroup');pool.label='DDNS-Go · USB 程序';
  const operations={
   ...(canInstallDdnsUsb()?{
    'ddns-install':['在线安装 DDNS-Go 到 USB','ready','请先停止服务并创建 ddns-go 目录。USB 至少需 75 MiB 可用空间。路由器将从 GitHub 下载官方 v6.18.2 压缩包，校验后直接写入 USB，不覆盖已有程序，不自动启动。','已安装到 USB，尚未启动。请在 DDNS-Go 服务页保存配置，再从 USB 手动启动。']
   }:{}),
   'ddns-export':['导出 DDNS-Go 到 USB','ready','请先安装内置程序并停止服务。首次使用请用插件 ID ddns-go 创建插件目录。导出不覆盖已有程序。','已导出，内置程序已保留。校验 USB 副本后，可在服务页单独卸载内置程序。'],
   'ddns-check':['校验 USB 上的 DDNS-Go','verified','检查 USB 上的程序，不启动服务。','USB 上的 DDNS-Go 校验通过。'],
   'ddns-start':['从 USB 启动 DDNS-Go','running_usb','请先停止服务。启动会更新 DNS 中已配置域名的 A 记录。运行时请勿拔盘。','DDNS-Go 已从 USB 启动，DNS 解析尚未验证。请在 DDNS-Go 服务页停止，运行时请勿拔盘。'],
   'ddns-restore':['回迁 DDNS-Go 到内置空间','restored','请先停止服务。仅在内置程序不存在时回迁，不覆盖异常文件。','已回迁。请刷新软件中心，再打开 DDNS-Go 服务页。'],
   'ddns-remove':['删除 USB 上的 DDNS-Go','absent','请先停止服务。仅删除 USB 上校验通过的程序，若已卸载内置程序，需重新安装才能启动。','USB 上的 DDNS-Go 程序已不存在。']
  };
  for(const [key,[name]] of Object.entries(operations))add(pool,'option',name).value=key;
  Object.assign(options,operations);
  guide=add(box,'p','USB 仅保存 DDNS-Go 程序，配置和凭据留在路由器。在 DDNS-Go 服务页配置和停止服务。');
  guide.id='volumeDdnsGS';
 }
 const prepare=button(box,'创建 ddns-go 目录…',()=>{
  action.value='prepare';plugin.value='ddns-go';action.onchange();
 });
 prepare.id='volumeDdnsPrepareGS';
 const hint=add(box,'p'),risk=add(box,'p','','note');
 const message=add(box,'output');message.id='volumeResultGS';message.setAttribute('role','status');
 const execute=button(box,'',()=>submit(false));execute.id='volumeSubmitGS';
 const manage=button(box,'前往 DDNS-Go 服务页',()=>showDdnsCheck());
 manage.hidden=true;
 const inputs=[label,number,marker,plugin];
 const wipe=()=>{for(const input of inputs)input.value=''};
 let pending,closed=false;
 closeVolume=()=>{closed=true;pending?.abort();wipe()};
 function show(usb){
  for(const el of [...disk,toggle,toggle.previousElementSibling])el.hidden=usb;
  internal.setAttribute('aria-pressed',String(!usb));external.setAttribute('aria-pressed',String(usb));
  box.hidden=!usb;
  if(!usb)wipe();
 }
 function report(text,warn=true){
  message.classList.toggle('note',warn);message.textContent=text;
 }
 action.onchange=()=>{
  const op=action.value,swap=op.startsWith('swap-'),ddns=op.startsWith('ddns-');
  if(guide)guide.hidden=!ddns;
  prepare.hidden=op!=='ddns-install';
  manage.hidden=true;
  action.parentElement.classList.toggle('wideGS',ddns);
  plugin.parentElement.hidden=swap||ddns;size.parentElement.hidden=!swap;
  hint.textContent=options[op][2]+(['check','prepare'].includes(op)?' 需 8 MiB，另留 64 MiB。':'');
  risk.textContent=swap?'交换内容可能包含明文凭据。掉盘或断电可能导致系统卡死、数据损坏。':'仅限已登记、已备份的专用 ext4 卷。插拔后须重新核对设备号。';
  execute.textContent=options[op][0];execute.className=['check','ddns-check'].includes(op)?'primaryGS':'dangerGS';
  report('');
 };
 const shortcut=['ddns-install','ddns-start'].includes(usbAction)&&Object.hasOwn(options,usbAction);
 if(shortcut)action.value=usbAction;
 action.onchange();show(shortcut);
 const unknown='结果未确认。请先核对卷、文件、服务状态和活动交换项，勿重试或拔盘。';
 const failures={
  busy:'已有操作正在执行，请等待并核对结果。',not_empty:'目录非空，已保留内容。',
  denied:'检查未通过，请核对挂载、标识、权限和余量。',usage:'参数不符合要求，请重新核对。',
  unavailable:'系统接口不可用，请核对内核支持。',active:'存在活动交换项，请勿拔盘。',
  low_memory:'可用内存不足，请先减轻负载，保持设备连接。',swap_failed:'内核交换操作失败，请核对实际状态，勿拔盘。',
  download:'官方压缩包下载或校验失败，请检查设备联网和系统时间。',
  timeout:'设备操作超时。'+unknown,uncertain:unknown
 };
 async function submit(statusOnly){
  if(pending||closed||!modal.open||box.hidden||location.protocol!=='https:'||device?.volumeControl!==true)return;
  const op=action.value,swap=op.startsWith('swap-'),ddns=op.startsWith('ddns-'),valid=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
  let parameter;
  if(!statusOnly){
   if(!Object.hasOwn(options,op)||(ddns&&device.volumeDdns!==true)||(op==='ddns-install'&&!canInstallDdnsUsb()))return;
   if(!valid.test(label.value))return report('请填卷名，不含路径。首位为字母或数字，只用英文、数字、下划线和连字符，最多 64 位。');
   if(!/^(0|[1-9]\d{0,9}):(0|[1-9]\d{0,9})$/.test(number.value)||number.value.split(':').some(x=>Number(x)>4294967295))return report('请核对设备号，例如 8:1，数字不可带前导零。');
   if(!valid.test(marker.value)||marker.value.length<16)return report('卷标识应为 16–64 位，字符规则与卷名相同。');
   parameter=ddns?'ddns-go':swap?size.value:plugin.value;
   if(!swap&&!ddns&&(!valid.test(parameter)||parameter==='gs7-swap'))return report('请填写有效插件 ID，不能使用保留名 gs7-swap。');
   const target='卷名 '+label.value+' · 设备号 '+number.value+' · '+(swap?parameter+' MiB':'插件 ID '+parameter);
   if(!confirm(options[op][0]+'？\n'+target+'\n'+hint.textContent+'\n'+risk.textContent+'\n关闭弹窗只会停止查询，已提交的操作仍可能继续。'))return;
  }
  const controller=new AbortController(),signal=controller.signal;
  pending=controller;
  const installing=!statusOnly&&op==='ddns-install';
  const timer=setTimeout(()=>controller.abort(),installing?105000:40000);
  const controls=[...inputs,action,size,internal,refresh,execute,toggle,prepare,manage];
  if(!statusOnly)manage.hidden=true;
  controls.forEach(el=>el.disabled=true);
  report(statusOnly?'正在读取全系统状态…':'已提交，正在查询。关窗不会取消操作。',false);
  try{
   if(statusOnly){
    const info=await postCenter('volume:status',signal);
    if(!closed){snapshot(info);report('',false)}
    return;
   }
   const start=postCenter('volume:'+op+' '+label.value+' '+number.value+' '+marker.value+' '+parameter,signal);
   wipe();
   if(!ddns&&op!=='check')stats.replaceChildren();
   const {jobId,state}=await start;
   if(state!=='running'||typeof jobId!=='string'||!/^[a-f0-9]{32}$/.test(jobId))throw Error();
   while(!closed&&modal.open&&!signal.aborted){
    await new Promise(resolve=>{
     const next=setTimeout(finish,500);
     function finish(){clearTimeout(next);signal.removeEventListener('abort',finish);resolve()}
     signal.addEventListener('abort',finish,{once:true});
    });
    if(closed||!modal.open)return;
    if(signal.aborted)throw Error();
    const result=await postCenter('volume:poll '+jobId,signal);
    if(result.state==='running')continue;
    if(result.state==='failed')return report(Object.hasOwn(failures,result.error)?failures[result.error]:unknown);
    if(result.state!==options[op][1])throw Error();
    if(installing&&canManageDdns())manage.hidden=false;
    if(op==='prepare'&&parameter==='ddns-go'&&Object.hasOwn(options,'ddns-install')){
     action.value='ddns-install';action.onchange();
     return report('ddns-go 目录已就绪。请重新填写卷信息，确认安装。',false);
    }
    return report(options[op][3],false);
   }
  }catch(e){
   if(!closed)report(statusOnly?'无法读取全系统状态。':(signal.aborted?'查询超时。':'')+unknown);
  }finally{
   clearTimeout(timer);pending=null;
   controls.forEach(el=>el.disabled=false);
  }
 }
}
function showImport(){
 resetDialog();
 $('gsTitle').textContent='导入面板';$('gsMeta').textContent='.tar.gz · 最大 4 KiB';
 add($('gsBody'),'p','可组合 CPU 负载、内存占用与空闲内存。面板仅保存在当前浏览器，不会安装后台程序。');
 button($('gsActions'),'下载示例',downloadExample);
 button($('gsActions'),'选择文件',()=>$('importgs').click()).className='primaryGS';
 modal.showModal();
}
function render(){
 renderTools();renderOffers();
 const list=$('listGS'),query=$('querygs').value.toLowerCase().trim(),items=[...builtin];
 const mode=device&&device.memcheck;
 if(mode==='installed'||mode==='invalid')items.push(memcheck);
 items.push(...state.plugins);
 $('memTitleGS').textContent=mode?'内存诊断 · v'+memoryVersion():'内存诊断';
 $('memStateGS').textContent=({absent:'未安装',installed:'已安装',invalid:'校验异常'})[mode]||'状态未知';
 $('installGS').textContent=mode==='installed'?'运行诊断':mode==='invalid'?'查看异常':retryPackage==='install'?'重试安装':'安装到设备';
 $('installGS').disabled=updating||!['installed','absent','invalid'].includes(mode);
 $('refreshgs').disabled=updating;
 list.replaceChildren();
 for(const [id,tag,filter] of [['allgs','全部',null],['activegs','已启用',true],['offgs','已停用',false]]){
  $(id).setAttribute('aria-pressed',String(active===filter));
  $(id).textContent=tag+'  '+items.filter(p=>filter===null||status(p)===filter).length;
  $(id).onclick=()=>{active=filter;render()};
 }
 let panelHeading=false;
 for(const p of items){
  const on=status(p),custom=state.plugins.includes(p),desc=p===memcheck?'Swap 交换空间':custom?p.metrics.map(m=>titles[m]).join(' · '):cards[p.id];
  if((active!==null&&active!==on)||!(p.name+' '+p.id+' '+desc).toLowerCase().includes(query))continue;
  if(custom&&!panelHeading){add(list,'div','浏览器面板','sectionGS');panelHeading=true}
  const box=button(list,'',p===memcheck?showMemory:()=>showPlugin(p));box.className='tileGS';box.dataset.id=p.id;
  box.setAttribute('aria-haspopup','dialog');box.disabled=updating&&!custom;
  icon(box,p);
  const indicator=add(box,'span','',on?'flag onGS':'flag');
  if(p===memcheck){
   box.dataset.device='memcheck';
   indicator.title=on?'已安装':'校验异常';
   add(box,'span',p.name,'titleGS');add(box,'small',on?'设备插件 · v'+memoryVersion():'校验异常');
   add(box,'span',on?'运行':'查看','launch');continue;
  }
  indicator.title=label(on);
  box.setAttribute('aria-label',p.name+'，'+label(on));
  add(box,'span',p.name,'titleGS');add(box,'small',on?'v'+p.version:label(on));
  add(box,'span','打开','launch');
 }
 if(active===null&&!query){
  const tile=button(list,'',showImport);tile.className='tileGS importGS';tile.setAttribute('aria-haspopup','dialog');
  icon(tile,null);add(tile,'span','导入面板','titleGS');add(tile,'small','.tar.gz');
 }
 $('disksGS').replaceChildren();
 if(device&&device.enabled.storage)drawDevice({id:'storage'},$('disksGS'));
 if(!list.children.length)add(list,'p','没有匹配的插件');
}
function poll(){
 if(!modal.open||busy||document.hidden||!root.querySelector('.metric'))return;
 const stamp=generation;busy=true;
 const script=document.createElement('script');
 const done=ok=>{
  if(!script.onload)return;
  clearTimeout(timeout);
  script.onload=script.onerror=null;
  script.remove();busy=false;if(!modal.open)return;if(stamp!==generation){poll();return;}
  const m=window.memInfo,c=window.cpuInfo;
  const values={cpu:null,ram:null,free:null};
  if(ok&&m&&Number(m.total)>0&&c){
   let total=0,usage=0;
   for(const id of Object.keys(c))if(last&&last[id]){
    total+=c[id].total-last[id].total;usage+=c[id].usage-last[id].usage;
   }
   last=c;
   if(total>0&&usage>=0&&usage<=total)values.cpu=Math.round(100*usage/total);
   values.ram=Math.round(100*m.used/m.total);values.free=Math.round(m.free/1024);
  }else last=null;
  plot(values);
  root.querySelectorAll('.metric').forEach(t=>{
   const k=t.dataset.metric,v=values[k],bar=t.querySelector('progress');
   t.querySelector('b').textContent=Number.isFinite(v)?v+(k==='free'?' MiB':'%'):(ok&&m?'采样中':'不可用');
   if(bar)bar.value=v||0;
  });
 };
 window.cpuInfo=null;window.memInfo=null;
 script.onload=()=>done(true);script.onerror=()=>done(false);
 const timeout=setTimeout(()=>done(false),3000);
 script.src='/cpu_ram_status.asp?_='+Date.now();document.head.appendChild(script);
}
const logs=[];
function record(message){
 logs.unshift([new Date().toLocaleTimeString('zh-CN',{hour12:false}),message]);
 if(logs.length>50)logs.pop();
 renderLogs();
}
function renderLogs(){
 const el=$('logsGS');el.replaceChildren();
 for(const [time,msg] of logs){
  const line=add(el,'div');add(line,'small',time);add(line,'span',msg);
 }
 if(!logs.length)add(el,'p','暂无记录');
 $('clearGS').disabled=$('downloadGS').disabled=!logs.length;
}
function download(name,content,type){
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([content],{type}));
 a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
async function downloadPanel(p){
 try{
  const bytes=await encodePanelArchive(new TextEncoder().encode(JSON.stringify(p,null,2)+'\n'));
  download(p.id+'.tar.gz',bytes,'application/gzip');
  record('已导出面板 · '+p.name);
 }catch(e){
  const message='导出失败，请使用支持 gzip 压缩的新版浏览器。';
  if(modal.open)$('gsMeta').textContent=message;
  else $('msgGS').textContent=message;
 }
}
function downloadExample(){return downloadPanel(example)}
function renderDevicePlugin(){
 const mode=device&&device.memcheck;
 const installed=mode==='installed',invalid=mode==='invalid',absent=mode==='absent';
 $('devicePluginGS').dataset.state=mode||'unknown';
 $('pluginStateGS').textContent=installed?'已安装':invalid?'文件异常':absent?'未安装':'状态未知';
 $('pluginVersionGS').textContent=installed?'v'+memoryVersion():invalid?'无法确认':'—';
 $('pluginCheckGS').textContent=installed?'SHA-256 通过':invalid?'未通过':absent?'无文件':'未确认';
 $('pluginHintGS').textContent=installed?'只读内存与交换空间，运行结束后自动退出。卸载会影响所有浏览器。':
  invalid?'文件或权限异常，已禁止运行。可在线修复或选择 .tar.gz 文件，最大 4 KiB。':
  absent?'离线安装仅接受固件认可的内存诊断 v'+memcheck.version+' 的 .tar.gz 文件，最大 4 KiB。':
  device?'写入结果待确认，请点击「刷新校验」查看当前版本。':'请检查登录状态并刷新校验。';
 $('onlineRepairGS').textContent=retryPackage==='repair'?'重试在线修复':'在线修复';
 $('onlineRepairGS').hidden=!invalid;
 $('onlineRepairGS').disabled=updating||!invalid;
 const upgrade=installed&&device.memcheckVersion==='1.0';
 const rollback=installed&&device.memcheckVersion==='1.1'&&device.memcheckRollback===1;
 if(upgrade)$('pluginHintGS').textContent='v1.1 可兼容缺少交换空间统计的系统。支持在线升级或选择 .tar.gz 升级包，可离线回退。';
 $('upgradeGS').hidden=!upgrade;$('upgradeGS').disabled=updating||!upgrade;
 $('rollbackGS').hidden=!rollback;$('rollbackGS').disabled=updating||!rollback;
 $('chooseGS').hidden=!absent&&!invalid&&!upgrade;
 $('chooseGS').disabled=updating||$('chooseGS').hidden;
 $('packageGS').accept=upgrade?'.tar.gz,.gs7.json':'.tar.gz,.sh,.gs7.json';
 $('chooseGS').textContent=retryPackage==='local'?'重新选择文件':invalid?'本地修复':upgrade?'离线升级':'离线安装';
 $('runGS').hidden=!installed;
 $('runGS').disabled=updating||!installed;
 $('removeGS').hidden=!installed&&!invalid;
 $('removeGS').textContent=invalid?'移除异常文件':'卸载插件';
 $('removeGS').disabled=updating||(!installed&&!invalid);
 $('verifyGS').disabled=updating;
}
function canManageDdns(){
 return location.protocol==='https:'&&device?.ddnsGo?.control===true;
}
function canInstallDdnsUsb(){
 return canManageDdns()&&device.volumeControl===true&&device.volumeDdns===true&&device.volumeDdnsInstall===true;
}
function openDdnsUsb(action){
 if(canInstallDdnsUsb()&&device.enabled.storage)showPlugin(builtin.find(p=>p.id==='storage'),action);
}
function ddnsControls(box,onWritable){
 const section=add(box,'section');section.id='ddnsControlGS';
 const status=add(section,'output');status.id='ddnsStatusGS';status.setAttribute('role','status');
 const activity=add(section,'p','进程状态仅供参考，DNS 解析尚未验证。');
 const activities=['等待首次更新','等待网络连接','获取公网 IPv4 失败','服务商请求失败','记录无变化','客户端报告更新成功'];
 const staged=device?.ddnsGo?.state==='present';
 const external=canInstallDdnsUsb()&&device.ddnsGo.state==='absent';
 if(external)add(section,'p','无需内置程序即可保存配置。请在 JFFS 保留 4 MiB 余量。要从 USB 启动，请打开存储空间里的「USB 与交换空间」。');
 else if(!staged&&device?.volumeDdns===true)add(section,'p','保存配置前需安装内置程序。通过 USB 启动的服务可在此检查状态和停止。','note');
 else if(!staged)add(section,'p',onWritable?'请先安装官方程序，再保存配置。':'请先按离线部署手册暂存官方程序，再保存配置。','note');
 const actions=add(section,'div','','row');
 const refresh=button(actions,'检查状态',()=>operate('status'));
 const start=button(actions,'启动',()=>operate('start'));
 const usbStart=external&&device.enabled.storage&&button(actions,'从 USB 启动…',()=>openDdnsUsb('ddns-start'));
 if(usbStart)usbStart.id='ddnsUsbStartGS';
 const stop=button(actions,'停止',()=>operate('stop'));
 const clear=button(actions,'清除配置',()=>operate('clear'));clear.className='dangerGS';
 add(section,'h3','IPv4 动态解析');
 add(section,'p','启动后通过 api.ipify.org 获取公网 IPv4，并更新一条 A 记录。保存会覆盖设备上的配置和令牌。');
 const fields=add(section,'div','','ddnsFields');
 function field(label,id,type='text'){
  const wrap=add(fields,'label',label);
  const el=add(wrap,type==='select'?'select':'input');el.id=id;
  if(type!=='select')el.type=type;
  el.autocomplete=type==='password'?'new-password':'off';el.spellcheck=false;el.autocapitalize='none';
  return el;
 }
 const provider=field('服务商','ddnsProviderGS','select');
 add(provider,'option','Cloudflare').value='cloudflare';
 add(provider,'option','DNSPod（中国）').value='dnspod';
 const domain=field('完整域名','ddnsDomainGS');domain.placeholder='router.example.com';
 const id=field('DNSPod ID','ddnsIdGS');id.inputMode='numeric';
 const secret=field('API 令牌','ddnsSecretGS','password');
 const wipe=()=>{id.value='';secret.value=''};
 provider.onchange=()=>{
  wipe();
  const pod=provider.value==='dnspod';id.parentElement.hidden=!pod;
  secret.placeholder=pod?'32 位 DNSPod Token':'40 位 Cloudflare API Token';
 };
 provider.onchange();
 const save=button(section,'保存配置',configure);save.className='primaryGS';
 const message=add(section,'output','','note');message.id='ddnsMessageGS';message.setAttribute('role','status');
 let busy=false,current,closed=false;
 const abort=new AbortController();
 closeDdns=()=>{closed=true;wipe();domain.value='';abort.abort()};
 const controls=()=>{
  const writable=!busy&&['stopped','cleared','configured'].includes(current);
  for(const el of [provider,domain,id,secret,save])el.disabled=!writable||(!staged&&!external);
  clear.disabled=!writable||current==='cleared';
  start.disabled=!writable||current==='cleared'||device?.ddnsGo?.state!=='present';
  if(usbStart)usbStart.disabled=!writable||current==='cleared';
  stop.disabled=busy||current!=='running';
  refresh.disabled=busy;
  onWritable?.(writable);
 };
 function configure(){
  const host=domain.value,labels=host.split('.'),pod=provider.value==='dnspod';
  if(host.length>253||labels.length<2||!/^[a-z]{2,63}$/.test(labels.at(-1))||
     !labels.every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x))){
   message.textContent='请输入小写完整域名，不含协议、路径或通配符。';domain.focus();return;
  }
  if(pod&&!/^[1-9][0-9]{0,9}$/.test(id.value)){
   message.textContent='DNSPod ID 需要 1 至 10 位数字，首位不能为零。';id.focus();return;
  }
  if(!(pod?/^[a-zA-Z0-9]{32}$/:/^[a-zA-Z0-9_-]{40}$/).test(secret.value)){
   message.textContent='令牌格式不符，请核对服务商与令牌。';secret.focus();return;
  }
  if(!confirm('覆盖路由器上的 DDNS-Go 配置和令牌？保存后需手动启动。'))return;
  const dns=pod?{name:'dnspod',id:id.value,secret:secret.value}:{name:'cloudflare',secret:secret.value};
  wipe();
  const ipv4={enable:true,gettype:'url',url:'https://api.ipify.org',domains:[host]};
  operate('configure','\n'+JSON.stringify({dnsconf:[{ipv4,ipv6:{enable:false},dns}],notallowwanaccess:true})+'\n');
 }
 const names={running:'进程运行中',stopped:'进程已停止',configured:'已保存配置，尚未启动',cleared:'已清除配置',queued:'请求已排队，正在检查状态…'};
 async function operate(op,body=''){
  if(busy||closed||!canManageDdns())return;
  if(op==='clear'&&!confirm('清除设备上的 DDNS-Go 配置和令牌？已有 DNS 记录会保留。'))return;
  if(op==='start'&&!confirm('启动 DDNS-Go 并允许它更新已配置域名的 A 记录？'))return;
  busy=true;controls();message.textContent='';status.textContent='正在处理…';
  const request=async payload=>{
   const pending=new AbortController(),cancel=()=>pending.abort(),timer=setTimeout(cancel,8000);
   abort.signal.addEventListener('abort',cancel);
   try{
    const info=await postCenter('ddns:'+payload,pending.signal);
    if(info.dnsVerified!==false||typeof info.state!=='string'||!Object.prototype.hasOwnProperty.call(names,info.state))throw Error();
    const detail=info.state==='running'&&Number.isInteger(info.activity)?activities[info.activity]:null;
    const when=Number.isSafeInteger(info.lastSuccess)&&info.lastSuccess>0?'上次提交成功 '+new Date(info.lastSuccess*1000).toLocaleString('zh-CN')+'。':'';
    activity.textContent=(detail?detail+'。':'')+when+'DNS 解析尚未验证。';
    return info.state;
   }finally{clearTimeout(timer);abort.signal.removeEventListener('abort',cancel)}
  };
  try{
   current=await request(op+body);body='';
   if(current==='queued'){
    status.textContent=names.queued;
    for(let attempt=0;attempt<4;attempt++){
     await new Promise(resolve=>setTimeout(resolve,750));
     if(closed||!modal.open||!canManageDdns())return;
     try{current=await request('status')}
     catch(error){if(closed||attempt===3)throw error;continue}
     if(current!=='queued'&&(op!=='start'||current==='running')&&(op!=='stop'||current==='stopped'))break;
    }
   }
   status.textContent=current==='queued'?'请求尚未完成，请稍后检查状态。':names[current];
   if(op==='clear'&&current==='cleared'){wipe();domain.value=''}
  }catch(e){
   current=null;status.textContent='状态待确认';
   message.textContent='未能确认操作结果，请检查设备和登录状态，再检查服务状态。';
  }finally{busy=false;controls()}
 }
 operate('status');
 return locked=>{busy=locked;controls()};
}
function showDdnsCheck(notice=''){
 resetDialog();
 const manage=canManageDdns();
 $('gsTitle').textContent=manage?'DDNS-Go · 服务管理':'DDNS-Go · 安装前检查';
 $('gsMeta').textContent='v6.18.2 · Linux ARM64';
 const box=add($('gsBody'),'div');box.id='ddnsCheckGS';
 const snapshot=device?.ddnsGo;
 const row=(name,value)=>{
  const line=add(box,'div','','row');add(line,'small',name);add(line,'span',value);
 };
 const states={absent:'未发现暂存文件',present:'已暂存，设备文件尚未校验',invalid:'暂存文件异常',unknown:'状态未知'};
 const state=snapshot?.state;
 row('路由器',typeof state==='string'&&Object.prototype.hasOwnProperty.call(states,state)?states[state]:'当前固件未提供状态');
 const free=snapshot?.freeKiB,required=snapshot?.requiredKiB;
 const kib=n=>n.toLocaleString('zh-CN')+' KiB';
 const known=Number.isSafeInteger(free)&&free>=0,valid=Number.isSafeInteger(required)&&required>0;
 row('JFFS 可用 / 所需',(known?kib(free):'未知')+' / '+(valid?kib(required):'未知'));
 add(box,'p',known&&valid?(free>=required?'当前可用空间满足要求。':'空间不足，还差 '+kib(required-free)+'。'):'无法判断空间是否足够。');
 const upload=manage&&snapshot.upload===true;
 const usb=canInstallDdnsUsb()&&device.enabled.storage&&upload;
 if(usb)add(box,'p','以上空间仅用于内置安装。已登记的专用 ext4 盘可直接在线安装程序。');
 if(manage&&!upload)ddnsControls(box);
 const installBox=add(box,'div');installBox.id='ddnsInstallBoxGS';
 add(installBox,'h3',upload?'安装 DDNS-Go':'校验电脑或手机上的文件');
 add(installBox,'p',upload?'选择官方 .tar.gz 或解压后的 ddns-go。本地校验后需确认才会上传，安装后不会自动启动。':'可直接选择官方原版 .tar.gz 压缩包，或选择解压后的 ddns-go 程序。仅在浏览器本地校验，不上传、安装或运行。');
 const links=add(box,'div','','linksGS');
 for(const [label,url] of [
  ['官方发布页','https://github.com/jeessy2/ddns-go/releases/tag/v6.18.2'],
  ['离线部署手册','https://github.com/ZhiIsland/gs7-center/blob/main/handbook/guide.md#ddns-go']
 ]){
  const a=add(links,'a',label);a.href=url;a.target='_blank';a.rel='noopener noreferrer';
 }
 const input=add(box,'input');input.type='file';input.hidden=true;input.id='ddnsFileGS';
 const actions=add(box,'div','','linksGS');
 const choose=button(actions,'选择文件校验',()=>input.click());
 const online=upload&&snapshot.download===true&&button(actions,'在线安装',()=>installFile(true));
 const toUsb=usb&&button(actions,'USB 在线安装…',()=>openDdnsUsb('ddns-install'));
 if(toUsb)toUsb.id='ddnsUsbGS';
 const install=upload&&button(box,'安装本地程序',()=>installFile(false));
 const remove=upload&&snapshot.remove===true&&state==='present'&&button(box,'卸载程序',removeFile);
 if(remove){remove.id='ddnsRemoveGS';remove.className='dangerGS';remove.hidden=true}
 if(online)online.id='ddnsDownloadGS';
 if(upload){install.id='ddnsInstallGS';install.className='primaryGS'}
 const progress=upload&&add(box,'progress');
 if(upload){progress.hidden=true;progress.setAttribute('aria-label','DDNS-Go 上传进度')}
 const result=add(box,'output');result.id='ddnsResultGS';result.setAttribute('role','status');
 const report=(message,warning=true)=>{
  result.textContent=message;result.classList.toggle('note',warning);
 };
 const files=[
  {name:'官方压缩包',size:4319464,digest:'98ab717c0519096f98dbca59f423092e038e4ced5d284d086438437c3b3a3173'},
  {name:'解压后的程序',size:10879138,digest:'0ca6d53041c715a2af858cd448b4f77a08e2e210bfdb44f7807253f27dc1861b'}
 ];
 let binary,pending,closed=false,writable=false,removing=false;
 const room=known&&valid&&free>=required;
 const live=()=>!closed&&modal.open&&canManageDdns()&&device.ddnsGo.upload===true;
 const controls=()=>{
  choose.disabled=!!pending||!window.crypto?.subtle;
  if(upload){
   if(toUsb)toUsb.disabled=!!pending||!writable;
   if(online)online.disabled=!!pending||!writable||!room;
   install.disabled=!!pending||!binary||!writable||!room;
   if(remove){
    remove.hidden=!writable&&!removing;
    remove.disabled=!!pending||!writable;
   }
  }
 };
 const lock=upload&&ddnsControls(box,value=>{writable=value;controls()});
 const closeService=closeDdns;
 closeDdns=()=>{closed=true;pending?.abort();binary=null;closeService?.()};
 controls();
 if(notice)report(notice,false);
 if(!window.crypto?.subtle)report('当前页面无法使用 Web Crypto。请通过可信 HTTPS 打开后台，或按手册离线校验。');
 input.onchange=async()=>{
  const file=input.files[0];input.value='';
  if(file)await verifyFile(file);
 };
 async function matches(bytes,expected){
  if(bytes.byteLength!==expected.size)return false;
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(hash,n=>n.toString(16).padStart(2,'0')).join('')===expected.digest;
 }
 async function verifyFile(file){
  if(closed||choose.disabled)return;
  binary=null;controls();
  const expected=files.find(x=>x.size===file.size);
  if(!expected)return report('文件大小不符。'+files.map(x=>x.name+'应为 '+x.size.toLocaleString('zh-CN')+' 字节').join('，')+'。');
  pending=new AbortController();controls();
  const timer=setTimeout(()=>pending.abort(),45000);
  try{
   let bytes=new Uint8Array(await file.arrayBuffer());
   report('正在校验'+expected.name+'的 SHA-256…',false);
   if(!await matches(bytes,expected))return report(expected.name+' SHA-256 不符，请重新下载官方 Linux ARM64 版本。');
   if(!upload)return report(expected.name+'大小与 SHA-256 校验通过。'+
     (expected===files[0]?'仅校验整包，未解压。':'仅校验所选程序。')+'未上传，未安装。',false);
   if(expected===files[0]){
    // The pinned v6.18.2 tar has ddns-go at byte 23552. Never follow archive paths.
    if(!window.DecompressionStream)return report('当前浏览器无法解压。请在本地解压后选择 ddns-go 程序。');
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const tar=await readBytes({body:stream},10904064);
    if(tar.length!==10904064)throw Error();
    bytes=tar.slice(23552,23552+files[1].size);
    if(!await matches(bytes,files[1]))return report('解压后的程序 SHA-256 不符，已拒绝安装。');
   }
   if(!live())return;
   if(pending.signal.aborted)return report('校验超时，请重新选择文件。');
   binary=bytes;
   report('程序校验通过，未上传。'+(!room?'请先确认 JFFS 空间足够。':!writable?'请确认服务已停止。':'确认安装后才会写入路由器。'),!room||!writable);
  }catch(e){
   report('无法完成校验，请重新选择文件。');
  }finally{clearTimeout(timer);pending=null;controls()}
 }
 async function removeFile(){
  if(!remove||!live()||pending||!writable||device.ddnsGo.remove!==true||device.ddnsGo.state!=='present')return;
  if(!confirm('仅卸载 DDNS-Go 程序？配置、令牌和已有 DNS 记录都会保留。若不再使用，建议取消并先清除配置。'))return;
  binary=null;removing=true;pending=new AbortController();lock(true);
  const timer=setTimeout(()=>pending.abort(),10000);
  report('正在卸载程序并核对设备状态…',false);
  try{
   const result=await postCenter('ddns:remove',pending.signal);
   if(result.state!=='absent')throw Error();
   clearTimeout(timer);
   const refreshed=await refreshDevice();
   if(closed)return;
   if(!live()||refreshed?.ddnsGo?.state!=='absent')throw Error();
   showDdnsCheck('DDNS-Go 程序已卸载。配置、令牌和已有 DNS 记录未删除。');
   modal.scrollTop=0;
  }catch(e){
   if(device?.ddnsGo===snapshot)snapshot.state='unknown';
   report('卸载结果未确认，请关闭窗口并刷新设备状态，不要重复提交。');
  }finally{
   clearTimeout(timer);pending=null;removing=false;
   // Leave this view locked on an ambiguous reply. A new snapshot is required.
   controls();
  }
 }
 async function installFile(remote){
  if(!live()||pending||!writable||!room)return;
  if(remote?(!online||device.ddnsGo.download!==true):!binary)return;
  const source=remote?'由路由器从 GitHub 官方发布页下载、校验并安装':'上传已校验的本地程序并安装';
  if(!confirm(source+' DDNS-Go v6.18.2？将写入内置 JFFS，替换已有程序。不会自动启动或更新 DNS。'))return;
  const bytes=binary;binary=null;
  pending=new AbortController();lock(true);
  const signal=pending.signal;
  let job,committed=false,timer=setTimeout(()=>pending.abort(),remote?150000:180000);
  const validId=id=>typeof id==='string'&&/^[0-9a-f]{32}$/.test(id);
  try{
   if(remote){
    committed=true;
    report('路由器正在下载并安装，关闭窗口只会停止查询。',false);
    const task=await postCenter('ddns:download',signal);
    if(task.state!=='running'||!validId(task.jobId))throw Error();
    job=task.jobId;
   }else{
    progress.hidden=false;progress.max=bytes.length;progress.value=0;
    report('正在准备上传…',false);
    const begin=await postCenter('ddns:begin',signal);
    if(begin.state!=='receiving'||typeof begin.jobId!=='string'||!/^[0-9a-f]{32}$/.test(begin.jobId))throw Error();
    job=begin.jobId;
    for(let offset=0;offset<bytes.length;offset+=131072){
     if(!live()||signal.aborted)throw Error();
     const chunk=bytes.subarray(offset,offset+131072);
     const payload=new Blob(['ddns:chunk '+job+' '+offset+'\n',chunk]);
     const ack=await postCenter(payload,signal);
     if(ack.state!=='receiving'||ack.received!==offset+chunk.length)throw Error();
     progress.value=ack.received;
     report('已上传 '+Math.floor(100*ack.received/bytes.length)+'% · 关闭窗口会中断上传。',false);
    }
    if(!live()||signal.aborted)throw Error();
    committed=true;
    clearTimeout(timer);timer=setTimeout(()=>pending.abort(),40000);
    report('设备正在校验并安装。关闭窗口只会停止查询。',false);
    const accepted=await postCenter('ddns:commit '+job,signal);
    if(accepted.state!=='running')throw Error();
   }
   while(live()&&!signal.aborted){
    await new Promise(resolve=>setTimeout(resolve,500));
    if(!live()||signal.aborted)throw Error();
    const status=await postCenter('ddns:poll '+job,signal);
    if(status.state==='running')continue;
    if(status.state==='failed')return report(remote?'在线安装失败。请在官方发布页下载 Linux ARM64 压缩包，再选择文件校验。':'设备安装失败，请检查存储空间及服务状态。');
    if(status.state!=='installed')throw Error();
    const refreshed=await refreshDevice();
    if(live()&&refreshed?.ddnsGo?.state==='present'){
     showDdnsCheck('DDNS-Go 已安装，尚未启动。请先保存配置。');
     modal.scrollTop=0;
    }else report('安装已完成，设备状态尚未确认，请关闭后刷新。');
    return;
   }
  }catch(e){
   if(job&&!committed){
    const cancel=new AbortController(),limit=setTimeout(()=>cancel.abort(),3000);
    try{await postCenter('ddns:abort '+job,cancel.signal)}catch(ignore){}
    finally{clearTimeout(limit)}
   }
   report(committed?'安装结果未确认，请刷新状态，不要重复提交。':'上传中断，未提交安装。请核对设备状态后重新选择文件。');
  }finally{clearTimeout(timer);pending=null;progress.hidden=true;lock(false)}
 }
 if(!manage)add($('gsActions'),'small','服务管理需要 HTTPS 和支持该功能的固件。');
 button($('gsActions'),'关闭',()=>modal.close());
 modal.showModal();
}
$('ddnsOpenGS').onclick=()=>showDdnsCheck();
/*SPACE*/
function renderTools(){
 $('ddnsOpenGS').textContent=canManageDdns()?'管理服务':'安装前检查';
 drawSpaceBudget($('spaceGS'),device&&device.enabled.storage?device.jffs:null);
 renderDevicePlugin();
 $('healthGS').textContent=updating?'检查中':device?'管理接口已连接':'管理接口不可用';
 const env=$('envGS');env.replaceChildren();
 if(device){
  if(device.enabled.storage)drawDevice({id:'storage'},env);
  const box=add(env,'div','','metricDisk');
  add(box,'small','已启用的内置插件');
  add(box,'b',builtin.filter(status).length+' / '+builtin.length);
 }else add(env,'p',updating?'正在读取设备状态…':'请检查登录会话并刷新状态。');
 $('countGS').textContent=state.plugins.length+' / 20 个面板';
 const sel=$('pickGS'),old=sel.value;sel.replaceChildren();
 for(const p of state.plugins)add(sel,'option',p.name).value=p.id;
 if(state.plugins.some(p=>p.id===old))sel.value=old;
 sel.hidden=$('exportGS').hidden=!state.plugins.length;
 renderLogs();
}
const marketURL='https://zhiisland.github.io/gs7-center/catalog.json';
let offers=null;
async function readCatalog(response){
 if(!response.ok||!/^application\/json(?:;|$)/i.test(response.headers.get('Content-Type')||''))throw Error();
 const doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readBytes(response,65536)));
 if(doc.schema!==1||Object.keys(doc).length!==2||!Array.isArray(doc.plugins)||doc.plugins.length>100)throw Error();
 const ids=new Set();
 return doc.plugins.map(({description,...panel})=>{
  validate(panel);
  if(ids.has(panel.id)||typeof description!=='string'||!description.trim()||description.length>160)throw Error();
  ids.add(panel.id);
  return {description,panel};
 });
}
async function readBytes(response,limit,onChunk){
 const reader=response.body.getReader(),data=new Uint8Array(limit);
 let bytes=0;
 while(true){
  const {done,value}=await reader.read();
  if(done)break;
  if(bytes+value.length>data.length){reader.cancel();throw Error()}
  data.set(value,bytes);bytes+=value.length;
  if(onChunk)onChunk(bytes);
 }
 return data.subarray(0,bytes);
}
function newer(next,current){
 const a=next.split('.').map(Number),b=current.split('.').map(Number);
 for(let i=0;i<3;i++){
  const diff=(a[i]||0)-(b[i]||0);
  if(diff)return diff>0;
 }
 return false;
}
async function readPanel(bytes,legacy=false){
 try{
  const raw=legacy?bytes:await decodePanelArchive(bytes);
  return validate(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)));
 }catch(e){throw Error('面板包无效，请按示例检查内容，或使用支持 gzip 解压的新版浏览器。')}
}
const pendingPanels=new Set();
async function installPanel(p,old){
 if(pendingPanels.has(p.id))return;
 pendingPanels.add(p.id);renderOffers();
 const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),7000);
 $('msgGS').textContent='正在下载面板 · '+p.name;
 try{
  const response=await fetch(new URL('panels/'+p.id+'.tar.gz',marketURL),{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal:abort.signal});
  if(!response.ok)throw Error();
  const panel=await readPanel(await readBytes(response,4096));
  if(abort.signal.aborted||panel.id!==p.id||panel.name!==p.name||panel.version!==p.version||
     panel.metrics.join()!==p.metrics.join()||!offers?.some(x=>x.panel===p)||
     state.plugins.find(x=>x.id===p.id)!==old||(!old&&state.plugins.length>=20))throw Error();
  const plugins=old?state.plugins.map(x=>x===old?panel:x):[...state.plugins,panel];
  active=null;$('querygs').value='';
  const previous=state.previous.filter(item=>item.id!==p.id);
  if(old)previous.push(old);
  save({...state,plugins,previous},(old?'已更新':'已安装')+'浏览器面板 · '+p.name+' v'+p.version);
 }catch(e){
  $('msgGS').textContent='面板下载或校验失败，请刷新市场后重试。';
 }finally{
  clearTimeout(timer);pendingPanels.delete(p.id);renderOffers();
 }
}
function renderOffers(){
 const list=$('offersGS'),query=$('findGS').value.trim().toLowerCase();
 list.replaceChildren();
 if(!offers)return;
 for(const {panel:p,description} of offers){
  if(![p.name,p.id,description,...p.metrics].join(' ').toLowerCase().includes(query))continue;
  const old=state.plugins.find(x=>x.id===p.id),canUpdate=old&&newer(p.version,old.version);
  const card=add(list,'article');
  icon(card,p);
  const info=add(card,'div');
  add(info,'h2',p.name+' · v'+p.version);
  add(info,'p',description);
  add(info,'small',p.metrics.map(m=>titles[m]).join(' · ')+(old?'  /  本地 v'+old.version:''));
  const installed=old&&newer(old.version,p.version)?'本地版本较新':'已安装';
  const action=button(card,!old?'安装':canUpdate?'更新':installed,()=>{
   if(old&&!canUpdate)return;
   if(old&&!confirm('将浏览器面板「'+old.name+'」从 v'+old.version+' 更新到 v'+p.version+'？保留启用状态，仅备份当前版本，可在「我的插件」中回退。'))return;
   if(!old&&state.plugins.length>=20){$('msgGS').textContent='最多安装 20 个浏览器面板，请先卸载不用的面板。';return}
   return installPanel(p,old);
  });
  if(pendingPanels.has(p.id))action.textContent='下载中';
  action.disabled=pendingPanels.has(p.id)||!!old&&!canUpdate;
  if(!action.disabled)action.className='primaryGS';
 }
 if(!list.children.length)add(list,'p',query?'没有匹配的面板':'暂无面板');
}
async function refreshMarket(){
 const retry=$('retryGS'),message=$('marketStatusGS');
 if(retry.disabled)return;
 retry.disabled=true;message.textContent='正在读取市场…';
 const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),7000);
 try{
  const response=await fetch(marketURL,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal:abort.signal});
  offers=await readCatalog(response);
  message.textContent=offers.length+' 个浏览器面板';
 }catch(e){
  offers=null;
  message.textContent='市场暂不可用，仍可在中心工具离线导入';
 }finally{
  clearTimeout(timer);retry.disabled=false;renderOffers();
 }
}
function switchView(view){
 for(const [id,content] of [['homeGS','homeViewGS'],['marketGS','marketViewGS'],['toolsGS','manageGS']]){
  $(id).setAttribute('aria-pressed',String(id===view));
  $(content).hidden=id!==view;
 }
 if(view==='marketGS'&&!offers)refreshMarket();
}
for(const id of ['toolsGS','homeGS','marketGS'])$(id).onclick=()=>switchView(id);
$('retryGS').onclick=refreshMarket;
$('findGS').oninput=renderOffers;
$('loadGS').onclick=()=>$('importgs').click();
$('exampleGS').onclick=downloadExample;
$('exportGS').onclick=()=>{
 const p=state.plugins.find(p=>p.id===$('pickGS').value);
 if(p)downloadPanel(p);
};
$('downloadGS').onclick=()=>download('gs7-center.log',logs.map(row=>row.join(' ')).join('\n'),'text/plain');
$('clearGS').onclick=()=>{logs.length=0;renderLogs()};
$('importgs').onchange=async e=>{
 const file=e.target.files[0];if(!file)return;e.target.value='';modal.close();
 try{
  if(file.size>4096)throw Error('文件超过 4 KiB');
  if(!/\.(tar\.gz|json)$/i.test(file.name))throw Error('请选择 .tar.gz 面板包');
  const p=await readPanel(new Uint8Array(await file.arrayBuffer()),/\.json$/i.test(file.name));
  if(state.plugins.some(x=>x.id===p.id))throw Error('ID 已存在，请先卸载同名面板');
  if(state.plugins.length>=20)throw Error('最多导入 20 个面板');
  active=null;$('querygs').value='';save({...state,plugins:[...state.plugins,p]},'已导入 '+p.name);
 }catch(err){record('面板导入失败');$('msgGS').textContent=err.message;}
};
$('querygs').oninput=render;
$('refreshgs').onclick=()=>refreshDevice();
render();refreshDevice();
})();
