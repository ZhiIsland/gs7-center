// Simulate authenticated management requests only. All other network access is blocked.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const session='gs7-filter-'+process.pid;
const src=name=>fs.readFileSync(path.resolve(__dirname,'../src',name),'utf8');
let script=src('center.js');
for(const file of ['bundle','space','backup','smart','filter','speed','traffic','plot']){
 const slot='/*'+(file==='plot'?'CHART':file.toUpperCase())+'*/';
 assert.ok(script.includes(slot),slot);
 script=script.replace(slot,()=>src(file+'.js'));
}
const html='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
 src('center.html').replace('/*SCRIPT*/',()=>script);
(async()=>{
 const executablePath=process.env.GS7_HEADLESS_SHELL;
 const browser=await chromium.launch(executablePath?{executablePath,headless:true}:{channel:'chrome',headless:true});
 let ctx;
 try{
  ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:320,height:760}});
  const page=await ctx.newPage(),calls=[],errors=[];
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  const id='f3'.repeat(16),poll='sdns:poll '+id;
  const rev=n=>n.toString(16).padStart(32,'0');
  let allowed=true,mode='',held,version=0,previous=[],rules=[],polls;
  await ctx.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.hostname!==session+'.invalid'){errors.push('external request');return route.abort()}
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
   if(url.pathname.startsWith('/images/gs7-center/'))return route.fulfill({contentType:'image/png',
    body:fs.readFileSync(path.resolve(__dirname,'../src/icons',path.basename(url.pathname)))});
   if(url.pathname!=='/gs7_center.cgi'){errors.push('unrecognized path');return route.abort()}
   const cmd=req.postData(),reply=fields=>route.fulfill({json:{ok:true,...fields}});
   if(cmd==='status')return reply({enabled:{monitor:1,storage:1,accel:1,subnet:1,tools:1},memcheck:'absent',
    smartInstall:true,filterTrial:allowed,jffs:[20480,40252]});
   if(url.protocol!=='https:'||req.method()!=='POST'||req.headers()['x-gs7-center']!=='1')errors.push('bad transport');
   calls.push(cmd);
   if(cmd.startsWith('filter:')){
    if(mode==='badList')return reply({revision:'bad',rules:['login-private'],rollback:false});
    if(mode.startsWith('filter_'))return reply({ok:false,error:mode});
    if(cmd!=='filter:list'){
     const [head,...next]=cmd.split('\n');
     const [op,expected]=head.split(' ');
     if(expected!==rev(version))return reply({ok:false,error:'filter_conflict'});
     if(op==='filter:set'){previous=rules;rules=next;version++}
     else if(op==='filter:rollback'){rules=previous;previous=[];version++}
     else if(op==='filter:clear'){rules=[];previous=[];version=0}
     else{errors.push('unknown rule operation');return route.abort()}
     if(mode==='lost')return route.abort('connectionreset');
    }
    return reply({revision:rev(version),rules,rollback:!!previous.length});
   }
   if(['sdns:filter','sdns:filter-status','sdns:filter-stop'].includes(cmd)){
    if(mode==='lost')return route.abort('connectionreset');
    polls=0;
    return reply({state:'running',jobId:id});
   }
   if(cmd===poll){
    if(mode==='hold'){held=route;return}
    return reply({state:polls++?mode:'running'});
   }
   errors.push('unexpected command');return route.abort();
  });
  const loc=id=>page.locator('#'+id),click=id=>loc(id).click();
  const open=async(protocol='https')=>{
   await page.goto(protocol+'://'+session+'.invalid/');
   await loc('disksGS').locator('b').first().waitFor();
   await click('toolsGS');
   if(allowed===true&&protocol==='https')await click('filterOpenGS');
   else assert.ok(await loc('filterOpenGS').isHidden());
  };
  const wait=text=>page.waitForSelector('#filterResultGS:has-text("'+text+'")');
  const trial=text=>page.waitForSelector('#filterTrialResultGS:has-text("'+text+'")');
  const confirm=async(id,accept=true)=>{
   page.once('dialog',dialog=>accept?dialog.accept():dialog.dismiss());await click(id);
  };
  const fits=async()=>assert.ok(await loc('gsModal').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const list='filterListGS',save='filterSaveGS',rollback='filterRollbackGS',clear='filterClearGS';
  const start='filterStartGS',status='filterStatusGS',stop='filterStopGS',editor=loc('filterRulesGS');
  const ad='ads.example.com',second='tracking.example.org';
  await open('http');
  for(allowed of [false,1,'true',undefined])await open();
  allowed=true;await open();await fits();
  assert.deepEqual(calls,[]);
  assert.equal(await loc('filterBoxGS').locator('a').count(),0);
  assert.ok(await loc(start).isDisabled()&&await loc(save).isDisabled());
  await click(list);await wait('名单为空');assert.deepEqual(calls.splice(0),['filter:list']);
  assert.ok(await loc(rollback).isDisabled()&&await loc(clear).isDisabled());
  for(const dismiss of [
   ()=>click('gsClose'),
   ()=>loc('gsActions').getByRole('button',{name:'关闭',exact:true}).click(),
   ()=>page.keyboard.press('Escape'),
   ()=>page.mouse.click(1,1)
  ]){
   await editor.fill(ad);
   const draft=await editor.elementHandle();
   for(const accept of [false,true]){
    const prompt=page.waitForEvent('dialog').then(async d=>{
     const question=d.message();
     await (accept?d.accept():d.dismiss());
     assert.match(question,/放弃修改/);
    });
    await Promise.all([prompt,dismiss()]);
    if(!accept){
     assert.ok(await loc('gsModal').isVisible());
     assert.equal(await editor.inputValue(),ad);
    }
   }
   await editor.waitFor({state:'detached'});
   assert.equal(await draft.evaluate(el=>el.value),'');
   await draft.dispose();
   assert.deepEqual(calls,[]);
   await click('filterOpenGS');assert.equal(await editor.inputValue(),'');
   await click(list);await wait('名单为空');assert.deepEqual(calls.splice(0),['filter:list']);
  }
  // Forced shutdown, e.g. session cleanup, must bypass draft confirmation.
  await editor.fill(ad);
  const unexpected=d=>{errors.push('blocked session cleanup');return d.dismiss()};
  page.on('dialog',unexpected);
  await loc('gsModal').evaluate(el=>el.close());
  await editor.waitFor({state:'detached'});
  page.off('dialog',unexpected);
  await click('filterOpenGS');assert.equal(await editor.inputValue(),'');
  await click(list);await wait('名单为空');assert.deepEqual(calls.splice(0),['filter:list']);
  for(const [input,warning] of [['https://bad.example.com','格式有误'],['192.0.2.1','格式有误'],['*.example.com','格式有误'],
   ['aaa.example.com\nbind :53','格式有误'],['a'.repeat(64)+'.com','格式有误'],
   [ad+'\n'+ad.toUpperCase(),'重复域名'],[Array.from({length:17},(_,i)=>'a'+i+'.example.com').join('\n'),'最多保存']]){
   await editor.fill(input);await click(save);await wait(warning);
  }
  await editor.fill('  '+ad.toUpperCase()+'\n');await confirm(save,false);
  assert.deepEqual(calls,[]);
  await confirm(save);await wait('保存 1 条');
  assert.deepEqual(calls.splice(0),['filter:set '+rev(0)+'\n'+ad]);
  assert.ok(await loc(start).isEnabled());
  await editor.fill(ad+'\n'+second+'\n');assert.ok(await loc(start).isDisabled());
  await confirm(save);await wait('保存 2 条');
  await confirm(rollback,false);assert.equal(rules.length,2);
  await confirm(rollback);await wait('已恢复上一版');
  assert.equal(await editor.inputValue(),ad);
  assert.deepEqual(calls.splice(0),['filter:set '+rev(1)+'\n'+ad+'\n'+second,'filter:rollback '+rev(2)]);
  assert.ok(await loc(rollback).isDisabled());
  await editor.fill(second);version++; // Another management session changed the revision.
  await confirm(save);await wait('没有覆盖');assert.equal(await editor.inputValue(),second);
  assert.ok(await loc(save).isDisabled()&&await loc(start).isDisabled());
  await confirm(list,false);assert.equal(await editor.inputValue(),second);
  await confirm(list);await wait('已读取');assert.equal(await editor.inputValue(),ad);
  mode='filter_invalid';await editor.fill('example.local');await confirm(save);await wait('保留域名');
  assert.deepEqual(rules,[ad]);
  mode='lost';await editor.fill(second);await confirm(save);await wait('结果未确认');
  assert.ok(await loc(save).isDisabled());assert.deepEqual(rules,[second]);
  mode='';await confirm(list);await wait('已读取');
  assert.equal(await editor.inputValue(),second);
  mode='filter_busy';await confirm(clear);await wait('路由器正忙');
  assert.deepEqual(rules,[second]);
  mode='filter_no_rollback';await confirm(rollback);await wait('没有可恢复');
  assert.ok(await loc(start).isDisabled());
  mode='filter_storage';await click(list);await wait('内置空间');
  mode='filter_busy';await click(list);await wait('路由器正忙');
  assert.ok(await loc(clear).isDisabled());
  mode='badList';await click(list);await wait('读取失败');
  assert.ok(!(await loc('gsModal').innerText()).includes('login-private'));
  assert.ok(await loc(clear).isDisabled());
  mode='';await click(list);await wait('已读取');
  calls.length=0;
  await confirm(start,false);assert.deepEqual(calls,[]);
  mode='filter_active';await confirm(start);await trial('拦截与放行正常');
  assert.deepEqual(calls.splice(0),['sdns:filter',poll,poll]);
  assert.ok(await loc(stop).isEnabled()&&await loc(start).isDisabled()&&await loc(clear).isDisabled());
  assert.ok(await editor.evaluate(el=>el.readOnly));await fits();
  mode='filter_degraded';await click(status);await trial('测试未通过');
  mode='lost';await click(stop);await trial('结果未确认');
  assert.ok(await loc(stop).isDisabled()&&await loc(start).isDisabled());
  await click('gsClose');await click('filterOpenGS');await trial('请先刷新');
  assert.deepEqual(calls.splice(0),['sdns:filter-status',poll,poll,'sdns:filter-stop']);
  mode='filter_active';await click(status);await trial('拦截与放行正常');
  mode='filter_stopped';await click(stop);await trial('已停止');
  mode='';await click(list);await wait('已读取');
  assert.deepEqual(calls.splice(0),['sdns:filter-status',poll,poll,'sdns:filter-stop',poll,poll,'filter:list']);
  await page.setViewportSize({width:1280,height:800});await fits();
  for(const [state,text] of [['failed','测试未完成'],['conflict','被占用'],['trial_active','结果未确认']]){
   mode=state;await confirm(start);await trial(text);assert.ok(await loc(start).isDisabled());
   mode='filter_stopped';await click(status);await trial('已停止');
   assert.deepEqual(calls.splice(0),['sdns:filter',poll,poll,'sdns:filter-status',poll,poll]);
  }
  mode='hold';const pending=page.waitForRequest(r=>r.postData()===poll);
  await confirm(start);await pending;await click('gsClose');await held.abort();
  await click('filterOpenGS');await trial('请先刷新');
  assert.deepEqual(calls.splice(0),['sdns:filter',poll]);
  mode='filter_stopped';await click(status);await trial('已停止');
  mode='';await click(list);await wait('已读取');
  await confirm(clear,false);assert.equal(rules.length,1);
  await confirm(clear);await wait('已清空');
  assert.deepEqual(calls.splice(0),['sdns:filter-status',poll,poll,'filter:list','filter:clear '+rev(5)]);
  assert.equal(await editor.inputValue(),'');assert.ok(await loc(rollback).isDisabled()&&await loc(start).isDisabled());
  await loc('gsActions').getByRole('button',{name:'安装或检查 SmartDNS'}).click();
  await loc('smartBoxGS').waitFor();assert.deepEqual(calls,[]);
  const stored=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,document.querySelector('#logsGS').textContent]));
  assert.ok(!stored.includes(ad)&&!stored.includes(second));
  assert.deepEqual(errors,[]);
  console.log('PASS',session,'draft dismissal, forced close, local lists, conflict, loss, rollback, clear, explicit trial, degradation and stop');
 }finally{try{await ctx?.close()}finally{await browser.close()}}
})().catch(err=>{console.error(err);process.exitCode=1});
