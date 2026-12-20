const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name));
const session = 'gs7-backup-' + process.pid;
const base = 'https://' + session + '.invalid/';
const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<style>body{margin:0;background:#090a14}main{margin:auto;max-width:760px}</style><main>' +
  read('src/center.html').toString().replace('/*SCRIPT*/', () =>
    read('src/center.js').toString().replace('/*BUNDLE*/', () => read('src/bundle.js').toString()).replace('/*BACKUP*/',()=>read('src/backup.js').toString()).replace('/*SPACE*/', () => read('src/space.js').toString()).replace('/*SPEED*/',()=>read('src/speed.js').toString()).replace('/*CHART*/', () => read('src/plot.js').toString())) +
  '</main></html>';
const {gzipSync,gunzipSync}=require('node:zlib');
const tar=require('node:vm').runInNewContext(read('src/bundle.js').toString()+'\ncanonicalTar',{TextEncoder});
const archive=(data,name='settings.json')=>gzipSync(tar([[name,Buffer.from(JSON.stringify(data)+'\n')]]));
const panel={id:'demo',name:'日常监控',version:'1.0',metrics:['ram']};
const original={plugins:[panel],off:['demo'],previous:[],token:'private'};
const key='GS7.Center.v1';
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 let ctx;
 try{
  ctx=await browser.newContext({serviceWorkers:'block'});
  const page=await ctx.newPage(),writes=[],errors=[];
  page.setDefaultTimeout(3500);
  page.on('pageerror',e=>errors.push(e.message));
  let allowDisplay=false,display='GC',displayFailure=false;
  const prefs=value=>({memcheck:{unit:value[0]==='G'?'GiB':'MiB'},uptime:{format:value[1]==='C'?'compact':'detailed'}});
  const displayWrites=[];
  let bits='10101',room=22000,conflict=false,statuses=0;
  await ctx.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.hostname!==session+'.invalid')return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
   if(/^\/images\/gs7-center\/[a-z]+\.png$/.test(url.pathname))
    return route.fulfill({contentType:'image/png',body:read('src/icons/'+path.basename(url.pathname))});
   if(url.pathname!=='/gs7_center.cgi')return route.abort();
   const body=req.postData();
   if(body.startsWith('preferences:')){
    if(!allowDisplay||url.protocol!=='https:')return route.abort();
    if(body!=='preferences:status'){
     displayWrites.push(body);
     const [,before,after]=body.split(' ');
     if(before!==display)return route.fulfill({json:{ok:false,error:'preferences_conflict'}});
     display=after;
    }
    if(displayFailure)return route.abort();
    const reply=prefs(display);
    reply.memcheck.token='private';
    return route.fulfill({json:{ok:true,preferences:{...reply,ddnsAuto:true,secret:'secret'}}});
   }
   if(body==='status')statuses++;
   else{
    writes.push(body);
    if(conflict==="lost")return route.abort();
    if(conflict)return route.fulfill({json:{ok:false,error:'settings_conflict'}});
    bits=body.split(' ')[2];
   }
   const enabled=Object.fromEntries(['monitor','subnet','tools','storage','accel'].map((id,i)=>[id,+bits[i]]));
   return route.fulfill({json:{ok:true,enabled,pluginPreferences:allowDisplay,settingsRestore:true,settingsFreeKiB:room,settingsRequiredKiB:4100,
    memcheck:'absent',ddnsGo:{state:'present',token:'secret'},jffs:[room,40252]}});
  });
  const click=id=>page.click('#'+id);
  const setState=data=>page.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[key,data]);
  const getState=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
  const open=async(data,width=390,http=false)=>{
   await page.setViewportSize({width,height:780});
   const url=http?base.replace('https:','http:'):base;
   await page.goto(url);
   await setState(data);
   await Promise.all([page.waitForResponse(r=>r.request().postData()==='status'),page.reload()]);
   await click('toolsGS');
  };
  const preview=async buffer=>{
   await page.setInputFiles('#backupFileGS',{name:'settings.tar.gz',mimeType:'application/gzip',buffer});
   await page.waitForFunction(()=>{const box=document.querySelector('#backupViewGS');return box&&!box.textContent.includes('正在检查')});
  };
  const see=text=>page.locator('#backupViewGS').getByText(text,{exact:false}).first().waitFor();
  const confirm=async(id,yes=true)=>{
   page.once('dialog',d=>yes?d.accept():d.dismiss());
   await click(id);
  };
  await open(original);
  await click('makeBackupGS');
  const downloaded=page.waitForEvent('download');
  await click('saveBackupGS');
  const file=await downloaded;
  assert.match(file.suggestedFilename(),/\.tar\.gz$/);
  const buffer=fs.readFileSync(await file.path());
  const expected={format:'gs7-center',schema:1,switches:bits,panels:[{panel,on:false}]};
  assert.deepEqual(gunzipSync(buffer),gunzipSync(archive(expected)));
  bits='11111';
  const empty={plugins:[],previous:[],off:[]};
  for(const width of [320,390,1280]){
   await open(empty,width);
   const before=statuses;
   await preview(buffer);
   await see('新增 1 个');
   assert.equal(statuses,before);
   assert.deepEqual(await getState(),empty);
   assert(await page.locator('#backupViewGS').evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.closest('dialog').scrollWidth<=el.closest('dialog').clientWidth+1));
   fs.mkdirSync(path.join(root,'out'),{recursive:true});
   await page.screenshot({path:path.join(root,'out','backup-preview-'+width+'.png')});
  }
  await confirm('restoreSwitchesGS',false);
  await confirm('restorePanelsGS',false);
  assert.deepEqual(writes,[]);
  assert.deepEqual(await getState(),empty);
  await confirm('restorePanelsGS');
  assert.deepEqual(await getState(),{...empty,plugins:[panel],off:['demo']});
  await confirm('restoreSwitchesGS');
  await see('开关已恢复');
  assert.deepEqual(writes,['settings:restore 11111 10101']);
  bits='11111';conflict=true;
  await open({...original,off:[]});
  await preview(buffer);await see('保留本机');
  assert.equal(await page.locator('#restorePanelsGS').count(),0);
  await confirm('restoreSwitchesGS');await see('未覆盖');
  conflict='lost';
  await open(empty);
  await preview(buffer);
  await confirm('restoreSwitchesGS');await see('不要重复提交');
  assert.equal(await page.locator('#restoreSwitchesGS').isVisible(),false);
  for(const http of [true,false]){
   room=http?22000:4096;
   await open(empty,390,http);
   await preview(buffer);
   await see(http?'只能预览':'内置空间不足');
   assert.equal(await page.locator('#restoreSwitchesGS').count(),0);
  }
  await setState(original);
  await confirm('restorePanelsGS');await see('列表已改变');
  assert.deepEqual(await getState(),original);
  await open(empty);
  await preview(archive(panel,'panel.json'));await see('新增 1 个');
  await click('gsClose');
  const damaged=gunzipSync(buffer);damaged[9000]=1;
  for(const bad of [gzipSync(damaged),archive({...expected,schema:2}),archive({...expected,script:'bad'}),Buffer.alloc(4097)]){
   await preview(bad);await see('无法读取备份');await click('gsClose');
  }
  await open({...empty,plugins:Array.from({length:20},(_,i)=>({...panel,id:'test'+i}))});
  await preview(buffer);await see('位置不够');
  assert.deepEqual(writes,Array(3).fill('settings:restore 11111 10101'));
  conflict=false;room=22000;allowDisplay=true;bits='10101';
  await open(original);
  const save=async()=>{
   const pending=page.waitForEvent('download');
   await click('saveBackupGS');
   const data=fs.readFileSync(await (await pending).path());
   await click('gsClose');
   return data;
  };
  await click('makeBackupGS');
  const combined=await save();
  const v2={...expected,schema:2,preferences:prefs('GC')};
  assert.deepEqual(gunzipSync(combined),gunzipSync(archive(v2)));
  await click('makeBackupGS');
  await page.getByRole('checkbox',{name:'内置插件开关'}).uncheck();
  await page.getByRole('checkbox',{name:/个人面板/}).uncheck();
  const standalone=await save();
  assert.deepEqual(gunzipSync(standalone),gunzipSync(archive({...v2,switches:null,panels:[]})));
  await click('makeBackupGS');
  await page.getByRole('checkbox',{name:'诊断显示设置'}).uncheck();
  assert.deepEqual(gunzipSync(await save()),gunzipSync(buffer));
  await preview(buffer);
  assert.equal(await page.locator('#restoreDisplayGS').count(),0);
  await click('gsClose');
  for(const bad of [archive({...v2,schema:1}),archive({...v2,preferences:null}),
    archive({...v2,preferences:{...prefs('GC'),ddnsAuto:true}}),
    archive({...v2,preferences:{...prefs('GC'),memcheck:{unit:'GiB',secret:'token'}}}),
    archive({...v2,preferences:{...prefs('GC'),uptime:{format:'other'}}}),
    archive({...v2,preferences:{memcheck:{unit:'MiB'}}})]){
   await preview(bad);await see('无法读取备份');
   assert.equal(await page.locator('#backupViewGS section').count(),0);
   await click('gsClose');
  }
  display='MD';bits='11111';
  await open(empty,320);await preview(combined);await see('MiB → GiB');await see('详细 → 简短');
  assert(await page.locator('#backupViewGS').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await confirm('restoreDisplayGS',false);
  assert.deepEqual(displayWrites,[]);
  display='MC';
  await confirm('restoreDisplayGS');await see('显示设置已改变');
  assert.equal(display,'MC');
  assert.deepEqual(await getState(),empty);
  await click('gsClose');await preview(combined);await see('MiB → GiB');
  await confirm('restoreDisplayGS');await see('显示设置已恢复');
  assert.equal(display,'GC');
  assert.equal(bits,'11111');
  assert.deepEqual(await getState(),empty);
  assert.deepEqual(displayWrites,['preferences:restore MD GC','preferences:restore MC GC']);
  await click('gsClose');await preview(standalone);await see('显示设置与当前一致');
  displayFailure=true;
  await click('gsClose');await preview(combined);await see('当前设置读取失败');
  assert.equal(await page.locator('#restoreDisplayGS').count(),0);
  await confirm('restorePanelsGS');
  assert.deepEqual(await getState(),{...empty,plugins:[panel],off:['demo']});
  displayFailure=false;display='MD';
  await open(empty);await preview(standalone);await see('详细 → 简短');
  displayFailure=true;
  await confirm('restoreDisplayGS');await see('不要重复提交');
  assert.equal(await page.locator('#restoreDisplayGS').isVisible(),false);
  assert.equal(display,'GC');
  displayFailure=false;
  await open(empty,390,true);await preview(standalone);await see('只能预览');
  assert.equal(await page.locator('#restoreDisplayGS').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS schema 2 display-only and combined backups, privacy, compare-and-swap, HTTPS, partial availability');
  console.log('PASS',session,'download, privacy, preview, switches, conflicts, panel merge, limits, invalid archives');
 }finally{try{await ctx?.close()}finally{await browser.close()}}
})().catch(e=>{console.error(e);process.exitCode=1});
