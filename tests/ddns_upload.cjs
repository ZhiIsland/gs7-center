// All routes are local fixtures. Never fetch or execute the upstream client.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),session='gs7-ddns-upload-'+process.pid;
const read=file=>fs.readFileSync(path.join(root,file));
const packed=read('out/ddns-eval/ddns-go_6.18.2_linux_arm64.tar.gz');
const digest=data=>require('node:crypto').createHash('sha256').update(data).digest('hex');
assert.equal(digest(packed),'98ab717c0519096f98dbca59f423092e038e4ced5d284d086438437c3b3a3173');
const binary=require('node:zlib').gunzipSync(packed).subarray(23552,23552+10879138);
assert.equal(digest(binary),'0ca6d53041c715a2af858cd448b4f77a08e2e210bfdb44f7807253f27dc1861b');
const nextPacked=read('out/ddns-next/ddns-go_6.18.3_linux_arm64.tar.gz');
assert.equal(digest(nextPacked),'8438b1abdcec9e93d3ed1e226f23a34123e90d98148a0cdb8d47734a74ca945e');
const nextBinary=require('node:zlib').gunzipSync(nextPacked).subarray(23552,23552+10879138);
assert.equal(digest(nextBinary),'a42d770e977a312a5c07fcef681bfd24a84ecf3f0124c62f993f8d4debb0886e');
const html='<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#090a14}</style>'+
 read('src/center.html').toString().replace('/*SCRIPT*/',()=>read('src/center.js').toString()
   .replace('/*BUNDLE*/',()=>read('src/bundle.js')).replace('/*BACKUP*/',()=>read('src/backup.js').toString()).replace('/*SPACE*/',()=>read('src/space.js')).replace('/*SPEED*/',()=>read('src/speed.js').toString()).replace('/*CHART*/',()=>read('src/plot.js')));
(async()=>{
 const browser=await chromium.launch(process.env.GS7_HEADLESS_SHELL?{executablePath:process.env.GS7_HEADLESS_SHELL,headless:true}:{channel:'chrome',headless:true});
 let ctx;
 try{
  ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  const page=await ctx.newPage(),errors=[],requests=[];
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>errors.push(e.message));
  const jobId='0192837465abcdef'.repeat(2);
  const info={control:true,upload:true,download:false,state:'absent',freeKiB:26588,requiredKiB:14721};
  const disk={label:'ROUTER',marker:'synthetic-marker-01',device:'8:1',freeKiB:1048576};
  const beginUsb='ddns:begin-usb '+disk.label+' '+disk.device+' '+disk.marker;
  let ddnsVersions,versionReply,operation;
  let mode='success',received=0,polls=0,held,usb=false,volumeDdnsImport,volumeReply,settings,activity,supervision;
  await ctx.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.hostname!==session+'.invalid'){errors.push('unexpected external request');return route.abort()}
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
   if(url.pathname.startsWith('/images/gs7-center/'))
    return route.fulfill({contentType:'image/png',body:read('src/icons/'+path.basename(url.pathname))});
   if(url.pathname!=='/gs7_center.cgi')return route.abort();
   const data=req.postDataBuffer(),reply=fields=>route.fulfill({json:{ok:true,...fields}});
   if(data.equals(Buffer.from('status'))){
    requests.push('status');
    return reply({enabled:{monitor:1,subnet:1,accel:1,storage:1,tools:1},jffs:[info.freeKiB,40252],memcheck:'absent',ddnsVersions,ddnsGo:info,volumeControl:usb,volumeDdns:usb,volumePicker:usb,volumeDdnsInstall:usb,volumeDdnsImport});
   }
   if(url.protocol!=='https:'||req.method()!=='POST'||req.headers()['x-gs7-center']!=='1'){
    errors.push('invalid transport');return route.abort();
   }
   const newline=data.indexOf(10),cmd=data.toString('ascii',0,newline<0?data.length:newline);
   if(cmd.startsWith('ddns:chunk ')){
    requests.push('chunk');
    const part=data.subarray(newline+1);
    const expected=operation==='upgrade'?nextBinary:binary;
    if(cmd!=='ddns:chunk '+jobId+' '+received||!part.equals(expected.subarray(received,received+131072)))
     errors.push('bad chunk at '+received);
    received+=part.length;
    if(mode==='stall'){held=route;return}
    return reply({state:'receiving',received:mode==='badAck'?received+1:received});
   }
   requests.push(cmd);
   if(cmd==='volume:devices'||cmd==='volume:prepare ROUTER 8:1 synthetic-marker-01 ddns-go'){
    volumeReply=cmd==='volume:devices'?{state:'ready',devices:[disk]}:{state:'ready'};
    return reply({state:'running',jobId});
   }
   if(cmd==='volume:poll '+jobId)return reply(volumeReply);
   if(cmd==='ddns:status'){
    if(mode==='holdRefresh'){held=route;return}
    if(mode==='refreshLost')return route.abort('connectionreset');
    return reply(mode==='active'?{state:'running',activity,dnsVerified:false,...supervision}:{state:'stopped',settings,dnsVerified:false,...supervision});
   }
   if(cmd==='ddns:stop')return reply({state:'stopped',settings:'ready',dnsVerified:false});
   if(cmd==='ddns:remove'){
    if(mode==='removeHeld'){held=route;return}
    if(mode==='removeLost')return route.abort('connectionreset');
    if(mode==='removeRejected')return reply({ok:false,error:'busy'});
    if(mode!=='removeStale')info.state='absent';
    return reply({state:'absent'});
   }
   if(['ddns:version','ddns:rollback'].includes(cmd)){
    operation=cmd.slice(5);polls=0;
    if(mode==='lostRollback'&&operation==='rollback')return route.abort();
    return reply({state:'running',jobId:mode==='badVersionId'?'invalid':jobId});
   }
   if(cmd===(usb?beginUsb:'ddns:begin')||cmd==='ddns:begin-upgrade'){
    operation=cmd==='ddns:begin-upgrade'?'upgrade':'install';
    received=0;polls=0;
    return reply({state:'receiving',jobId:mode==='badId'?'invalid':jobId});
   }
   if(cmd==='ddns:abort '+jobId)return reply({state:'aborted'});
   if(cmd===(usb?'ddns:commit-usb ':'ddns:commit ')+jobId){
    if(received!==binary.length)errors.push('incomplete upload');
    if(mode==='lost')return route.abort('connectionreset');
    return reply({state:'running'});
   }
   if(cmd==='ddns:download'){operation='install';polls=0;return reply({state:'running',jobId})}
   if(cmd==='ddns:poll '+jobId){
    polls++;
    if(mode==='failed')return reply({state:'failed'});
    if(polls===1||mode==='long')return reply({state:'running'});
    if(operation==='version')return reply({state:versionReply});
    if(operation==='rollback')return reply({state:'rolled_back'});
    if(operation==='upgrade')return reply({state:mode==='wrongReceipt'?'installed':'upgraded'});
    if(!usb)info.state='present';
    return reply({state:'installed'});
   }
   errors.push('unexpected operation');return route.abort();
  });
  const loc=s=>page.locator(s),click=s=>loc(s).click();
  const open=async(protocol='https')=>{
   const start=requests.length;
   await page.goto(protocol+'://'+session+'.invalid/');
   await page.waitForSelector('#disksGS b');
   await click('#toolsGS');await click('#ddnsOpenGS');
   if(protocol==='https'&&info.control)
    await page.waitForSelector('#ddnsStatusGS:has-text("'+(mode==='active'?'服务运行中':'服务已停止')+'")');
   if(await loc('details#ddnsInstallBoxGS').isVisible())await click('#ddnsInstallBoxGS summary');
   assert.ok(requests.slice(start).every(cmd=>['status','ddns:status'].includes(cmd)));
   requests.length=0;
  };
  const wait=text=>page.waitForSelector('#ddnsResultGS:has-text("'+text+'")');
  const select=buffer=>loc('#ddnsFileGS').setInputFiles({buffer,name:'local',mimeType:'application/octet-stream'});
  const install='#ddnsInstallGS',download='#ddnsDownloadGS';
  const confirm=async(button,approve=true)=>{
   page.once('dialog',d=>approve?d.accept():d.dismiss());
   await click(button);
  };
  await open('http');assert.equal(await loc(install).count(),0);
  info.control=false;await open();assert.equal(await loc(install).count(),0);
  info.control=true;info.upload=false;await open();assert.equal(await loc(install).count(),0);
  info.upload=true;await open();assert.equal(await loc(download).count(),0);
  await select(packed);await wait('程序校验通过');
  await confirm(install,false);assert.deepEqual(requests,[]);
  const bad=Buffer.from(packed);bad[100]^=1;
  await select(bad);await wait('校验失败');assert.ok(await loc(install).isDisabled());
  await select(binary);await wait('程序校验通过');
  await select(binary.subarray(1));await wait('文件大小不符');assert.ok(await loc(install).isDisabled());
  assert.deepEqual(requests,[]);
  await select(packed);await wait('程序校验通过');
  await page.screenshot({path:path.join(root,'out/ddns-upload-mobile.png')});
  await confirm(install);await wait('已安装，尚未启动');await page.waitForSelector('#ddnsStatusGS:has-text("服务已停止")');
  assert.deepEqual(requests,['ddns:begin',...Array(Math.ceil(binary.length/131072)).fill('chunk'),
   'ddns:commit '+jobId,'ddns:poll '+jobId,'ddns:poll '+jobId,'status','ddns:status']);
  assert.equal(received,binary.length);
  assert.ok(await loc('#ddnsDomainGS').isEnabled());
  assert.ok(await loc('#gsModal').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.ok(await loc(install).isHidden());
  await click('#ddnsInstallBoxGS summary');
  for(const scenario of ['badId','badAck','lost','stall']){
   mode=scenario;requests.length=0;
   await select(binary);await wait('程序校验通过');
   const chunk=mode==='stall'&&page.waitForRequest(r=>r.postDataBuffer()?.subarray(0,10).toString()==='ddns:chunk');
   await confirm(install);
   if(mode==='stall'){
    await chunk;
    const abort=page.waitForRequest(r=>r.postData()==='ddns:abort '+jobId);
    await page.keyboard.press('Escape');await abort;
    await held.abort();
   }else await wait(mode==='lost'?'结果未确认':'上传中断');
   assert.equal(requests.filter(r=>r==='ddns:begin').length,1);
   if(mode==='badId')assert.deepEqual(requests,['ddns:begin']);
   else if(mode==='lost')assert.equal(requests.at(-1),'ddns:commit '+jobId);
   else assert.deepEqual(requests,['ddns:begin','chunk','ddns:abort '+jobId]);
  }
  info.download=true;
  mode='active';await open();assert.ok(await loc(download).isDisabled());
  mode='failed';await open();
  await confirm(download,false);assert.deepEqual(requests,[]);
  await confirm(download);await wait('在线安装失败');
  assert.deepEqual(requests,['ddns:download','ddns:poll '+jobId]);
  mode='success';requests.length=0;
  await confirm(download);await wait('已安装，尚未启动');await page.waitForSelector('#ddnsStatusGS:has-text("服务已停止")');
  assert.deepEqual(requests,['ddns:download','ddns:poll '+jobId,'ddns:poll '+jobId,'status','ddns:status']);
  const remove='#ddnsRemoveGS';
  assert.equal(await loc(remove).count(),0);
  info.remove=true;
  await open('http');assert.equal(await loc(remove).count(),0);
  info.upload=false;await open();assert.equal(await loc(remove).count(),0);
  info.upload=true;mode='active';await open();assert.ok(await loc(remove).isHidden());
  mode='removeHeld';await open();
  let prompt;
  page.once('dialog',async dialog=>{prompt=dialog.message();await dialog.dismiss()});
  await click(remove);assert.deepEqual(requests,[]);
  assert.match(prompt,/仅卸载.*配置.*令牌.*DNS 记录.*保留.*先清除配置/);
  held=null;
  const removing=page.waitForRequest(r=>r.postData()==='ddns:remove');
  await confirm(remove);await removing;await wait('正在卸载');
  assert.deepEqual(requests,['ddns:remove']);
  for(const selector of [install,download,remove,'#ddnsDomainGS','#ddnsControlGS button:text("启动")','#ddnsControlGS button:text("检查状态")']){
   assert.ok(await loc(selector).isDisabled(),selector);
  }
  info.state='absent';await held.fulfill({json:{ok:true,state:'absent'}});
  await wait('程序已卸载');await page.waitForSelector('#ddnsStatusGS:has-text("服务已停止")');
  assert.deepEqual(requests,['ddns:remove','status','ddns:status']);
  assert.equal(await loc(remove).count(),0);
  assert.ok(await loc('#ddnsDomainGS').isDisabled());
  for(const scenario of ['removeStale','removeLost','removeRejected']){
   info.state='present';mode=scenario;await open();await confirm(remove);
   await wait('卸载结果未确认');
   assert.ok(await loc(remove).isHidden());
   assert.ok(await loc(download).isDisabled());
   assert.deepEqual(requests,mode==='removeStale'?['ddns:remove','status']:['ddns:remove']);
  }
  // Both clients have the same size. Only the explicitly selected upgrade may use the new digest.
  const check='#ddnsCheckVersionGS',upgrade='#ddnsUpgradeGS',rollback='#ddnsRollbackGS';
  const versionText=text=>page.waitForSelector('#ddnsVersionsGS:has-text("'+text+'")');
  const pick=loc('#ddnsVersionsGS button:text-is("选择本地升级包")');
  const nextFile=buffer=>loc('#ddnsUpgradeFileGS').setInputFiles({buffer,name:'local.tar.gz',mimeType:'application/gzip'});
  const poll='ddns:poll '+jobId;
  async function inspect(state,expected){
   versionReply=state;await click(check);await versionText(expected);
   assert.deepEqual(requests.splice(0),['ddns:version',poll,poll]);
  }
  mode='success';info.state='present';
  for(ddnsVersions of [false,1,'true',undefined]){
   await open();assert.equal(await loc(check).count(),0);
  }
  ddnsVersions=true;await open('http');assert.equal(await loc(check).count(),0);
  for(info.state of ['absent','invalid','unknown']){
   await open();assert.equal(await loc(check).count(),0);
  }
  info.state='present';mode='active';await open();
  await inspect('version_old','内置版本 6.18.2');
  assert.ok(await pick.isDisabled()&&await loc(upgrade).isDisabled());
  await versionText('请先停止服务');
  mode='success';info.freeKiB=800;await open();
  await inspect('version_old','还差');assert.ok(await pick.isDisabled());
  await inspect('version_new','至少保留 4 MiB');assert.ok(await loc(rollback).isDisabled());
  info.freeKiB=26588;
  await page.setViewportSize({width:320,height:760});
  await open();await inspect('version_no_backup','无可用备份');
  assert.ok(await loc(rollback).isHidden()&&await loc(download).isHidden()&&await pick.isHidden());
  for(const state of ['busy','absent','failed','unexpected']){
   await inspect(state,'无法确认内置程序版本');
   if(state==='absent')await versionText('未找到内置程序');
   if(state==='busy')await versionText('程序正忙');
   assert.ok(await loc(rollback).isDisabled()&&await loc(upgrade).isDisabled()&&await loc(download).isDisabled());
  }
  mode='badVersionId';await click(check);await versionText('无法确认内置程序版本');
  assert.deepEqual(requests.splice(0),['ddns:version']);
  mode='success';await inspect('version_old','内置版本 6.18.2');
  assert.ok(await loc('#gsModal').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.match(await loc('#ddnsVersionsGS').innerText(),/保留旧版.*内置空间.*手动启动.*开机自启/);
  await nextFile(binary);await wait('校验失败');
  assert.ok(await loc(upgrade).isDisabled());assert.deepEqual(requests,[]);
  await nextFile(nextBinary);await wait('6.18.3 程序校验通过');
  await click('#ddnsInstallBoxGS summary');
  await select(binary);await wait('程序校验通过，未上传');assert.ok(await loc(upgrade).isDisabled());
  await nextFile(nextPacked);await wait('6.18.3 程序校验通过');
  assert.ok(await loc(install).isDisabled());
  await confirm(upgrade,false);assert.deepEqual(requests,[]);
  await confirm(upgrade);await wait('已升级到 6.18.3');await versionText('可回退');
  await page.waitForSelector(rollback+':enabled');
  assert.deepEqual(requests.splice(0),['ddns:begin-upgrade',...Array(Math.ceil(nextBinary.length/131072)).fill('chunk'),
   'ddns:commit '+jobId,poll,poll,'status','ddns:status']);
  assert.equal(received,nextBinary.length);
  assert.ok(await loc(download).isHidden()&&await pick.isHidden());
  assert.ok(await loc('#gsModal').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await confirm(rollback,false);assert.deepEqual(requests,[]);
  await confirm(rollback);await wait('已回退到 6.18.2');await versionText('内置版本 6.18.2');
  await page.waitForSelector(check+':enabled');
  assert.deepEqual(requests.splice(0),['ddns:rollback',poll,poll,'status','ddns:status']);
  for(const scenario of ['badAck','lost','wrongReceipt','lostRollback']){
   mode=scenario;await open();
   if(mode==='lostRollback'){
    await inspect('version_new','可回退');await confirm(rollback);
   }else{
    await inspect('version_old','内置版本 6.18.2');await nextFile(nextBinary);
    await wait('6.18.3 程序校验通过');await confirm(upgrade);
   }
   await versionText('操作结果未确认');
   assert.ok(await loc(check).isDisabled()&&await loc(download).isDisabled());
   assert.ok(await loc(rollback).isDisabled()&&await loc(upgrade).isDisabled());
   if(mode==='badAck')assert.deepEqual(requests,['ddns:begin-upgrade','chunk','ddns:abort '+jobId]);
   if(mode==='lost')assert.equal(requests.at(-1),'ddns:commit '+jobId);
   if(mode==='lostRollback')assert.deepEqual(requests,['ddns:rollback']);
  }
  ddnsVersions=undefined;operation='install';
  await page.setViewportSize({width:390,height:844});
  console.log(session,'PASS manual DDNS-Go upgrade and rollback, service gate, low space, unknown versions, old firmware and lost receipts');
  // The router cannot fit the client internally. Only an explicitly picked USB target may receive it.
  usb=true;info.state='absent';info.freeKiB=5500;mode='success';
  const pickUsb=async()=>{
   await open();
   assert.ok(await loc(download).isDisabled());
   await click('#ddnsUsbGS');await click('#volumeFindGS');
   await click('#volumeDrivesGS button:has-text("ROUTER")');
   assert.deepEqual(requests.splice(0),['volume:devices','volume:poll '+jobId]);
  };
  const file=buffer=>loc('#volumeFileGS').setInputFiles({buffer,name:'ddns-go.tar.gz',mimeType:'application/gzip'});
  const usbWait=text=>page.waitForSelector('#volumeResultGS:has-text("'+text+'")');
  const submit='#volumeSubmitGS';
  for(const capability of [false,1,undefined]){
   volumeDdnsImport=capability;await pickUsb();
   assert.ok(await loc('#volumeLocalGS').isHidden());
  }
  volumeDdnsImport=true;await pickUsb();await click('#volumeLocalGS');
  await file(bad);await usbWait('校验失败');assert.ok(await loc(submit).isDisabled());
  await file(packed);await usbWait('程序校验通过');assert.ok(await loc(submit).isEnabled());
  await click('#volumeActionGS [data-op="ddns-check"]');await click('#volumeActionGS [data-op="ddns-install"]');
  await click('#volumeLocalGS');assert.ok(await loc(submit).isDisabled());
  await file(packed);await usbWait('程序校验通过');
  await click('#volumeFindGS');await click('#volumeDrivesGS button:has-text("ROUTER")');
  assert.deepEqual(requests.splice(0),['volume:devices','volume:poll '+jobId]);
  await click('#volumeLocalGS');assert.ok(await loc(submit).isDisabled());
  await file(packed);await usbWait('程序校验通过');
  await loc(submit).scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(root,'out/ddns-usb-upload-mobile.png')});
  await page.setViewportSize({width:1280,height:1080});
  await loc('#gsModal').evaluate(el=>el.scrollTop=0);
  await page.screenshot({path:path.join(root,'out/ddns-usb-upload-desktop.png')});
  await page.setViewportSize({width:390,height:844});
  page.once('dialog',dialog=>{prompt=dialog.message();return dialog.dismiss()});
  await click(submit);assert.deepEqual(requests,[]);
  assert.match(prompt,/U 盘 ROUTER · 可用 1.0 GiB · 核对码 r-01/);
  assert.match(prompt,/本地文件.*不会覆盖已有程序.*不会自动启动/);
  assert.ok(!prompt.includes(disk.marker));
  await confirm('#volumeDdnsPrepareGS');await usbWait('文件夹已就绪');
  assert.deepEqual(requests.splice(0),['volume:prepare ROUTER 8:1 synthetic-marker-01 ddns-go','volume:poll '+jobId]);
  assert.ok(await loc(submit).isEnabled());
  await confirm(submit);await usbWait('已安装到 U 盘 ROUTER，尚未启动');
  assert.deepEqual(requests.splice(0),[beginUsb,...Array(Math.ceil(binary.length/131072)).fill('chunk'),
   'ddns:commit-usb '+jobId,'ddns:poll '+jobId,'ddns:poll '+jobId]);
  assert.equal(received,binary.length);assert.equal(info.state,'absent');
  const card=loc('#listGS [data-device="ddns-go"]');
  assert.match(await card.textContent(),/U 盘.*待确认/);
  assert.deepEqual(requests,[]);
  assert.ok(await loc(submit).isDisabled());
  assert.ok(await loc('#volumeGS button:text("前往 DDNS-Go 服务页")').isVisible());
  for(const scenario of ['badId','badAck','lost','failed','stall']){
   mode=scenario;
   await file(scenario==='badAck'?binary:packed);await usbWait('程序校验通过');
   const chunk=mode==='stall'&&page.waitForRequest(r=>r.postDataBuffer()?.subarray(0,10).toString()==='ddns:chunk');
   await confirm(submit);
   if(mode==='stall'){
    await chunk;
    for(const selector of [submit,'#volumeFindGS','#volumeBrowseGS','#volumeDdnsPrepareGS','#volumeActionGS [data-op="ddns-check"]'])
     assert.ok(await loc(selector).isDisabled());
    const abort=page.waitForRequest(r=>r.postData()==='ddns:abort '+jobId);
    await page.keyboard.press('Escape');await abort;await held.abort();
   }else await usbWait(mode==='lost'?'结果未确认':mode==='failed'?'未能安装到 U 盘':'上传中断');
   assert.equal(requests.filter(r=>r===beginUsb).length,1);
   if(mode==='badId')assert.deepEqual(requests,[beginUsb]);
   else if(mode==='lost')assert.equal(requests.at(-1),'ddns:commit-usb '+jobId);
   else if(mode==='failed')assert.deepEqual(requests.slice(-2),['ddns:commit-usb '+jobId,'ddns:poll '+jobId]);
   else assert.deepEqual(requests,[beginUsb,'chunk','ddns:abort '+jobId]);
   requests.length=0;
  }
  mode='success';
  for(const value of ['missing','invalid','ready']){
   settings=value;await open();assert.equal(await card.count(),0);
   assert.equal(await loc('#ddnsUsbStartGS').isEnabled(),value==='ready');
   assert.equal(await loc('#ddnsControlGS button:text-is("清除配置")').isEnabled(),value!=='missing');
   assert.ok(await loc('#ddnsControlGS button:text-is("保存配置")').isEnabled());
   assert.equal(await loc('#ddnsDomainGS').inputValue(),'');
   assert.equal(await loc('#ddnsSecretGS').inputValue(),'');
   if(value==='missing'){
    await loc('#ddnsDomainGS').evaluate(el=>el.closest('.ddnsEditGS').scrollIntoView({block:'start'}));
    await page.screenshot({path:path.join(root,'out/ddns-settings-mobile.png')});
   }
  }
  settings='ready';supervision={startSource:'manual',retries:2,exitReason:'exhausted'};
  await open();await page.waitForSelector('#ddnsActivityGS:has-text("已停止自动重试")');
  assert.match(await loc('#ddnsActivityGS').textContent(),/手动启动.*已重试 2 次/);
  supervision={startSource:'auto',retries:1};
  await page.clock.install();
  mode='active';activity=0;await open();
  const activityText=text=>page.waitForSelector('#ddnsActivityGS:has-text("'+text+'")');
  const serviceText=text=>page.waitForSelector('#ddnsStatusGS:has-text("'+text+'")');
  await activityText('等待首次更新');
  await activityText('开机自动启动。已重试 1 次。');
  supervision=undefined;
  assert.ok(await loc('#ddnsInstallBoxGS').isHidden());
  assert.ok(await loc('#ddnsDomainGS').isHidden());
  await page.evaluate(()=>Object.defineProperty(document,'hidden',{value:true,configurable:true}));
  await page.clock.fastForward(11000);
  assert.deepEqual(requests,[]);
  await page.evaluate(()=>{delete document.hidden});
  activity=5;await page.clock.fastForward(11000);await activityText('报告更新成功');
  assert.deepEqual(requests.splice(0),['ddns:status']);
  await loc('#ddnsControlGS').scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(root,'out/ddns-running-mobile.png')});
  mode='refreshLost';await page.clock.fastForward(11000);await serviceText('未能刷新');
  assert.deepEqual(requests.splice(0),['ddns:status']);
  mode='active';activity=4;await page.clock.fastForward(11000);await activityText('公网地址没有变化');
  assert.deepEqual(requests.splice(0),['ddns:status']);
  mode='holdRefresh';held=null;
  const autoRequest=page.waitForRequest(r=>r.postData()==='ddns:status');
  await page.clock.fastForward(11000);await autoRequest;
  const stop='#ddnsControlGS button:text-is("停止")';
  assert.ok(await loc(stop).isEnabled());
  await click(stop);await serviceText('服务已停止');
  assert.ok(await loc('#ddnsInstallBoxGS').isVisible());
  assert.ok(await loc('#ddnsDomainGS').isVisible());
  await held.fulfill({json:{ok:true,state:'running',activity:5,dnsVerified:false}});
  await page.clock.fastForward(30000);await serviceText('服务已停止');
  assert.deepEqual(requests.splice(0),['ddns:status','ddns:stop']);
  mode='active';await open();await page.keyboard.press('Escape');
  await page.waitForSelector('#ddnsControlGS',{state:'detached'});
  await page.clock.fastForward(30000);assert.deepEqual(requests,[]);
  usb=false;volumeDdnsImport=undefined;info.freeKiB=26588;
  mode='success';await open();
  // The device's fixed-source download has a separate 150 s UI deadline.
  mode='long';requests.length=0;
  await confirm(download);await wait('正在下载并安装');
  await page.clock.fastForward(145000);
  assert.ok(await loc(download).isDisabled());
  await page.clock.fastForward(5100);
  await wait('安装结果未确认');
  assert.equal(requests.filter(r=>r==='ddns:download').length,1);
  assert.ok(!requests.includes('ddns:abort '+jobId));
  assert.deepEqual(errors,[]);
  console.log(session,'PASS internal and USB local validation, exact binary chunks, abort, lost commit, gated download/removal, settings, refresh visibility, manual priority, close and no start');
 }finally{try{await ctx?.close()}finally{await browser.close()}}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
  // On macOS a Chrome updater can inherit stderr after the browser exits.
  // Only bound event-loop drain after context/browser cleanup has settled.
  if(process.platform==='darwin')setTimeout(()=>process.exit(process.exitCode??0),1500).unref();
});
