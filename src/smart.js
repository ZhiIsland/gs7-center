// SmartDNS Release48.5. Only explicit package operations use the router API.
// Once submitted, a lost reply is not permission to submit a second time.
let smartUnconfirmed=false,smartTrialNeedsStatus=false;
function canInstallSmart(){
 return location.protocol==='https:'&&device?.smartInstall===true;
}
function showSmart(){
 if(!canInstallSmart()||updating)return;
 resetDialog();
 $('gsTitle').textContent='SmartDNS';
 $('gsMeta').textContent='48.5 · 路由器内置空间';
 const box=add($('gsBody'),'div');
 box.id='smartBoxGS';
 box.style.cssText='display:grid;width:100%;min-width:0;gap:12px;grid-template-columns:minmax(0,1fr)';
 const actions=$('gsActions');
 const trial=device.smartTrial===true;
 add(box,'p',trial?'SmartDNS 可以缓存域名查询结果。安装后不会自动运行，也不会开机自启。':
  'SmartDNS 可以缓存域名查询结果。目前仅支持安装、检查和卸载。安装后不会启动，不会接管域名解析，也不会开机自启。');
 const room=add(box,'small');
 const links=add(box,'div','','row');
 function link(title,path){
  const a=add(links,'a',title);
  a.href='https://github.com/pymumu/smartdns/'+path;
  a.target='_blank';a.rel='noopener noreferrer';
 }
 link('官方下载','releases/download/Release48.5/smartdns.1.2026.11.20-0147.aarch64-linux-all.tar.gz');
 link('GPL v3 许可','blob/Release48.5/LICENSE');
 const guide=add(box,'small','请从官方 GitHub 下载 48.5 版安装包（约 9.2 MB），选择原始 .tar.gz 文件，无需解压。');
 const file=add(box,'input');file.type='file';file.accept='.tar.gz';file.hidden=true;file.id='smartFileGS';
 const buttons=add(box,'div','','row');
 const choose=button(buttons,'选择安装包',()=>file.click());
 const install=button(buttons,'安装到路由器',()=>operate('install'));
 install.className='primaryGS';install.id='smartInstallGS';
 const progress=add(box,'progress');progress.hidden=true;progress.setAttribute('aria-label','上传进度');
 const result=add(box,'output','已有安装？点「检查程序」确认。');
 result.id='smartResultGS';result.setAttribute('role','status');
 let trialState='unknown',trialResult,start,refresh,stop;
 if(trial){
  const section=add(box,'section');
  section.id='smartTrialGS';
  section.style.cssText='display:grid;gap:8px;border-top:1px solid var(--line);padding-top:12px';
  add(section,'h2','缓存试运行');
  add(section,'p','仅查询测试域名，不会接管域名解析，不影响日常上网。关闭窗口后仍会继续，最长 10 分钟自动停止。');
  trialResult=add(section,'output');trialResult.id='smartTrialResultGS';trialResult.setAttribute('role','status');
  const row=add(section,'div','','row');
  start=button(row,'开始试运行',()=>operate('start'));start.id='smartStartGS';
  refresh=button(row,'刷新试运行状态',()=>operate('status'));refresh.id='smartStatusGS';
  stop=button(row,'提前结束',()=>operate('stop'));stop.id='smartStopGS';
  if(smartTrialNeedsStatus)trialMessage('请先刷新试运行状态，确认上次操作结果。',true);
 }
 const check=button(actions,'检查程序',()=>operate('check'));check.id='smartCheckGS';
 const remove=button(actions,'卸载',()=>operate('remove'));remove.className='dangerGS';remove.id='smartRemoveGS';
 const cancel=button(actions,'取消上传',()=>pending?.abort());cancel.id='smartCancelGS';
 button(actions,'关闭',()=>modal.close());
 let bytes,pending,reading=false,uploading=false,installed=false,repairable=false;
 const live=()=>box.isConnected&&modal.open&&canInstallSmart();
 modal.addEventListener('close',()=>{
  if(!modal.open||!box.isConnected){bytes=null;pending?.abort()}
 },{once:true});
 function report(text,warn=false){
  result.textContent=text;
  result.classList.toggle('note',warn);
 }
 function trialMessage(message,warn=false){
  trialResult.textContent=message;
  trialResult.classList.toggle('note',warn);
 }
 function trialReply(state){
  const messages={
   trial_active:'试运行中，测试域名查询正常。可随时提前结束。',
   trial_degraded:'试运行中，但测试域名查询异常。请刷新状态或提前结束。',
   trial_stopped:'试运行已停止。',
   conflict:'试运行所需的资源已被占用。请先刷新试运行状态。',
   busy:'路由器正在处理其他任务，请稍后刷新试运行状态。',
   failed:'试运行操作未完成，请检查程序并刷新试运行状态。'
  };
  if(typeof state!=='string'||!Object.hasOwn(messages,state))throw Error();
  trialState=state;
  smartTrialNeedsStatus=state!=='trial_stopped';
  trialMessage(messages[state],!['trial_active','trial_stopped'].includes(state));
 }
 function space(){
  const j=device?.jffs;
  if(!Array.isArray(j)||j.length!==2||!j.every(Number.isSafeInteger)||j[0]<0||j[1]<=0||j[0]>j[1])return null;
  return j[0];
 }
 function controls(){
  const free=space(),busy=!!pending||reading||!canInstallSmart();
  const usable=free!==null&&free>=11264;
  room.textContent='安装前至少需要 11 MiB 内置空间（含 4 MiB 系统预留）和 64 MiB 可用内存。'+
   (free===null?'请开启存储空间并刷新状态。':'上次读取剩余 '+(free/1024).toFixed(1)+' MiB。'+
    (usable?'':'空间不足，请清理后刷新状态。'));
  room.hidden=links.hidden=buttons.hidden=guide.hidden=trial&&installed;
  const locked=smartUnconfirmed||(trial&&smartTrialNeedsStatus);
  choose.disabled=file.disabled=busy||locked||installed||!usable;
  install.textContent=repairable?'修复程序':'安装到路由器';
  install.disabled=choose.disabled||!bytes;
  remove.disabled=busy||locked||!installed;
  if(trial){
   const running=['trial_active','trial_degraded'].includes(trialState);
   refresh.disabled=busy||device?.smartTrial!==true;
   start.disabled=refresh.disabled||locked||!installed;
   stop.disabled=refresh.disabled||!running;
   if(trialState==='unknown'&&!smartTrialNeedsStatus)
    trialMessage(smartUnconfirmed?'请先检查程序，确认安装状态。':installed?'已准备好，可以开始试运行。':'安装或检查程序后即可试运行。');
  }
  check.disabled=busy;
  cancel.hidden=!uploading;
  progress.hidden=!uploading;
 }
 file.onchange=async()=>{
  const selected=file.files[0];file.value='';
  if(!selected||file.disabled||!live())return;
  bytes=null;
  if(!/\.tar\.gz$/i.test(selected.name)||selected.size!==9216268){
   report('安装包格式或大小不符，请重新下载官方压缩包。',true);controls();return;
  }
  reading=true;controls();report('正在检查安装包，文件尚未上传…');
  try{
   const data=new Uint8Array(await selected.arrayBuffer());
   const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',data));
   if(!live())return;
   if(data.length!==9216268||Array.from(hash,x=>x.toString(16).padStart(2,'0')).join('')!==
      '29dcd8154ea8a21d33ae027bdbe4914dfda17114693fb99d7f686761c12e2bee'){
    report('安装包校验失败，请重新下载官方压缩包。',true);return;
   }
   bytes=data;
   report('官方安装包校验通过，尚未上传。');
  }catch{report('无法检查文件，请用新版浏览器重新选择。',true)}
  finally{reading=false;controls()}
 };
 const validId=id=>typeof id==='string'&&/^[0-9a-f]{32}$/.test(id);
 async function operate(op){
  if(!live()||reading||pending||updating)return;
  controls();
  const repair=op==='install'&&repairable;
  if(op==='install'&&(install.disabled||!confirm(repair?'用官方 48.5 版安装包修复损坏的程序？过滤名单会保留。':'将 SmartDNS 48.5 安装到路由器内置空间？不会更改当前上网设置。')))return;
  if(op==='remove'&&(remove.disabled||!confirm('卸载内置的 SmartDNS 程序？当前域名解析设置不会改变。')))return;
  const testing=['start','status','stop'].includes(op);
  if(testing){
   if(!trial||refresh.disabled)return;
   if(op==='start'&&(start.disabled||!confirm('开始缓存试运行？仅查询测试域名，不会更改上网设置，最长 10 分钟自动停止。')))return;
   if(op==='stop'&&stop.disabled)return;
  }
  const controller=pending=new AbortController(),signal=controller.signal;
  let job,submitted=false,timer;
  function timeout(ms){
   clearTimeout(timer);timer=setTimeout(()=>controller.abort(),ms);
  }
  function active(){if(!live()||signal.aborted)throw Error()}
  try{
   timeout(60000);
   if(op==='install'){
    timeout(180000);
    uploading=true;progress.max=bytes.length;progress.value=0;controls();
    report('正在准备上传，关闭窗口会中断上传。');
    const begin=await postCenter(repair?'sdns:begin-repair':'sdns:begin',signal);
    if(begin.state!=='receiving'||!validId(begin.jobId))throw Error();
    job=begin.jobId;
    for(let offset=0;offset<bytes.length;offset+=131072){
     active();
     const chunk=bytes.subarray(offset,offset+131072);
     const ack=await postCenter(new Blob(['sdns:chunk '+job+' '+offset+'\n',chunk]),signal);
     if(ack.state!=='receiving'||ack.received!==offset+chunk.length)throw Error();
     progress.value=ack.received;
     report('已上传 '+Math.floor(ack.received*100/bytes.length)+'% · 关闭窗口会中断上传。');
    }
    active();
    uploading=false;submitted=true;smartUnconfirmed=true;controls();
    timeout(60000);
    report(repair?'正在检查并修复程序，关闭窗口只会停止查询。':'路由器正在检查并安装。关闭窗口只会停止查询。');
    const ack=await postCenter('sdns:commit '+job,signal);
    if(ack.state!=='running'||(ack.jobId!==undefined&&ack.jobId!==job))throw Error();
   }else{
    if(op==='check'){
     // A failed recheck must not leave the last installation or repair actionable.
     installed=false;repairable=false;bytes=null;smartUnconfirmed=true;
    }
    if(op==='remove'){submitted=true;smartUnconfirmed=true}
    if(testing){
     trialState='unknown';smartTrialNeedsStatus=true;
     trialMessage(op==='start'?'正在准备试运行…':op==='stop'?'正在结束试运行…':'正在读取试运行状态…');
    }else report(op==='remove'?'正在卸载。关闭窗口只会停止查询。':'正在检查路由器上的程序…');
    controls();
    const task=await postCenter('sdns:'+op,signal);
    if(task.state!=='running'||!validId(task.jobId))throw Error();
    job=task.jobId;
   }
   for(;;){
    await new Promise(resolve=>setTimeout(resolve,500));
    active();
    const status=await postCenter('sdns:poll '+job,signal);
    active();
    if(status.state==='running')continue;
    if(testing){trialReply(status.state);return}
    if(status.state==='busy'||status.state==='failed'){
     const busy=status.state==='busy'||status.error==='busy';
     report(busy?(op==='remove'?'程序正在使用中。请先结束缓存试运行，再到「中心工具」结束广告过滤试运行，然后点「检查程序」重试。':'程序正在使用中，请稍后再检查程序。'):'操作未完成。请检查内置空间、可用内存和登录状态，再点「检查程序」。',true);
     return;
    }
    if(op==='check'&&status.state==='repairable'){
     installed=false;repairable=true;bytes=null;
     report('发现程序文件损坏。请先结束缓存和过滤试运行，再选择官方 48.5 版安装包，点击「修复程序」。',true);
    }else if(repair&&status.state==='repaired'){
     installed=true;repairable=false;report('程序已修复并校验通过。过滤名单已保留。');
    }else if(!repair&&op==='install'&&status.state==='installed'){
     installed=true;report(trial?'已安装，当前上网设置没有改变。':'已安装，尚未启动。当前域名解析没有改变。');
    }else if(op==='check'&&status.state==='verified'){
     installed=true;repairable=false;report('已安装，程序校验通过。此检查不会启动服务。');
    }else if(status.state==='absent'&&op!=='install'){
     installed=false;repairable=false;report(op==='remove'?'程序已卸载。':'路由器尚未安装 SmartDNS。');
    }else throw Error();
    smartUnconfirmed=false;
    return;
   }
  }catch{
   if(job&&op==='install'&&!submitted){
    const abort=new AbortController(),limit=setTimeout(()=>abort.abort(),3000);
    try{await postCenter('sdns:abort '+job,abort.signal)}catch{}
    finally{clearTimeout(limit)}
   }
   if(live()&&testing)trialMessage('试运行状态未确认，请刷新试运行状态，不要重复提交。',true);
   else if(live())report(submitted?'操作结果未确认，请稍后点「检查程序」，不要重复提交。':
    op==='check'?'暂时无法确认安装状态，请检查登录状态后重试。':'上传已中断，未提交安装。请确认内存充足且没有其他上传任务，再重新选择安装包。',true);
  }finally{
   clearTimeout(timer);pending=null;uploading=false;
   if(op==='install'||installed)bytes=null;
   controls();
  }
 }
 if(smartUnconfirmed)report('上次操作结果未确认，请先点「检查程序」。',true);
 controls();
 modal.showModal();
}
