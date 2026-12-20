'use strict';
const $=id=>document.getElementById(id);
const packages={
 memcheck:[
  ['plugins/memcheck-1.0.tar.gz',634,'09fe37c620b21452159497dcd68e46d07214822f3f2f900a1f68e7e95a088baa'],
  ['plugins/memcheck-1.1.tar.gz',730,'7322848a417ac9b0eaa2bfade83150e583d2cdc1e6cd18bc6d24bee45d52fc8c']
 ],
 uptime:[
  ['plugins/uptime-1.0.tar.gz',658,'411bf8ced7b295e85d903e3cc0b45568e8f5a9813742b88b5370a8f03394a620'],
  ['plugins/uptime-1.1.tar.gz',797,'184fe6eaabf66a4954c4de66ea1dd69bd632b7c42261df6372fcfd4588993d22']
 ],
 'cpu-pulse':[['panels/cpu-pulse.tar.gz',182,'9bcd0d57007151053ec302dcc02a0b328179c50e80692f1efa3d1315bb44ad0f']],
 'ram-balance':[['panels/ram-balance.tar.gz',195,'11cd2a2120c207c882c07540be4186b8be9e386c5cc2dc820261fc61280f24c5']],
 'system-pair':[['panels/system-pair.tar.gz',197,'0351149e637caf5eee5e8b0c5771c7deb1c446e381a9c6fd1d897fb206c10155']]
};
const official=['https://github.com/jeessy2/ddns-go/releases/download/v6.18.2/ddns-go_6.18.2_linux_arm64.tar.gz',4319464,'98ab717c0519096f98dbca59f423092e038e4ced5d284d086438437c3b3a3173'];
$('assetHash').textContent=official[1]+' 字节\n'+official[2];
const products=[
 ['memcheck','内存诊断','系统工具 · 只读','查看可用内存和交换空间占用，诊断过程中不会启用交换空间。','#ed4265','M3 5h26v19H3zM11 28h10M6 15h5l3-6 4 11 3-5h5'],
 ['ddns-go','DDNS-Go','动态域名 · v6.18.2','离线安装后，在路由器 HTTPS 后台管理 DNSPod 或 Cloudflare 的 IPv4 动态解析。','#427ef4','M29 16a13 13 0 1 1-26 0 13 13 0 1 1 26 0M3 16h26M16 3c-8 6-8 20 0 26 8-6 8-20 0-26'],
 ['uptime','系统运行时间','系统工具 · 只读','查看路由器从上次开机到现在运行了多久，无需联网。','#17b5a3','M5 10a13 13 0 1 1-1 10M4 4v7h7M16 9v8l6 3'],
 ['cpu-pulse','CPU 负载','个人面板 · v1.0','对比服务开启前后的处理器使用率。','#935eed','M6 6h20v20H6zM11 11h10v10H11zM11 2v4m10-4v4M11 26v4m10-4v4M2 11h4m-4 10h4m20-10h4m-4 10h4'],
 ['ram-balance','内存余量','个人面板 · v1.0','同时查看内存占用比例和空闲容量。','#e28b28','M2 8h28v16H2zM7 13v5m6-5v5m6-5v5m6-5v5M7 24v3m6-3v3m6-3v3m6-3v3'],
 ['system-pair','双指标速览','个人面板 · v1.0','并排查看 CPU 和内存使用率。','#149ec5','M3 5h26v22H3zM9 21v-5m7 5V10m7 11v-8']
];
const target={model:'GS7',architecture:'arm64',firmware:'3.0.0.6.102_58624',center:'0.1.0-dev'};
const limits={model:'仅适用于 GS7 标准版。',architecture:'需要 ARM 64 位处理器。',firmware:'需要 3.0.0.6.102_58624 测试固件。',center:'需要已集成的软件中心 0.1.0-dev。'};
const reviewed={'memcheck':['1.0','1.1'],'uptime':['1.0','1.1'],'ddns-go':['6.18.2'],'cpu-pulse':['1.0'],'ram-balance':['1.0'],'system-pair':['1.0']};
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
function available(i){return reviewed[products[i][0]].some((_,v)=>listed(i,v))}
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
 const key=products[active]?.[0],v=Number($('version').value);
 const expected=key==='ddns-go'?official:packages[key]?.[v];
 if(!expected||!listed(active,v)||id!==(key==='ddns-go'?'asset':'download')||$(id).getAttribute('href')!==expected[0]){
  e.preventDefault();refresh();
 }
};
let panels=false;
const isPanel=id=>packages[id]?.[0][0].startsWith('panels/')===true;
function showPackage(i){
 const key=products[active]?.[0],pkg=packages[key]?.[i];
 if(!pkg||!listed(active,i)){refresh();return}
 const [url,size,hash]=pkg,name=url.split('/')[1];
 $('download').href=url;$('download').download=name;
 $('download').textContent='下载 '+name;
 $('hash').textContent=size+' 字节\n'+hash;
 $('guide').textContent=key==='uptime'?
 '在路由器的「软件中心 → 中心工具 → 系统运行时间」打开「管理插件」。'+
 (i?'已安装 1.0 时点「选择本地更新包」。':'首次安装请点「选择本地安装包」。')+
 '修复时请下载与已装版本相同的包，点「选择本地修复包」。无需解压。若找不到入口，请先确认测试固件已支持此插件。':
 isPanel(key)?'在「中心工具 → 导入面板」选择下载的压缩包。面板仅保存在当前浏览器。':
 '打开路由器的「软件中心 → 中心工具 → 设备插件管理」，'+(i?'在已安装的 v1.0 中选择离线升级。v1.1 兼容不提供交换空间统计的系统。':'选择离线安装或修复，再选择下载的压缩包。')+' 请直接使用压缩包，无需解压。';
}
function detail(i){
 if(i>=0&&!available(i)){refresh();return}
 active=i;
 const key=products[i]?.[0],external=key==='ddns-go',versions=packages[key]?.length>1;
 for(const id of ['download','asset'])$(id).removeAttribute('href');
 if(external)$('asset').href=official[0];
 if(versions){
  $('version').options[0].disabled=!listed(i,0);
  $('version').options[0].textContent=listed(i,0)?'首次安装或修复 · v1.0':'首次安装包已下架';
  $('version').options[1].disabled=!listed(i,1);
  $('version').options[1].textContent=listed(i,1)?'从 v1.0 升级 · v1.1':'升级包已下架';
 }
 $('title').textContent=i<0?'校验本地压缩包':products[i][1];
 $('intro').textContent=i<0?'选择从本页下载的文件，浏览器将在本地比对 SHA-256，不会上传文件。':products[i][2]+'。'+products[i][3];
 $('package').hidden=i<0||external;$('versions').hidden=!versions;
 $('official').hidden=!external;$('check').hidden=i>=0&&!external;
 $('version').value=versions&&!listed(i)?'1':'0';$('localPackage').value='';$('verdict').textContent='';
 for(const section of document.querySelectorAll('dialog details'))section.open=false;
 if(i>=0&&!external)showPackage(Number($('version').value));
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
  if(isPanel(id)!==panels||![id,name,type,description].join(' ').toLowerCase().includes(query))return;
  if($('onlyAvailable').checked&&!available(i))return;
  const card=add($('cards'),'article',''),info=add(card,'button','');
  const icon=add(info,'span','','icon');icon.style.setProperty('--color',color);
  icon.innerHTML='<svg viewBox="0 0 32 32" aria-hidden="true"><path d="'+path+'"/></svg>';
  const unavailable=!available(i);
  add(info,'span',name+(unavailable&&!reason()?'（已下架）':''),'name');
  info.disabled=unavailable;
  if(unavailable)info.title=reason()||'该版本已下架';
  else {
   info.setAttribute('aria-haspopup','dialog');
   info.onclick=()=>detail(i);
  }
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
 const candidates=($('official').hidden?[...Object.values(packages).flat(),official]:[official]).filter(p=>p[1]===file.size);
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
