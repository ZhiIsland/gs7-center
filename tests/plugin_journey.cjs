// Two complete offline journeys with a simulated ASUS session. Never contact a router.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),session='gs7-journey-'+process.pid;
const origin='https://'+session+'.invalid';
const src=n=>fs.readFileSync(path.join(root,'src',n),'utf8');
const read=n=>fs.readFileSync(path.join(root,'docs/plugins',n));
const shell=process.env.GS7_JOURNEY_WEB;
const web=n=>fs.readFileSync(path.join(shell,n),'utf8');
let pageSource,menuScript;
if(shell){
 pageSource=web('GS7_Center.asp').replace(/<%.*?%>/g,'');
 const menu=web('require/modules/menuTree.js').match(/\{\nmenuName: "软件中心",[\s\S]*?index: "menu_Setting",[\s\S]*?\n\]\n\}/)[0];
 const renderer=web('state.js').match(/var getMenuCode = function\(\)[\s\S]*?(?=var getTabCode = function\(\))/)[0];
 menuScript='var webWrapper=false,based_modelid="GS7",ui_lang="CN",menuExclude={tabs:[],menus:[]},clickedItem={menu:0},menuList=['+menu+'];'+
  'function goToPage(i,t,o){location.href=o.title}'+renderer+
  ';function show_menu(){document.getElementById("mainMenu").innerHTML=getMenuCode()}';
}else{
 let script=src('center.js');
 for(const file of ['bundle','backup','smart','space','traffic','speed','plot']){
  const slot=file==='plot'?'CHART':file.toUpperCase();
  script=script.replace('/*'+slot+'*/',()=>src(file+'.js'));
 }
 pageSource='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  src('center.html').replace('/*SCRIPT*/',()=>script);
}
const payloads=JSON.parse(require('node:child_process').execFileSync('python3',['-B','-c',
 'import json,sys;sys.path.insert(0,"tools");import plugin_sdk as s;print(json.dumps([s.UPTIME_V1.decode(),s.UPTIME_V11.decode()]))'],{cwd:root}));
const plugins=['memcheck','uptime'];
const scripts={memcheck:[read('memcheck.sh').toString(),read('memcheck-1.1.sh').toString()],uptime:payloads};
async function journey(browser,width){
 const ctx=await browser.newContext({viewport:{width,height:820},serviceWorkers:'block'});
 try{
  const page=await ctx.newPage(),errors=[],calls=[],external=[];
  page.setDefaultTimeout(5000);
  page.on('pageerror',err=>errors.push(err.message));
  const versions={memcheck:'',uptime:''},prefs={memcheck:{unit:'MiB'},uptime:{format:'detailed'}};
  const jobs={memcheck:'1'.repeat(32),uptime:'2'.repeat(32)};
  let expire=null;
  function respond(body){
   const extra={};
   if(body.startsWith('preferences:')){
    if(body==='preferences:set memcheck GiB')prefs.memcheck.unit='GiB';
    else if(body==='preferences:set uptime compact')prefs.uptime.format='compact';
    else assert.equal(body,'preferences:status');
    return {ok:true,preferences:prefs};
   }
   if(body!=='status'){
    const line=body.split('\n')[0],[op,id]=line.split(':');
    assert.ok(plugins.includes(id),line);
    if(['install','upgrade'].includes(op)){
     const upgrade=op==='upgrade';
     assert.equal(versions[id],upgrade?'1.0':'');
     assert.equal(body,op+':'+id+'\n'+scripts[id][+upgrade]);
     versions[id]=upgrade?'1.1':'1.0';
    }else{
     assert.ok(versions[id]);
     if(op==='rollback'){
      assert.equal(versions[id],'1.1');versions[id]='1.0';
     }else if(op==='remove')versions[id]='';
     else if(op==='start')Object.assign(extra,{jobState:'running',jobId:jobs[id]});
     else{
      assert.equal(body,'poll:'+id+':'+jobs[id]);
      Object.assign(extra,{jobState:'done',jobId:jobs[id]},id==='memcheck'?{memory:[2097152,1048576,0,0]}:{uptimeSeconds:90061});
     }
    }
   }
   for(const id of plugins)Object.assign(extra,{[id]:versions[id]?'installed':'absent',[id+'Async']:1,
    [id+'Version']:versions[id],[id+'Rollback']:+(versions[id]==='1.1')});
   return {ok:true,enabled:{monitor:1,storage:1,tools:1,subnet:1,accel:1},jffs:[20480,32768],pluginPreferences:true,...extra};
  }
  await ctx.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),name=url.pathname.slice(1);
   if(url.origin!==origin){
    const headers=await req.allHeaders();
    if(url.href!=='https://zhiisland.github.io/gs7-center/compatibility.json'||req.method()!=='GET'||headers.cookie||headers.referer||headers.authorization)
     errors.push('unexpected external request '+url.origin);
    external.push(name);
    return route.abort('internetdisconnected');
   }
   if(name==='GS7_Center.asp')return route.fulfill({contentType:'text/html; charset=utf-8',body:pageSource});
   if(name.startsWith('images/gs7-center/'))return route.fulfill({contentType:'image/png',body:fs.readFileSync(path.join(root,'src/icons',path.basename(name)))});
   if(name!=='gs7_center.cgi'){
    if(name==='login')errors.push('followed an expired session redirect');
    if(shell&&['form_style.css','index_style.css'].includes(name))return route.fulfill({contentType:'text/css',body:web(name)});
    if(shell&&name.endsWith('.js'))return route.fulfill({contentType:'text/javascript',body:name==='state.js'?menuScript.replace('webWrapper=false','webWrapper='+(width>=1014)):''});
    return route.abort();
   }
   const body=req.postData(),command=body.split('\n')[0];calls.push(command);
   if(req.method()!=='POST'||req.headers()['x-gs7-center']!=='1')errors.push('wrong management transport');
   if(expire&&expire.command===command){
    const mode=expire.mode;expire=null;
    if(mode==='redirect')return route.fulfill({status:302,headers:{location:origin+'/login'}});
    if(mode==='afterWrite')respond(body);
    if(mode==='html'||mode==='afterWrite')return route.fulfill({contentType:'text/html',body:'<form>login-placeholder</form>'});
    return route.fulfill({status:401,json:{ok:false}});
   }
   try{return route.fulfill({json:respond(body)})}
   catch(error){errors.push(error.message);return route.abort()}
  });
  const loc=s=>page.locator(s),click=s=>loc(s).click(),dialog=loc('#gsModal');
  const button=name=>dialog.getByRole('button',{name,exact:true});
  const press=name=>button(name).click();
  const accept=()=>page.once('dialog',d=>d.accept());
  const close=()=>click('#gsClose');
  const text=part=>dialog.getByText(part,{exact:false}).first().waitFor();
  const tile=id=>'[data-device="'+id+'"]';
  const pack=async(id,v)=>{
   const name=id+'-'+v+'.tar.gz';
   if(v==='1.1')accept();
   const picker=page.waitForEvent('filechooser');
   await press(v==='1.0'?'选择本地安装包':'选择本地更新包');
   await (await picker).setFiles({name,buffer:read(name),mimeType:'application/gzip'});
  };
  const fits=async()=>{
   assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   assert.ok(!(await dialog.innerText()).includes('login-placeholder'));
  };
  await page.goto(origin+'/GS7_Center.asp');
  if(shell){
   if(width<1014)await click('#gsMobile [aria-controls=mainMenu]');
   await Promise.all([page.waitForEvent('load'),click('#GS7_Center_menu')]);
  }
  await loc('#disksGS b').first().waitFor();
  expire={command:'status',mode:'html'};
  await click('#refreshgs');await loc('#msgGS').getByText('请检查登录会话',{exact:false}).waitFor();
  assert.equal(await loc('#disksGS b').count(),0);
  await click('#refreshgs');await loc('#disksGS b').first().waitFor();
  await click('#marketGS');await loc('#marketStatusGS').getByText('市场暂不可用',{exact:false}).waitFor();
  const positions=await loc('#devicesGS article:visible').evaluateAll(items=>items.map(el=>el.getBoundingClientRect().top));
  assert.equal(positions.length,3);
  assert.ok(new Set(positions).size<3,'device market must remain a grid while offline');
  await click('#memDetailGS');await press('在线安装');await text('未提交到设备');
  assert.equal(versions.memcheck,'');
  expire={command:'install:memcheck',mode:'401'};
  await pack('memcheck','1.0');await text('结果待确认');await fits();
  assert.equal(versions.memcheck,'');assert.equal(await button('在线安装').count(),0);
  await press('刷新设备状态');await text('状态已刷新');
  await pack('memcheck','1.0');await text('安装完成');await close();
  await click('#uptimeMarketGS');await click('#gsBody summary');
  await press('从市场下载安装');await text('下载或校验失败');
  assert.equal(versions.uptime,'');await pack('uptime','1.0');await text('系统运行时间已安装');
  await close();await click('#toolsGS');
  for(const id of plugins){
   await click(id==='memcheck'?'#memManageGS':'#uptimeOpenGS');
   await press('显示设置');await text('每项可单独保存');
   const selected=id==='memcheck'?'GiB':'compact';
   await loc('#pref-'+id).selectOption(selected);
   await click('#gsBody .row:has(#pref-'+id+') .primaryGS');await text('显示设置已保存');await close();
  }
  for(const id of plugins){
   await click(id==='memcheck'?'#memManageGS':'#uptimeOpenGS');
   if(id==='uptime'){
    expire={command:'upgrade:uptime',mode:'redirect'};
    await pack(id,'1.1');await text('尚未确认');await fits();
    assert.deepEqual(versions,{memcheck:'1.1',uptime:'1.0'});
    assert.ok(await button('更新到 1.1').isDisabled());
    await close();await click('#homeGS');await click('#refreshgs');await loc(tile(id)).waitFor();
    await click(tile(id));
   }
   await pack(id,'1.1');await text('已更新到 1.1');await fits();await close();
  }
  await click('#homeGS');
  for(const id of plugins){
   assert.match(await loc(tile(id)).innerText(),/1\.1/);
   expire={command:'poll:'+id+':'+jobs[id],mode:'html'};
   const before=calls.length;
   await click(tile(id));
   assert.equal(calls.length,before);
   await press(id==='memcheck'?'运行诊断':'查看运行时间');
   await text(id==='memcheck'?'诊断失败':'暂时无法读取');
   assert.equal(await loc('#gsBody .memoryGS').count(),0);
   assert.ok(!/01:01:01|GiB/.test(await loc('#gsBody').innerText()));
   await press(id==='memcheck'?'刷新诊断':'查看运行时间');
   await text(id==='memcheck'?'2.000 GiB':'1 天 01:01:01');await fits();await close();
  }
  for(const id of plugins){
   await click(tile(id));
   accept();await press('回退到 1.0');await text('已恢复到 1.0');await close();
   await click(tile(id));await press(id==='memcheck'?'运行诊断':'查看运行时间');
   await text(id==='memcheck'?'2.000 GiB':'1 天 01:01:01');
   if(id==='memcheck'){
    // Exercise both the result view and the management view losing the same receipt.
    if(width>1000)await press('管理插件');
    expire={command:'remove:memcheck',mode:'afterWrite'};
   }
   accept();await press('卸载插件');
   if(id==='memcheck'){
    await text('卸载结果待确认');await fits();
    assert.equal(versions.memcheck,'');
    for(const action of ['卸载插件','运行诊断','刷新诊断'])
     assert.ok(!await button(action).count()||await button(action).isDisabled());
    await press('刷新设备状态');await text('未安装');
    assert.ok(await button('选择本地安装包').isEnabled());
    await close();
    assert.match(await loc(tile('uptime')).innerText(),/1\.1/);
   }
   await loc(tile(id)).waitFor({state:'detached'});
  }
  assert.deepEqual(versions,{memcheck:'',uptime:''});
  assert.deepEqual(prefs,{memcheck:{unit:'GiB'},uptime:{format:'compact'}});
  // Opening the market and the two download attempts each check availability.
  // No catalog/package request or local operation bypasses an unavailable listing.
  assert.deepEqual(external,Array(3).fill('gs7-center/compatibility.json'));
  assert.deepEqual(calls.filter(c=>/^(install|upgrade|rollback|remove):/.test(c)),[
   'install:memcheck','install:memcheck','install:uptime','upgrade:memcheck','upgrade:uptime','upgrade:uptime',
   'rollback:memcheck','remove:memcheck','rollback:uptime','remove:uptime']);
  assert.deepEqual(errors,[]);
  console.log('PASS',session,width,shell?'ASUS template':'source','offline install/update, session rejection, preferences, rollback and removal');
 }finally{await ctx.close()}
}
(async()=>{
 const executablePath=process.env.GS7_HEADLESS_SHELL;
 const browser=await chromium.launch(executablePath?{executablePath,headless:true}:{channel:'chrome',headless:true});
 try{for(const width of [320,1280])await journey(browser,width)}
 finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
