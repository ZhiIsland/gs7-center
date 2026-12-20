'use strict';
const el=id=>document.getElementById(id);
const lookup=el('lookup'), run=el('run'), result=el('result');
const endpoints=new Map([['ali','https://dns.alidns.com/resolve'],['google','https://dns.google/resolve']]);
let active;
function reset(){
 active?.abort();active=null;
 run.disabled=false;run.textContent='查询域名';
 result.hidden=true;
 for(const id of ['verdictDNS','answer','tip'])el(id).textContent='';
}
function display(kind,title,answer='',tip=''){
 result.dataset.kind=kind;
 el('verdictDNS').textContent=title;
 el('answer').textContent=answer;
 el('tip').textContent=tip;
 result.hidden=false;
 result.scrollIntoView({block:'nearest'});
}
function ipv4(value){
 return typeof value==='string'&&value.split('.').length===4&&
  value.split('.').every(part=>/^(0|[1-9][0-9]{0,2})$/.test(part)&&Number(part)<256);
}
function hostName(value){
 if(typeof value!=='string'||/[^a-zA-Z0-9.-]/.test(value))return '';
 const name=value.toLowerCase().replace(/\.$/,'');
 const labels=name.split('.');
 if(name.length>253||labels.length<2||!/^[a-z]{2,63}$/.test(labels.at(-1))||
    /\.(local|internal|localhost|invalid|test|example|lan|home|arpa|onion)$/.test(name)||
    !labels.every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))return '';
 return name;
}
function interpret(data,name,expected){
 const q=Array.isArray(data.Question)?data.Question:[data.Question];
 if(data.TC!==false||q.length!==1||q[0]?.type!==1||hostName(q[0].name)!==name)throw Error();
 if(data.Status===3)return display('warn','暂时查不到这个域名','请检查拼写和服务商后台的记录。');
 if(data.Status!==0)throw Error();
 const rows=data.Answer===undefined?[]:data.Answer;
 if(!Array.isArray(rows))throw Error();
 if(rows.some(r=>r.type===5))return display('warn','域名使用了别名','请在服务商后台查看别名指向，无法直接比对家里的地址。');
 if(!rows.length)return display('warn','暂时没有 IPv4 地址','请确认服务商后台已经有 A 记录。');
 if(!rows.every(r=>r.type===1&&hostName(r.name)===name&&ipv4(r.data)))throw Error();
 const addresses=[...new Set(rows.map(r=>r.data))];
 const answer=addresses.join('、');
 const tip='仅代表本次公共 DNS 查询结果。刚更新时可能仍有缓存，请到服务商后台核对。';
 if(addresses.length>1)return display('warn','查到多个地址',answer,'可能使用了代理或多条记录。'+tip);
 if(!expected)return display('info','查到了 IPv4 地址',answer,tip);
 const match=addresses[0]===expected;
 display(match?'match':'warn',match?'与填写的地址一致':'与填写的地址不同',answer,tip);
}
lookup.oninput=lookup.onreset=reset;
window.addEventListener('pagehide',()=>lookup.reset());
lookup.onsubmit=async event=>{
 event.preventDefault();
 if(active)return;
 reset();
 const name=hostName(el('host').value.trim()),expected=el('expected').value.trim();
 const endpoint=endpoints.get(el('resolver').value);
 if(!endpoint||!name)return display('warn','请填写完整的公开域名','只填域名，不要带网址前缀、端口或路径。');
 if(expected&&!ipv4(expected))return display('warn','请检查公网 IPv4 地址','用英文句点分隔四组数字，每组是 0 到 255。');
 const controller=new AbortController();
 active=controller;run.disabled=true;run.textContent='查询中…';
 const timer=setTimeout(()=>controller.abort(),8000);
 try{
  const url=new URL(endpoint);
  url.search=new URLSearchParams({name,type:'A'});
  const response=await fetch(url,{signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store'});
  if(!response.ok||!response.headers.get('content-type')?.toLowerCase().startsWith('application/json'))throw Error();
  const data=await response.json();
  if(active===controller)interpret(data,name,expected);
 }catch{
  if(active===controller)display('warn','本次查询未完成','请检查网络，或换一个查询服务再试。无法据此判断域名更新是否成功。');
 }finally{
  clearTimeout(timer);
  if(active===controller){
   active=null;run.disabled=false;run.textContent='查询域名';
  }
 }
};
reset();
