// GS7 58624 serves this fixed PNG through its static file handler.
// Measure one browser session, including HTTP overhead time. Never combine parallel downloads.
function mountSpeed(panel){
 const path='/images/New_ui/GT-bg_header_18.png',size=680034,limit=8,timeout=8000;
 const box=add(panel,'section','','row');
 box.style.width='100%';
 add(box,'h2','局域网下载测速');
 const control=button(box,'开始测速',toggle);
 control.id='speedStartGS';control.className='primaryGS';
 add(box,'p','从路由器下载内置图片，最多 8 秒、约 5.45 MB。结果受后台响应和无线信号影响，不能代表宽带网速。');
 const meter=add(box,'progress');
 meter.max=size*limit;meter.hidden=true;meter.setAttribute('aria-label','已接收的测试数据');
 const result=add(box,'output');
 result.id='speedResultGS';result.setAttribute('role','status');
 let active=null,closed=false;
 function localOrigin(){
  const host=location.hostname;
  return /^https?:$/.test(location.protocol)&&(
   /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)&&/^\d+\.\d+\.\d+\.\d+$/.test(host)||
   host==='localhost'||host==='127.0.0.1'||host==='[::1]'||/^\[(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):[\da-f:]+\]$/i.test(host));
 }
 function finish(job,message,warning=false){
  if(active!==job)return;
  active=null;
  clearTimeout(job.timer);
  document.removeEventListener('visibilitychange',background);
  window.removeEventListener('pagehide',background);
  job.controller.abort();
  if(closed)return;
  meter.hidden=true;
  result.className=warning?'note':'';
  result.textContent=message;
  control.textContent='重新测速';
  control.className='primaryGS';
 }
 function background(event){
  if(active&&(document.hidden||event.type==='pagehide'))finish(active,'已停止测速，返回页面后可以重新开始。');
 }
 function toggle(){
  if(closed)return;
  if(active){finish(active,'已停止测速。');return}
  result.className='note';
  if(!localOrigin()){
   result.textContent='请连接路由器的局域网，用路由器的内网 IP 地址打开后台后再测速。';return;
  }
  if(!window.fetch||!window.AbortController||!window.ReadableStream){
   result.textContent='当前浏览器不支持测速，请更新浏览器后再试。';return;
  }
  const job={controller:new AbortController(),start:performance.now()};
  active=job;
  control.textContent='停止测速';control.className='dangerGS';
  result.className='';result.textContent='正在从路由器下载…';
  meter.value=0;meter.hidden=false;
  job.timer=setTimeout(()=>finish(job,'测速超时，请检查连接后重试。',true),timeout);
  document.addEventListener('visibilitychange',background);
  window.addEventListener('pagehide',background);
  return measure(job);
 }
 async function measure(job){
  const url=location.origin+path;
  const signature=[137,80,78,71,13,10,26,10];
  let total=0;
  function live(){
   if(active===job&&performance.now()-job.start>=timeout)finish(job,'测速超时，请检查连接后重试。',true);
   return active===job;
  }
  try{
   for(let n=0;n<limit&&live();n++){
    const response=await fetch(url,{mode:'same-origin',credentials:'same-origin',redirect:'error',
     cache:'no-store',referrerPolicy:'no-referrer',signal:job.controller.signal});
    if(!live())return;
    const length=response.headers.get('content-length');
    if(response.status!==200||response.redirected||response.url!==url||!response.body||
       !/^image\/png(?:;|$)/i.test(response.headers.get('content-type')||'')||
       (length!==null&&length!==String(size))||response.headers.get('content-encoding'))throw Error();
    const reader=response.body.getReader();
    let received=0;
    try{
     for(;;){
      const {done,value}=await reader.read();
      if(!live())return;
      if(done)break;
      if(received+value.length>size)throw Error();
      for(let i=0;i<value.length&&received+i<signature.length;i++)
       if(value[i]!==signature[received+i])throw Error();
      received+=value.length;
      meter.value=total+received;
     }
    }finally{reader.releaseLock()}
    if(received!==size)throw Error();
    total+=received;
    if(performance.now()-job.start>=2000)break;
   }
   if(!live())return;
   const elapsed=performance.now()-job.start;
   if(!Number.isFinite(elapsed)||elapsed<=0)throw Error();
   const rate=total*8/(1000*elapsed);
   finish(job,'平均下载 '+rate.toFixed(1)+' Mbps · 已下载 '+(total/1000000).toFixed(2)+' MB，用时 '+(elapsed/1000).toFixed(2)+' 秒。');
  }catch(e){
   finish(job,'未能完成测速，请确认能打开路由器后台，重新登录后再试。',true);
  }
 }
 return ()=>{
  closed=true;
  if(active)finish(active,'');
  control.onclick=null;
  box.remove();
 };
}
