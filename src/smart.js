// SmartDNS Release48.5. Only explicit package operations use the router API.
// Once submitted, a lost reply is not permission to submit a second time.
let smartUnconfirmed=false;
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
 add(box,'p','SmartDNS 可以缓存域名查询结果。目前仅支持安装、检查和卸载。安装后不会启动，不会接管域名解析，也不会开机自启。');
 const room=add(box,'small');
 const links=add(box,'div','','row');
 function link(title,path){
  const a=add(links,'a',title);
  a.href='https://github.com/pymumu/smartdns/'+path;
  a.target='_blank';a.rel='noopener noreferrer';
 }
 link('官方下载','releases/download/Release48.5/smartdns.1.2026.11.20-0147.aarch64-linux-all.tar.gz');
 link('GPL v3 许可','blob/Release48.5/LICENSE');
 add(box,'small','请从官方 GitHub 下载 48.5 版安装包（约 9.2 MB），选择原始 .tar.gz 文件，无需解压。');
 const file=add(box,'input');file.type='file';file.accept='.tar.gz';file.hidden=true;file.id='smartFileGS';
 const buttons=add(box,'div','','row');
 const choose=button(buttons,'选择安装包',()=>file.click());
 const install=button(buttons,'安装到路由器',()=>operate('install'));
 install.className='primaryGS';install.id='smartInstallGS';
 const progress=add(box,'progress');progress.hidden=true;progress.setAttribute('aria-label','上传进度');
 const result=add(box,'output','已有安装？点「检查程序」确认。');
 result.id='smartResultGS';result.setAttribute('role','status');
 const check=button(actions,'检查程序',()=>operate('check'));check.id='smartCheckGS';
 const remove=button(actions,'卸载',()=>operate('remove'));remove.className='dangerGS';remove.id='smartRemoveGS';
 const cancel=button(actions,'取消上传',()=>pending?.abort());cancel.id='smartCancelGS';
 button(actions,'关闭',()=>modal.close());
 let bytes,pending,reading=false,uploading=false,installed=false;
 const live=()=>box.isConnected&&modal.open&&canInstallSmart();
 modal.addEventListener('close',()=>{
  if(!modal.open||!box.isConnected){bytes=null;pending?.abort()}
 },{once:true});
 function report(text,warn=false){
  result.textContent=text;
  result.classList.toggle('note',warn);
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
  choose.disabled=file.disabled=busy||smartUnconfirmed||installed||!usable;
  install.disabled=choose.disabled||!bytes;
  remove.disabled=busy||smartUnconfirmed||!installed;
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
  if(op==='install'&&(install.disabled||!confirm('将 SmartDNS 48.5 安装到路由器内置空间？不会更改当前上网设置。')))return;
  if(op==='remove'&&(remove.disabled||!confirm('卸载内置的 SmartDNS 程序？当前域名解析设置不会改变。')))return;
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
    const begin=await postCenter('sdns:begin',signal);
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
    report('路由器正在检查并安装。关闭窗口只会停止查询。');
    const ack=await postCenter('sdns:commit '+job,signal);
    if(ack.state!=='running'||(ack.jobId!==undefined&&ack.jobId!==job))throw Error();
   }else{
    if(op==='remove'){submitted=true;smartUnconfirmed=true}
    controls();
    report(op==='remove'?'正在卸载。关闭窗口只会停止查询。':'正在检查路由器上的程序…');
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
    if(status.state==='busy'||status.state==='failed'){
     const busy=status.state==='busy'||status.error==='busy';
     report(busy?'程序正在使用中，请稍后再检查程序。':'操作未完成。请检查内置空间、可用内存和登录状态，再点「检查程序」。',true);
     return;
    }
    if(op==='install'&&status.state==='installed'){
     installed=true;report('已安装，尚未启动。当前域名解析没有改变。');
    }else if(op==='check'&&status.state==='verified'){
     installed=true;report('已安装，程序校验通过。此检查不会启动服务。');
    }else if(status.state==='absent'&&op!=='install'){
     installed=false;report(op==='remove'?'程序已卸载。':'路由器尚未安装 SmartDNS。');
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
   if(live())report(submitted?'操作结果未确认，请稍后点「检查程序」，不要重复提交。':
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
