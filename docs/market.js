'use strict';
const $=id=>document.getElementById(id);
const packages=[
 ['plugins/memcheck-1.0.tar.gz',634,'09fe37c620b21452159497dcd68e46d07214822f3f2f900a1f68e7e95a088baa'],
 ['plugins/memcheck-1.1.tar.gz',730,'7322848a417ac9b0eaa2bfade83150e583d2cdc1e6cd18bc6d24bee45d52fc8c'],
 ['panels/cpu-pulse.tar.gz',182,'9bcd0d57007151053ec302dcc02a0b328179c50e80692f1efa3d1315bb44ad0f'],
 ['panels/ram-balance.tar.gz',195,'11cd2a2120c207c882c07540be4186b8be9e386c5cc2dc820261fc61280f24c5'],
 ['panels/system-pair.tar.gz',197,'0351149e637caf5eee5e8b0c5771c7deb1c446e381a9c6fd1d897fb206c10155']
];
const official=['https://github.com/jeessy2/ddns-go/releases/download/v6.18.2/ddns-go_6.18.2_linux_arm64.tar.gz',4319464,'98ab717c0519096f98dbca59f423092e038e4ced5d284d086438437c3b3a3173'];
$('assetHash').textContent=official[1]+' 字节\n'+official[2];
const products=[
 ['memcheck','内存诊断','系统工具 · 只读','查看可用内存和交换空间占用，诊断过程中不会启用交换空间。','#4a80fa','M3 6h18v12H3z M6 12h3l2-3 3 6 2-3h2'],
 ['ddns-go','DDNS-Go','动态域名 · v6.18.2','离线安装后，在路由器 HTTPS 后台管理 DNSPod 或 Cloudflare 的 IPv4 动态解析。','#12baa7','M12 2a10 10 0 1 0 .01 0M2 12h20M12 2q-9 10 0 20 9-10 0-20'],
 ['cpu-pulse','CPU 负载','个人面板 · v1.0','对比服务开启前后的处理器使用率。','#875aff','M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3M9 19v3m6-3v3'],
 ['ram-balance','内存余量','个人面板 · v1.0','同时查看内存占用比例和空闲容量。','#497af8','M2 6h20v11H2zM6 10v3m4-3v3m4-3v3m4-3v3M5 17v2m5-2v2m4-2v2m5-2v2'],
 ['system-pair','双指标速览','个人面板 · v1.0','并排查看 CPU 和内存使用率。','#0cb8ae','M3 20V4m0 16h18M8 15v-4m5 4V5m5 10V8']
];
const target={model:'GS7',architecture:'arm64',firmware:'3.0.0.6.102_58624',center:'0.1.0-dev'};
const limits={model:'仅适用于 GS7 标准版。',architecture:'需要 ARM 64 位处理器。',firmware:'需要 3.0.0.6.102_58624 测试固件。',center:'需要已集成的软件中心 0.1.0-dev。'};
const reviewed={'memcheck':['1.0','1.1'],'ddns-go':['6.18.2'],'cpu-pulse':['1.0'],'ram-balance':['1.0'],'system-pair':['1.0']};
let policy=null,error='',loading=false,active=-1,expiryTimer;
const exact=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
function validate(raw){
 if(!exact(raw,['schema','expires','target','listed'])||raw.schema!==1||
    !exact(raw.target,Object.keys(target))||Object.keys(target).some(k=>raw.target[k]!==target[k])||
    typeof raw.expires!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(raw.expires)||
    !Number.isFinite(Date.parse(raw.expires))||new Date(raw.expires).toISOString()!==raw.expires.replace('Z','.000Z')||
    !raw.listed||typeof raw.listed!=='object'||Array.isArray(raw.listed))throw Error();
 for(const [id,versions] of Object.entries(raw.listed)){
  if(!Object.hasOwn(reviewed,id)||!Array.isArray(versions)||versions.length!==new Set(versions).size||
     versions.some(v=>!reviewed[id].includes(v)))throw Error();
 }
 return raw;
}
function reason(){
 if(!policy)return error||'正在核对上架信息…';
 if(Date.now()>=Date.parse(policy.expires))return '上架信息已过期，请重新检查并确认系统日期。';
 return Object.keys(target).filter(k=>$(k).value!==policy.target[k]).map(k=>limits[k]).join(' ');
}
function listed(i,version=0){
 const id=products[i][0];
 return !reason()&&policy.listed[id]?.includes(reviewed[id][version]);
}
function available(i){return listed(i)||(i===0&&listed(0,1))}
function refresh(){
 const message=reason();
 $('selection').textContent=Object.keys(target).map(k=>$(k).selectedOptions[0].textContent).join(' · ');
 $('status').textContent=message;
 $('retry').hidden=loading||(!error&&policy&&Date.now()<Date.parse(policy.expires));
 $('availability').hidden=!message;
 if(active>=0){
  $('details').close();
  active=-1;
 }
 for(const id of ['download','asset'])$(id).removeAttribute('href');
 render();
}
function watchExpiry(){
 clearTimeout(expiryTimer);
 if(!policy)return;
 const ms=Date.parse(policy.expires)-Date.now();
 if(ms>0)expiryTimer=setTimeout(watchExpiry,Math.min(ms,2147483647));
 else refresh();
}
async function loadPolicy(){
 if(loading)return;
 loading=true;error='';policy=null;refresh();
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),7000);
 let received=false;
 try{
  const res=await fetch('compatibility.json',{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal:controller.signal});
  if(!res.ok)throw Error();
  received=true;
  if(!/^application\/json(?:;|$)/i.test(res.headers.get('content-type')||''))throw Error();
  const reader=res.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let size=0,text='';
  while(true){
   const {done,value}=await reader.read();
   if(done)break;
   size+=value.length;
   if(size>4096){controller.abort();throw Error()}
   text+=decoder.decode(value,{stream:true});
  }
  policy=validate(JSON.parse(text+decoder.decode()));
 }catch{
  error=received?'上架信息不完整，已暂停下载。仍可校验本地压缩包。':'暂时无法连接市场，仍可校验本地压缩包。';
 }finally{
  clearTimeout(timer);loading=false;refresh();watchExpiry();
 }
}
for(const k of Object.keys(target))$(k).onchange=refresh;
$('retry').onclick=loadPolicy;
$('onlyAvailable').onchange=render;
$('details').onclose=()=>{
 if(!$('details').open){
  active=-1;
  for(const id of ['download','asset'])$(id).removeAttribute('href');
 }
};
for(const id of ['download','asset'])$(id).onclick=e=>{
 if(active<0||!listed(active,active===0?Number($('version').value):0)){e.preventDefault();refresh()}
};
let panels=false;
function showPackage(i){
 if(!listed(active,active===0?i:0)){refresh();return}
 const [url,size,hash]=packages[i],name=url.split('/')[1];
 $('download').href=url;$('download').download=name;
 $('download').textContent='下载 '+name;
 $('hash').textContent=size+' 字节\n'+hash;
 $('guide').textContent=i>1?'在「中心工具 → 导入面板」选择下载的压缩包。面板仅保存在当前浏览器。':
 '打开路由器的「软件中心 → 中心工具 → 设备插件管理」，'+(i?'在已安装的 v1.0 中选择离线升级。v1.1 兼容不提供交换空间统计的系统。':'选择离线安装或修复，再选择下载的压缩包。')+' 请直接使用压缩包，无需解压。';
}
function detail(i){
 if(i>=0&&!available(i)){refresh();return}
 active=i;
 if(i===1)$('asset').href=official[0];
 if(i===0){
  $('version').options[0].disabled=!listed(0,0);
  $('version').options[0].textContent=listed(0,0)?'首次安装或修复 · v1.0':'首次安装包已下架';
  $('version').options[1].disabled=!listed(0,1);
  $('version').options[1].textContent=listed(0,1)?'从 v1.0 升级 · v1.1':'升级包已下架';
 }
 $('title').textContent=i<0?'校验本地压缩包':products[i][1];
 $('intro').textContent=i<0?'选择从本页下载的文件，浏览器将在本地比对 SHA-256，不会上传文件。':products[i][3];
 $('package').hidden=i<0||i===1;$('versions').hidden=i!==0;
 $('official').hidden=i!==1;$('check').hidden=i>=0&&i!==1;
 $('version').value=i===0&&!listed(0)?'1':'0';$('localPackage').value='';$('verdict').textContent='';
 for(const section of document.querySelectorAll('dialog details'))section.open=false;
 if(i>=0&&i!==1)showPackage(i===0?Number($('version').value):i);
 $('details').showModal();
}
function add(parent,tag,text,style){
 const el=document.createElement(tag);el.textContent=text;
 if(style)el.className=style;
 parent.append(el);return el;
}
function render(){
 const query=$('search').value.trim().toLowerCase();
 $('cards').replaceChildren();
 products.forEach(([id,name,type,description,color,path],i)=>{
  if((i>=2)!==panels||![id,name,type,description].join(' ').toLowerCase().includes(query))return;
  if($('onlyAvailable').checked&&!available(i))return;
  const card=add($('cards'),'article',''),info=add(card,'div','','info');
  const icon=add(info,'span','','icon');icon.style.setProperty('--color',color);
  icon.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+path+'"/></svg>';
  const title=add(info,'div','');add(title,'h3',name);add(title,'small',type);
  add(card,'p',description);
  if(!available(i)){
   add(card,'span',reason()?'暂不提供下载':'该版本已下架','unavailable');
   return;
  }
  add(card,'button',i===1?'官方包与校验':'详情与下载',i===1?'':'primary').onclick=()=>detail(i);
 });
 $('notice').textContent=$('cards').childElementCount?'':($('onlyAvailable').checked?'没有可下载的匹配项，请检查设备选择和搜索条件。':'当前分类没有匹配项，请换个关键词。');
}
for(const id of ['devices','panels'])$(id).onclick=()=>{
 panels=id==='panels';
 $('devices').setAttribute('aria-pressed',!panels);$('panels').setAttribute('aria-pressed',panels);
 $('search').value='';render();
};
$('search').oninput=render;
$('version').onchange=()=>showPackage(Number($('version').value));
$('verify').onclick=()=>detail(-1);
$('localPackage').onchange=async e=>{
 const file=e.target.files[0],out=$('verdict');
 out.dataset.ok='false';out.textContent='';
 if(!file)return;
 const candidates=($('official').hidden?[...packages,official]:[official]).filter(p=>p[1]===file.size);
 if(!candidates.length){out.textContent='文件大小不符，请重新下载。';return}
 try{
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
  if(file!==$('localPackage').files[0])return;
  const item=candidates.find(p=>p[2]===hash);
  out.dataset.ok=Boolean(item);
  out.textContent=item?'校验通过 · '+item[0].split('/').pop():'SHA-256 不符，请重新下载。';
 }catch{if(file===$('localPackage').files[0])out.textContent='无法读取或校验文件，请检查文件和 HTTPS 连接。'}
};
loadPolicy();
