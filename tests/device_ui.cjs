const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name));
const session = 'gs7-device-' + process.pid;
const base = 'https://' + session + '.invalid/';
const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<style>body{margin:0;background:#090a14}main{margin:auto;max-width:760px}</style><main>' +
  read('src/center.html').toString().replace('/*SCRIPT*/', () =>
    read('src/center.js').toString().replace('/*BUNDLE*/', () => read('src/bundle.js').toString()).replace('/*BACKUP*/',()=>read('src/backup.js').toString()).replace('/*SPACE*/', () => read('src/space.js').toString()).replace('/*TRAFFIC*/',()=>read('src/traffic.js').toString()).replace('/*SPEED*/',()=>read('src/speed.js').toString()).replace('/*CHART*/', () => read('src/plot.js').toString())) +
  '</main></html>';
(async()=>{
 const browser=await chromium.launch(process.env.GS7_HEADLESS_SHELL?{executablePath:process.env.GS7_HEADLESS_SHELL,headless:true}:{channel:'chrome',headless:true});
 let ctx;
 try{
  ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:320,height:680}});
  const page=await ctx.newPage(),errors=[],calls=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  let state='absent',seconds=90061,samples=0,lose=false,bad=false;
  let cancel=false,wait=false,plan='absent';
  let service='stopped',boot=false,format='detailed',unit='MiB',prefs=false;
  const jobId='6'.repeat(32);
  const script=require('node:child_process').execFileSync('python3',['-B','-c','import sys;sys.path.insert(0,"tools");import plugin_sdk;sys.stdout.buffer.write(plugin_sdk.UPTIME_V1)'],{cwd:root}).toString();
  const script11=require('node:child_process').execFileSync('python3',['-B','-c','import sys;sys.path.insert(0,"tools");import plugin_sdk;sys.stdout.buffer.write(plugin_sdk.UPTIME_V11)'],{cwd:root}).toString();
  let version='1.0',onlineBytes,mem='1.1';
  const published={...JSON.parse(read('docs/compatibility.json')),expires:'2099-01-01T00:00:00Z'};
  let policy=published;
  const pages=[],listing='compatibility.json',archive='plugins/uptime-1.1.tar.gz';
  await ctx.route('**/*',async route=>{
   const req=route.request(),uri=new URL(req.url());
   if(uri.origin==='https://zhiisland.github.io'){
    const headers=await req.allHeaders();
    assert.ok(!headers.referer&&!headers.cookie&&!headers.authorization);
    assert.equal(req.method(),'GET');
    pages.push(uri.href.slice('https://zhiisland.github.io/gs7-center/'.length));
   }
   if(uri.href==='https://zhiisland.github.io/gs7-center/compatibility.json')
    return route.fulfill({json:policy,headers:{'Access-Control-Allow-Origin':'*'}});
   if(uri.href==='https://zhiisland.github.io/gs7-center/plugins/uptime-1.1.tar.gz'){
    assert.equal(req.headers().referer,undefined);
    return route.fulfill({body:onlineBytes,headers:{'Access-Control-Allow-Origin':'*'}});
   }
   if(uri.origin+'/'!==base)return route.abort();
   if(uri.pathname==='/')return route.fulfill({body:html,contentType:'text/html'});
   if(uri.pathname.startsWith('/images/gs7-center/'))return route.fulfill({body:read('src/icons/'+path.basename(uri.pathname)),contentType:'image/png'});
   if(uri.pathname!=='/gs7_center.cgi')return route.abort();
   assert.equal(req.method(),'POST');
   assert.equal(req.headers()['x-gs7-center'],'1');
   const body=req.postData();calls.push(body);
   const extra={};
   if(body.startsWith('preferences:')){
    if(body==='preferences:set uptime compact')format='compact';
    else if(body==='preferences:set memcheck GiB')unit='GiB';
    else if(body==='preferences:reset memcheck')unit='MiB';
    else assert.equal(body,'preferences:status');
    return route.fulfill({json:{ok:true,preferences:{memcheck:{unit},uptime:{format}}}});
   }
   if(body==='ddns:status')return service==='lost'?route.abort():route.fulfill({json:{ok:true,state:service,settings:'ready',dnsVerified:false}});
   if(body.startsWith('ddns:auto-')){
    if(body==='ddns:auto-enable')boot=true;
    else if(body==='ddns:auto-disable')boot=false;
    else assert.equal(body,'ddns:auto-status');
    return route.fulfill({json:{ok:true,autoEnabled:boot}});
   }
   if(body.startsWith('schedule:')){
    if(body==='schedule:set memory 09:00')plan='disabled';
    else if(body==='schedule:enable')plan='waiting';
    else if(body==='schedule:disable')plan='disabled';
    else if(body==='schedule:delete')plan='absent';
    else assert.equal(body,'schedule:status');
    return route.fulfill({json:{ok:true,at:'09:00',action:plan==='absent'?'none':'memory',state:plan,enabled:plan==='waiting',value:null}});
   }
   if(body==='rollback:memcheck')mem='1.0';
   else if(body==='remove:memcheck')mem='';
   else if(body==='install:memcheck\n'+read('docs/plugins/memcheck.sh'))mem='1.0';
   else if(body==='upgrade:memcheck\n'+read('docs/plugins/memcheck-1.1.sh'))mem='1.1';
   else if(body==='install:uptime\n'+script)state='installed';
   else if(body==='upgrade:uptime\n'+script11)version='1.1';
   else if(body==='rollback:uptime')version='1.0';
   else if(body==='repair:uptime\n'+script11)state='installed';
   else if(body==='remove:uptime')state='absent';
   else if(body==='start:uptime')Object.assign(extra,{jobId,jobState:'running'});
   else if(body==='cancel:uptime:'+jobId){cancel=true;Object.assign(extra,{jobId,jobState:'running'})}
   else if(body==='poll:uptime:'+jobId&&wait)Object.assign(extra,{jobId,jobState:cancel?'cancelled':'running'});
   else if(body==='poll:uptime:'+jobId)Object.assign(extra,{jobId:bad?'x':jobId,jobState:'done',uptimeSeconds:seconds});
   else if(body==='traffic'){
    samples++;
    return route.fulfill({json:{ok:true,traffic:[{name:'eth0',rx:String(10240*samples),tx:String(2048*samples)}]}});
   }else assert.equal(body,'status');
   if(lose){lose=false;return route.abort()}
   return route.fulfill({json:{ok:true,volumeControl:true,volumeDiagnostics:true,volumePicker:true,enabled:{monitor:1,storage:1,tools:1,accel:1,subnet:1},
    jffs:[20480,32768],trafficAvailable:true,memcheck:mem?'installed':'absent',memcheckVersion:mem,memcheckRollback:Number(mem==='1.1'),
    uptime:state,uptimeVersion:state==='installed'?version:'',uptimeRollback:Number(version==='1.1'),uptimeRepairVersion:state==='invalid'?version:'',uptimeAsync:1,pluginPreferences:prefs,ddnsGo:{control:true,state:"present",upload:true,download:true},ddnsAuto:true,dailyCheck:true,diagnosticCancel:true,...extra}});
  });
  await page.goto(base);
  const click=selector=>page.locator(selector).click();
  const press=text=>page.locator('#gsModal').getByRole('button',{name:text,exact:true}).click();
  const result=text=>page.waitForSelector('#uptimeResultGS:has-text("'+text+'")');
  await click('#toolsGS');await click('#dailyOpenGS');
  const daily=text=>page.waitForSelector('#planResultGS:has-text("'+text+'")');
  await daily('尚未设置');await press('保存计划');await daily('已关闭');
  await press('开启计划');await daily('等待检查');
  await press('关闭计划');await daily('已关闭');
  page.once('dialog',d=>d.accept());await press('删除');await daily('尚未设置');
  await click('#gsClose');await click('#uptimeOpenGS');
  assert.deepEqual(calls.splice(1),['schedule:status','schedule:set memory 09:00','schedule:enable','schedule:disable','schedule:delete']);
  const saved=page.waitForEvent('download');await press('保存安装包');
  const download=await saved,bytes=fs.readFileSync(await download.path());
  assert.equal(download.suggestedFilename(),'uptime-1.0.tar.gz');
  assert.ok(bytes.length<1024);
  const upload=buffer=>page.locator('#gsBody input[type=file]').setInputFiles({buffer,name:'uptime.tar.gz',mimeType:'application/gzip'});
  await upload(bytes.subarray(0,-5));await result('未安装');
  assert.deepEqual(calls,['status']);
  await upload(bytes);await result('已安装');
  assert.deepEqual(calls.splice(0),['status','install:uptime\n'+script]);
  await press('查看运行时间');await result('1 天 1 小时 1 分 1 秒');
  assert.equal(await page.evaluate(()=>document.querySelector('#gsModal').scrollWidth<=document.querySelector('#gsModal').clientWidth+1),true);
  page.once('dialog',d=>d.dismiss());await press('更新到 1.1');assert.equal(version,'1.0');
  page.once('dialog',d=>d.accept());await upload(bytes);await result('未更改');assert.equal(version,'1.0');
  const update=page.waitForEvent('download');await press('保存更新包');
  const newer=await update;assert.equal(newer.suggestedFilename(),'uptime-1.1.tar.gz');
  page.once('dialog',d=>d.accept());await upload(fs.readFileSync(await newer.path()));await result('已更新到 1.1');
  await press('查看运行时间');await result('1 天 1 小时');
  await click('#gsClose');state='invalid';await click('#homeGS');await click('#refreshgs');
  await page.waitForSelector('[data-device=uptime]:has-text("校验异常")');
  await click('[data-device=uptime]');await click('#gsBody summary');
  policy={...published,listed:{...published.listed,uptime:['1.0']}};
  await press('从市场下载修复');await result('下载或校验失败');
  assert.deepEqual(pages.splice(0),[listing]);
  assert.equal(state,'invalid');
  await press('修复插件');await result('已修复');
  assert.deepEqual(pages,[]);
  await page.setViewportSize({width:1280,height:850});
  page.once('dialog',d=>d.accept());await press('回退到 1.0');await result('已恢复到 1.0');
  onlineBytes=bytes;await click('#gsBody summary');
  page.once('dialog',d=>d.accept());await press('从市场下载更新');await result('下载或校验失败');
  assert.equal(version,'1.0');assert.deepEqual(pages.splice(0),[listing]);
  policy=published;
  page.once('dialog',d=>d.accept());await press('从市场下载更新');await result('下载或校验失败');
  assert.equal(version,'1.0');assert.deepEqual(pages.splice(0),[listing,archive]);onlineBytes=fs.readFileSync(await newer.path());
  page.once('dialog',d=>d.accept());await press('从市场下载更新');await result('已更新到 1.1');
  assert.deepEqual(pages.splice(0),[listing,archive]);
  page.once('dialog',d=>d.accept());await press('回退到 1.0');await result('已恢复到 1.0');
  assert.equal(version,'1.0');assert.ok(await page.locator('[data-device=memcheck]').innerText().then(t=>t.includes('1.1')));
  await page.setViewportSize({width:320,height:680});
  seconds=0;await press('查看运行时间');await result('已连续运行 0 秒');
  wait=true;await press('查看运行时间');await press('取消检查');await result('已取消检查');wait=false;
  assert.equal(calls.filter(c=>c.startsWith('cancel:')).length,1);
  bad=true;await press('查看运行时间');await result('暂时无法读取');bad=false;
  await click('#gsClose');await click('#homeGS');
  assert.equal(await page.locator('[data-device=memcheck]').count(),1);
  await click('[data-device=uptime]');
  page.once('dialog',d=>d.accept());await press('卸载插件');
  await page.waitForSelector('[data-device=uptime]',{state:'detached'});
  await click('#marketGS');await click('#uptimeMarketGS');
  lose=true;await press('安装到路由器');await result('尚未确认');
  assert.ok(await page.locator('#gsActions .primaryGS').isDisabled());
  await click('#gsClose');await click('#homeGS');await click('#refreshgs');
  await page.waitForSelector('[data-device=uptime]');
  await click('[data-id=monitor]');
  assert.equal(samples,0);
  await press('查看实时流量');
  await page.waitForSelector('#ratesGS output:has-text("接收")',{timeout:7500});
  await click('#gsClose');
  const done=samples;prefs=true;await click('#refreshgs');await click('#toolsGS');
  await click('#memManageGS');
  await page.waitForSelector('#gsMeta:has-text("已安装 v1.1")');
  page.once('dialog',d=>d.accept());await press('回退到 1.0');
  await page.waitForSelector('#gsBody:has-text("已恢复到 1.0")');
  assert.ok(await page.evaluate(()=>document.querySelector('#gsModal').scrollWidth<=document.querySelector('#gsModal').clientWidth+1));
  if(process.env.GS7_CAPTURE_DETAILS){
   fs.mkdirSync(path.join(root,'out'),{recursive:true});
   await page.screenshot({path:path.join(root,'out','memory-detail-mobile.png')});
  }
  page.once('dialog',d=>d.accept());await press('卸载插件');
  await page.waitForSelector('#gsBody:has-text("已卸载")');
  await click('#gsClose');await click('#marketGS');await click('#memDetailGS');
  const localMemory=v=>page.locator('#gsBody input[type=file]').setInputFiles({buffer:read('docs/plugins/memcheck-'+v+'.tar.gz'),name:'memory.tar.gz',mimeType:'application/gzip'});
  await localMemory('1.1');await page.waitForSelector('#gsBody:has-text("未提交到设备")');assert.equal(mem,'');
  await localMemory('1.0');await page.waitForSelector('#gsBody:has-text("安装完成")');
  page.once('dialog',d=>d.accept());await localMemory('1.1');
  await page.waitForSelector('#gsBody:has-text("已更新到 1.1")');
  assert.equal(mem,'1.1');assert.equal(state,'installed');
  await press('显示设置');
  await page.locator('#pref-uptime').selectOption('compact');
  await click('#gsBody .row:has(#pref-uptime) .primaryGS');
  await page.waitForSelector('#prefResultGS:has-text("系统运行时间显示设置已保存")');
  await page.locator('#pref-memcheck').selectOption('GiB');
  await click('#gsBody .row:has(#pref-memcheck) .primaryGS');
  await page.waitForSelector('#prefResultGS:has-text("内存诊断显示设置已保存")');
  await page.locator('#gsBody .row:has(#pref-memcheck)').getByText('恢复默认').click();
  await page.waitForFunction(()=>document.querySelector('#pref-memcheck').value==='MiB');
  assert.equal(format,'compact');bad=false;seconds=90061;
  await click('#gsClose');await click('#toolsGS');await click('#uptimeOpenGS');await press('查看运行时间');await result('1 天 01:01:01');
  for(const id of ['uptime','memcheck']){
   if(id==='memcheck'){await click('#gsClose');await click('#marketGS');await click('#memDetailGS')}
   await press('U 盘副本');
   assert.ok(await page.locator('#volumeFindGS').isVisible());
   assert.equal(await page.locator('#volumeDiagnosticGS').inputValue(),id);
   assert.ok(await page.locator('#volumeTasksGS').isHidden());
   assert.ok(!calls.some(c=>c.startsWith('volume:')));
  }
  const card='#listGS [data-device="ddns-go"]';
  await click('#gsClose');await click('#homeGS');
  assert.match(await page.locator(card).innerText(),/待确认/);
  for(const id of ['activegs','offgs']){
   await click('#'+id);assert.equal(await page.locator(card).count(),0);
  }
  await click('#allgs');await click('#toolsGS');await click('#ddnsOpenGS');
  await page.waitForSelector('#ddnsBootGS:enabled');
  page.once('dialog',d=>d.dismiss());await click('#ddnsBootGS');assert.equal(boot,false);
  page.once('dialog',d=>d.accept());await click('#ddnsBootGS');
  await page.waitForSelector('#ddnsBootGS:has-text("关闭开机自启")');assert.equal(boot,true);
  await click('#ddnsBootGS');
  await page.waitForSelector('#ddnsBootGS:has-text("开启开机自启")');assert.equal(boot,false);
  assert.deepEqual(calls.filter(c=>c.startsWith('ddns:')),['ddns:status','ddns:auto-status','ddns:auto-enable','ddns:auto-disable']);
  await click('#gsClose');
  await click('#homeGS');
  await click('#activegs');assert.equal(await page.locator(card).count(),0);
  await click('#offgs');assert.match(await page.locator(card).innerText(),/动态域名.*上次已停用/);
  service='running';
  assert.doesNotMatch(await page.locator(card).innerText(),/运行中|已启用/);
  await click(card);
  await page.waitForSelector('#ddnsBootGS:enabled');
  assert.match(await page.locator('#gsTitle').innerText(),/DDNS-Go.*服务管理/);
  await click('#gsClose');
  assert.equal(await page.locator(card).count(),0);
  await click('#activegs');assert.match(await page.locator(card).innerText(),/上次运行中/);
  service='lost';await click(card);await page.waitForSelector('#ddnsStatusGS:has-text("状态待确认")');
  await click('#gsClose');assert.equal(await page.locator(card).count(),0);
  await click('#allgs');assert.match(await page.locator(card).innerText(),/待确认/);
  assert.equal(calls.filter(c=>c==='ddns:status').length,3);
  assert.ok(!calls.some(c=>c.startsWith('volume:')));
  await page.waitForTimeout(4300);
  assert.equal(samples,done);assert.deepEqual(errors,[]);
  console.log(session,'PASS embedded SDK package, import, rejection, elapsed time, lost receipt, remove, traffic sampling and close');
 }finally{try{await ctx?.close()}finally{await browser.close()}}
})().catch(err=>{console.error(err);process.exitCode=1});
