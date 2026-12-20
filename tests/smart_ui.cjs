// Isolated management page. The mock captures every operation, no router URL is used.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),session='gs7-smart-ui-'+process.pid;
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const archive=path.join(root,'plugins/smartdns/.local/smartdns.tar.gz');
const official=fs.existsSync(archive);
const digest=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
const pin='29dcd8154ea8a21d33ae027bdbe4914dfda17114693fb99d7f686761c12e2bee';
// CI has no third-party archive. Only its isolated test page uses the test fixture digest.
const packed=official?fs.readFileSync(archive):Buffer.alloc(9216268,0xa7);
assert.equal(packed.length,9216268);
if(official)assert.equal(digest(packed),pin);
const smart=read('src/smart.js');
assert.ok(smart.includes(pin));
let script=read('src/center.js');
for(const module of ['bundle','backup','space','traffic','speed','plot']){
 const key=module==='plot'?'CHART':module.toUpperCase();
 script=script.replace('/*'+key+'*/',()=>read('src/'+module+'.js'));
}
assert.ok(script.includes('/*SMART*/'));
script=script.replace('/*SMART*/',()=>smart.replace(pin,digest(packed)));
const html='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
 read('src/center.html').replace('/*SCRIPT*/',()=>script);
(async()=>{
 const browser=await chromium.launch(process.env.GS7_HEADLESS_SHELL?{executablePath:process.env.GS7_HEADLESS_SHELL,headless:true}:{channel:'chrome',headless:true});
 let ctx;
 try{
  ctx=await browser.newContext({viewport:{width:320,height:740},serviceWorkers:'block'});
  const page=await ctx.newPage(),errors=[],requests=[];
  page.setDefaultTimeout(8000);
  page.on('pageerror',error=>errors.push(error.message));
  const jobId='4a'.repeat(16),poll='sdns:poll '+jobId,commit='sdns:commit '+jobId,abort='sdns:abort '+jobId;
  let capability=true,smartTrial,space=[11264,40252],mode='installed',offset,polls,held;
  await ctx.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.hostname!==session+'.invalid'){errors.push('external request');return route.abort()}
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
   if(url.pathname.startsWith('/images/gs7-center/'))
    return route.fulfill({contentType:'image/png',body:fs.readFileSync(path.join(root,'src/icons',path.basename(url.pathname)))});
   if(url.pathname!=='/gs7_center.cgi')return route.abort();
   const data=req.postDataBuffer(),reply=fields=>route.fulfill({json:{ok:true,...fields}});
   if(data.equals(Buffer.from('status')))return reply({
    enabled:{monitor:1,subnet:1,accel:1,storage:1,tools:1},jffs:space,memcheck:'absent',smartInstall:capability,smartTrial
   });
   if(url.protocol!=='https:'||req.method()!=='POST'||req.headers()['x-gs7-center']!=='1')errors.push('unsafe request');
   const newline=data.indexOf(10),cmd=data.toString('ascii',0,newline<0?data.length:newline);
   if(cmd.startsWith('sdns:chunk ')){
    requests.push('chunk');
    const chunk=data.subarray(newline+1);
    if(cmd!=='sdns:chunk '+jobId+' '+offset||!chunk.equals(packed.subarray(offset,offset+131072)))
     errors.push('chunk mismatch');
    offset+=chunk.length;
    if(mode==='stall'){held=route;return}
    return reply({state:'receiving',received:mode==='badAck'?offset+1:offset});
   }
   requests.push(cmd);
   if(cmd==='sdns:begin'||cmd==='sdns:begin-repair'){
    offset=0;
    return reply({state:'receiving',jobId:mode==='badId'?'invalid':jobId});
   }
   if(cmd===abort)return reply({state:'aborted'});
   if(cmd===commit||cmd==='sdns:check'||cmd==='sdns:remove'||
      (smartTrial===true&&['sdns:start','sdns:status','sdns:stop'].includes(cmd))){
    if(cmd===commit&&offset!==packed.length)errors.push('incomplete upload');
    if(mode==='lost')return route.abort('connectionreset');
    polls=0;
    return reply({state:'running',jobId});
   }
   if(cmd===poll){
    if(mode==='holdPoll'){held=route;return}
    return reply({state:polls++?mode:'running'});
   }
   errors.push('unexpected '+cmd);return route.abort();
  });
  const loc=id=>page.locator('#'+id),click=id=>loc(id).click();
  const open=async(protocol='https')=>{
   await page.goto(protocol+'://'+session+'.invalid/');
   await page.waitForSelector('#disksGS b');
   await click('toolsGS');
   if(protocol==='https'&&capability===true)await click('smartOpenGS');
   else assert.ok(await loc('smartOpenGS').isHidden());
  };
  const select=(buffer=packed,name='smartdns.tar.gz')=>loc('smartFileGS').setInputFiles({buffer,name,mimeType:'application/gzip'});
  const wait=text=>page.waitForSelector('#smartResultGS:has-text("'+text+'")');
  const install='smartInstallGS',remove='smartRemoveGS',check='smartCheckGS';
  const confirm=async(id,yes=true)=>{
   page.once('dialog',d=>yes?d.accept():d.dismiss());
   await click(id);
  };
  const fits=()=>loc('gsModal').evaluate(el=>el.scrollWidth<=el.clientWidth+1);
  await open('http');assert.equal(await loc('smartBoxGS').count(),0);
  for(capability of [false,1,undefined]){
   await open();assert.equal(await loc('smartBoxGS').count(),0);
  }
  capability=true;
  for(space of [[11263,40252],[12288,11263],null]){
   await open();assert.ok(await loc('smartFileGS').isDisabled());
  }
  space=[11264,40252];await open();
  assert.ok(await fits());
  assert.equal(await page.locator('#gsModal input:not([type=file])').count(),0);
  assert.equal(await page.locator('#smartBoxGS a').count(),2);
  assert.match(await loc('smartBoxGS').innerText(),/不会接管域名解析/);
  assert.ok(await loc(remove).isDisabled());
  const bad=Buffer.from(packed);bad[17]^=1;
  await select(packed,'other.zip');await wait('格式或大小不符');
  await select(packed.subarray(1));await wait('格式或大小不符');
  await select(bad);await wait('校验失败');
  assert.ok(await loc(install).isDisabled());
  await select();await wait('校验通过');
  await confirm(install,false);assert.deepEqual(requests,[]);
  await confirm(install);await wait('已安装，尚未启动');
  assert.deepEqual(requests.splice(0),['sdns:begin',...Array(Math.ceil(packed.length/131072)).fill('chunk'),commit,poll,poll]);
  assert.ok(await loc(install).isDisabled()&&await loc(remove).isEnabled());
  await page.setViewportSize({width:1280,height:800});assert.ok(await fits());
  mode='verified';await click(check);await wait('程序校验通过');
  assert.deepEqual(requests.splice(0),['sdns:check',poll,poll]);
  await confirm(remove,false);assert.deepEqual(requests,[]);
  mode='absent';await confirm(remove);await wait('程序已卸载');
  assert.deepEqual(requests.splice(0),['sdns:remove',poll,poll]);
  for(const scenario of ['badId','badAck','cancel','escape']){
   mode=['cancel','escape'].includes(scenario)?'stall':scenario;
   await select();await wait('校验通过');
   const chunk=mode==='stall'&&page.waitForRequest(r=>r.postDataBuffer()?.subarray(0,10).toString()==='sdns:chunk');
   await confirm(install);
   if(mode==='stall'){
    await chunk;
    const cancelled=page.waitForRequest(r=>r.postData()===abort);
    if(scenario==='cancel')await click('smartCancelGS');
    else await page.keyboard.press('Escape');
    await cancelled;await held.abort();held=null;
    if(await loc('gsModal').isVisible()){
     await wait('上传已中断');await page.setViewportSize({width:390,height:780});
    }else await click('smartOpenGS');
   }else await wait('上传已中断');
   assert.deepEqual(requests.splice(0),mode==='badId'?['sdns:begin']:['sdns:begin','chunk',abort]);
  }
  mode='lost';await select();await wait('校验通过');await confirm(install);await wait('结果未确认');
  assert.equal(requests.at(-1),commit);assert.ok(!requests.includes(abort));requests.length=0;
  await click('gsClose');await click('smartOpenGS');await wait('上次操作结果未确认');
  assert.ok(await loc('smartFileGS').isDisabled());
  mode='verified';await click(check);await wait('程序校验通过');
  mode='busy';await confirm(remove);await wait('结束广告过滤试运行');
  assert.match(await loc('smartResultGS').innerText(),/缓存试运行.*中心工具.*检查程序/);
  assert.ok(await loc(remove).isDisabled());
  mode='verified';await click(check);await wait('程序校验通过');
  mode='lost';await confirm(remove);await wait('结果未确认');
  assert.ok(await loc(remove).isDisabled());
  mode='busy';await click(check);await wait('正在使用');
  mode='failed';await click(check);await wait('操作未完成');
  mode='absent';await click(check);await wait('尚未安装');
  assert.ok(await loc('smartFileGS').isEnabled());
  mode='repairable';await click(check);await wait('发现程序文件损坏');
  assert.equal(await loc(install).textContent(),'修复程序');
  assert.ok(await loc(remove).isDisabled());
  requests.length=0;await select();await wait('校验通过');
  await confirm(install,false);assert.deepEqual(requests,[]);
  mode='repaired';await confirm(install);await wait('程序已修复');
  assert.deepEqual(requests.splice(0),['sdns:begin-repair',...Array(Math.ceil(packed.length/131072)).fill('chunk'),commit,poll,poll]);
  mode='absent';await confirm(remove);await wait('已卸载');
  mode='holdPoll';requests.length=0;
  await select();await wait('校验通过');
  const committed=page.waitForRequest(r=>r.postData()===poll);
  await confirm(install);await committed;await click('gsClose');
  await held.abort();await click('smartOpenGS');await wait('上次操作结果未确认');
  assert.equal(requests.at(-1),poll);assert.ok(!requests.includes(abort));
  assert.ok(await loc(install).isDisabled()&&await loc(remove).isDisabled());
  mode='absent';await click(check);await wait('尚未安装');
  mode='holdPoll';requests.length=0;
  const query=page.waitForRequest(r=>r.postData()===poll);
  await click(check);await query;await click('gsClose');
  await held.abort();await click('smartOpenGS');await wait('上次操作结果未确认');
  assert.ok(await loc('smartFileGS').isDisabled());
  assert.deepEqual(requests,['sdns:check',poll]);
  assert.equal(await loc('smartTrialGS').count(),0);
  requests.length=0;
  for(smartTrial of [false,1,'true']){
   await open();assert.equal(await loc('smartTrialGS').count(),0);
  }
  smartTrial=true;
  await open('http');assert.equal(await loc('smartTrialGS').count(),0);
  await page.setViewportSize({width:320,height:740});await open();
  const start='smartStartGS',refresh='smartStatusGS',stop='smartStopGS';
  const trial=text=>page.waitForSelector('#smartTrialResultGS:has-text("'+text+'")');
  assert.match(await loc('smartTrialGS').innerText(),/仅查询测试域名.*不会接管域名解析.*不影响日常上网.*最长 10 分钟自动停止/);
  assert.ok(await fits());
  assert.ok(await loc(start).isDisabled()&&await loc(stop).isDisabled());
  assert.deepEqual(requests,[]);
  for(const [prior,failure,expected] of [
   ['verified','busy','正在使用'],['verified','failed','操作未完成'],
   ['verified','lost','暂时无法确认'],['repairable','invalid','暂时无法确认']
  ]){
   mode=prior;await click(check);await wait(prior==='verified'?'程序校验通过':'发现程序文件损坏');
   if(prior==='repairable'){
    await select();await wait('官方安装包校验通过');
    assert.ok(await loc(install).isEnabled());
   }else assert.ok(await loc(start).isEnabled()&&await loc(remove).isEnabled());
   mode=failure;await click(check);await wait(expected);
   for(const id of [install,'smartFileGS',start,remove])assert.ok(await loc(id).isDisabled());
   await trial('请先检查程序');
   assert.ok(await loc(check).isEnabled()&&await loc(refresh).isEnabled());
   assert.deepEqual(requests.splice(0),['sdns:check',poll,poll,'sdns:check',...(failure==='lost'?[]:[poll,poll])]);
  }
  mode='absent';await click(check);await wait('尚未安装');
  assert.ok(await loc('smartFileGS').isEnabled()&&await loc(install).isDisabled());
  assert.deepEqual(requests.splice(0),['sdns:check',poll,poll]);
  console.log('PASS failed SmartDNS rechecks invalidate install, repair, removal and trial start until checked again');
  mode='verified';await click(check);await wait('程序校验通过');
  assert.ok(await loc(start).isEnabled()&&await loc(remove).isEnabled());
  await confirm(start,false);
  assert.deepEqual(requests.splice(0),['sdns:check',poll,poll]);
  mode='trial_active';await confirm(start);await trial('查询正常');
  assert.deepEqual(requests.splice(0),['sdns:start',poll,poll]);
  assert.ok(await loc(start).isDisabled()&&await loc(stop).isEnabled()&&await loc(remove).isDisabled());
  mode='trial_degraded';await click(refresh);await trial('查询异常');
  assert.deepEqual(requests.splice(0),['sdns:status',poll,poll]);
  assert.ok(await loc(stop).isEnabled()&&await loc(remove).isDisabled());
  mode='lost';await click(stop);await trial('状态未确认');
  assert.ok(await loc(stop).isDisabled()&&await loc(start).isDisabled());
  await click('gsClose');await click('smartOpenGS');await trial('请先刷新');
  assert.deepEqual(requests.splice(0),['sdns:stop']);
  mode='verified';await click(check);await wait('程序校验通过');
  assert.ok(await loc(start).isDisabled()&&await loc(remove).isDisabled());
  mode='trial_active';await click(refresh);await trial('查询正常');
  mode='trial_stopped';await click(stop);await trial('已停止');
  assert.deepEqual(requests.splice(0),['sdns:check',poll,poll,'sdns:status',poll,poll,'sdns:stop',poll,poll]);
  assert.ok(await loc(start).isEnabled()&&await loc(stop).isDisabled()&&await loc(remove).isEnabled());
  for(const [state,message] of [['conflict','已被占用'],['busy','其他任务'],['failed','操作未完成'],['verified','状态未确认']]){
   mode=state;await confirm(start);await trial(message);
   assert.ok(await loc(start).isDisabled()&&await loc(stop).isDisabled());
   mode='trial_stopped';await click(refresh);await trial('已停止');
   assert.deepEqual(requests.splice(0),['sdns:start',poll,poll,'sdns:status',poll,poll]);
  }
  mode='holdPoll';
  const pending=page.waitForRequest(r=>r.postData()===poll);
  await confirm(start);await pending;
  for(const id of [start,stop,refresh,check,remove])assert.ok(await loc(id).isDisabled());
  await click('gsClose');await held.abort();await click('smartOpenGS');await trial('请先刷新');
  assert.deepEqual(requests.splice(0),['sdns:start',poll]);
  mode='trial_active';await click(refresh);await trial('查询正常');
  assert.ok(await loc(stop).isEnabled());
  await page.setViewportSize({width:1280,height:800});assert.ok(await fits());
  mode='trial_stopped';await click(refresh);await trial('已停止');
  assert.deepEqual(requests.splice(0),['sdns:status',poll,poll,'sdns:status',poll,poll]);
  assert.deepEqual(errors,[]);
  console.log('PASS manual cache trial, no automatic action, active/degraded/stopped, loss, conflicts and close');
  console.log('PASS',session,official?'official archive':'synthetic archive fixture',
   'HTTPS, space, package checks, chunks, cancellation, close, lost replies, check and removal');
 }finally{try{await ctx?.close()}finally{await browser.close()}}
})().catch(e=>{console.error(e);process.exitCode=1});
