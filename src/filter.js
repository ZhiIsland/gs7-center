// Local SmartDNS trial. Never request a listed domain or store the list in the browser.
let filterNeedsStatus=false;
function canFilter(){
 return location.protocol==='https:'&&device?.filterTrial===true;
}
function showFilter(){
 if(!canFilter()||updating)return;
 resetDialog();
 $('gsTitle').textContent='广告过滤 · 试运行';
 $('gsMeta').textContent='仅在路由器本地测试 · 使用 SmartDNS';
 const box=add($('gsBody'),'div');
 box.id='filterBoxGS';
 box.style.cssText='display:grid;width:100%;min-width:0;gap:10px;grid-template-columns:minmax(0,1fr)';
 add(box,'p','名单保存在路由器内，不会向外发送。仅用测试域名检查拦截与放行，不接管家中设备的上网解析，日常浏览不会因此过滤广告。');
 const heading=add(box,'div','','row');
 const label=add(heading,'label','域名名单');label.htmlFor='filterRulesGS';
 const load=button(heading,'读取名单',()=>edit('list'));load.id='filterListGS';
 const editor=add(box,'textarea');
 editor.id='filterRulesGS';editor.rows=4;editor.spellcheck=false;editor.autocapitalize='none';
 editor.autocomplete='off';editor.setAttribute('autocorrect','off');
 editor.style.cssText='box-sizing:border-box;width:100%;min-width:0;resize:vertical;padding:10px;background:#101622;color:inherit;border:1px solid #3d485c;border-radius:6px;font:14px/1.5 monospace';
 editor.placeholder='请先读取名单';
 const help=add(box,'small','每行一个域名，最多 16 条。例如 ads.example.com，无需填写网址或通配符。');
 help.id='filterHelpGS';editor.setAttribute('aria-describedby',help.id);
 const edits=add(box,'div','','row');
 const save=button(edits,'保存名单',()=>edit('set'));save.id='filterSaveGS';save.className='primaryGS';
 const rollback=button(edits,'恢复上版',()=>edit('rollback'));rollback.id='filterRollbackGS';
 const clear=button(edits,'清空名单',()=>edit('clear'));clear.id='filterClearGS';clear.className='dangerGS';
 function output(id){
  const el=add(box,'output');el.id=id;el.setAttribute('role','status');return el;
 }
 const result=output('filterResultGS');
 const detail=add(box,'p','试运行最长 10 分钟，届时自动停止。关闭窗口不会提前结束。');
 detail.style.cssText='padding-top:12px;border-top:1px solid var(--line)';
 const report=output('filterTrialResultGS');
 const row=add(box,'div','','row');
 const start=button(row,'开始试运行',()=>trial('filter'));start.id='filterStartGS';
 const status=button(row,'刷新试运行状态',()=>trial('filter-status'));status.id='filterStatusGS';
 const stop=button(row,'提前结束',()=>trial('filter-stop'));stop.id='filterStopGS';
 const actions=$('gsActions');
 const smart=typeof canInstallSmart==='function'&&canInstallSmart()&&button(actions,'安装或检查 SmartDNS',()=>{
  if(!pending&&canInstallSmart()&&discard())showSmart();
 });
 button(actions,'关闭',()=>modal.close());
 let snapshot,pending,running=false,stale=false;
 const live=()=>box.isConnected&&modal.open&&canFilter();
 const dirty=()=>snapshot&&editor.value!==snapshot.rules.join('\n');
 const discard=()=>!dirty()||confirm('尚有未保存的修改。放弃修改并继续？');
 const revision=id=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id);
 const valid=name=>typeof name==='string'&&name.length<=127&&/\.[a-z]{2,63}$/.test(name)&&
  name.split('.').every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));
 function message(el,text,warn=false){
  el.textContent=text;el.classList.toggle('note',warn);
 }
 function controls(){
  const busy=!!pending||!canFilter(),locked=busy||!snapshot||stale||filterNeedsStatus;
  load.disabled=status.disabled=busy;
  editor.readOnly=locked;
  save.disabled=locked||!dirty();
  rollback.disabled=locked||!snapshot.rollback;
  clear.disabled=locked||!snapshot.rules.length;
  start.disabled=locked||!snapshot.rules.length||!!dirty();
  stop.disabled=busy||!running;
  if(smart)smart.disabled=busy;
 }
 editor.oninput=()=>{
  if(!editor.readOnly)message(result,dirty()?'修改尚未保存，请先保存再试运行。':'');
  controls();
 };
 modal.addEventListener('close',()=>{
  if(!modal.open||!box.isConnected){pending?.abort();editor.value='';snapshot=null}
 },{once:true});
 function accept(reply,op,names){
  const {revision:id,rules,rollback:previous}=reply;
  if(!revision(id)||!Array.isArray(rules)||rules.length>16||!rules.every(valid)||
     new Set(rules).size!==rules.length||typeof previous!=='boolean'||
     (!rules.length)!==(id==='0'.repeat(32))||(!rules.length&&previous)||
     (op==='set'&&rules.join('\n')!==names.join('\n'))||
     (op==='clear'&&rules.length)||(op==='rollback'&&(previous||!rules.length)))throw Error();
  if((op==='set'||op==='rollback')&&rules.join('\n')!==snapshot.rules.join('\n')){
   if(id===snapshot.revision||previous!==(op==='set'&&snapshot.rules.length>0))throw Error();
  }
  snapshot={revision:id,rules,rollback:previous};stale=false;
  editor.value=rules.join('\n');editor.placeholder='ads.example.com';
  load.textContent='重新读取';
  const count=rules.length+' 条';
  message(result,({list:rules.length?'已读取 '+count+'。':'名单为空。请输入域名并保存。',
   set:'已在路由器保存 '+count+'，尚未开始试运行。',rollback:'已恢复上一版，共 '+count+'。',clear:'已清空名单和上一版。'})[op]);
 }
 async function edit(op){
  if(!live()||pending||updating||({list:load,set:save,rollback,clear})[op].disabled)return;
  let command='filter:'+op,names;
  if(op==='set'){
   names=editor.value.split('\n').map(x=>x.trim().toLowerCase()).filter(Boolean);
   const bad=names.findIndex(name=>!valid(name));
   if(!names.length)return message(result,'请输入域名。删除所有记录请用「清空名单」。',true);
   if(names.length>16)return message(result,'最多保存 16 条，请删减后重试。',true);
   if(bad>=0)return message(result,'第 '+(bad+1)+' 条格式有误。只填完整域名，每条最多 127 个字符。',true);
   if(new Set(names).size!==names.length)return message(result,'名单中有重复域名，请只保留一条。',true);
   if(!confirm('在路由器上保存这 '+names.length+' 条域名？保存后不会自动开始试运行。'))return;
   command+=' '+snapshot.revision+'\n'+names.join('\n');
  }else{
   if(!discard())return;
   if(op==='clear'&&!confirm('清空名单和上一版？清空后无法恢复。'))return;
   if(op==='rollback'&&!confirm('用上一版替换当前名单？恢复后无法撤销。'))return;
   if(op!=='list')command+=' '+snapshot.revision;
  }
  const ctl=pending=new AbortController(),timer=setTimeout(()=>ctl.abort(),10000);
  controls();message(result,op==='list'?'正在读取名单…':'正在更新名单…');
  try{
   const reply=await postCenter(command,ctl.signal);
   if(live())accept(reply,op,names);
  }catch(error){
   if(!live())return;
   const code=error.filter;
   const errors={
    filter_invalid:'请检查域名。不能添加保留域名、内网地址或公共后缀。',
    filter_busy:'路由器正忙。若正在试运行，请先提前结束。',
    filter_conflict:'名单已被其他人修改，本次没有覆盖。请先复制需要保留的内容，再重新读取。',
    filter_storage:'无法保存或读取名单，请检查内置空间，再重新读取。',
    filter_no_rollback:'已没有可恢复的上一版，请重新读取名单。'
   };
   if(!['filter_invalid','filter_busy'].includes(code))stale=true;
   message(result,Object.hasOwn(errors,code)?errors[code]:
    op==='list'?'读取失败，请检查登录状态后重试。':'更新结果未确认，请重新读取名单，不要重复提交。',true);
  }finally{clearTimeout(timer);pending=null;controls()}
 }
 async function trial(op){
  if(!live()||pending||updating||({filter:start,'filter-status':status,'filter-stop':stop})[op].disabled)return;
  if(op==='filter'&&!confirm('使用 SmartDNS 在本机测试拦截和放行？只查询测试域名，最长 10 分钟，不会更改家中设备的上网设置。'))return;
  const ctl=pending=new AbortController(),timer=setTimeout(()=>ctl.abort(),60000);
  running=false;filterNeedsStatus=true;controls();
  message(report,op==='filter'?'正在准备测试…':op==='filter-stop'?'正在结束试运行…':'正在读取试运行状态…');
  try{
   const job=await postCenter('sdns:'+op,ctl.signal);
   if(job.state!=='running'||!revision(job.jobId))throw Error();
   const messages={
    filter_active:'试运行中，测试域名的拦截与放行正常。日常上网未应用过滤。',
    filter_degraded:'试运行异常，测试未通过。请提前结束并检查名单或程序。',
    filter_stopped:'试运行已停止，日常上网未应用过滤。',
    conflict:'试运行所需资源已被占用，请先刷新试运行状态。',
    failed:'测试未完成。请刷新试运行状态，确认已安装 SmartDNS 且名单已保存。'
   };
   for(;;){
    await new Promise(resolve=>setTimeout(resolve,500));
    if(!live()||ctl.signal.aborted)throw Error();
    const reply=await postCenter('sdns:poll '+job.jobId,ctl.signal);
    if(!live())return;
    if(reply.state==='running')continue;
    if(typeof reply.state!=='string'||!Object.hasOwn(messages,reply.state))throw Error();
    running=['filter_active','filter_degraded'].includes(reply.state);
    filterNeedsStatus=reply.state!=='filter_stopped';
    message(report,messages[reply.state],!['filter_active','filter_stopped'].includes(reply.state));
    break;
   }
  }catch{
   if(live())message(report,'试运行结果未确认，请刷新试运行状态，不要重复提交。',true);
  }finally{clearTimeout(timer);pending=null;controls()}
 }
 if(filterNeedsStatus)message(report,'请先刷新试运行状态，确认上次操作结果。',true);
 controls();modal.showModal();
}
