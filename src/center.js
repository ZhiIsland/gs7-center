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
let state={plugins:[],off:[],previous:[]},active=null,last=null,busy=false,storedPanels;
try{
 const snapshot=localStorage.getItem(key),data=JSON.parse(snapshot);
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
  storedPanels=snapshot;
 }else if(snapshot===null)storedPanels=null;
}catch(e){$('msgGS').textContent='无法恢复浏览器中的插件列表。'}
function save(next,msg){
 try{const raw=JSON.stringify(next);localStorage.setItem(key,raw);storedPanels=raw;}
 catch(e){$('msgGS').textContent='无法保存，请检查浏览器存储权限。';return;}
 state=next;
 // User-chosen panel names can contain private text. Never put them in exports.
 record(msg.startsWith('已导入 ')?'已导入个人面板':'个人面板已更改');$('msgGS').textContent=msg;render();return true;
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
/*BACKUP*/
let retryPackage=null;
function transferStatus(state,message=''){
 for(const output of root.querySelectorAll('.transferGS')){
  output.dataset.state=state;
  output.textContent=message;
  if(state==='busy')add(output,'progress').setAttribute('aria-label',message);
 }
}
async function packageText(file,signal,progress,upgrade){
 let bytes,check;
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
  check=await beforeDownload('memcheck',upgrade?'1.1':'1.0',signal);
  const response=await fetch(upgrade?upgradeURL:packageURL,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal});
  if(!response.ok)throw Error();
  bytes=await readBytes(response,4096,count=>progress('已下载 '+count+' 字节…'));
 }
 const script=await decodeDeviceArchive(bytes,upgrade?'1.1':'1.0');
 check?.();
 return script;
}
async function postCenter(body,signal){
 const result=await fetch('/gs7_center.cgi',{method:'POST',headers:{'X-GS7-Center':'1','Content-Type':'text/plain'},credentials:'same-origin',cache:'no-store',redirect:'error',signal,body});
 const info=await result.json();
 if(signal.aborted||!result.ok)throw Error();
 if(info.ok!==true){
  const error=Error();
  if(typeof body==='string'&&body.startsWith('filter:'))error.filter=info.error;
  if(typeof body==='string'&&/^(settings|preferences):restore /.test(body))error.restore=info.error;
  if(info.ok===false&&info.error==='volume_rejected'&&typeof body==='string'&&body.startsWith('volume:register '))error.registrationRejected=true;
  throw error;
 }
 return info;
}
async function postDevice(body,signal){
 const info=await postCenter(body,signal);
 if(!info.enabled||!builtin.every(p=>[1,0].includes(info.enabled[p.id])))throw Error();
 return info;
}
let diagnosis;
async function runDiagnostic(signal,idType='memcheck'){
 const memory=idType==='memcheck';
 if(!memory&&idType!=='uptime')throw Error();
 if(memory&&device.memcheckAsync!==1)return postDevice('run:memcheck',signal);
 let info=await postDevice('start:'+idType,signal);
 const id=info.jobId;
 if(typeof id!=='string'||!/^[0-9a-f]{32}$/.test(id))throw Error();
 if(!modal.open||signal.aborted)throw Error();
 let requested=false;
 const cancel=device.diagnosticCancel===true?button($('gsActions'),'取消检查',()=>{
  requested=true;cancel.disabled=true;cancel.textContent='正在取消…';
 }):null;
 try{
 // Serialize cancellation and polling. A completed job can win the race.
 while(info.jobState==='running'){
  if(info[idType]!=='installed'||!modal.open||signal.aborted)throw Error();
  await new Promise(resolve=>{
   const timer=setTimeout(finish,300);
   function finish(){clearTimeout(timer);signal.removeEventListener('abort',finish);resolve()}
   signal.addEventListener('abort',finish,{once:true});
  });
  if(!modal.open||signal.aborted)throw Error();
  if(requested){
   requested=false;
   try{await postCenter('cancel:'+idType+':'+id,signal)}catch(e){if(signal.aborted)throw e}
   if(!modal.open||signal.aborted)throw Error();
  }
  info=await postDevice('poll:'+idType+':'+id,signal);
  if(info.jobId!==id)throw Error();
 }
 if(info.jobState==='cancelled')throw Object.assign(Error(),{cancelled:true});
 if(info.jobState!=='done')throw Error();
 if(canPrefer()){
  try{info.display=await preferences('status',signal)}
  catch(e){if(signal.aborted)throw e;info.displayFailed=true}
 }
 return memory?{...info,memcheckAsync:1}:info;
 }finally{cancel?.remove()}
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
   transferStatus('busy',action+' · 正在将插件保存到路由器…');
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
  if(op==='run')msg=e.cancelled?'已取消检查。':abort.signal.aborted?'诊断超时，请稍后重试。':'诊断失败或任务已过期，请重试。';
  if(plugin&&op==='remove'){
   if(device)device={...device,memcheck:null,memcheckVersion:'',memcheckRollback:0};
   retryPackage=null;
   msg='卸载结果待确认。请检查登录状态，先刷新设备状态再继续。';
   transferStatus('failed',msg);
  }else if(action){
   if(submitted&&device)device={...device,memcheck:null,memcheckVersion:'',memcheckRollback:0};
   retryPackage=submitted?null:file?'local':op;
   const reason=submitted?'未确认设备写入结果，请先刷新状态，再决定是否重试。':
    file?'未提交到设备。请重新选择有效的 .tar.gz 文件，最大 4 KiB。':
    e.unlisted?'未提交到设备。当前版本无法在线下载，请刷新市场或选择本地压缩包。':'未提交到设备。请检查网络和下载内容后重试。';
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
function diagnosticUsb(control,id){
 if(location.protocol==='https:'&&device?.enabled?.storage&&device.volumeControl===true&&device.volumeDiagnostics===true)
  control('U 盘副本',()=>showPlugin(builtin.find(p=>p.id==='storage'),id));
}
function memoryDetails(message=''){
 if(updating)return;
 resetDialog();
 const panel=$('gsBody'),actions=$('gsActions'),stamp=generation;
 const mode=device?.memcheck,installed=mode==='installed',broken=mode==='invalid';
 const version=installed?memoryVersion():'1.0';
 const upgrade=installed&&device.memcheckVersion==='1.0';
 const rollback=installed&&version==='1.1'&&device.memcheckRollback===1;
 const current=()=>modal.open&&generation===stamp;
 $('gsTitle').textContent=memcheck.name;
 $('gsMeta').textContent='内置空间 · '+(installed?'已安装 v'+version:broken?'需要修复':mode==='absent'?'未安装':'待确认');
 icon($('gsIcon'),memcheck);
 add(panel,'p','查看还剩多少内存、虚拟内存是否在用。仅在检查时运行，不会更改上网设置。');
 add(panel,'small','程序小于 1 KB · 无需 U 盘 · 不会开机自启');
 const result=add(panel,'output',message,'transferGS');
 result.setAttribute('role','status');
 const control=(label,fn)=>button(actions,label,fn);
 async function change(op,file){
  if(!current()||updating)return;
  if(op==='remove'&&!confirmRemoval())return;
  if(op==='rollback'&&!confirm('恢复到内存诊断 1.0？显示设置会保留。'))return;
  if(op==='upgrade'&&!confirm('更新到内存诊断 1.1？之后可以离线回退。'))return;
  if(op==='repair'&&!confirm('用内存诊断 1.0 替换损坏的文件？修复后可再更新。'))return;
  for(const b of actions.querySelectorAll('button'))b.disabled=true;
  result.textContent='正在确认设备状态…';
  const info=await refreshDevice(op==='status'?'status':op+':memcheck',file);
  if(!current())return;
  const success={install:'安装完成。点「运行诊断」查看结果。',upgrade:'已更新到 1.1。',repair:'修复完成。',remove:'已卸载。',rollback:'已恢复到 1.0。',status:'状态已刷新。'};
  memoryDetails(info?success[op]:$('msgGS').textContent||'请刷新设备状态。');
  if(!info)$('gsBody').querySelector('output').dataset.state='failed';
 }
 if(installed){
  control('运行诊断',showMemory).className='primaryGS';
  if(canPrefer())control('显示设置',showPreferences);
  if(rollback)control('回退到 1.0',()=>change('rollback'));
 }
 if(mode==='absent'||upgrade||broken){
  const op=upgrade?'upgrade':broken?'repair':'install';
  add(panel,'p',upgrade?'1.1 版兼容没有虚拟内存统计的系统。':broken?'修复会恢复到 1.0 版。':'在线安装会从插件市场下载 1.0 版，安装后不会自动运行。');
  control(upgrade?'更新到 1.1':broken?'在线修复':'在线安装',()=>change(op)).className=installed?'':'primaryGS';
  const file=add(panel,'input');file.type='file';file.accept='.tar.gz';file.hidden=true;
  file.onchange=()=>{const f=file.files[0];file.value='';if(!f||!current())return;
   if(!/\.tar\.gz$/i.test(f.name)){result.textContent='请选择 .tar.gz 压缩包，无需解压。';return}
   change(op,f);
  };
  control(upgrade?'选择本地更新包':broken?'选择本地修复包':'选择本地安装包',()=>file.click());
 }
 diagnosticUsb(control,'memcheck');
 if(installed||broken)control('卸载插件',()=>change('remove')).className='dangerGS';
 if(!installed&&!broken&&mode!=='absent')control('刷新设备状态',()=>change('status')).className='primaryGS';
 control('关闭',()=>modal.close());
 if(!modal.open)modal.showModal();
}
$('memDetailGS').onclick=$('memManageGS').onclick=()=>memoryDetails();
function showMemory(){
 resetDialog();
 const panel=$('gsBody'),buttons=$('gsActions'),stamp=generation;
 const valid=device.memcheck==='installed';
 $('gsTitle').textContent=memcheck.name;
 $('gsMeta').textContent=valid?'设备插件 · v'+memoryVersion()+' · 按需运行':'设备插件 · 校验异常';
 icon($('gsIcon'),memcheck);
 const remove=button(buttons,'卸载插件',async()=>{
  if(!confirmRemoval())return;
  manage.disabled=remove.disabled=run.disabled=true;
  const result=await refreshDevice('remove:memcheck');
  if(stamp!==generation||!modal.open)return;
  if(result)modal.close();
  else memoryDetails($('msgGS').textContent);
 });
 remove.className='dangerGS';
 const run=button(buttons,'刷新诊断',async()=>{
  manage.disabled=remove.disabled=run.disabled=true;
  panel.replaceChildren();add(panel,'p','正在运行内存诊断…').setAttribute('role','status');
  const result=await refreshDevice('run:memcheck');
  if(stamp!==generation||!modal.open)return;
  manage.disabled=remove.disabled=run.disabled=false;
  panel.replaceChildren();
  if(!result){add(panel,'p',$('msgGS').textContent).setAttribute('role','alert');return}
  ['物理内存','可用内存','交换空间','空闲交换空间'].forEach((label,i)=>{
   const item=add(panel,'div','','memoryGS');add(item,'small',label);
   const gib=result.display?.memcheck.unit==='GiB';
   add(item,'b',gib?(result.memory[i]/1048576).toFixed(3)+' GiB':(result.memory[i]/1024).toFixed(1)+' MiB');
  });
  if(result.displayFailed)add(panel,'small','未能读取显示设置，暂用 MiB。');
  add(panel,'p',result.memory[2]?'当前已启用交换空间。':'当前未启用交换空间。');
 });
 run.className='primaryGS';run.disabled=!valid;
 const manage=button(buttons,'管理插件',()=>memoryDetails());
 manage.disabled=valid;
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
 const source=file?'选择的本地文件':'在线安装包';
 if(confirm('使用'+source+'修复路由器上的内存诊断 v'+memcheck.version+'？设备校验通过后将替换异常文件，不会自动运行。')){
  refreshDevice('repair:memcheck',file);
 }
}
function upgradeMemory(file){
 if(updating||device?.memcheck!=='installed'||device.memcheckVersion!=='1.0')return;
 if(confirm('内存诊断 v1.0 → v1.1，兼容未提供交换空间统计的系统。使用'+(file?'选中的本地升级包':'在线升级包')+'替换当前版本？可离线回退，不自动运行。'))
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
  add(slot,'small','路由器剩余存储空间');
  add(slot,'b',!v||v[0]<0?'无法读取':(v[0]/1024).toFixed(1)+' MiB');
  if(v&&v[1]>0){const bar=add(slot,'progress');bar.max=v[1];bar.value=v[0]}
  const ext=add(panel,'div','','metricDisk');
  add(ext,'small','软件中心位置');
  add(ext,'b','路由器内置');
  add(ext,'small','无需连接 U 盘');
  if(panel.id==='gsBody'&&v&&v[1]>0&&v[0]>=0&&v[0]<=v[1]){
   const summary=add(panel,'p','内置存储共 '+(v[1]/1024).toFixed(1)+' MiB，可用 '+(100*v[0]/v[1]).toFixed(1)+'%。');
   summary.id='gsCapacity';
   add(panel,'p','插件设置保存在路由器上。个人面板和备份只保存在当前浏览器。');
  }
 }
 if(p.id==='accel'){
  for(const key of ['hnat','wed']){
   const slot=add(panel,'div','','metricDisk');add(slot,'small',key==='hnat'?'上网转发加速':'无线传输加速');
   add(slot,'b',device[key]?'已加载':'未检测到');
  }
  add(panel,'p','这里只检查加速功能是否就绪，实际网速还取决于网络和设备。');
 }
}

const modal=$('gsModal');
const cards={monitor:'CPU 内存',storage:'内置 JFFS',accel:'HNAT WED',subnet:'IPv4 CIDR',tools:'路由表 流量 日志'};
function icon(parent,p){
 const img=add(parent,'img','','glyph');
 img.src='/images/gs7-center/'+(!p?'import':p===ddnsPlugin?'subnet':builtin.includes(p)?p.id:'monitor')+'.png';
 img.alt='';
}
let generation=0,interval,closeDdns,closeVolume;
 /*CHART*/
const ddnsPlugin={id:'ddns-go',name:'DDNS-Go'};
const uptimePlugin={id:'uptime',name:'系统运行时间',version:'1.0'};
function uptimeState(){
 if(device?.uptimeAsync!==1)return null;
 if(device.uptime==='installed')return ['1.0','1.1'].includes(device.uptimeVersion)?'installed':null;
 return ['absent','invalid'].includes(device.uptime)?device.uptime:null;
}
function elapsedText(seconds,compact=false){
 if(!Number.isSafeInteger(seconds)||seconds<0)throw Error();
 const days=Math.floor(seconds/86400),hours=Math.floor(seconds%86400/3600),minutes=Math.floor(seconds%3600/60);
 if(compact)return (days?days+' 天 ':'')+[hours,minutes,seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
 return (days?days+' 天 ':'')+(days||hours?hours+' 小时 ':'')+(days||hours||minutes?minutes+' 分 ':'')+seconds%60+' 秒';
}
function showUptime(){
 if(updating||!uptimeState())return;
 resetDialog();
 const panel=$('gsBody'),buttons=$('gsActions'),stamp=generation;
 const mode=uptimeState(),installed=mode==='installed',missing=mode==='absent';
 const alive=()=>modal.open&&generation===stamp;
 const version=installed?device.uptimeVersion:missing?'1.0':device.uptimeRepairVersion;
 const upgrade=installed&&version==='1.0'&&device.uptimeRollback===0;
 const repair=mode==='invalid'&&['1.0','1.1'].includes(version);
 const target=upgrade?'1.1':version;
 $('gsTitle').textContent=uptimePlugin.name;
 $('gsMeta').textContent='设备插件 · 内置空间 · '+(installed||missing||repair?'v'+version+' · ':'')+(missing?'未安装':installed?'已安装':'文件损坏');
 icon($('gsIcon'),uptimePlugin);
 add(panel,'p','查看路由器从上次开机到现在运行了多久。仅在点击查看时读取，不会重启路由器。');
 const result=add(panel,'output');result.id='uptimeResultGS';result.setAttribute('role','status');
 const say=(text,warn=false)=>{result.textContent=text;result.classList.toggle('note',warn)};
 const file=add(panel,'input');file.type='file';file.accept='.tar.gz';file.hidden=true;
 const controls=[];
 const control=(label,fn)=>{const b=button(buttons,label,fn);controls.push(b);return b};
 const lock=value=>{for(const b of controls)b.disabled=value};
 async function act(op,local,online=false){
  if(updating||!alive()||mode!==uptimeState())return;
  if(op==='upgrade'&&!confirm('更新到 1.1？新版能识别更多开机时间格式，显示设置会保留。'))return;
  if(op==='rollback'&&!confirm('恢复到随附的 1.0 版？显示设置会保留。'))return;
  if(op==='remove'&&!confirm('卸载「系统运行时间」？不会影响路由器运行或其他插件。'))return;
  const abort=new AbortController(),signal=abort.signal,timer=setTimeout(()=>abort.abort(),10000);
  let sent=false;
  updating=true;lock(true);render();
  if(op==='run')diagnosis=abort;
  try{
   let info;
   if(op==='run'){
    say('正在读取开机时间…');
    info=await runDiagnostic(signal,'uptime');
    if(!alive()||signal.aborted)return;
    if(info.uptime!=='installed'||info.uptimeVersion!==version)throw Error();
    say('已连续运行 '+elapsedText(info.uptimeSeconds,info.display?.uptime.format==='compact')+(info.displayFailed?'。暂用详细格式。':''));
    record('已查看系统运行时间');
   }else{
    let body=op+':uptime';
    if(['install','upgrade','repair'].includes(op)){
     say('正在核对安装包…');
     if(local&&(!/\.tar\.gz$/i.test(local.name)||!local.size||local.size>4096))throw Error();
     let bytes,check;
     if(online){
      say('正在下载系统运行时间 '+target+'…');
      check=await beforeDownload('uptime',target,signal);
      const url=new URL('plugins/uptime-'+target+'.tar.gz',marketURL);
      const response=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal});
      if(!response.ok)throw Error();
      bytes=await readBytes(response,4096);
     }else bytes=local?new Uint8Array(await local.arrayBuffer()):uptimeArchive(target);
     body+='\n'+await decodeUptime(bytes,target);
     check?.();
     if(!alive()||signal.aborted)return;
    }
    say({install:'正在安装到路由器…',remove:'正在卸载…',upgrade:'正在更新…',repair:'正在修复…',rollback:'正在恢复旧版…'}[op]);
    sent=true;
    info=await postDevice(body,signal);
    const expected=op==='rollback'?'1.0':target;
    if(info.uptime!==(op==='remove'?'absent':'installed')||info.uptimeAsync!==1||
       (op!=='remove'&&info.uptimeVersion!==expected))throw Error();
    device=info;
    const msg={remove:'已卸载系统运行时间',install:'系统运行时间已安装，点击「查看运行时间」即可查看。',
      repair:'系统运行时间已修复',upgrade:'已更新到 1.1',rollback:'已恢复到 1.0'}[op];
    record(msg);$('msgGS').textContent=msg;
    if(alive()){
     if(op==='remove')modal.close();
     else{updating=false;showUptime();$('uptimeResultGS').textContent=msg}
    }
   }
  }catch(e){
   if(sent){
    device=null;
    $('msgGS').textContent='操作结果尚未确认，请先刷新设备状态。';
    if(alive())say($('msgGS').textContent,true);
   }else if(alive())say(e.cancelled?'已取消检查。':op==='run'?'暂时无法读取运行时间，请稍后再试。':online?'下载或校验失败。可直接使用随附版本，或选择本地压缩包。':(missing?'未安装。':'未更改。')+'请选择系统运行时间 '+target+' 的压缩包。',true);
  }finally{
   if(diagnosis===abort)diagnosis=null;
   clearTimeout(timer);updating=false;render();
   if(alive()&&uptimeState()===mode)lock(false);
  }
 }
 if(missing){
  add(panel,'p','随附安装包小于 1 KB，保存到内置空间。无需联网或 U 盘。');
  control('安装到路由器',()=>act('install')).className='primaryGS';
 }else if(installed){
  control('查看运行时间',()=>act('run')).className='primaryGS';
  if(canPrefer())control('显示设置',showPreferences);
  if(upgrade){
   add(panel,'p','1.1 版能识别更多开机时间格式。可离线更新，保留显示设置。');
   control('更新到 1.1',()=>act('upgrade'));
  }else if(device.uptimeRollback===1&&version==='1.1')control('回退到 1.0',()=>act('rollback'));
 }else if(repair){
  say('可用相同版本修复，保留显示设置。',true);
  control('修复插件',()=>act('repair')).className='primaryGS';
 }else say('无法识别损坏的版本。请卸载后重新安装。',true);
 if(missing||upgrade||repair){
  const op=missing?'install':upgrade?'upgrade':'repair';
  const more=add(panel,'details');
  add(more,'summary','更多安装方式');
  const remote=button(more,missing?'从市场下载安装':upgrade?'从市场下载更新':'从市场下载修复',()=>act(op,null,true));
  controls.push(remote);
  control(missing?'选择本地安装包':upgrade?'选择本地更新包':'选择本地修复包',()=>file.click());
  file.onchange=()=>{const f=file.files[0];file.value='';if(f)act(op,f)};
  control(upgrade?'保存更新包':'保存安装包',()=>download('uptime-'+target+'.tar.gz',uptimeArchive(target),'application/gzip'));
 }
 diagnosticUsb(control,'uptime');
 if(!missing)control('卸载插件',()=>act('remove')).className='dangerGS';
 button(buttons,'关闭',()=>modal.close());
 if(!modal.open)modal.showModal();
}
$('uptimeOpenGS').onclick=$('uptimeMarketGS').onclick=showUptime;
// Page-local observations only. Never probe a disk or contact a service to draw the list.
let ddnsRunning=null,ddnsUsbSeen=false;
function rememberDdns(running,usb=ddnsUsbSeen){
 if(ddnsRunning===running&&ddnsUsbSeen===usb)return;
 ddnsRunning=running;ddnsUsbSeen=usb;
 render();
}
function status(p){
 if(p===ddnsPlugin)return ddnsRunning;
 if(p===uptimePlugin)return uptimeState()==='installed';
 if(p===memcheck)return device.memcheck==='installed';
 return builtin.includes(p)?(device?!!device.enabled[p.id]:null):!state.off.includes(p.id);
}
const label=on=>on===null?'待确认':on?'已启用':'已停用';
/*TRAFFIC*/
/*SPEED*/
let stopTraffic,stopSpeed;
function networkView(panel){
 const box=add(panel,'div');box.id='ratesGS';
 const top=add(box,'div','','row');
 const select=add(top,'select');select.setAttribute('aria-label','查看网络接口');select.hidden=true;
 const result=add(box,'output');result.setAttribute('role','status');
 const note=add(box,'small','按接口显示收发速度。硬件加速可能让部分流量不计入，多个接口可能重复统计。');
 note.hidden=true;
 let timer,request,previous,lastTime,rows=[],running=false;
 const toggle=button(top,'查看实时流量',()=>{
  if(running){stop();return}
  running=true;note.hidden=false;toggle.textContent='停止查看';sample();
 });
 function stop(){
  running=false;clearTimeout(timer);request?.abort();request=null;
  select.hidden=note.hidden=true;result.textContent='';previous=null;rows=[];
  toggle.textContent='查看实时流量';
 }
 stopTraffic=stop;
 function speed(n){
  if(n<1024)return Math.round(n)+' B/s';
  return n<1048576?(n/1024).toFixed(1)+' KiB/s':(n/1048576).toFixed(2)+' MiB/s';
 }
 function display(){
  const row=rows.find(item=>item.name===select.value);
  result.textContent=!row?'暂时无法读取流量，请稍后重试。':row.state==='ok'?
   '接收 '+speed(row.rx)+'　发送 '+speed(row.tx):
   row.state==='overflow'?'无法计算速度，请检查浏览器版本或重新采样。':
   row.state==='reset'?'计数已重置，正在重新测量…':'正在测量，约 4 秒后显示速度…';
 }
 select.onchange=display;
 async function sample(){
  if(!running||!modal.open)return;
  if(document.hidden){previous=null;timer=setTimeout(sample,4000);return}
  const controller=request=new AbortController(),timeout=setTimeout(()=>controller.abort(),3500);
  try{
   const {traffic}=await postCenter('traffic',controller.signal);
   if(request!==controller)return;
   const now=performance.now();
   rows=trafficRates(previous,traffic,now-lastTime);
   if(!rows.length)throw Error();
   previous=traffic;lastTime=now;
   const old=select.value;
   if(Array.from(select.options,x=>x.value).join()!==rows.map(r=>r.name).join()){
    select.replaceChildren();
    for(const row of rows)add(select,'option',row.name).value=row.name;
    if(rows.some(r=>r.name===old))select.value=old;
   }
   select.hidden=false;display();
  }catch(e){
   if(request!==controller)return;
   rows=[];previous=null;select.hidden=true;display();
  }finally{
   clearTimeout(timeout);
   if(request===controller&&running){request=null;timer=setTimeout(sample,4000)}
  }
 }
}
let closePreferences;
const canPrefer=()=>location.protocol==='https:'&&device?.pluginPreferences===true;
async function preferences(command,signal){
 const {preferences:p}=await postCenter('preferences:'+command,signal);
 if(!['MiB','GiB'].includes(p?.memcheck?.unit)||!['compact','detailed'].includes(p?.uptime?.format))throw Error();
 return p;
}
function showPreferences(){
 if(!canPrefer()||updating)return;
 resetDialog();
 const panel=$('gsBody'),controls=$('gsActions');
 $('gsTitle').textContent='诊断显示设置';
 $('gsMeta').textContent='保存在路由器上 · 卸载插件后保留';
 icon($('gsIcon'),builtin[0]);
 const fields={};
 for(const [id,title,options] of [
  ['memcheck','内存诊断',[['MiB','以 MiB 显示'],['GiB','以 GiB 显示']]],
  ['uptime','系统运行时间',[['detailed','详细 · 1 天 2 小时 3 分 4 秒'],['compact','简短 · 1 天 02:03:04']]]
 ]){
  const group=add(panel,'div','','row');
  const select=add(group,'select');select.setAttribute('aria-label',title);
  for(const [value,text] of options)add(select,'option',text).value=value;
  select.id='pref-'+id;
  group.prepend(add(group,'b',title));
  button(group,'保存',()=>send('set '+id+' '+select.value)).className='primaryGS';
  button(group,'恢复默认',()=>send('reset '+id));
  fields[id]=select;
 }
 const note=add(panel,'output','正在读取设置…');note.setAttribute('role','status');note.id='prefResultGS';
 const retry=button(controls,'重新读取',()=>send('status'));
 button(controls,'关闭',()=>modal.close());
 let busy,closed=false;
 closePreferences=()=>{closed=true;busy?.abort()};
 async function send(command){
  if(busy||closed)return;
  const abort=busy=new AbortController(),timer=setTimeout(()=>abort.abort(),5000);
  const inputs=[...panel.querySelectorAll('select,button')];
  inputs.forEach(x=>x.disabled=true);retry.disabled=true;
  note.textContent=command==='status'?'正在读取设置…':'正在保存…';
  try{
   const p=await preferences(command,abort.signal);
   if(closed)return;
   const which=command.split(' ')[1];
   if(!which||which==='memcheck')fields.memcheck.value=p.memcheck.unit;
   if(!which||which==='uptime')fields.uptime.value=p.uptime.format;
   note.textContent=which?(which==='memcheck'?'内存诊断':'系统运行时间')+'显示设置已保存。':'每项可单独保存，下次查看时生效。';
   if(which)record(note.textContent);
   inputs.forEach(x=>x.disabled=false);
  }catch(e){
   if(!closed)note.textContent='暂时无法确认设置，请检查登录状态和内置空间，再点「重新读取」。';
  }finally{clearTimeout(timer);busy=null;retry.disabled=false}
 }
 modal.showModal();send('status');
}
$('preferencesOpenGS').onclick=showPreferences;
let closePlan;
function showPlan(){
 if(!device?.dailyCheck||updating||location.protocol!=='https:')return;
 resetDialog();
 const panel=$('gsBody'),buttons=$('gsActions');
 $('gsTitle').textContent='每日检查';
 $('gsMeta').textContent='路由器本地时间 · 重启后清除';
 icon($('gsIcon'),builtin[0]);
 add(panel,'p','每天记录一次空闲内存或开机时长，仅保留最近一次结果。更改时间或项目后需重新开启。');
 add(panel,'p','关闭窗口后，路由器后台仍会检查。请保持安全管理服务开启。错过当分钟后不会补测。');
 const form=add(panel,'div','','row');
 const type=add(form,'select');type.setAttribute('aria-label','检查项目');
 add(type,'option','空闲内存').value='memory';add(type,'option','开机时长').value='uptime';
 const clock=add(form,'input');clock.type='time';clock.value='09:00';clock.setAttribute('aria-label','检查时间');
 const summary=add(panel,'output');summary.id='planResultGS';summary.setAttribute('role','status');
 let closed=false,pending,enabled=false,timer,dirty=false;
 const save=button(buttons,'保存计划',()=>submit('set '+type.value+' '+clock.value));
 save.className='primaryGS';
 const toggle=button(buttons,'开启',()=>submit(enabled?'disable':'enable'));
 const remove=button(buttons,'删除',()=>{if(confirm('删除每日检查计划和上次结果？'))submit('delete')});
 const retry=button(buttons,'重新读取',()=>submit('status'));
 button(buttons,'关闭',()=>modal.close());
 toggle.hidden=remove.hidden=retry.hidden=true;
 clock.oninput=type.onchange=()=>{dirty=true;toggle.disabled=true};
 closePlan=()=>{closed=true;clearTimeout(timer);pending?.abort()};
 async function submit(command){
  if(closed||pending)return;
  if(command.startsWith('set ')&&!/^set (memory|uptime) ([01][0-9]|2[0-3]):[0-5][0-9]$/.test(command)){
   summary.textContent='请选择有效的检查时间。';return;
  }
  clearTimeout(timer);
  const controller=pending=new AbortController(),limit=setTimeout(()=>controller.abort(),5000);
  const fields=[save,toggle,remove,retry,type,clock];
  fields.forEach(el=>el.disabled=true);
  try{
   const r=await postCenter('schedule:'+(command==='watch'?'status':command),controller.signal);
   if(closed)return;
   const labels={absent:'尚未设置计划',disabled:'已关闭',waiting:'等待检查',clock:'请等待路由器校准时间',done:'今天已完成',skipped:'今天已错过检查时间',error:'本次检查未完成'};
   if(!Object.hasOwn(labels,r.state)||!['none','memory','uptime'].includes(r.action)||typeof r.enabled!=='boolean'||
      !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(r.at))throw Error();
   const absent=r.action==='none';
   if(command!=='watch'||!dirty){
    type.value=absent?'memory':r.action;clock.value=absent?'09:00':r.at;dirty=false;
   }
   enabled=r.enabled;
   toggle.textContent=enabled?'关闭计划':'开启计划';
   retry.hidden=true;toggle.hidden=remove.hidden=absent;
   const date=String(r.lastDate);
   const value=r.value!==null&&Number.isSafeInteger(r.value)&&r.value>=0&&/^\d{8}$/.test(date)?
    '。上次记录 '+date.slice(0,4)+'-'+date.slice(4,6)+'-'+date.slice(6)+' · '+
    (r.action==='memory'?'空闲 '+(r.value/1024).toFixed(1)+' MiB':elapsedText(r.value)):'';
   summary.textContent=labels[r.state]+value;
   fields.forEach(el=>el.disabled=false);
   toggle.disabled=dirty;
   if(enabled)timer=setTimeout(()=>submit('watch'),20000);
  }catch(e){
   if(!closed){
    summary.textContent='暂时无法确认检查计划，请先重新读取。';
    retry.hidden=false;retry.disabled=false;remove.disabled=false;
   }
  }finally{clearTimeout(limit);pending=null}
 }
 modal.showModal();submit('status');
}
$('dailyOpenGS').onclick=showPlan;
function resetDialog(){
 closePreferences?.();closePreferences=null;
 closePlan?.();closePlan=null;
 stopTraffic?.();stopTraffic=null;
 stopSpeed?.();stopSpeed=null;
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
  if(p.id==='monitor'&&device?.trafficAvailable===true)networkView(panel);
  if(p.id==='subnet')subnet(panel);
  if(p.id==='tools'&&typeof mountSpeed==='function')stopSpeed=mountSpeed(panel);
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
 const internal=button(tabs,'内置空间',()=>show(false)),external=button(tabs,'U 盘与虚拟内存',()=>show(true));
 const box=add(panel,'div');box.id='volumeGS';
 const picker=device.volumePicker===true,setup=picker&&device.volumeSetup===true;
 const valid=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
 const validDevice=value=>/^(0|[1-9]\d{0,9}):(0|[1-9]\d{0,9})$/.test(value)&&value.split(':').every(x=>Number(x)<=4294967295);
 const title=add(box,'div','','row');
 add(title,'span','1　选择 U 盘');
 const help=add(title,'a','首次使用指南 ↗');
 help.href='https://github.com/ZhiIsland/gs7-center/blob/main/handbook/reference/usb.md';
 help.target='_blank';help.rel='noopener noreferrer';
 const search=add(box,'div','','row');search.hidden=!picker;
 const found=add(search,'small');found.id='volumeFoundGS';found.setAttribute('role','status');
 const discover=button(search,'查找 U 盘',()=>submit('devices'));discover.id='volumeFindGS';
 const newDisk=add(box,'div');newDisk.id='volumeSetupGS';
 const intro=add(newDisk,'div','','row');
 add(intro,'span','第一次使用？');
 const candidates=button(intro,'准备新 U 盘',()=>submit('candidates'));candidates.id='volumeCandidatesGS';
 add(newDisk,'p','仅支持已按指南准备好的空白 ext4 专用盘。不会格式化，也不会更改权限。');
 const result=add(box,'output');result.id='volumeFindResultGS';result.setAttribute('role','status');
 const drives=add(box,'div');drives.id='volumeDrivesGS';
 const registration=add(box,'div');registration.id='volumeRegistrationGS';
 const targetDisk=add(registration,'p');
 const register=button(registration,'登记这只 U 盘',()=>submit('register'));register.id='volumeRegisterGS';register.className='primaryGS';
 const manual=button(box,'高级 · 手动填写',()=>setManual(!manualMode));
 manual.id='volumeManualGS';manual.hidden=!picker;
 const fields=add(box,'div');fields.id='volumeFieldsGS';
 function field(parent,name,id,example){
  const wrap=add(parent,'label',name),input=add(wrap,example?'input':'select');
  input.id='volume'+id+'GS';input.autocomplete='off';
  if(example){input.placeholder=example;input.spellcheck=false;input.autocapitalize='none'}
  return input;
 }
 const label=field(fields,'卷名','Label','如 GS7DATA，省略路径'),number=field(fields,'设备号','Device','如 8:1');
 const marker=field(fields,'卷标识','Marker','完整标识，非 4 位核对码');
 marker.type='password';marker.autocomplete='new-password';marker.parentElement.className='wideGS';
 const section=add(box,'div','','row');
 const step=add(section,'span');
 const refresh=button(section,'读取状态',()=>submit('status'));
 const stats=add(box,'div');stats.id='volumeStatsGS';stats.hidden=true;
 const tasks=add(box,'div');tasks.id='volumeTasksGS';
 function snapshot(info){
  const kib=n=>Number.isSafeInteger(n)&&n>=0?(n/1024).toFixed(1)+' MiB':'未知';
  const rows=[
   ['路由器可用内存',kib(info.memAvailableKiB)],
   ['虚拟内存启用数',Number.isSafeInteger(info.activeSwaps)&&info.activeSwaps>=0?String(info.activeSwaps):'未知'],
   ['全机虚拟内存 · 剩余 / 总量',kib(info.swapFreeKiB)+' / '+kib(info.swapTotalKiB)]
  ];
  stats.hidden=false;stats.replaceChildren();
  for(const [name,value] of rows){
   const pair=add(stats,'div');add(pair,'small',name);add(pair,'span',value);
  }
  stats.lastChild.className='wideGS';
  const more=add(stats,'details');more.className='wideGS';
  add(more,'summary','技术信息');
  add(more,'small','ext4 驱动 · '+(info.ext4Registered===1?'已加载':info.ext4Registered===0?'未加载':'未知'));
 }
 const groups=add(tasks,'div');groups.id='volumeGroupsGS';
 const swapInfo=add(tasks,'div');swapInfo.id='volumeSwapInfoGS';
 const swapHead=add(swapInfo,'div','','row');
 add(swapHead,'small','先点「检查这只 U 盘」。检查后会自动选好可用操作，不会修改 U 盘。');
 const inspect=button(swapHead,'检查这只 U 盘',()=>submit('swap-info'));inspect.id='volumeInspectGS';
 const swapNote=add(swapInfo,'output');swapNote.id='volumeSwapNoteGS';swapNote.setAttribute('role','status');
 const actions=add(tasks,'div');actions.id='volumeActionGS';
 const choices=add(tasks,'div');choices.id='volumeChoicesGS';
 const plugin=field(choices,'插件 ID','Plugin','如 example');
 const diagnostic=field(choices,'选择插件','Diagnostic');
 const names={memcheck:'内存诊断',uptime:'系统运行时间'};
 for(const [id,name] of Object.entries(names))add(diagnostic,'option',name).value=id;
 diagnostic.onchange=()=>{if(!pending)choose('diag-check')};
 const size=field(choices,'虚拟内存大小','Size');
 const swapSizes=[16,32,64,128];
 for(const n of swapSizes)add(size,'option',n+' MiB').value=n;
 const options={
  check:['检查文件夹','ready','确认这个插件的文件夹是否存在、空间是否够用。','目录检查通过，未占用额外空间。'],
  prepare:['创建文件夹','ready','只补齐缺少的文件夹，不会安装插件或移动文件。','插件目录已就绪。'],
  'remove-empty':['删除空文件夹','absent','先停止对应插件并备份。文件夹里还有内容时无法删除。','插件目录已不存在。'],
  'swap-prepare':['创建虚拟内存','ready','内存够用时无需创建。初次可从 16 MiB 试起，U 盘还要多留 64 MiB。创建后需手动开启。','文件已创建，尚未启用。需要时再选「开启虚拟内存」。'],
  'swap-on':['开启虚拟内存','active','内存不够时才建议开启。请选择创建文件时的大小，开启后严禁拔盘。','已启用，严禁拔盘。拔盘前请先关闭虚拟内存，再安全移除 U 盘。'],
  'swap-off':['关闭虚拟内存','inactive','请选择创建文件时的大小。路由器可用内存需超过文件大小加 64 MiB，不够时先停用闲置插件。','已停用指定文件。拔盘前请确认其他虚拟内存已关闭、文件读写已结束，再安全移除 U 盘。'],
  'swap-remove':['删除文件','absent','先关闭路由器上所有虚拟内存。只删除这只 U 盘的虚拟内存文件，仍可能残留敏感数据。','这只 U 盘的虚拟内存文件已不存在。']
 };
 if(device.volumeDdns===true){
  if(canInstallDdnsUsb())options['ddns-install']=['安装到 U 盘','ready','首次安装先准备文件夹。请停止服务，U 盘至少留出 75 MiB。路由器从 GitHub 下载官方 v6.18.2 压缩包，校验后直接写入 USB，不覆盖已有程序，不自动启动。','已安装到 USB，尚未启动。请到 DDNS-Go 服务页确认设置，再从 U 盘启动。'];
  Object.assign(options,{
   'ddns-export':['复制到 U 盘','ready','适合已安装在路由器上的用户。先停止服务，再复制程序。不会覆盖 U 盘上的已有程序。','复制完成，内置程序已保留。点「检查程序」，确认通过后可到服务页卸载内置程序。'],
   'ddns-check':['检查程序','verified','核对 U 盘上的程序是否完整，检查时不会启动服务。','U 盘上的 DDNS-Go 校验通过。'],
   'ddns-start':['从 U 盘启动','running_usb','请先停用正在运行的服务，确认设置已保存。启动会更新 DNS，让所填域名指向当前公网 IPv4 地址。运行时请勿拔盘。','已从 U 盘启动，域名是否生效还需核对。请在 DDNS-Go 服务页停止，运行时请勿拔盘。'],
   'ddns-restore':['复制回路由器','restored','想脱离 U 盘使用时，请先停止服务。只在路由器上没有程序时复制，不覆盖异常文件。','程序已回迁到路由器。刷新软件中心后，可在 DDNS-Go 服务页启动。'],
   'ddns-remove':['删除 U 盘副本','absent','先停止服务。只删除 U 盘上的程序，保留路由器上的设置。若这是唯一副本，请先复制回路由器，以免无法启动。','U 盘上的 DDNS-Go 程序已不存在。']
  });
 }
 if(device.volumeDiagnostics===true)Object.assign(options,{
  'diag-check':['检查副本','verified','确认 U 盘上的插件完整。检查不会运行插件。','副本完整，可以从 U 盘运行一次。'],
  'diag-export':['复制到 U 盘','ready','先安装内置插件。首次使用请准备文件夹，U 盘至少留出 72 MiB。不会覆盖已有副本。','已复制，内置插件仍保留。请先检查副本，再从 U 盘试运行。'],
  'diag-run':['从 U 盘运行','done','只运行一次。无需安装内置插件，不会开机自启。'],
  'diag-restore':['复制回路由器','restored','仅在未安装时可恢复。保留 U 盘副本和原有显示设置。','已恢复到内置空间。请刷新软件中心查看。'],
  'diag-remove':['删除 U 盘副本','absent','只删除所选插件的 U 盘副本。如果这是唯一一份，请先复制回路由器。','已删除 U 盘副本，路由器上的插件和设置不受影响。']
 });
 const groupNames={ddns:'DDNS-Go',diag:'诊断插件',swap:'虚拟内存',folder:'插件文件夹'};
 const groupOf=op=>op.startsWith('diag-')?'diag':op.startsWith('ddns-')?'ddns':op.startsWith('swap-')?'swap':'folder';
 const groupButtons={},buttons={};
 for(const [key,name] of Object.entries(groupNames)){
  const first=Object.keys(options).find(op=>groupOf(op)===key);
  if(!first)continue;
  const group=button(groups,name,()=>choose(first));
  group.dataset.group=key;groupButtons[key]=group;
 }
 groups.classList.toggle('fourGS',groups.childElementCount===4);
 for(const [op,[name]] of Object.entries(options)){
  const choice=button(actions,name,()=>choose(op));
  choice.dataset.op=op;buttons[op]=choice;
 }
 const guide=add(tasks,'p','DDNS-Go 只把程序放到 U 盘，设置和密码留在路由器。');
 guide.id='volumeDdnsGS';
 const prepare=button(tasks,'首次使用？准备安装文件夹',()=>submit('prepare'));
 prepare.id='volumeDdnsPrepareGS';
 const source=add(tasks,'div');source.id='volumeSourceGS';
 const online=button(source,'在线下载',()=>setSource(false));
 const local=button(source,'本地安装包',()=>setSource(true));local.id='volumeLocalGS';
 const fileBox=add(tasks,'div');fileBox.id='volumeFileBoxGS';
 const input=add(fileBox,'input');input.type='file';input.hidden=true;input.id='volumeFileGS';
 const browse=button(fileBox,'选择安装包',()=>input.click());browse.id='volumeBrowseGS';
 const official=add(fileBox,'a','官方下载 ↗');
 official.href='https://github.com/jeessy2/ddns-go/releases/tag/v6.18.2';
 official.target='_blank';official.rel='noopener noreferrer';
 const hint=add(tasks,'p'),risk=add(tasks,'p','','note');
 const progress=add(tasks,'progress');progress.hidden=true;progress.setAttribute('aria-label','上传到 U 盘');
 const message=add(tasks,'output');message.id='volumeResultGS';message.setAttribute('role','status');
 const execute=button(tasks,'',()=>submit(action));execute.id='volumeSubmitGS';
 const manage=button(tasks,'前往 DDNS-Go 服务页',()=>showDdnsCheck());
 manage.hidden=true;
 const inputs=[label,number,marker,plugin];
 const wipe=()=>{for(const input of inputs)input.value=''};
 const initial=setup?'已有专用盘？点「查找 U 盘」。':'请只使用自己准备并登记的专用 U 盘。';
 const repeat='请重新查找空白 U 盘，再选择要准备的盘。';
 const uncertain='登记结果未确认。请勿拔盘或重复登记。先点「查找 U 盘」。确认未登记后，'+repeat;
 const free=item=>item.freeKiB>=1048576?(item.freeKiB/1048576).toFixed(1)+' GiB':Math.floor(item.freeKiB/1024)+' MiB';
 const identity=item=>'可用 '+free(item)+' · 核对码 '+item.marker.slice(-4);
 let selected,candidate,expires=0,manualMode=!picker,action,pending,closed=false;
 let usingFile=false,binary,swapState;
 const canInspect=()=>selected&&!manualMode&&device?.volumePicker===true&&device.volumeSwapInfo===true&&groupOf(action)==='swap';
 const allowedSwap={active:['swap-off'],inactive:['swap-on','swap-remove'],absent:['swap-prepare']};
 function resetSwap(keepSize=false){
  swapState=null;swapNote.textContent='';swapNote.classList.remove('note');
  if(!keepSize)size.selectedIndex=0;
 }
 function updateSwap(){
  swapInfo.hidden=!canInspect();
  const known=swapState==='active'||swapState==='inactive';
  size.disabled=!!pending||known;
  for(const [op,el] of Object.entries(buttons)){
   if(groupOf(op)==='swap')el.disabled=!!pending||!!swapState&&!allowedSwap[swapState].includes(op);
  }
  if(groupOf(action)==='swap'){
   hint.textContent=known&&action==='swap-off'?'关闭前，请确保路由器可用内存超过 '+(Number(size.value)+64)+' MiB。可点「读取状态」查看。':
    known&&action==='swap-on'?'内存够用时建议保持关闭。开启后路由器可临时借用 U 盘，期间严禁拔盘。':options[action][2];
  }
 }
 function displaySwap({state,sizeMiB}){
  if(!canInspect()||typeof state!=='string'||!Object.hasOwn(allowedSwap,state)||
     (state==='absent'?sizeMiB!==0:!swapSizes.includes(sizeMiB)))throw Error();
  swapState=state;
  if(state!=='absent')size.value=String(sizeMiB);
  if(!allowedSwap[state].includes(action))choose(allowedSwap[state][0]);
  const summary=state==='active'?sizeMiB+' MiB 正在使用，严禁拔盘。要停用，请点「确认关闭虚拟内存」。':
   state==='inactive'?sizeMiB+' MiB 文件已创建，当前未开启。可按需开启或删除。拔盘前仍须确认其他读写已结束，再安全移除。':
   '未找到虚拟内存文件。这只 U 盘可能仍在读写，请勿直接拔盘。';
  swapNote.textContent=selected.label+' · '+summary;
  swapNote.classList.toggle('note',state==='active');
 }
 const canImport=()=>!closed&&selected&&!manualMode&&action==='ddns-install'&&canInstallDdnsUsb()&&
  device.volumePicker===true&&device.volumeDdnsImport===true&&device.ddnsGo.upload===true;
 function sourceState(){
  updateSwap();
  source.hidden=!canImport();fileBox.hidden=source.hidden||!usingFile;
  online.setAttribute('aria-pressed',String(!usingFile));local.setAttribute('aria-pressed',String(usingFile));
  browse.disabled=!!pending||!window.crypto?.subtle;
  if(action==='ddns-install'){
   hint.textContent=usingFile?'首次安装先准备文件夹。选择官方压缩包 ddns-go_6.18.2_linux_arm64.tar.gz 或解压出的 ddns-go。请停止服务，U 盘至少留出 75 MiB。':options[action][2];
   execute.textContent=usingFile?'上传并安装到 U 盘':'确认安装到 U 盘';
  }
  execute.disabled=!!pending||(canInspect()&&!swapState)||(usingFile&&(!binary||!canImport()));
 }
 function setSource(value){
  if(pending||!canImport()||usingFile===value)return;
  usingFile=value;binary=null;manage.hidden=true;sourceState();
  report(value&&!window.crypto?.subtle?'当前浏览器无法检查安装包，请使用支持文件校验的浏览器。':'');
 }
 function setPending(controller){
  pending=controller;
  const controls=[...inputs,...Object.values(buttons),...Object.values(groupButtons),...drives.children,manual,discover,candidates,register,size,diagnostic,inspect,internal,refresh,execute,toggle,prepare,manage,online,local,input];
  controls.forEach(el=>el.disabled=!!pending);
  sourceState();
 }
 input.onchange=async()=>{
  const file=input.files[0];input.value='';
  if(!file||!canImport()||!modal.open||!usingFile||browse.disabled||pending)return;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),45000);
  binary=null;manage.hidden=true;setPending(controller);
  try{
   const bytes=await readDdnsFile(file,true,report);
   if(!bytes||!canImport())return;
   if(controller.signal.aborted)return report('校验超时，请重新选择文件。');
   binary=bytes;
   report('程序校验通过，尚未上传。请确认安装到 '+selected.label+'。',false);
  }catch(e){report('无法完成校验，请重新选择安装包。')}
  finally{clearTimeout(timer);setPending(null)}
 };
 function forget(){
  selected=null;candidate=null;expires=0;usingFile=false;binary=null;resetSwap();sourceState();
  registration.hidden=true;targetDisk.textContent='';newDisk.hidden=!setup||manualMode;
  tasks.hidden=!manualMode;drives.replaceChildren();found.textContent=initial;
  result.classList.remove('note');
  title.hidden=false;manual.hidden=!picker;step.textContent=manualMode?'2　选择操作':'路由器内存';
  result.textContent='';wipe();
 }
 function setManual(value){
  if(pending)return;
  manualMode=value;
  forget();search.hidden=value;fields.hidden=!value;
  manual.textContent=value?'返回选择 U 盘':'高级 · 手动填写';
  manual.setAttribute('aria-expanded',String(value));
  report('');manage.hidden=true;
 }
 function expired(){
  if(performance.now()<expires)return false;
  forget();result.classList.add('note');result.textContent='列表已过期。'+repeat;
  return true;
 }
 function listDrives(items,blank){
  if(!Array.isArray(items)||items.length>8)throw Error();
  for(const item of items){
   if(!item||typeof item.label!=='string'||!valid.test(item.label)||
      typeof item.device!=='string'||!validDevice(item.device)||
      !Number.isSafeInteger(item.freeKiB)||item.freeKiB<0)throw Error();
   if(blank){
    if('marker' in item||!Number.isSafeInteger(item.mountId)||item.mountId<1||item.mountId>4294967295)throw Error();
   }else if('mountId' in item||typeof item.marker!=='string'||item.marker.length<16||!valid.test(item.marker))throw Error();
  }
  for(const key of ['device','label',blank?'mountId':'marker'])
   if(new Set(items.map(item=>item[key])).size!==items.length)throw Error();
  if(blank){
   found.textContent='已登记过？点「查找 U 盘」。';
   result.textContent=items.length?'核对盘名和剩余空间，在查找开始后 60 秒内登记。无法分辨时请取消。':'未找到可登记的空盘。已登记请点「查找 U 盘」。新盘请按首次使用指南检查，别为此删除资料。';
  }else{
   found.textContent=items.length?'请核对盘名和核对码（标识末四位），只选自己的专用盘。':'未找到已登记的 U 盘。';
   result.textContent=items.length?'':setup?'请检查路由器能否识别 U 盘。第一次使用请先看首次使用指南，再点「准备新 U 盘」。':'请按首次使用指南检查连接。只有记下完整标识后，才能用高级选项手动填写。';
  }
  for(const item of items){
   const drive=button(drives,'',()=>{
    if(blank){
     if(expired())return;
     candidate=item;
     for(const choice of drives.children)choice.setAttribute('aria-pressed',String(choice===drive));
     targetDisk.textContent='已选 '+item.label+' · 可用 '+free(item)+'。登记只会在这只 U 盘上新建一个识别文件。';
     registration.hidden=false;
     return;
    }
    selected=item;tasks.hidden=false;step.textContent='2　选择操作';sourceState();
    title.hidden=true;manual.hidden=true;newDisk.hidden=true;drives.replaceChildren();
    found.replaceChildren();
    add(found,'b','✓ '+item.label);
    add(found,'span',identity(item));
    discover.focus();
    report('');manage.hidden=true;
   });
   add(drive,'b',item.label);
   add(drive,'small','可用 '+free(item));
   if(blank){
    drive.setAttribute('aria-pressed','false');
    add(drive,'small','空盘 · 未登记');
   }else add(drive,'small','核对码 '+item.marker.slice(-4));
  }
 }
 closeVolume=()=>{closed=true;pending?.abort();forget()};
 function show(usb){
  for(const el of [...disk,toggle,toggle.previousElementSibling])el.hidden=usb;
  internal.setAttribute('aria-pressed',String(!usb));external.setAttribute('aria-pressed',String(usb));
  box.hidden=!usb;
  if(!usb){setManual(!picker);stats.hidden=true}
 }
 function report(text,warn=true){
  message.classList.toggle('note',warn);message.textContent=text;
 }
 function choose(op){
  if(groupOf(op)!=='swap')resetSwap();
  else if(swapState&&!allowedSwap[swapState].includes(op))op=allowedSwap[swapState][0];
  action=op;usingFile=false;binary=null;
  const key=groupOf(op),swap=key==='swap',ddns=key==='ddns';
  actions.dataset.group=key;
  for(const [k,el] of Object.entries(groupButtons))el.setAttribute('aria-pressed',String(k===key));
  for(const [k,el] of Object.entries(buttons)){
   el.hidden=groupOf(k)!==key;el.setAttribute('aria-pressed',String(k===op));
  }
  guide.hidden=!ddns;
  diagnostic.parentElement.hidden=key!=='diag';
  prepare.hidden=!['ddns-install','ddns-export','diag-export'].includes(op);
  manage.hidden=true;
  plugin.parentElement.hidden=key!=='folder';size.parentElement.hidden=!swap;
  hint.textContent=options[op][2]+(['check','prepare'].includes(op)?' 至少需要 72 MiB 可用空间，其中 64 MiB 留作备用。':'');
  risk.textContent=key==='diag'?'请核对盘名和核对码。读写期间或开启虚拟内存后严禁拔盘。':swap?'密码可能以明文保存在 U 盘上。使用中严禁拔盘，拔盘或断电都可能导致路由器卡死、数据损坏。':'请先备份。换盘后请重新核对盘名和核对码。';
  execute.textContent='确认'+options[op][0];execute.className=['remove-empty','swap-remove','ddns-remove','diag-remove'].includes(op)?'dangerGS':'primaryGS';
  sourceState();report('');
 }
 const shortcut=['ddns-install','ddns-start'].includes(usbAction)&&Object.hasOwn(options,usbAction);
 const diagShortcut=buttons['diag-check']&&Object.hasOwn(names,usbAction);
 if(diagShortcut)diagnostic.value=usbAction;
 choose(diagShortcut?'diag-check':shortcut?usbAction:buttons['ddns-install']?'ddns-install':buttons['ddns-check']?'ddns-check':'swap-prepare');
 setManual(!picker);show(shortcut||diagShortcut);
 const unknown='结果未确认。请勿拔盘或重复操作。先检查 U 盘、服务和虚拟内存状态。';
 const failures={
  busy:'已有操作正在执行。请等它结束，先核对结果再继续。',not_empty:'文件夹里还有内容，未删除。请先备份并核对文件。',
  denied:'检查未通过。请确认选对了 U 盘、空间足够且能写入。换盘后请重新查找。',usage:'请重新核对所选 U 盘和填写的内容。',
  unavailable:'路由器暂时无法确认状态。请勿拔盘，稍后重新读取状态。',active:'虚拟内存仍在使用，严禁拔盘。请先关闭，再确认状态。',
  low_memory:'可用内存不足。请勿拔盘，先停用闲置插件，再点「读取状态」。',swap_failed:'虚拟内存操作失败。请勿拔盘，先点「读取状态」核对。',
  download:'官方压缩包下载或校验失败。请检查路由器的网络和时间。如有「本地安装包」选项，可改用已下载的官方包。',
  timeout:'设备操作超时。'+unknown,uncertain:unknown
 };
 async function submit(op){
  if(pending||closed||!modal.open||box.hidden||location.protocol!=='https:'||device?.volumeControl!==true)return;
  const blank=op==='candidates',registering=op==='register',inspecting=op==='swap-info';
  const statusOnly=op==='status',searching=op==='devices'||blank,swap=op.startsWith('swap-'),ddns=op.startsWith('ddns-');
  const preparing=op==='prepare'&&['ddns-install','ddns-export'].includes(action);
  const diagPreparing=op==='prepare'&&action==='diag-export';
  const diag=op.startsWith('diag-')||diagPreparing;
  if(diag&&(device.volumeDiagnostics!==true||!Object.hasOwn(names,diagnostic.value)))return;
  let parameter,body='volume:'+op;
  if((blank||registering)&&(!setup||device.volumeSetup!==true))return;
  if(searching||registering){
   if(manualMode||device.volumePicker!==true)return;
   if(registering){
    if(!candidate||selected||expired())return;
    const target='U 盘 '+candidate.label+' · 可用 '+free(candidate);
    if(!confirm('登记这只 U 盘？\n'+target+'\n请核对盘名和容量。只会新建一个识别文件，不格式化，不更改权限。\n提交后请勿拔盘，关闭窗口不会取消操作。'))return;
    if(expired())return;
    body+=' '+candidate.label+' '+candidate.device+' '+candidate.mountId;
   }
   forget();
   if(blank)expires=performance.now()+60000;
  }else if(inspecting){
   if(!canInspect())return;
   body+=' '+selected.label+' '+selected.device+' '+selected.marker;
   resetSwap();swapNote.textContent='正在检查，请勿拔盘…';report('');
  }else if(!statusOnly){
   if(swap&&canInspect()&&!swapState){inspect.focus();return}
   if(swap&&swapState&&!allowedSwap[swapState].includes(op))return;
   if(!Object.hasOwn(options,op)||((ddns||preparing)&&device.volumeDdns!==true)||(op==='ddns-install'&&!canInstallDdnsUsb()))return;
   if(!manualMode&&(!selected||device.volumePicker!==true)){
    discover.focus();return report('请先查找并选择 U 盘。');
   }
   const disk=manualMode?{label:label.value,device:number.value,marker:marker.value}:selected;
   if(!valid.test(disk.label))return report('请填卷名，不含路径。首位为字母或数字，只用英文、数字、下划线和连字符，最多 64 位。');
   if(!validDevice(disk.device))return report('请核对设备号，例如 8:1，数字不可带前导零。');
   if(!valid.test(disk.marker)||disk.marker.length<16)return report('卷标识应为 16–64 位，字符规则与卷名相同。');
   parameter=diag?diagnostic.value:ddns||preparing?'ddns-go':swap?size.value:plugin.value;
   if(!swap&&(!valid.test(parameter)||parameter==='gs7-swap'))return report('请填写有效插件 ID，不能使用保留名 gs7-swap。');
   const target='U 盘 '+disk.label+(manualMode?' · 设备号 '+disk.device:' · '+identity(disk))+' · '+(diag?names[parameter]:swap?parameter+' MiB':ddns||preparing?'DDNS-Go':'插件 ID '+parameter);
   if(op==='ddns-install'&&usingFile){
    if(!canImport()||!binary)return;
    if(!confirm('上传并安装 DDNS-Go v6.18.2？\n'+target+'\n使用刚才校验通过的本地文件。不会覆盖已有程序，不会自动启动或更新域名。安装期间请勿拔盘。'))return;
    const bytes=binary;binary=null;manage.hidden=true;
    setPending(new AbortController());
    try{
     await sendDdnsFile({bytes,disk,pending,progress,report,live:()=>modal.open&&canImport()&&selected===disk,
      installed:()=>{
       manage.hidden=false;rememberDdns(null,true);
       report('已安装到 U 盘 '+disk.label+'，尚未启动。请到 DDNS-Go 服务页确认设置，再从 U 盘启动。',false);
      }});
    }finally{setPending(null)}
    return;
   }
   const description=diagPreparing?'只准备所选插件的文件夹，不复制或运行。':preparing?'只创建 DDNS-Go 文件夹，不安装或运行程序。':hint.textContent;
   if(!confirm(options[op][0]+'？\n'+target+'\n'+description+'\n'+risk.textContent+'\n关闭弹窗只会停止查询，已提交的操作仍可能继续。'))return;
   body+=' '+disk.label+' '+disk.device+' '+disk.marker+' '+parameter;
   if(swap)resetSwap(true);
  }
  const controller=new AbortController(),signal=controller.signal;
  setPending(controller);
  const installing=op==='ddns-install';
  const timer=setTimeout(()=>controller.abort(),installing?105000:40000);
  if(!statusOnly)manage.hidden=true;
  if(registering){found.textContent='正在登记，请勿拔盘…';newDisk.hidden=true}
  else if(searching){found.textContent=blank?'正在查找可登记的空盘…':'正在查找 U 盘…';report('')}
  else if(statusOnly){stats.hidden=false;stats.replaceChildren();add(stats,'small','正在读取全系统状态…')}
  else if(!inspecting)report('已提交，正在查询。关窗不会取消操作。',false);
  try{
   if(statusOnly){
    const info=await postCenter(body,signal);
    if(!closed)snapshot(info);
    return;
   }
   if(op==='ddns-start')rememberDdns(null);
   const start=postCenter(body,signal);
   body='';wipe();
   if(swap&&!inspecting)stats.hidden=true;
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
    const answer=await postCenter('volume:poll '+jobId,signal);
    if(answer.state==='running')continue;
    if(selected&&!manualMode&&answer.state==='failed'&&answer.error==='denied'){
     forget();manage.hidden=true;stats.hidden=true;newDisk.hidden=true;
     result.classList.add('note');
     result.textContent='暂时无法使用这只 U 盘，已取消选择。请勿拔盘。先检查连接和剩余空间，再点「查找 U 盘」重新选择。内置功能仍可使用。';
     return;
    }
    if(inspecting)return displaySwap(answer);
    if(searching){
     if(answer.state!=='ready')throw Error();
     return listDrives(answer.devices,blank);
    }
    if(registering){
     if(answer.state==='ready'){
      found.textContent='已登记。请重新查找 U 盘。';
      result.textContent='请核对盘名和剩余空间，记下核对码，方便下次选盘。';
      return;
     }
     if(answer.state==='failed'&&['denied','busy','not_empty'].includes(answer.error)){
      forget();result.classList.add('note');
      result.textContent='未能登记。请按首次使用指南确认 U 盘已连接且为空。'+repeat;
      return;
     }
     throw Error();
    }
    if(answer.state==='failed')return report(Object.hasOwn(failures,answer.error)?failures[answer.error]:unknown);
    if(answer.state!==options[op][1])throw Error();
    if(ddns&&canManageDdns()){
     if(installing)manage.hidden=false;
     rememberDdns(op==='ddns-start'?true:op==='ddns-check'?ddnsRunning:null,op!=='ddns-remove');
    }
    if(op==='diag-run'){
     let display;
     if(canPrefer())try{display=await preferences('status',signal)}catch{}
     if(closed)return;
     if(parameter==='uptime')return report('已连续运行 '+elapsedText(answer.uptimeSeconds,display?.uptime.format==='compact'),false);
     const m=answer.memory;
     if(!Array.isArray(m)||m.length!==4||m.some(n=>!Number.isSafeInteger(n)||n<0)||!m[0]||m[1]>m[0]||m[3]>m[2])throw Error();
     const unit=n=>display?.memcheck.unit==='GiB'?(n/1048576).toFixed(3)+' GiB':(n/1024).toFixed(1)+' MiB';
     return report('可用内存 '+unit(m[1])+' / '+unit(m[0])+'。'+(m[2]?'可用虚拟内存 '+unit(m[3])+' / '+unit(m[2])+'。':'未开启虚拟内存。'),false);
    }
    if(preparing||diagPreparing){
     if(usingFile&&!binary)return report('文件夹已就绪。请选择安装包。',false);
     return report('文件夹已就绪。'+(manualMode?'请重新填写卷信息，再':'请')+'点击「'+execute.textContent+'」。',false);
    }
    return report(options[op][3],false);
   }
  }catch(e){
   if(!closed){
    if(inspecting){
     resetSwap();swapNote.classList.add('note');
     swapNote.textContent=(signal.aborted?'检查超时。':'未能确认这只 U 盘的状态。')+'请勿拔盘或猜测大小，稍后点「检查这只 U 盘」重试。';
    }else if(registering&&e?.registrationRejected){
     forget();result.classList.add('note');result.textContent='登记请求被拒绝。'+repeat;
    }else if(registering){
     forget();newDisk.hidden=true;result.classList.add('note');
     result.textContent=(signal.aborted?'查询超时。':'')+uncertain;
    }else if(searching){forget();found.textContent=signal.aborted?'查找超时，请检查连接后重试。':'未能读取 U 盘，请检查连接后重试。'}
    else if(statusOnly){stats.replaceChildren();add(stats,'small','无法读取全系统状态。')}
    else report((signal.aborted?'查询超时。':'')+unknown);
   }
  }finally{
   clearTimeout(timer);setPending(null);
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
 $('preferencesToolGS').hidden=!canPrefer();$('preferencesOpenGS').disabled=updating;
 $('dailyToolGS').hidden=device?.dailyCheck!==true||location.protocol!=='https:';
 $('dailyOpenGS').disabled=updating;
 const uptime=uptimeState();
 $('uptimeOfferGS').hidden=$('uptimeToolGS').hidden=!uptime;
 $('uptimeInfoGS').disabled=$('uptimeMarketGS').disabled=$('uptimeOpenGS').disabled=updating;
 $('uptimeMarketGS').textContent=uptime==='absent'?'查看安装方式':'管理插件';
 if(uptime&&uptime!=='absent')items.push(uptimePlugin);
 if(!canManageDdns()){ddnsRunning=null;ddnsUsbSeen=false}
 else if(['present','invalid'].includes(device.ddnsGo.state)||ddnsUsbSeen||ddnsRunning===true)items.push(ddnsPlugin);
 items.push(...state.plugins);
 $('memStateGS').textContent=({absent:'未安装',installed:'已安装',invalid:'校验异常'})[mode]||'状态未知';
 $('installGS').textContent=mode==='installed'?'运行诊断':mode==='invalid'?'查看异常':retryPackage==='install'?'重试安装':'安装到设备';
 $('memDetailGS').disabled=$('memManageGS').disabled=updating;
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
  const on=status(p),custom=state.plugins.includes(p),desc=p===ddnsPlugin?'动态域名':p===memcheck?'交换空间':p===uptimePlugin?'开机时长':custom?p.metrics.map(m=>titles[m]).join(' · '):cards[p.id];
  if((active!==null&&active!==on)||!(p.name+' '+p.id+' '+desc).toLowerCase().includes(query))continue;
  if(custom&&!panelHeading){add(list,'div','浏览器面板','sectionGS');panelHeading=true}
  const box=button(list,'',p===ddnsPlugin?()=>showDdnsCheck():p===memcheck?()=>memoryDetails():p===uptimePlugin?showUptime:()=>showPlugin(p));box.className='tileGS';box.dataset.id=p.id;
  box.setAttribute('aria-haspopup','dialog');box.disabled=updating&&!custom;
  icon(box,p);
  if(p===ddnsPlugin){
   box.dataset.device=p.id;
   add(box,'span',p.name,'titleGS');
   const source=device.ddnsGo.state==='invalid'?'内置程序异常':device.ddnsGo.state==='absent'&&ddnsUsbSeen?'U 盘':'动态域名';
   add(box,'small',source+' · '+(on===null?'待确认':on?'上次运行中':'上次已停用'));
   add(box,'span','管理','launch');continue;
  }
  const indicator=add(box,'span','',on?'flag onGS':'flag');
  if(p===memcheck||p===uptimePlugin){
   box.dataset.device=p.id;
   indicator.title=on?'已安装':'校验异常';
   add(box,'span',p.name,'titleGS');add(box,'small',on?'设备插件 · v'+(p===memcheck?memoryVersion():device.uptimeVersion):'校验异常');
   add(box,'span','管理','launch');continue;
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
  record('已导出个人面板');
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
 $('pluginHintGS').textContent=installed?'检查可用内存，完成后自动退出。卸载后，其他人也无法使用这个插件。':
  invalid?'插件暂时无法运行。请点「在线修复」，或选择已下载的修复包。':
  absent?'要离线安装，请选择内存诊断 v'+memcheck.version+' 的安装包，无需解压。':
  device?'写入结果待确认，请点击「刷新校验」查看当前版本。':'请检查登录状态并刷新校验。';
 $('onlineRepairGS').textContent=retryPackage==='repair'?'重试在线修复':'在线修复';
 $('onlineRepairGS').hidden=!invalid;
 $('onlineRepairGS').disabled=updating||!invalid;
 const upgrade=installed&&device.memcheckVersion==='1.0';
 const rollback=installed&&device.memcheckVersion==='1.1'&&device.memcheckRollback===1;
 if(upgrade)$('pluginHintGS').textContent='新版修复了部分路由器无法显示内存信息的问题。更新后仍可换回旧版。';
 $('upgradeGS').hidden=!upgrade;$('upgradeGS').disabled=updating||!upgrade;
 $('rollbackGS').hidden=!rollback;$('rollbackGS').disabled=updating||!rollback;
 $('chooseGS').hidden=!absent&&!invalid&&!upgrade;
 $('chooseGS').disabled=updating||$('chooseGS').hidden;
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
 const activity=add(section,'p','正在检查服务状态…');activity.id='ddnsActivityGS';
 const activities=['等待首次更新','正在等待联网','无法获取公网地址，请检查网络','更新失败，请检查域名和令牌权限','公网地址没有变化','DDNS-Go 报告更新成功'];
 const staged=device?.ddnsGo?.state==='present';
 const external=canInstallDdnsUsb()&&device.ddnsGo.state==='absent';
 if(external&&!device.enabled.storage)add(section,'p','使用 U 盘时请先启用「存储空间」。配置可单独保存到路由器。');
 else if(!staged&&!external&&device?.volumeDdns===true)add(section,'p','当前版本需要先装到路由器才能保存配置。U 盘上启动的服务也可在此停止。','note');
 else if(!staged&&!external)add(section,'p',onWritable?'请先安装，再填写域名。':'请先按使用指南完成离线安装。','note');
 const actions=add(section,'div','','row');
 const refresh=button(actions,'检查状态',()=>operate('status'));
 const start=button(actions,'启动',()=>operate('start'));
 start.hidden=external&&device.enabled.storage;
 const usbStart=external&&device.enabled.storage&&button(actions,'从 U 盘启动…',()=>openDdnsUsb('ddns-start'));
 if(usbStart)usbStart.id='ddnsUsbStartGS';
 const stop=button(actions,'停止',()=>operate('stop'));
 const message=add(section,'output','','note');message.id='ddnsMessageGS';message.setAttribute('role','status');
 const bootAvailable=device?.ddnsAuto===true&&staged;
 const boot=add(section,'div','','row');boot.hidden=!bootAvailable;
 const bootInfo=add(boot,'small','正在读取开机设置…');bootInfo.id='ddnsBootInfoGS';
 const bootToggle=button(boot,'检查开机设置',()=>setBoot());
 bootToggle.id='ddnsBootGS';bootToggle.disabled=true;
 let bootEnabled=null;
 async function loadBoot(op='status'){
  if(!bootAvailable||closed)return;
  const c=new AbortController(),cancel=()=>c.abort(),timer=setTimeout(cancel,8000);
  abort.signal.addEventListener('abort',cancel);
  try{
   const r=await postCenter('ddns:auto-'+op,c.signal);
   if(closed)return;
   if(typeof r.autoEnabled!=='boolean'||op!=='status'&&r.autoEnabled!==(op==='enable'))throw Error();
   bootEnabled=r.autoEnabled;
   bootInfo.textContent=bootEnabled?'已开启。下次重启后，路由器联网且时间校准后会尝试启动内置程序。手动停止仅对本次开机有效。':
    '默认关闭。使用内置程序并保存域名设置后，可选择下次开机自动启动。';
   bootToggle.textContent=bootEnabled?'关闭开机自启':'开启开机自启';
   if(op!=='status')record(bootEnabled?'已开启域名更新服务自启':'已关闭域名更新服务自启');
  }catch(e){
   if(!closed){
    bootEnabled=null;bootInfo.textContent='无法确认开机设置，请重新检查。';
    bootToggle.textContent='检查开机设置';
   }
  }finally{clearTimeout(timer);abort.signal.removeEventListener('abort',cancel)}
 }
 async function setBoot(){
  if(closed||busy||bootToggle.disabled)return;
  if(bootEnabled===false&&!confirm('开启 DDNS-Go 开机自启？下次路由器开机至少一分钟、联网且时间校准后，后台会尝试启动内置程序并更新已保存的域名。需要保持 HTTPS 管理服务开启。现在不会启动。'))return;
  stopRefresh();busy=true;controls();
  try{await loadBoot(bootEnabled===null?'status':bootEnabled?'disable':'enable')}
  finally{busy=false;controls();schedule()}
 }
 const form=add(section,'div','','ddnsEditGS');form.hidden=!staged&&!external;
 const formTitle=add(form,'h3','设置域名');
 const domainHelp=add(form,'p','请先注册自己的域名，再选择管理域名解析的服务商。比如已注册 example.com，这里可填 home.example.com。');
 domainHelp.id='ddnsDomainHelpGS';
 const fields=add(form,'div','','ddnsFields');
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
 const domain=field('完整域名','ddnsDomainGS');domain.placeholder='home.example.com';
 domain.setAttribute('aria-describedby',domainHelp.id);
 const id=field('DNSPod ID','ddnsIdGS');id.inputMode='numeric';
 const secret=field('API 令牌（密钥）','ddnsSecretGS','password');
 const tokenHelp=add(form,'p');tokenHelp.id='ddnsTokenHelpGS';
 for(const el of [id,secret])el.setAttribute('aria-describedby',tokenHelp.id);
 add(form,'small','请勿填写登录密码。令牌以明文保存在路由器上，请保管好备份。已保存的域名和令牌不会显示，修改时需重新填写。');
 const wipe=()=>{id.value='';secret.value=''};
 provider.onchange=()=>{
  wipe();
  const pod=provider.value==='dnspod';id.parentElement.hidden=!pod;
  secret.placeholder=pod?'32 位 DNSPod Token':'40 位 Cloudflare API Token';
  tokenHelp.textContent=pod?'在 DNSPod 控制台的「API 密钥」中创建 DNSPod Token，分别填入数字 ID 和 32 位令牌。':
   '在 Cloudflare「个人资料」的「API 令牌」中创建令牌。仅为这个域名所在的区域授权读取区域和编辑 DNS 记录。';
 };
 provider.onchange();
 const settings=add(section,'div','','row ddnsEditGS');
 const save=button(settings,'保存配置',configure);save.className='primaryGS';save.hidden=form.hidden;
 const clear=button(settings,'清除配置',()=>operate('clear'));clear.className='dangerGS';
 let busy=false,current,config,closed=false,background,next;
 const abort=new AbortController();
 function stopRefresh(){
  clearTimeout(next);background?.abort();background=null;
 }
 closeDdns=()=>{closed=true;stopRefresh();wipe();domain.value='';abort.abort()};
 const controls=()=>{
  const writable=!busy&&['stopped','cleared','configured'].includes(current);
  for(const el of [provider,domain,id,secret,save])el.disabled=!writable||(!staged&&!external);
  const canStart=writable&&config!=='missing'&&config!=='invalid';
  clear.disabled=!writable||config==='missing';
  start.disabled=!canStart||device?.ddnsGo?.state!=='present';
  if(usbStart)usbStart.disabled=!canStart;
  stop.disabled=busy||current!=='running';
  bootToggle.disabled=!bootAvailable||busy||bootEnabled===false&&!(config==='ready'||current==='running');
  refresh.disabled=busy;
  onWritable?.(writable,!busy&&current==='running');
 };
 function configure(){
  const host=domain.value,labels=host.split('.'),pod=provider.value==='dnspod';
  if(host.length>253||labels.length<2||!/^[a-z]{2,63}$/.test(labels.at(-1))||
     !labels.every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x))){
   message.textContent='请填写小写域名，例如 home.example.com。去掉 https://、斜杠和星号。';domain.focus();return;
  }
  if(pod&&!/^[1-9][0-9]{0,9}$/.test(id.value)){
   message.textContent='DNSPod ID 需要 1 至 10 位数字，首位不能为零。';id.focus();return;
  }
  if(!(pod?/^[a-zA-Z0-9]{32}$/:/^[a-zA-Z0-9_-]{40}$/).test(secret.value)){
   message.textContent=pod?'请核对 DNSPod 的 32 位令牌，仅含字母和数字。':'请核对 Cloudflare 的 40 位 API 令牌。';secret.focus();return;
  }
  if(!confirm('保存到路由器并覆盖原有域名设置和令牌？保存后需手动启动，才会更新域名。修改配置会关闭开机自启。'))return;
  const dns=pod?{name:'dnspod',id:id.value,secret:secret.value}:{name:'cloudflare',secret:secret.value};
  wipe();
  const ipv4={enable:true,gettype:'url',url:'https://api.ipify.org',domains:[host]};
  operate('configure','\n'+JSON.stringify({dnsconf:[{ipv4,ipv6:{enable:false},dns}],notallowwanaccess:true})+'\n');
 }
 const names={running:'服务运行中',stopped:'服务已停止',configured:'已保存配置，尚未启动',cleared:'已清除配置',queued:'请求已排队，正在检查状态…'};
 async function request(payload,controller=new AbortController()){
  const cancel=()=>controller.abort(),timer=setTimeout(cancel,8000);
  abort.signal.addEventListener('abort',cancel);
  try{
   const info=await postCenter('ddns:'+payload,controller.signal);
   if(info.dnsVerified!==false||typeof info.state!=='string'||!Object.hasOwn(names,info.state))throw Error();
   if(info.startSource!==undefined||info.retries!==undefined||info.exitReason!==undefined){
    if(!['manual','auto'].includes(info.startSource)||!Number.isInteger(info.retries)||info.retries<0||info.retries>2||
       !(info.state==='running'&&info.exitReason===undefined||info.state==='stopped'&&info.exitReason==='exhausted'))throw Error();
   }
   if(info.state==='stopped'&&info.settings!==undefined&&!['ready','missing','invalid'].includes(info.settings))throw Error();
   return info;
  }finally{clearTimeout(timer);abort.signal.removeEventListener('abort',cancel)}
 }
 function display(info,op){
  current=info.state;
  rememberDdns(current==='queued'?null:current==='running');
  box.classList.toggle('ddnsRunningGS',current==='running');
  config=current==='configured'?'ready':current==='cleared'?'missing':current==='stopped'?info.settings:undefined;
  status.textContent=current==='queued'?'请求尚未完成，请稍后检查状态。':names[current];
  formTitle.textContent=config==='ready'?'修改域名设置':'设置域名';
  const origin=info.startSource==='auto'?'开机自动启动':info.startSource==='manual'?'手动启动':'';
  const retries=info.retries?'已重试 '+info.retries+' 次。':'';
  activity.classList.toggle('note',config==='invalid'||info.exitReason==='exhausted');
  if(current==='running'){
   const detail=Number.isInteger(info.activity)?activities[info.activity]:null;
   const when=Number.isSafeInteger(info.lastSuccess)&&info.lastSuccess>0?'上次提交成功 '+new Date(info.lastSuccess*1000).toLocaleString('zh-CN')+'。':'';
   activity.textContent=(origin?origin+'。':'')+retries+(detail?detail+'。':'')+when+'请到服务商确认域名是否生效。此页每 10 秒刷新状态。关闭窗口后仍会更新。点「停止」可暂停更新并修改设置，已有解析记录会保留。';
  }else if(info.exitReason==='exhausted'){
   activity.textContent='上次'+origin+'后程序异常退出，'+retries+'已停止自动重试。请检查程序和网络，再手动启动。已有解析记录会保留。';
  }else if(current==='cleared')activity.textContent='路由器上的域名设置和令牌已删除。服务商处的解析记录仍然保留。';
  else if(current==='queued')activity.textContent='';
  else if(config==='missing')activity.textContent=form.hidden?'请先安装程序，再填写域名和令牌。':'请先填写域名和令牌，保存配置后再启动。';
  else if(config==='invalid')activity.textContent='已保存的设置无法使用。请重新填写并保存，或清除配置。';
  else if(config==='ready'){
   const launch=staged?'点「启动」后，域名会跟随家里的公网地址变化。':usbStart?'装好 U 盘程序后，点击「从 U 盘启动」。':'请先安装程序。';
   activity.textContent=(op==='stop'?'已停止更新，已有解析记录会保留。':'')+'设置已保存，无需重新填写。'+launch;
  }else activity.textContent=op==='stop'?'已停止更新，设置和已有解析记录都会保留。':staged?'首次使用请先保存配置。已有配置可直接启动。':external&&usbStart?'已装到 U 盘？保存配置后可从 U 盘启动。':'';
 }
 function schedule(){
  clearTimeout(next);
  if(!closed&&!busy&&current==='running')next=setTimeout(refreshActivity,10000);
 }
 async function refreshActivity(){
  if(closed||!modal.open||busy||!canManageDdns()||current!=='running')return;
  if(document.hidden)return schedule();
  const controller=new AbortController();
  background=controller;
  try{
   const info=await request('status',controller);
   if(background!==controller||closed||!modal.open||document.hidden)return;
   if(!['running','stopped'].includes(info.state))throw Error();
   if(info.state==='stopped')message.textContent='';
   display(info,'status');controls();
  }catch(e){
   if(background===controller&&!closed&&modal.open&&!document.hidden){
    rememberDdns(null);
    status.textContent='未能刷新，以下为上次状态。请点「检查状态」。';
   }
  }finally{
   if(background===controller){background=null;schedule()}
  }
 }
 async function operate(op,body=''){
  if(busy||closed||!canManageDdns())return;
  if(op==='clear'&&(clear.disabled||!confirm('删除路由器上的域名设置和令牌？服务商处的解析记录会保留。下次使用需重新填写。')))return;
  if(op==='start'&&(start.disabled||!confirm('确定启动 DDNS-Go？它会查询家里的公网 IPv4 地址，并让已保存的域名指向这个地址。本次启动不会改变开机设置。')))return;
  stopRefresh();busy=true;controls();message.textContent='';status.textContent='正在处理…';
  rememberDdns(null);
  try{
   let info=await request(op+body);body='';
   if(info.state==='queued'){
    status.textContent=names.queued;
    for(let attempt=0;attempt<4;attempt++){
     await new Promise(resolve=>setTimeout(resolve,750));
     if(closed||!modal.open||!canManageDdns())return;
     try{info=await request('status')}
     catch(error){if(closed||attempt===3)throw error;continue}
     if(info.state!=='queued'&&(op!=='start'||info.state==='running')&&(op!=='stop'||info.state==='stopped'))break;
    }
   }
   if(closed)return;
   display(info,op);
   if(['status','configure','clear'].includes(op))await loadBoot();
   if(op!=='status')record(({configured:'已保存域名设置',cleared:'已清除域名设置',running:'域名更新服务正在运行',stopped:'域名更新服务已停止'})[current]||'域名更新服务状态待确认');
   if(current==='queued'&&(op==='start'||op==='stop'))message.textContent=op==='start'?'启动请求仍在等待，请稍后检查状态，不要重复提交。':'停止请求仍在等待，请勿拔盘，稍后检查状态。';
   if(op==='start'&&current==='stopped')message.textContent='服务还未启动。请检查程序和域名设置，稍后点「检查状态」确认。';
   if(op==='stop'&&current==='running')message.textContent='服务仍在运行。请勿拔盘，稍后点「检查状态」确认是否已停止。';
   if(op==='clear'&&current==='cleared'){wipe();domain.value=''}
  }catch(e){
   current=null;status.textContent='状态待确认';activity.textContent='';
   const problem=op==='start'?'无法确认是否启动。':op==='stop'?'无法确认是否停止，请勿拔盘。':'未能确认操作结果。';
   message.textContent=problem+'请检查设备和登录状态，再点「检查状态」。';
  }finally{busy=false;controls();schedule()}
 }
 operate('status');
 return locked=>{if(locked)stopRefresh();busy=locked;controls();schedule()};
}
const ddnsFiles=[
  {name:'官方压缩包',size:4319464,digest:'98ab717c0519096f98dbca59f423092e038e4ced5d284d086438437c3b3a3173'},
  {name:'解压后的程序',size:10879138,digest:'0ca6d53041c715a2af858cd448b4f77a08e2e210bfdb44f7807253f27dc1861b'}
 ];
const ddnsUpgradeFiles=[
  {name:'6.18.3 官方压缩包',size:4325957,digest:'8438b1abdcec9e93d3ed1e226f23a34123e90d98148a0cdb8d47734a74ca945e'},
  {name:'6.18.3 解压后的程序',size:10879138,digest:'a42d770e977a312a5c07fcef681bfd24a84ecf3f0124c62f993f8d4debb0886e'}
 ];
async function readDdnsFile(file,upload,report,files=ddnsFiles){
 async function matches(bytes,expected){
  if(bytes.byteLength!==expected.size)return false;
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(hash,n=>n.toString(16).padStart(2,'0')).join('')===expected.digest;
 }
 const expected=files.find(x=>x.size===file.size);
 if(!expected)return report('文件大小不符，请从「官方下载」重新获取安装包。');
 let bytes=new Uint8Array(await file.arrayBuffer());
 report('正在检查'+expected.name+'…',false);
 if(!await matches(bytes,expected))return report(expected.name+'校验失败，请从「官方下载」重新获取。');
 if(!upload)return report(expected.name+'校验通过。'+
   (expected===files[0]?'仅校验整包，未解压。':'仅校验所选程序。')+'未上传，未安装。',false);
 if(expected===files[0]){
  // Both pinned archives have ddns-go at byte 23552. Never follow archive paths.
  if(!window.DecompressionStream)return report('当前浏览器无法解压。请在本地解压后选择 ddns-go 程序。');
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const tar=await readBytes({body:stream},10904064);
  if(tar.length!==10904064)throw Error();
  bytes=tar.slice(23552,23552+files[1].size);
  if(!await matches(bytes,files[1]))return report('解压后的程序与官方版本不符，已拒绝安装。');
 }
 return bytes;
}
async function sendDdnsFile({remote,bytes,disk,pending,live,progress,report,installed,upgrade=false}){
 if(upgrade&&(disk||remote))throw Error();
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
   const command=upgrade?'ddns:begin-upgrade':disk?'ddns:begin-usb '+disk.label+' '+disk.device+' '+disk.marker:'ddns:begin';
   const begin=await postCenter(command,signal);
   if(begin.state!=='receiving'||!validId(begin.jobId))throw Error();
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
   report(upgrade?'正在校验并升级。关闭窗口只会停止查询。':'设备正在校验并安装。关闭窗口只会停止查询。',false);
   const accepted=await postCenter((disk?'ddns:commit-usb ':'ddns:commit ')+job,signal);
   if(accepted.state!=='running'||accepted.jobId!==undefined&&accepted.jobId!==job)throw Error();
  }
  while(live()&&!signal.aborted){
   await new Promise(resolve=>setTimeout(resolve,500));
   if(!live()||signal.aborted)throw Error();
   const status=await postCenter('ddns:poll '+job,signal);
   if(status.state==='running')continue;
   if(upgrade&&status.state!=='upgraded')throw Error();
   if(status.state==='failed'&&disk)return report('未能安装到 U 盘。请检查 U 盘连接和空间、安装文件夹及服务状态。已有程序不会被覆盖。');
   if(status.state==='failed')return report(remote?'在线安装失败。请点「官方下载」获取安装包，再点「选择本地安装包」。':'设备安装失败，请检查存储空间及服务状态。');
   if(!upgrade&&status.state!=='installed')throw Error();
   await installed();
   return;
  }
 }catch(e){
  if(job&&!committed){
   const cancel=new AbortController(),limit=setTimeout(()=>cancel.abort(),3000);
   try{await postCenter('ddns:abort '+job,cancel.signal)}catch(ignore){}
   finally{clearTimeout(limit)}
  }
  if(upgrade)throw e;
  if(committed&&disk)return report('安装结果未确认。请勿拔盘或重复提交，稍后选择「检查程序」确认。');
  report(committed?'安装结果未确认，请刷新状态，不要重复提交。':'上传中断，未提交安装。请核对设备状态后重新选择文件。');
 }finally{clearTimeout(timer);progress.hidden=true}
}
function showDdnsCheck(notice='',confirmed=''){
 resetDialog();
 const manage=canManageDdns();
 $('gsTitle').textContent=manage?'DDNS-Go · 服务管理':'DDNS-Go · 安装前检查';
 $('gsMeta').textContent='让域名跟随家里的公网地址变化';
 const box=add($('gsBody'),'div');box.id='ddnsCheckGS';
 const snapshot=device?.ddnsGo;
 const states={absent:'未安装到路由器',present:'已找到程序，启动时会校验',invalid:'程序文件异常',unknown:'状态未知'};
 const state=snapshot?.state;
 const free=snapshot?.freeKiB,required=snapshot?.requiredKiB;
 const kib=n=>n.toLocaleString('zh-CN')+' KiB';
 const mb=n=>n>0&&n<98?'不足 0.1 MB':(n*1024/1e6).toFixed(1)+' MB';
 const known=Number.isSafeInteger(free)&&free>=0,valid=Number.isSafeInteger(required)&&required>0;
 const upload=manage&&snapshot.upload===true;
 const usb=canInstallDdnsUsb()&&device.enabled.storage&&upload;
 const installed=state==='present'&&upload;
 const versions=installed&&device.ddnsVersions===true;
 let version=versions?confirmed:'';
 const legacy=()=>!versions||version==='version_old';
 const line=add(box,'div','','row');add(line,'small','路由器内置存储');
 add(line,'span',typeof state==='string'&&Object.hasOwn(states,state)?states[state]:'当前固件未提供状态');
 if(!installed)add(box,'p',known&&valid?(free>=required?'剩余 '+mb(free)+'，足够安装。':'内置空间不足，还差 '+mb(required-free)+'。'+(usb?'可以改装到 U 盘。':'')):'无法判断剩余空间，请刷新设备状态。');
 if(manage&&!upload)ddnsControls(box);
 const section=versions&&add(box,'section');
 const installBox=add(box,installed?'details':'div');installBox.id='ddnsInstallBoxGS';
 const summary=installed&&add(installBox,'summary','重新安装或卸载');
 const guidance=add(installBox,'div');
 if(upload){
  if(installed)add(guidance,'p',known&&valid?(free>=required?'内置空间足够重新安装。':'重新安装还需腾出 '+mb(required-free)+'。'):'无法判断内置空间，请刷新设备状态。');
  add(guidance,'p',usb&&device.volumeDdnsImport===true&&device.volumePicker===true?'要用本地安装包安装到 U 盘，请先点「安装到 U 盘…」，选盘后再选择文件。配置和令牌保留在路由器。':usb?'程序可安装到路由器或专用 U 盘。配置和令牌保存在路由器上。':'程序将安装到路由器。安装后请保存配置，手动启动。');
 }else add(installBox,'p','选择官方压缩包或解压后的程序，只在当前浏览器检查文件，不会上传或安装。');
 const input=add(installBox,'input');input.type='file';input.hidden=true;input.id='ddnsFileGS';
 const actions=add(installBox,'div','','linksGS');
 const online=upload&&snapshot.download===true&&button(actions,installed?'重新下载到路由器':'在线安装到路由器',()=>installFile(true));
 const toUsb=usb&&button(actions,'安装到 U 盘…',()=>openDdnsUsb('ddns-install'));
 if(toUsb)toUsb.id='ddnsUsbGS';
 const choose=button(actions,upload?'选择本地安装包':'选择文件检查',()=>input.click());
 const install=upload&&button(installBox,'上传并安装到路由器',()=>installFile(false));
 const remove=upload&&snapshot.remove===true&&installed&&button(installBox,'卸载内置程序',removeFile);
 if(remove){remove.id='ddnsRemoveGS';remove.className='dangerGS';remove.hidden=true}
 if(online){online.id='ddnsDownloadGS';if(!installed)online.className='primaryGS'}
 if(upload){install.id='ddnsInstallGS';install.className='primaryGS'}
 const progress=upload&&add(box,'progress');
 if(upload){progress.hidden=true;progress.setAttribute('aria-label','DDNS-Go 上传进度')}
 const result=add(box,'output');result.id='ddnsResultGS';result.setAttribute('role','status');
 const report=(message,warning=true)=>{
  result.textContent=message;result.classList.toggle('note',warning);
 };
 const files=ddnsFiles;
 let binary,upgradeBinary,pending,closed=false,writable=false,removing=false,running=false;
 const updateVersions=versions&&versionActions();
 const room=known&&valid&&free>=required;
 const live=()=>!closed&&modal.open&&canManageDdns()&&device.ddnsGo.upload===true;
 const controls=()=>{
  if(versions){
   updateVersions();
   summary.textContent=legacy()?'重新安装或卸载':usb?'U 盘安装与内置程序管理':'内置程序管理';
   guidance.hidden=choose.hidden=!legacy();
   if(online)online.hidden=!legacy();
   installBox.hidden=!legacy()&&!usb&&!(version&&remove);
  }
  choose.disabled=!!pending||!legacy()||!window.crypto?.subtle;
  if(upload){
   if(toUsb)toUsb.disabled=!!pending||!writable;
   if(online)online.disabled=!!pending||!writable||!room||!legacy();
   install.hidden=!binary||!legacy();
   install.disabled=!!pending||!binary||!writable||!room;
   if(remove){
    remove.hidden=(!writable||versions&&!version)&&!removing;
    remove.disabled=!!pending||!writable||versions&&!version;
   }
  }
 };
 const lock=upload&&ddnsControls(box,(value,active)=>{writable=value;running=active;controls()});
 const details=add(box,'details');details.id='ddnsDetailsGS';
 add(details,'summary','安装包与技术详情');
 add(details,'p','内置存储（JFFS）可用 / 所需：'+(known?kib(free):'未知')+' / '+(valid?kib(required):'未知')+'。');
 if(canInstallDdnsUsb())add(details,'p','使用 U 盘也需在路由器保留 4 MiB 供保存配置。U 盘须为已登记的 ext4 专用盘。');
 add(details,'p','DDNS-Go 通过 api.ipify.org 查询公网 IPv4，更新一条 A 记录。开机自启默认关闭。');
 add(details,'p',versions?'首次安装和 U 盘使用 6.18.2，内置升级使用 6.18.3。':'适用文件：ddns-go_6.18.2_linux_arm64.tar.gz 或解压后的 ddns-go。');
 for(const file of versions?[...files,...ddnsUpgradeFiles]:files){
  add(details,'p',file.name+' · '+file.size.toLocaleString('zh-CN')+' 字节 · SHA-256');
  add(details,'code',file.digest);
 }
 const links=add(box,'div','','linksGS');
 for(const [label,url] of [
  [versions?'6.18.2 安装包':'官方下载','https://github.com/jeessy2/ddns-go/releases/tag/v6.18.2'],
  ['使用指南','https://github.com/ZhiIsland/gs7-center/blob/main/handbook/guide.md#ddns-go']
 ]){
  const a=add(links,'a',label);a.href=url;a.target='_blank';a.rel='noopener noreferrer';
 }
 const closeService=closeDdns;
 closeDdns=()=>{closed=true;pending?.abort();upgradeBinary=binary=null;closeService?.()};
 controls();
 if(notice)report(notice,false);
 if(!window.crypto?.subtle)report('此页面无法检查本地安装包。请通过可信的 HTTPS 地址打开后台。');
 input.onchange=async()=>{
  const file=input.files[0];input.value='';
  if(file)await verifyFile(file);
 };
 async function verifyFile(file){
  if(closed||choose.disabled)return;
  upgradeBinary=binary=null;controls();
  pending=new AbortController();controls();
  const timer=setTimeout(()=>pending.abort(),45000);
  try{
   const bytes=await readDdnsFile(file,upload,report);
   if(!bytes)return;
   if(!live())return;
   if(pending.signal.aborted)return report('校验超时，请重新选择文件。');
   binary=bytes;
   report('程序校验通过，未上传。'+(!room?'请先确认路由器内置空间足够。':!writable?'请确认服务已停止。':'点击「上传并安装到路由器」继续。'),!room||!writable);
  }catch(e){
   report('无法完成校验，请重新选择文件。');
  }finally{clearTimeout(timer);pending=null;controls()}
 }
 function versionActions(){
  section.id='ddnsVersionsGS';
  const row=add(section,'div','','row');
  const label=add(row,'span');label.id='ddnsVersionGS';
  const check=button(row,'检查版本',()=>run('version'));check.id='ddnsCheckVersionGS';
  const message=add(section,'output');message.setAttribute('role','status');
  const guide=add(section,'small');
  const buttons=add(section,'div','','linksGS');
  const link=add(buttons,'a','官方下载 · 6.18.3');
  link.href='https://github.com/jeessy2/ddns-go/releases/tag/v6.18.3';
  link.target='_blank';link.rel='noopener noreferrer';
  const file=add(buttons,'input');file.type='file';file.hidden=true;file.id='ddnsUpgradeFileGS';
  const pick=button(buttons,'选择本地升级包',()=>file.click());
  const upgrade=button(buttons,'升级到 6.18.3',()=>run('upgrade'));upgrade.id='ddnsUpgradeGS';
  const rollback=button(buttons,'回退到 6.18.2',()=>run('rollback'));rollback.id='ddnsRollbackGS';
  const note='保留已保存的设置。完成后请手动启动，如需开机自启，请重新开启。';
  const reserve=known&&free>=4096;
  const validVersion=()=>live()&&device.ddnsVersions===true&&device.ddnsGo.state==='present';
  file.onchange=async()=>{
   const selected=file.files[0];file.value='';
   if(!selected||pick.disabled||!validVersion())return;
   upgradeBinary=binary=null;pending=new AbortController();lock(true);
   report('正在检查升级包，尚未上传。',false);
   try{
    const data=await readDdnsFile(selected,true,report,ddnsUpgradeFiles);
    if(!validVersion()||!data)return;
    upgradeBinary=data;report('6.18.3 程序校验通过，尚未上传。请点「升级到 6.18.3」继续。',false);
   }catch{report('无法完成校验，请重新选择官方升级包。')}
   finally{pending=null;if(!closed)lock(false)}
  };
  async function run(op){
   const inspect=op==='version',restore=op==='rollback';
   if(!validVersion()||pending||(inspect?check:restore?rollback:upgrade).disabled)return;
   if(!inspect&&!confirm((restore?'回退到保留的 6.18.2？':'上传并升级到 6.18.3，保留 6.18.2 供回退？')+note+'不会更改 U 盘。'))return;
   const data=upgradeBinary;upgradeBinary=binary=null;version='';
   const controller=pending=new AbortController(),signal=controller.signal;
   let timer,reason='';
   lock(true);report('',false);
   message.textContent=inspect?'正在检查内置程序…':restore?'正在回退，关闭窗口只会停止查询。':'正在准备升级…';
   try{
    if(op==='upgrade'){
     let ok=false;
     await sendDdnsFile({upgrade:true,bytes:data,pending,live:validVersion,progress,report,installed:()=>{ok=true}});
     if(!ok||!validVersion())throw Error();
    }else{
     timer=setTimeout(()=>controller.abort(),60000);
     const task=await postCenter('ddns:'+op,signal);
     if(task.state!=='running'||typeof task.jobId!=='string'||!(/^[a-f0-9]{32}$/).test(task.jobId))throw Error();
     for(;;){
      await new Promise(resolve=>setTimeout(resolve,500));
      if(!validVersion()||signal.aborted)throw Error();
      const reply=await postCenter('ddns:poll '+task.jobId,signal);
      if(!validVersion()||signal.aborted)throw Error();
      if(reply.state==='running')continue;
      if(inspect&&['version_old','version_new','version_no_backup'].includes(reply.state)){
       version=reply.state;message.textContent='';return;
      }
      if(restore&&reply.state==='rolled_back')break;
      if(reply.state==='absent')reason='未找到内置程序。';
      if(reply.state==='busy')reason='程序正忙，请稍后再试。';
      throw Error();
     }
    }
    clearTimeout(timer);
    const refreshed=await refreshDevice();
    if(!validVersion()||refreshed?.ddnsGo?.state!=='present')throw Error();
    showDdnsCheck((restore?'已回退到 6.18.2。':'已升级到 6.18.3。')+note,restore?'version_old':'version_new');
    modal.scrollTop=0;
   }catch{
    if(closed)return;
    report('',false);
    message.textContent=(inspect?'无法确认内置程序版本。':'操作结果未确认，请勿重复提交。')+reason+'请关闭窗口，刷新设备状态后再检查版本。';
   }finally{
    clearTimeout(timer);pending=null;
    if(!closed&&(inspect||version))lock(false);
   }
  }
  return ()=>{
   const old=version==='version_old',saved=version==='version_new';
   label.textContent=old?'内置版本 6.18.2':saved?'内置版本 6.18.3 · 可回退':version==='version_no_backup'?'内置版本 6.18.3 · 无可用备份':'内置版本待确认';
   check.disabled=!!pending||!writable&&!running;
   link.hidden=pick.hidden=running||!old;
   pick.disabled=!!pending||!old||!writable||!room||!window.crypto?.subtle;
   upgrade.hidden=running||!old||!upgradeBinary;
   upgrade.disabled=pick.disabled||!upgradeBinary;
   rollback.hidden=running||!saved;
   rollback.disabled=!!pending||!saved||!writable||!reserve;
   buttons.hidden=running||!old&&!saved;
   guide.textContent=running?'如需升级或回退，请先停止服务。':old?
    (room?'选择 6.18.3 官方压缩包（linux_arm64），无需解压。升级会保留旧版，需 '+mb(required)+' 内置空间，剩余 '+mb(free)+'。'+note:
      known&&valid?'内置空间不足，还差 '+mb(required-free)+'。请清理后刷新设备状态。':'无法确认剩余空间，请刷新设备状态。'):
    saved?(reserve?'回退使用保留的内置程序，无需重新下载。'+note:'回退需至少保留 4 MiB 内置空间，请清理后刷新设备状态。'):'';
  };
 }
 async function removeFile(){
  if(!remove||remove.disabled||!live()||pending||!writable||device.ddnsGo.remove!==true||device.ddnsGo.state!=='present')return;
  if(!confirm('仅卸载路由器内置的 DDNS-Go 程序？'+(version==='version_new'?'可回退的旧版也会一起删除。':'')+'配置、令牌和已有 DNS 记录都会保留，U 盘上的程序不受影响。若不再使用，请取消并先清除配置。'))return;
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
   showDdnsCheck('内置程序已卸载。配置、令牌和已有解析记录未删除。');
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
  if(!live()||pending||!writable||!room||!legacy())return;
  if(remote?(!online||device.ddnsGo.download!==true):!binary)return;
  const source=remote?'由路由器从 GitHub 官方发布页下载、校验并安装':'上传已校验的本地程序并安装';
  if(!confirm(source+' DDNS-Go v6.18.2？将安装到路由器内置存储，替换已有程序。不会自动启动或更新域名。'))return;
  const bytes=binary;upgradeBinary=binary=null;
  pending=new AbortController();lock(true);
  try{
   await sendDdnsFile({remote,bytes,pending,live,progress,report,installed:async()=>{
    const refreshed=await refreshDevice();
    if(live()&&refreshed?.ddnsGo?.state==='present'){
     showDdnsCheck('DDNS-Go 已安装，尚未启动。首次使用请填写域名并保存配置。');
     modal.scrollTop=0;
    }else report('安装已完成，设备状态尚未确认，请关闭后刷新。');
   }});
  }finally{pending=null;lock(false)}
 }
 if(!manage)add($('gsActions'),'small','服务管理需要 HTTPS 和支持该功能的固件。');
 button($('gsActions'),'关闭',()=>modal.close());
 modal.showModal();
}
$('ddnsMarketGS').onclick=$('ddnsOpenGS').onclick=()=>showDdnsCheck();
/*FILTER*/
$('filterOpenGS').onclick=()=>showFilter();
/*SMART*/
$('smartOpenGS').onclick=()=>showSmart();
/*SPACE*/
function renderTools(){
 $('filterGS').hidden=typeof canFilter!=='function'||!canFilter();
 $('filterOpenGS').disabled=updating;
 $('smartGS').hidden=typeof canInstallSmart!=='function'||!canInstallSmart();
 $('smartOpenGS').disabled=updating;
 $('smartOpenGS').textContent=device?.smartTrial===true?'管理与试运行':'管理安装包';
 $('smartGS').querySelector('small').textContent=device?.smartTrial===true?
  '可用测试域名检查缓存，不影响家中设备上网。':'仅测试安装和检查。不会更改当前上网设置。';
 $('makeBackupGS').disabled=$('openBackupGS').disabled=updating;
 $('ddnsMarketGS').textContent=!canManageDdns()?'安装前检查':
  device.ddnsGo.state==='absent'&&device.ddnsGo.upload===true?'查看安装方式':'管理服务';
 $('ddnsOpenGS').textContent=canManageDdns()?'管理服务':'安装前检查';
 drawSpaceBudget($('spaceGS'),device&&device.enabled.storage?device.jffs:null);
 renderDevicePlugin();
 $('healthGS').textContent=updating?'检查中':device?'已连接路由器':'未连接路由器';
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
let offers=null,offerExpiry=0,offerTimer;
const pageTarget={model:'GS7',architecture:'arm64',firmware:'3.0.0.6.102_58624',center:'0.1.0-dev'};
const deviceReleases={memcheck:['1.0','1.1'],uptime:['1.0','1.1'],'ddns-go':['6.18.2']};
const panelNames=new Set(['cpu-pulse','ram-balance','system-pair']);
const unavailable=()=>Object.assign(Error(),{unlisted:true});
async function marketPolicy(signal){
 const response=await fetch(new URL('compatibility.json',marketURL),{
  credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal
 });
 if(!response.ok||!/^application\/json(?:;|$)/i.test(response.headers.get('Content-Type')||''))throw unavailable();
 const doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readBytes(response,4096)));
 const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
 if(!object(doc)||Object.keys(doc).length!==4||doc.schema!==1||!object(doc.target)||
    Object.keys(doc.target).length!==4||!Object.entries(pageTarget).every(([k,v])=>doc.target[k]===v)||
    !object(doc.listed)||typeof doc.expires!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(doc.expires))throw unavailable();
 const until=Date.parse(doc.expires);
 if(!(until>Date.now())||new Date(until).toISOString()!==doc.expires.replace('Z','.000Z'))throw unavailable();
 for(const [id,versions] of Object.entries(doc.listed)){
  const panel=panelNames.has(id);
  if((!panel&&!Object.hasOwn(deviceReleases,id))||!Array.isArray(versions)||versions.length>32||
     new Set(versions).size!==versions.length||versions.some(v=>typeof v!=='string'||
     (panel?!/^\d{1,4}(\.\d{1,4}){1,2}$/.test(v):!deviceReleases[id].includes(v))))throw unavailable();
 }
 if(signal.aborted)throw Error();
 return {until,allows:(id,v)=>Date.now()<until&&Object.hasOwn(doc.listed,id)&&doc.listed[id].includes(v)};
}
async function beforeDownload(id,version,signal){
 const policy=await marketPolicy(signal);
 function check(){if(signal.aborted||!policy.allows(id,version))throw unavailable()}
 check();
 return check;
}
function expireOffers(){
 clearTimeout(offerTimer);
 if(!offers)return;
 const left=offerExpiry-Date.now();
 if(left>0){offerTimer=setTimeout(expireOffers,Math.min(left,2147483647));return}
 offers=null;renderOffers();
 $('marketStatusGS').textContent='市场信息已过期，请刷新市场并确认系统时间。';
}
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
  const check=await beforeDownload(p.id,p.version,abort.signal);
  const response=await fetch(new URL('panels/'+p.id+'.tar.gz',marketURL),{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal:abort.signal});
  if(!response.ok)throw Error();
  const panel=await readPanel(await readBytes(response,4096));
  check();
  if(offerExpiry<=Date.now()||abort.signal.aborted||panel.id!==p.id||panel.name!==p.name||panel.version!==p.version||
     panel.metrics.join()!==p.metrics.join()||!offers?.some(x=>x.panel===p)||
     state.plugins.find(x=>x.id===p.id)!==old||(!old&&state.plugins.length>=20))throw Error();
  const plugins=old?state.plugins.map(x=>x===old?panel:x):[...state.plugins,panel];
  active=null;$('querygs').value='';
  const previous=state.previous.filter(item=>item.id!==p.id);
  if(old)previous.push(old);
  save({...state,plugins,previous},(old?'已更新':'已安装')+'浏览器面板 · '+p.name+' v'+p.version);
 }catch(e){
  if(e.unlisted&&offers?.some(x=>x.panel===p)){
   offers=offers.filter(x=>x.panel!==p);
   $('marketStatusGS').textContent=offers.length+' 个浏览器面板 · 请刷新市场';
  }
  $('msgGS').textContent=e.unlisted?'当前版本暂不可下载，请刷新市场。':'面板下载或校验失败，请刷新市场后重试。';
 }finally{
  clearTimeout(timer);pendingPanels.delete(p.id);renderOffers();
 }
}
function marketIcon(parent,id){
 const art={
  memcheck:['#ed4265','M3 5h26v19H3zM11 28h10M6 15h5l3-6 4 11 3-5h5'],
  'ddns-go':['#427ef4','M29 16a13 13 0 1 1-26 0 13 13 0 1 1 26 0M3 16h26M16 3c-8 6-8 20 0 26 8-6 8-20 0-26'],
  uptime:['#17b5a3','M5 10a13 13 0 1 1-1 10M4 4v7h7M16 9v8l6 3'],
  'cpu-pulse':['#935eed','M6 6h20v20H6zM11 11h10v10H11zM11 2v4m10-4v4M11 26v4m10-4v4M2 11h4m-4 10h4m20-10h4m-4 10h4'],
  'ram-balance':['#e28b28','M2 8h28v16H2zM7 13v5m6-5v5m6-5v5m6-5v5M7 24v3m6-3v3m6-3v3m6-3v3'],
  'system-pair':['#149ec5','M3 5h26v22H3zM9 21v-5m7 5V10m7 11v-8']
 };
 const [color,d]=Object.hasOwn(art,id)?art[id]:art['system-pair'];
 const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
 svg.setAttribute('viewBox','0 0 32 32');svg.setAttribute('class','marketIconGS');
 svg.setAttribute('aria-hidden','true');svg.style.color=color;
 path.setAttribute('d',d);path.setAttribute('fill','none');path.setAttribute('stroke','white');
 path.setAttribute('stroke-width','2.2');path.setAttribute('stroke-linecap','round');path.setAttribute('stroke-linejoin','round');
 svg.appendChild(path);parent.prepend(svg);
}
marketIcon($('memDetailGS'),'memcheck');
marketIcon($('ddnsInfoGS'),'ddns-go');
marketIcon($('uptimeInfoGS'),'uptime');
$('ddnsInfoGS').onclick=()=>$('ddnsMarketGS').click();
$('uptimeInfoGS').onclick=()=>$('uptimeMarketGS').click();
function renderOffers(){
 const list=$('offersGS'),query=$('findGS').value.trim().toLowerCase();
 list.replaceChildren();
 if(!offers)return;
 for(const {panel:p,description} of offers){
  if(![p.name,p.id,description,...p.metrics].join(' ').toLowerCase().includes(query))continue;
  const old=state.plugins.find(x=>x.id===p.id),canUpdate=old&&newer(p.version,old.version);
  const card=add(list,'article');
  const info=button(card,'',()=>{
   resetDialog();
   $('gsTitle').textContent=p.name;
   $('gsMeta').textContent='浏览器面板 · v'+p.version;
   marketIcon($('gsIcon'),p.id);
   add($('gsBody'),'p',description);
   add($('gsBody'),'p','显示指标：'+p.metrics.map(m=>titles[m]).join('、'));
   add($('gsBody'),'small','只保存在当前浏览器，不占用路由器空间。');
   if(!action.disabled)button($('gsActions'),action.textContent,()=>{
    modal.close();
    if(action.isConnected)action.click();
   }).className='primaryGS';
   modal.showModal();
  });
  info.className='marketInfoGS';info.setAttribute('aria-haspopup','dialog');
  marketIcon(info,p.id);
  add(info,'span',p.name);
  add(card,'small',old?'本地 v'+old.version:'v'+p.version);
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
 clearTimeout(offerTimer);offers=null;renderOffers();
 retry.disabled=true;message.textContent='正在读取市场…';
 const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),7000);
 try{
  const policy=await marketPolicy(abort.signal);
  const response=await fetch(marketURL,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal:abort.signal});
  const catalog=await readCatalog(response);
  if(abort.signal.aborted||policy.until<=Date.now())throw unavailable();
  offers=catalog.filter(({panel:p})=>panelNames.has(p.id)&&policy.allows(p.id,p.version));
  offerExpiry=policy.until;expireOffers();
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
