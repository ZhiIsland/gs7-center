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
 const browser=await chromium.launch({channel:'chrome',headless:true});
 let ctx;
 try{
  ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:320,height:680}});
  const page=await ctx.newPage(),errors=[],calls=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  let state='absent',seconds=90061,samples=0,lose=false,bad=false;
  let cancel=false,wait=false,plan='absent';
  const jobId='6'.repeat(32);
  const script=require('node:child_process').execFileSync('python3',['-B','-c','import sys;sys.path.insert(0,"tools");import plugin_sdk;sys.stdout.buffer.write(plugin_sdk.UPTIME_V1)'],{cwd:root}).toString();
  await ctx.route('**/*',async route=>{
   const req=route.request(),uri=new URL(req.url());
   if(uri.origin+'/'!==base)return route.abort();
   if(uri.pathname==='/')return route.fulfill({body:html,contentType:'text/html'});
   if(uri.pathname.startsWith('/images/gs7-center/'))return route.fulfill({body:read('src/icons/'+path.basename(uri.pathname)),contentType:'image/png'});
   if(uri.pathname!=='/gs7_center.cgi')return route.abort();
   assert.equal(req.method(),'POST');
   assert.equal(req.headers()['x-gs7-center'],'1');
   const body=req.postData();calls.push(body);
   const extra={};
   if(body.startsWith('schedule:')){
    if(body==='schedule:set memory 09:00')plan='disabled';
    else if(body==='schedule:enable')plan='waiting';
    else if(body==='schedule:disable')plan='disabled';
    else if(body==='schedule:delete')plan='absent';
    else assert.equal(body,'schedule:status');
    return route.fulfill({json:{ok:true,at:'09:00',action:plan==='absent'?'none':'memory',state:plan,enabled:plan==='waiting',value:null}});
   }
   if(body==='install:uptime\n'+script)state='installed';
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
   return route.fulfill({json:{ok:true,enabled:{monitor:1,storage:1,tools:1,accel:1,subnet:1},
    jffs:[20480,32768],trafficAvailable:true,memcheck:'installed',memcheckVersion:'1.1',
    uptime:state,uptimeVersion:state==='installed'?'1.0':'',uptimeAsync:1,dailyCheck:true,diagnosticCancel:true,...extra}});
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
  const done=samples;await page.waitForTimeout(4300);
  assert.equal(samples,done);assert.deepEqual(errors,[]);
  console.log(session,'PASS embedded SDK package, import, rejection, elapsed time, lost receipt, remove, traffic sampling and close');
 }finally{try{await ctx?.close()}finally{await browser.close()}}
})().catch(err=>{console.error(err);process.exitCode=1});
