'use strict';
const $=id=>document.getElementById(id);
const packages=[
 ['plugins/memcheck-1.0.tar.gz',634,'09fe37c620b21452159497dcd68e46d07214822f3f2f900a1f68e7e95a088baa'],
 ['plugins/memcheck-1.1.tar.gz',730,'7322848a417ac9b0eaa2bfade83150e583d2cdc1e6cd18bc6d24bee45d52fc8c'],
 ['panels/cpu-pulse.tar.gz',182,'9bcd0d57007151053ec302dcc02a0b328179c50e80692f1efa3d1315bb44ad0f'],
 ['panels/ram-balance.tar.gz',195,'11cd2a2120c207c882c07540be4186b8be9e386c5cc2dc820261fc61280f24c5'],
 ['panels/system-pair.tar.gz',197,'0351149e637caf5eee5e8b0c5771c7deb1c446e381a9c6fd1d897fb206c10155']
];
const products=[
 ['memcheck','内存诊断','系统工具 · 只读','查看可用内存和交换空间占用，诊断过程中不会启用交换空间。','#4a80fa','M3 6h18v12H3z M6 12h3l2-3 3 6 2-3h2'],
 ['ddns-go','DDNS-Go','动态域名 · 离线准备','检查 ARM64 客户端文件和存储空间。暂未开放在线安装或域名更新。','#12baa7','M12 2a10 10 0 1 0 .01 0M2 12h20M12 2q-9 10 0 20 9-10 0-20'],
 ['cpu-pulse','CPU 负载','个人面板 · v1.0','对比服务开启前后的处理器使用率。','#875aff','M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3M9 19v3m6-3v3'],
 ['ram-balance','内存余量','个人面板 · v1.0','同时查看内存占用比例和空闲容量。','#497af8','M2 6h20v11H2zM6 10v3m4-3v3m4-3v3m4-3v3M5 17v2m5-2v2m4-2v2m5-2v2'],
 ['system-pair','双指标速览','个人面板 · v1.0','并排查看 CPU 和内存使用率。','#0cb8ae','M3 20V4m0 16h18M8 15v-4m5 4V5m5 10V8']
];
let panels=false;
function showPackage(i){
 const [url,size,hash]=packages[i],name=url.split('/')[1];
 $('download').href=url;$('download').download=name;
 $('download').textContent='下载 '+name;
 $('hash').textContent=size+' 字节\n'+hash;
 $('guide').textContent=i>1?'在「中心工具 → 导入面板」选择下载的压缩包。面板仅保存在当前浏览器。':
 '打开路由器的「软件中心 → 中心工具 → 设备插件管理」，'+(i?'在已安装的 v1.0 中选择离线升级。v1.1 兼容不提供交换空间统计的系统。':'选择离线安装或修复，再选择下载的压缩包。')+' 请直接使用压缩包，无需解压。';
}
function detail(i){
 $('title').textContent=i<0?'校验本地压缩包':products[i][1];
 $('intro').textContent=i<0?'选择从本页下载的文件，浏览器将在本地比对 SHA-256，不会上传文件。':products[i][3];
 $('package').hidden=i<0||i===1;$('versions').hidden=i!==0;
 $('upstream').hidden=i!==1;$('check').hidden=i>=0;
 $('version').value='0';$('localPackage').value='';$('verdict').textContent='';
 document.querySelector('details').open=false;
 if(i>=0&&i!==1)showPackage(i);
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
  const card=add($('cards'),'article',''),info=add(card,'div','','info');
  const icon=add(info,'span','','icon');icon.style.setProperty('--color',color);
  icon.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+path+'"/></svg>';
  const title=add(info,'div','');add(title,'h3',name);add(title,'small',type);
  add(card,'p',description);
  add(card,'button',i===1?'查看准备步骤':'详情与下载',i===1?'':'primary').onclick=()=>detail(i);
 });
 $('notice').textContent=$('cards').childElementCount?'':'当前分类没有匹配项，请换个关键词。';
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
 const item=packages.find(p=>p[1]===file.size);
 if(!item){out.textContent='文件大小不符，请重新下载。';return}
 try{
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
  if(file!==$('localPackage').files[0])return;
  out.dataset.ok=hash===item[2];
  out.textContent=hash===item[2]?'校验通过 · '+item[0].split('/')[1]:'SHA-256 不符，请重新下载。';
 }catch{out.textContent='当前浏览器无法校验，请使用 HTTPS 访问。'}
};
render();
