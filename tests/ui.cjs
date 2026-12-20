const {chromium}=require('playwright'),fs=require('fs'),assert=require('node:assert/strict');
const [input='out',report='out']=process.argv.slice(2);
const read=n=>fs.readFileSync(input+'/'+n,'utf8');
const session='gs7-center-shell-'+process.pid;
(async()=>{
 // On macOS a Chrome updater can keep the browser's stderr open after exit.
 const executablePath=process.env.GS7_HEADLESS_SHELL;
 const browser=await chromium.launch(executablePath?{executablePath,headless:true}:{channel:'chrome',headless:true});
 let ctx,container;
 const docker=(...args)=>require('node:child_process').execFileSync('docker',args,{encoding:'utf8',timeout:15000}).trim();
 const nativeOps=[];

 try{
  ctx=await browser.newContext({viewport:{width:1120,height:870},serviceWorkers:'block'});
  const page=await ctx.newPage(),errors=[];
  page.on('pageerror',err=>errors.push(err.message));page.setDefaultTimeout(5500);
  const menu=read('menuTree.js').match(/\{\nmenuName: "软件中心",[\s\S]*?index: "menu_Setting",[\s\S]*?\n\]\n\}/)[0].replace('<#609#>','系统管理');
  const js='var webWrapper=true,based_modelid="GS7",ui_lang="CN",menuExclude={tabs:[],menus:[]},clickedItem={menu:0},menuList=['+menu+'];function goToPage(i,t,o){location.href=o.title}'+read('menu-renderer.js')+';function show_menu(){document.getElementById("mainMenu").innerHTML=getMenuCode()}';
  // Exercise the stock negative menu offset and fixed-width shell without a router.
  const mobileJS=js.replace('webWrapper=true','webWrapper=false')+`
   const renderMenu=show_menu;
   function logout(){window.logoutRequested=true}
   show_menu=function(){
    renderMenu();
    document.getElementById('TopBanner').innerHTML='<div style="width:998px;height:132px">GS7</div>';
    document.getElementById('footer').innerHTML='<div style="width:765px;margin-left:205px">ASUS</div>';
    document.getElementById('FormTitle').style.height='1986px';
   };
  `;
  let mobile=false,ddnsGo,networkCount=0;
  let i=0,usage=0;
  const marketURL='https://zhiisland.github.io/gs7-center/catalog.json';
  let catalog=JSON.parse(fs.readFileSync('docs/catalog.json','utf8'));
  const requests=[],packages=[],pages=[];
  const listing='compatibility.json',catalogFile='catalog.json',mem10='plugins/memcheck-1.0.tar.gz',mem11='plugins/memcheck-1.1.tar.gz';
  const published=require('./market_fixture.cjs');
  const listed=(id,...versions)=>({...published,listed:{...published.listed,[id]:versions}});
  const soon=async()=>({...published,expires:new Date(await page.evaluate(()=>Date.now())+3000).toISOString().replace(/\.\d{3}Z$/,'Z')});
  const expectPages=(...files)=>assert.deepEqual(pages.splice(0),files);
  let policy=published,panelGate;
  const sdk=fs.readFileSync('docs/plugins/memcheck.gs7.json','utf8');
  const update=fs.readFileSync('docs/plugins/memcheck-1.1.gs7.json','utf8');
  const v10=fs.readFileSync('docs/plugins/memcheck-1.0.tar.gz'),v11=fs.readFileSync('docs/plugins/memcheck-1.1.tar.gz');
  const panelRequests=[];
  let panelOverride;
  let version='1.0',updates=0,rollbacks=0,brokenDownload=true,loseReply=false;
  let failDownload=true,releaseDownload,releaseInstall;
  const downloadGate=new Promise(resolve=>{releaseDownload=resolve});
  const installGate=new Promise(resolve=>{releaseInstall=resolve});
  const payload=fs.readFileSync('docs/plugins/memcheck.sh','utf8');
  let memcheck='absent',runs=0,installs=0,repairs=0;
  let memcheckAsync;
  const jobRequests=[],jobReplies=[],ddnsRequests=[],ddnsReplies=[];
  await ctx.addCookies([{name:'market-test',value:'omit',url:marketURL,sameSite:'None',secure:true}]);
  const enabled={monitor:1,storage:1,accel:1,subnet:1,tools:1};
  if(process.env.GS7_ARM_UI==='1'){
   container=docker('run','--rm','-d','--init','--pull=never','--platform','linux/arm64','--network','none',
    '--cap-drop=ALL','--user','65534:65534','--security-opt=no-new-privileges','--read-only',
    '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=4m','-w','/tmp','-v',process.cwd()+'/out/test-api-arm64:/api:ro',
    'alpine:3.22','sleep','90');
  }
  await ctx.route('**/*',async route=>{
   networkCount++;
   const url=new URL(route.request().url()),name=url.pathname.slice(1);
   if(url.origin==='https://zhiisland.github.io'){
    const req=route.request(),headers=await req.allHeaders();
    if(req.method()!=='GET'||headers.cookie||headers.referer||headers.authorization||headers['x-gs7-center'])
     errors.push('private data sent to Pages');
    pages.push(url.href.replace('https://zhiisland.github.io/gs7-center/',''));
   }
   if(url.href===new URL(listing,marketURL).href){
    if(!policy)return route.abort('internetdisconnected');
    return route.fulfill({json:policy,headers:{'Access-Control-Allow-Origin':'*'}});
   }
   if(url.href==='https://zhiisland.github.io/gs7-center/plugins/memcheck-1.0.tar.gz'){
    if(failDownload){failDownload=false;return route.abort()}
    packages.push(route.request());
    await downloadGate;
    return route.fulfill({body:v10,contentType:'application/gzip',headers:{'Access-Control-Allow-Origin':'*'}});
   }
   if(url.href==='https://zhiisland.github.io/gs7-center/plugins/memcheck-1.1.tar.gz'){
    const body=brokenDownload?v11.subarray(0,17):v11;
    brokenDownload=false;
    return route.fulfill({body,headers:{'Access-Control-Allow-Origin':'*'}});
   }
   if(url.href===new URL('panels/cpu-pulse.tar.gz',marketURL).href){
    panelRequests.push(route.request());
    await panelGate;
    const body=panelOverride||fs.readFileSync('docs/panels/cpu-pulse.tar.gz');
    return route.fulfill({body,contentType:'application/gzip',headers:{'Access-Control-Allow-Origin':'*'}});
   }
   if(url.href===marketURL){
    requests.push(route.request());
    if(!catalog)return route.abort();
    return route.fulfill({json:catalog,headers:{'Access-Control-Allow-Origin':'*'}});
   }
   if(url.hostname!=='gs7.invalid')return route.abort();
   if(/^images\/gs7-center\/[a-z]+\.png$/.test(name))return route.fulfill({contentType:'image/png',body:fs.readFileSync('src/icons/'+name.split('/').pop())});
   if(name==='gs7_center.cgi'){
    const req=route.request();
    if(req.method()!=='POST'||req.headers()['x-gs7-center']!=='1')return route.abort();
    if(req.postData().startsWith('ddns:')){
     if(url.protocol!=='https:'||req.headers()['content-type']!=='text/plain')return route.abort();
     ddnsRequests.push(req.postData());
     return route.fulfill({json:ddnsReplies.shift()||{ok:false}});
    }
    if(container){
     const body=req.postData();
     const response=JSON.parse(docker('exec',container,'/api',body));
     nativeOps.push({op:body.split(':')[0],response});
     return route.fulfill({json:response});
    }
    const [op,id]=req.postData().split(':');
    if(op==='off'||op==='on')enabled[id]=Number(op==='on');
    let memory,job;
    if(op==='start'||op==='poll'){
     jobRequests.push(req.postData());
     job=await (jobReplies.shift()||{ok:false});
    }
    if(op==='install'){
     installs++;
     await installGate;
     if(req.postData()!=='install:memcheck\n'+payload)return route.fulfill({json:{ok:false}});
     memcheck='installed';
    }
    if(op==='repair'){
     repairs++;
     if(memcheck!=='invalid'||req.postData()!=='repair:memcheck\n'+payload)return route.fulfill({json:{ok:false}});
     memcheck='installed';
    }
    if(op==='upgrade'){
     if(version!=='1.0'||memcheck!=='installed'||req.postData()!=='upgrade:memcheck\n'+JSON.parse(update).script)return route.fulfill({json:{ok:false}});
     version='1.1';updates++;
    }
    if(op==='rollback'){
     if(version!=='1.1'||memcheck!=='installed'||req.postData()!=='rollback:memcheck')return route.fulfill({json:{ok:false}});
     version='1.0';rollbacks++;
    }
    if(op==='run'&&id==='memcheck'&&memcheck==='installed'){
     runs++;
     memory=[2097152,1572864,0,0];
    }
    if(op==='remove'&&id==='memcheck')memcheck='absent';
    if(loseReply&&['upgrade','rollback'].includes(op)){
     loseReply=false;return route.abort('connectionreset');
    }
    return route.fulfill({json:{ok:true,enabled,memcheck,memory,ddnsGo,uptimeAsync:1,uptime:'absent',memcheckAsync,memcheckVersion:memcheck==='installed'?version:'',memcheckRollback:Number(version==='1.1'),jffs:[26588,40252],hnat:1,wed:1,...job}});
   }
   if(name==='GS7_Center.asp')return route.fulfill({contentType:'text/html; charset=utf-8',body:read(name).replace(/<%.*?%>/g,'')});
   if(['images/New_ui/login_bg.png','images/New_ui/icon_menues.png'].includes(name))return route.fulfill({contentType:'image/png',body:fs.readFileSync(input+'/'+name)});
   if(name.endsWith('.css'))return route.fulfill({contentType:'text/css',body:['form_style.css','index_style.css'].includes(name)?read(name):''});
   if(name==='cpu_ram_status.asp'){
    i++;usage+=Math.round(22+6*Math.sin(i*.45)+4*Math.cos(i*1.7)+(i%17===0?17:0));
    const used=Math.round(880000+40000*Math.sin(i*.15));
    return route.fulfill({contentType:'text/javascript',body:'var cpuInfo={cpu0:{total:'+i*100+',usage:'+usage+'}},memInfo={total:2097152,used:'+used+',free:'+(2097152-used)+'}'});
   }
   return route.fulfill({contentType:'text/javascript',body:name==='state.js'?(mobile?mobileJS:js):''});
  });
  await page.goto('http://gs7.invalid/GS7_Center.asp');
  assert.deepEqual(await page.locator('.menu_Desc').allTextContents(),['软件中心','系统管理']);
  await page.locator('#GS7_Center_menu').click();
  const loc=s=>page.locator(s),click=s=>loc(s).click(),open=id=>click('.tileGS[data-id='+id+']');
  await page.waitForSelector('#disksGS b');
  if(container){
   await click('#toolsGS');
   const upload=(body,name)=>loc('#packageGS').setInputFiles({name,mimeType:'application/gzip',buffer:body});
   await upload(v10,'memcheck-1.0.tar.gz');
   for(const version of ['1.0','1.1']){
    if(version==='1.1'){
     page.once('dialog',d=>d.accept());
     await upload(v11,'memcheck-1.1.tar.gz');
    }
    await page.waitForSelector('#pluginVersionGS:text("v'+version+'")');
    await click('#runGS');
    await page.waitForSelector('#gsBody .memoryGS');
    const {response}=nativeOps.at(-1);
    assert.equal(response.jobState,'done');
    assert.equal(response.memcheckVersion,version);
    assert.equal(response.jobId,nativeOps.filter(x=>x.op==='start').at(-1).response.jobId);
    assert.deepEqual(await loc('#gsBody .memoryGS b').allTextContents(),response.memory.map(n=>(n/1024).toFixed(1)+' MiB'));
    await click('#gsClose');
   }
   page.once('dialog',d=>d.accept());
   await click('#removeGS');
   await page.waitForSelector('#pluginStateGS:text("未安装")');
   assert.equal(nativeOps.filter(x=>x.op==='start').length,2);
   assert.ok(!nativeOps.some(x=>x.op==='run'||!x.response.ok));
   assert.deepEqual(errors,[]);
   console.log(session,'PASS Chrome to ARM64 API via isolated transport',nativeOps.map(x=>x.op).join(' '));
   return;
  }
  assert.equal(await loc('.tileGS[data-id]').count(),5);
  await page.waitForFunction(()=>[...document.querySelectorAll('.tileGS img')].filter(x=>x.naturalWidth).length===6);
  const shot=async (name,fullPage=true)=>{await page.mouse.move(1,1);await page.screenshot({path:report+'/'+name+'.png',fullPage})};
  assert.match(await loc('#disksGS').innerText(),/无需连接 U 盘/);
  await shot('preview');assert.equal(i,0);
  await page.clock.install();
  await open('monitor');
  const sampled=()=>page.waitForFunction(()=>window.cpuInfo&&!document.querySelector('script[src*="cpu_ram_status"]'));
  await sampled();
  for(let n=0;n<60;n++){await page.clock.fastForward(4000);await sampled()}
  assert.ok(i>=60);await shot('monitor');
  await page.keyboard.press('Escape');await page.waitForSelector('#gsModal',{state:'hidden'});
  const before=i;await page.clock.fastForward(4500);assert.equal(i,before);
  await open('subnet');await loc('#gs input[aria-label^=IPv4]').fill('10.0.3.77/27');
  assert.match(await loc('#gsBody output').innerText(),/10.0.3.64 – 10.0.3.95/);
  await click('#gsClose');await open('tools');
  assert.equal(await page.getByText('路由表',{exact:true}).getAttribute('href'),'/Main_RouteStatus_Content.asp');
  await click('#gsClose');await open('storage');await click('#gsActions button:text("停用插件")');
  await page.waitForSelector('#msgGS:text("已保存")');assert.equal(enabled.storage,0);
  await page.evaluate(()=>localStorage.clear());await page.reload();
  await page.waitForSelector('[data-id=storage]:not([disabled])');await click('#activegs');
  assert.equal(await loc('.tileGS[data-id]').count(),4);
  await click('#allgs');await open('storage');await click('#gsActions button:text("启用插件")');
  await page.waitForSelector('#disksGS b');await click('#toolsGS');
  await click('#ddnsOpenGS');
  assert.match(await loc('#ddnsCheckGS').innerText(),/未提供状态/);
  assert.match(await loc('#ddnsResultGS').innerText(),/HTTPS/);
  assert.ok(await loc('#ddnsCheckGS button').isDisabled());
  await click('#gsClose');
  const upload=p=>loc('#importgs').setInputFiles({name:'memory.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(p))});
  const m={id:'custom',name:'自定义面板',version:'1.0',metrics:['free']};
  await upload({...m,script:'invalid'});await page.waitForSelector('#msgGS:text("无效")');
  await upload(m);await page.waitForSelector('#exportGS');
  const download=async (selector,filename)=>{
   const [file]=await Promise.all([page.waitForEvent('download'),click(selector)]);
   if(filename)assert.equal(file.suggestedFilename(),filename);
   return fs.readFileSync(await file.path());
  };
  const exported=await download('#exportGS','custom.tar.gz'),example=await download('#exampleGS','memory.tar.gz');
  const execFile=require('node:child_process').execFileSync;
  const unpack=input=>JSON.parse(execFile('tar',['-xzOf','-','panel.json'],{input}));
  assert.deepEqual(unpack(exported),m);
  assert.equal(unpack(example).id,'memory');
  await click('#refreshgs');await page.waitForSelector('#healthGS:text("已连接")');
  await shot('tools');
  assert.match((await download('#downloadGS')).toString(),/已导入/);await click('#clearGS');
  assert.equal(await loc('#logsGS').innerText(),'暂无记录');
  await click('#homeGS');await loc('#querygs').fill('custom');assert.equal(await loc('.tileGS').count(),1);
  await open('custom');page.once('dialog',d=>d.accept());await click('#gsActions button:text("卸载面板")');
  assert.equal(await loc('.tileGS').count(),0);
  const importArchive=buffer=>loc('#importgs').setInputFiles({name:'panel.tar.gz',mimeType:'application/gzip',buffer});
  await importArchive(v10);await page.waitForSelector('#msgGS:text("面板包无效")');
  for(const [id,buffer] of [['custom',exported],['memory',example]]){
   await importArchive(buffer);await page.waitForSelector('.tileGS[data-id='+id+']');
   await open(id);page.once('dialog',d=>d.accept());await click('#gsActions button:text("卸载面板")');
  }
  assert.equal(requests.length,0);expectPages();
  await click('#marketGS');await page.waitForSelector('#offersGS article');
  assert.equal(requests.length,1);expectPages(listing,catalogFile);
  const headers=await requests[0].allHeaders();
  assert.ok(!headers.cookie&&!headers.referer&&!headers.authorization);
  assert.equal(await loc('#offersGS article').count(),catalog.plugins.length);
  assert.equal(packages.length,0);
  for(const grid of ['#devicesGS','#offersGS']){
   const tops=await loc(grid+' article:visible').evaluateAll(items=>items.map(el=>el.getBoundingClientRect().top));
   assert.equal(tops.length,3);
   assert.equal(new Set(tops).size,1,grid+' ASUS grid');
   assert.equal(await loc(grid+' article button').count(),3);
   for(const target of ['article','article button']){
    const plain=()=>loc(grid+' '+target).evaluateAll(nodes=>nodes.every(el=>{
     const style=getComputedStyle(el);
     return style.borderTopWidth==='0px'&&style.backgroundColor==='rgba(0, 0, 0, 0)'&&
       style.backgroundImage==='none'&&style.boxShadow==='none';
    }));
    assert.ok(await plain(),grid+' '+target+' should be unframed');
    await loc(grid+' article button').first().hover();
    assert.ok(await plain(),grid+' '+target+' should remain unframed on hover');
    await page.mouse.move(0,0);
   }
  }
  await shot('market');
  assert.equal(await loc('#ddnsMarketGS').innerText(),'DDNS-Go');
  await click('#ddnsMarketGS');
  assert.match(await loc('#ddnsResultGS').innerText(),/HTTPS/);
  await click('#gsClose');
  const marketStatus='#gsBody .transferGS',install='#gsActions button:text-is("在线安装")',toolStatus='#devicePluginGS .transferGS';
  const refreshListing=async value=>{
   policy=value;
   await click('#retryGS');await page.waitForSelector('#retryGS:enabled');
  };
  for(const invalid of [null,{...published,expires:'2000-01-01T00:00:00Z'},
      {...published,target:{...published.target,model:'GS7 Pro'}},listed('unknown-panel','1.0'),
      listed('memcheck','1.2'),listed('cpu-pulse','1.0','1.0'),listed('cpu-pulse','1.0.0.0')]){
   await refreshListing(invalid);expectPages(listing);
   assert.match(await loc('#marketStatusGS').innerText(),/市场暂不可用/);
   assert.equal(await loc('#offersGS article').count(),0);
  }
  await refreshListing(listed('cpu-pulse','2.0.1'));expectPages(listing,catalogFile);
  assert.equal(await loc('#offersGS article').count(),catalog.plugins.length-1);
  assert.equal(await loc('#offersGS article .marketInfoGS:has-text("CPU 负载")').count(),0);
  await refreshListing(await soon());expectPages(listing,catalogFile);
  assert.equal(await loc('#offersGS article').count(),catalog.plugins.length);
  await page.clock.fastForward(3500);await page.waitForSelector('#marketStatusGS:has-text("已过期")');
  assert.equal(await loc('#offersGS article').count(),0);expectPages();
  await refreshListing(published);expectPages(listing,catalogFile);
  // The page was open when the install version was pulled. Don't fetch it or write the router.
  policy=listed('memcheck','1.1');
  await click('#memDetailGS');assert.equal(installs,0);expectPages();
  await click(install);await page.waitForSelector(marketStatus+':has-text("无法在线下载")');
  expectPages(listing);assert.equal(installs,0);assert.equal(packages.length,0);
  policy=published;
  await click(install);await page.waitForSelector(marketStatus+':has-text("请检查网络和下载内容")');
  assert.ok(await loc(install).isEnabled());
  assert.match(await loc(marketStatus).innerText(),/未提交到设备/);expectPages(listing,mem10);
  assert.equal(installs,0);
  await click(install);
  await page.waitForSelector(marketStatus+' progress:not([value])');
  assert.match(await loc(marketStatus).innerText(),/下载/);
  assert.ok(await loc(install).isDisabled());
  releaseDownload();
  await page.waitForSelector(marketStatus+':has-text("正在将插件保存到路由器")');
  assert.doesNotMatch(await loc(marketStatus).innerText(),/字节|脚本/);
  await shot('device-progress');
  releaseInstall();
  await page.waitForSelector('#gsMeta:has-text("已安装")');
  assert.match(await loc(marketStatus).innerText(),/安装完成/);
  assert.match(await loc(toolStatus).textContent(),/设备校验通过/);
  await click('#gsClose');
  const packageHeaders=await packages[0].allHeaders();
  assert.ok(!packageHeaders.cookie&&!packageHeaders.referer&&!packageHeaders.authorization);
  assert.equal(memcheck,'installed');assert.equal(runs,0);expectPages(listing,mem10);
  await click('#homeGS');await open('memcheck');assert.equal(runs,0);
  await click('#gsActions button:text-is("运行诊断")');await page.waitForSelector('#gsBody:has-text("未启用交换空间")');
  assert.equal(runs,1);assert.match(await loc('#gsBody').innerText(),/1536.0 MiB/);
  await shot('memcheck');await click('#gsActions button:text("刷新诊断")');
  await page.waitForSelector('#gsActions button:not([disabled]):text("刷新诊断")');
  assert.equal(runs,2);
  page.once('dialog',d=>d.dismiss());await click('#gsActions button:text("卸载插件")');
  assert.equal(memcheck,'installed');
  page.once('dialog',d=>d.accept());await click('#gsActions button:text("卸载插件")');
  await page.waitForSelector('#gsModal',{state:'hidden'});assert.equal(memcheck,'absent');
  await click('#toolsGS');
  const confirmAction=async(selector,accept)=>{
   let message;
   page.once('dialog',async dialog=>{
    message=dialog.message();
    if(accept)await dialog.accept();else await dialog.dismiss();
   });
   await click(selector);
   assert.ok(message,'expected a confirmation dialog');
   return message;
  };
  assert.equal(await loc('#pluginStateGS').innerText(),'未安装');
  assert.equal(await loc('#pluginCheckGS').textContent(),'无文件');
  assert.ok(await loc('#runGS').isHidden());
  const localPackage=(body,name='memcheck.sh')=>loc('#packageGS').setInputFiles({name,mimeType:name.endsWith('.tar.gz')?'application/gzip':'text/plain',buffer:Buffer.from(body)});
  const localBundle=body=>localPackage(body,'memcheck.gs7.json');
  await localPackage('x'.repeat(4097));await page.waitForSelector('#msgGS:text("安装失败")');assert.equal(installs,1);
  const refreshUnconfirmed=async()=>{
   await page.waitForSelector('#pluginStateGS:text("状态未知")');
   assert.match(await loc(toolStatus).innerText(),/未确认设备写入结果/);
   for(const id of ['chooseGS','runGS','removeGS','upgradeGS','rollbackGS','onlineRepairGS']){
    assert.ok(await loc('#'+id).isDisabled(),id);
   }
   await click('#marketGS');await click('#memDetailGS');
   assert.equal(await loc(install).count(),0);
   assert.ok(await loc('#gsActions button:text-is("刷新设备状态")').isVisible());
   await click('#gsClose');await click('#toolsGS');
   await click('#verifyGS');
   await page.waitForSelector('#verifyGS:not([disabled])');
  };
  for(const invalid of [v10.subarray(0,17),v11,exported]){
   await localPackage(invalid,'memcheck-1.0.tar.gz');await page.waitForSelector('#chooseGS:not([disabled])');
   assert.match(await loc(toolStatus).innerText(),/未提交到设备/);
   assert.equal(installs,1);
  }
  await localPackage(payload+'x');await refreshUnconfirmed();
  assert.equal(installs,2);assert.equal(memcheck,'absent');
  assert.equal(await loc('#chooseGS').innerText(),'离线安装');
  assert.match(await loc('#healthGS').innerText(),/已连接/);
  await localPackage(payload);await page.waitForSelector('#msgGS:text("已安装到路由器")');
  assert.equal(packages.length,1);assert.equal(memcheck,'installed');
  assert.equal(await loc('#pluginVersionGS').innerText(),'v1.0');
  assert.doesNotMatch(await loc('#devicePluginGS').innerText(),/SHA-256|\/jffs|脚本/);
  await click('#memTechnicalGS summary');
  assert.match(await loc('#devicePluginGS').innerText(),/SHA-256 通过/);
  assert.ok((await loc('#devicePluginGS').innerText()).includes('/jffs/.gs7-center/memcheck.sh'));
  await click('#memTechnicalGS summary');
  await shot('device-installed');
  assert.match(await confirmAction('#upgradeGS',false),/v1.1/);
  assert.equal(updates,0);expectPages();
  policy=listed('memcheck','1.0');
  await confirmAction('#upgradeGS',true);
  await page.waitForSelector(toolStatus+':has-text("无法在线下载")');
  expectPages(listing);assert.equal(updates,0);
  policy=published;
  await confirmAction('#upgradeGS',true);
  await page.waitForSelector('#msgGS:text("升级失败")');
  assert.equal(updates,0);assert.equal(version,'1.0');expectPages(listing,mem11);
  await confirmAction('#upgradeGS',true);
  await page.waitForSelector('#pluginVersionGS:text("v1.1")');
  assert.equal(updates,1);assert.equal(runs,2);expectPages(listing,mem11);
  assert.ok(await loc('#upgradeGS').isHidden());
  await shot('device-upgraded');
  await confirmAction('#rollbackGS',false);
  assert.equal(rollbacks,0);
  await confirmAction('#rollbackGS',true);
  await page.waitForSelector('#pluginVersionGS:text("v1.0")');
  assert.equal(rollbacks,1);
  loseReply=true;
  page.once('dialog',dialog=>dialog.accept());
  await localPackage(v11,'memcheck-1.1.tar.gz');
  await refreshUnconfirmed();
  await page.waitForSelector('#pluginVersionGS:text("v1.1")');
  assert.equal(updates,2);
  loseReply=true;
  await confirmAction('#rollbackGS',true);
  await refreshUnconfirmed();
  await page.waitForSelector('#pluginVersionGS:text("v1.0")');
  assert.equal(rollbacks,2);assert.equal(runs,2);
  await click('#runGS');await page.waitForSelector('#gsBody:has-text("未启用交换空间")');
  assert.equal(runs,3);await click('#gsClose');
  await confirmAction('#removeGS',false);assert.equal(memcheck,'installed');
  const damage=async()=>{
   memcheck='invalid';await click('#verifyGS');
   await page.waitForSelector('#pluginStateGS:text("文件异常")');
   assert.equal(await loc('#pluginVersionGS').innerText(),'无法确认');
   assert.equal(await loc('#pluginCheckGS').textContent(),'未通过');
   assert.ok(await loc('#runGS').isHidden());
   assert.ok(await loc('#runGS').isDisabled());
  };
  await damage();await shot('device-invalid');
  assert.match(await confirmAction('#onlineRepairGS',false),/在线安装包/);
  assert.equal(packages.length,1);assert.equal(repairs,0);expectPages();
  policy=listed('memcheck','1.1');
  await confirmAction('#onlineRepairGS',true);
  await page.waitForSelector(toolStatus+':has-text("无法在线下载")');
  expectPages(listing);assert.equal(repairs,0);
  page.once('dialog',d=>d.dismiss());await localPackage(payload);assert.equal(repairs,0);
  page.once('dialog',d=>d.accept());await localPackage(payload+'x');
  await refreshUnconfirmed();
  assert.equal(memcheck,'invalid');assert.equal(repairs,1);
  page.once('dialog',d=>d.accept());await localPackage(payload);
  await page.waitForSelector('#pluginStateGS:text("已安装")');
  assert.equal(repairs,2);assert.equal(packages.length,1);expectPages();policy=published;
  await damage();
  failDownload=true;
  await confirmAction('#onlineRepairGS',true);
  await page.waitForSelector('#onlineRepairGS:text("重试在线修复")');
  assert.equal(repairs,2);
  assert.match(await loc(toolStatus).innerText(),/未提交到设备/);
  await confirmAction('#onlineRepairGS',true);
  await page.waitForSelector('#pluginStateGS:text("已安装")');
  assert.equal(repairs,3);assert.equal(packages.length,2);expectPages(listing,mem10,listing,mem10);
  assert.equal(runs,3);assert.equal(installs,3);
  await damage();assert.match(await confirmAction('#removeGS',true),/校验异常/);
  await page.waitForSelector('#pluginStateGS:text("未安装")');
  assert.ok(await loc('#chooseGS').isEnabled());
  for(const invalid of [sdk.replace('GS7','GS8'),'x'.repeat(4097),'{}']){
   await localBundle(invalid);await page.waitForSelector('#chooseGS:not([disabled])');
   assert.match(await loc(toolStatus).innerText(),/未提交到设备/);
   assert.equal(installs,3);
  }
  await localBundle(sdk);await page.waitForSelector('#pluginStateGS:text("已安装")');
  assert.equal(installs,4);assert.equal(runs,3);
  await damage();
  page.once('dialog',d=>d.accept());await localPackage(v10,'memcheck-1.0.tar.gz');
  await page.waitForSelector('#pluginStateGS:text("已安装")');
  assert.match(await loc(toolStatus).innerText(),/已修复，尚未运行/);
  assert.equal(repairs,4);assert.equal(runs,3);
  // Older firmware above uses run. Only opt into jobs after a fresh status.
  memcheckAsync=1;
  await click('#verifyGS');await page.waitForSelector('#runGS:enabled');
  const jobId='0123456789abcdef'.repeat(2),other='e'.repeat(32);
  const running={jobId,jobState:'running'};
  const done={jobId,jobState:'done',memory:[2097152,1048576,0,0]};
  const start='start:memcheck',poll='poll:memcheck:'+jobId;
  const again='#gsActions button:text("刷新诊断")',remove='#gsActions button:text("卸载插件")';
  const expectJobs=(...ops)=>assert.deepEqual(jobRequests.splice(0),ops);
  jobReplies.push(running,running,done);
  await click('#runGS');await page.waitForSelector('#gsBody:has-text("正在运行")');
  assert.ok(await loc(again).isDisabled());assert.ok(await loc(remove).isDisabled());
  await page.waitForSelector('#gsBody:has-text("1024.0 MiB")');
  expectJobs(start,poll,poll);
  for(const reply of [{jobState:'failed',jobId},{ok:false},{...done,jobId:other},{...done,memory:[1]}]){
   jobReplies.push(running,reply);
   await click(again);await page.waitForSelector('#gsBody:has-text("诊断失败")');
   assert.ok(await loc(again).isEnabled());expectJobs(start,poll);
  }
  for(const reply of [{...running,jobId:'INVALID'},{ok:false}]){
   jobReplies.push(reply);
   await click(again);await page.waitForSelector('#gsBody:has-text("诊断失败")');
   expectJobs(start);
  }
  // Keep a poll outstanding. Neither another poll nor another start is allowed.
  let unblock;
  const holdPoll=async()=>{
   jobReplies.push(running,new Promise(resolve=>{unblock=resolve}));
   const sent=page.waitForRequest(r=>r.postData()===poll);
   await click(again);await sent;
  };
  await holdPoll();
  await page.clock.fastForward(11000);
  await page.waitForSelector('#gsBody:has-text("诊断超时")');
  unblock(done);expectJobs(start,poll);
  await holdPoll();
  await page.keyboard.press('Escape');await page.waitForSelector('#gsModal',{state:'hidden'});
  await page.clock.fastForward(1500);expectJobs(start,poll);
  jobReplies.push({...done,jobId:other,memory:[2097152,524288,0,0]});
  await click('#runGS');await page.waitForSelector('#gsBody:has-text("512.0 MiB")');
  unblock(done);
  await page.clock.fastForward(1500);
  assert.match(await loc('#gsBody').innerText(),/512\.0 MiB/);
  expectJobs(start);assert.equal(runs,3);
  await click('#gsClose');
  memcheckAsync=undefined;
  await confirmAction('#removeGS',true);
  await page.waitForSelector('#pluginStateGS:text("未安装")');
  await click('#marketGS');
  const panel=catalog.plugins[0],panelFile='panels/'+panel.id+'.tar.gz';
  expectPages();
  await loc('#findGS').fill(panel.id);
  const offer='#offersGS article .marketInfoGS';
  const panelAction=async label=>{
   await click(offer);
   const action='#gsActions button:text-is("'+label+'")';
   await page.waitForSelector(action);
   return action;
  };
  assert.equal(panelRequests.length,0);
  policy=listed(panel.id,'2.0');
  await click(await panelAction('安装'));await page.waitForSelector('#msgGS:has-text("暂不可下载")');
  expectPages(listing);assert.equal(await loc(offer).count(),0);
  await refreshListing(published);expectPages(listing,catalogFile);
  // The second listing expires while the browser is receiving the archive.
  policy=await soon();
  let releasePanel;
  panelGate=new Promise(resolve=>{releasePanel=resolve});
  const pending=page.waitForRequest(r=>r.url()===new URL(panelFile,marketURL).href);
  await click(await panelAction('安装'));await pending;await page.clock.fastForward(3500);releasePanel();
  await page.waitForSelector(offer,{state:'detached'});
  expectPages(listing,panelFile);assert.equal(panelRequests.length,1);
  assert.equal(await loc('.tileGS[data-id="cpu-pulse"]').count(),0);
  await refreshListing(published);expectPages(listing,catalogFile);
  const installPanel=await panelAction('安装');
  assert.match(await loc('#gsBody').innerText(),/只保存在当前浏览器/);
  await click(installPanel);await page.waitForSelector('#msgGS:has-text("已安装浏览器面板")');
  assert.ok(await loc(await panelAction('已安装')).isDisabled());
  await click('#gsClose');
  assert.equal(panelRequests.length,2);expectPages(listing,panelFile);
  const panelHeaders=await panelRequests[1].allHeaders();
  assert.ok(!panelHeaders.cookie&&!panelHeaders.referer&&!panelHeaders.authorization);
  const localPanels=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('GS7.Center.v1')));
  const original=(await localPanels()).plugins[0];
  await click('#homeGS');await open(panel.id);
  await click('#gsActions button:text("停用插件")');
  await click('#marketGS');
  panel.version='9999.99';panel.metrics=['free'];policy=listed(panel.id,panel.version);
  await refreshListing(policy);
  const updatePrompt=await confirmAction(await panelAction('更新'),false);expectPages(listing,catalogFile);
  assert.ok(updatePrompt.includes('v'+original.version+' 更新到 v9999.99'));
  assert.deepEqual((await localPanels()).plugins,[original]);
  assert.deepEqual((await localPanels()).previous,[]);
  // A stale file on Pages must never overwrite the local panel or its history.
  await confirmAction(await panelAction('更新'),true);
  await page.waitForSelector('#msgGS:text("下载或校验失败")');
  assert.deepEqual((await localPanels()).plugins,[original]);
  assert.deepEqual((await localPanels()).previous,[]);
  panelOverride=execFile('python3',['-c',`
import io,sys,tarfile
data=sys.stdin.buffer.read()
with tarfile.open(fileobj=sys.stdout.buffer, mode='w|gz',format=tarfile.USTAR_FORMAT) as archive:
    file=tarfile.TarInfo('panel.json')
    file.size=len(data)
    archive.addfile(file,io.BytesIO(data))
`],{input:JSON.stringify({...original,version:panel.version,metrics:panel.metrics})});
  await confirmAction(await panelAction('更新'),true);await page.waitForSelector('#msgGS:has-text("已更新浏览器面板")');
  assert.ok(await loc(await panelAction('已安装')).isDisabled());
  assert.match(await loc('#gsMeta').innerText(),/本地 v9999\.99/);
  await click('#gsClose');
  assert.deepEqual((await localPanels()).previous,[original]);
  assert.deepEqual((await localPanels()).off,[panel.id]);
  expectPages(listing,panelFile,listing,panelFile);
  panel.version=original.version;policy=published;
  await refreshListing(policy);
  assert.ok(await loc(await panelAction('本地版本较新')).isDisabled());
  await click('#gsClose');
  assert.equal((await localPanels()).plugins[0].version,'9999.99');
  panel.script='invalid';
  await click('#retryGS');await page.waitForSelector('#marketStatusGS:text("暂不可用")');
  assert.equal(await loc('#offersGS article').count(),0);
  catalog=null;await click('#retryGS');await page.waitForSelector('#retryGS:not([disabled])');
  assert.match(await loc('#marketStatusGS').innerText(),/暂不可用/);
  expectPages(listing,catalogFile,listing,catalogFile,listing,catalogFile);
  const beforeRollback=requests.length;policy=null;
  await page.reload();await page.waitForSelector('#disksGS b');await open(panel.id);
  assert.match(await loc('#gsMeta').innerText(),/9999\.99 · 已停用/);
  const rollback='#gsActions button:has-text("回退到")';
  const rollbackPrompt=await confirmAction(rollback,false);
  assert.ok(rollbackPrompt.includes('v9999.99 回退到 v'+original.version));
  assert.equal((await localPanels()).plugins[0].version,'9999.99');
  await confirmAction(rollback,true);
  const restored=await localPanels();
  assert.deepEqual(restored.plugins,[original]);
  assert.deepEqual(restored.previous,[]);
  assert.deepEqual(restored.off,[panel.id]);
  await open(panel.id);
  assert.equal(await loc(rollback).count(),0);
  assert.ok((await loc('#gsMeta').innerText()).includes('v'+original.version+' · 已停用'));
  assert.equal(requests.length,beforeRollback);expectPages();
  console.log(session,'PASS compatibility checks, delisting, expiry during download, target mismatch and offline management');
  await click('#gsClose');
  assert.equal(await loc('#gsMobile').isVisible(),false);
  assert.equal(await loc('#mainMenu').isVisible(),true);
  assert.equal(await loc('#FormTitle').evaluate(el=>el.offsetWidth),760);
  await page.evaluate(()=>localStorage.clear());
  memcheck='absent';mobile=true;
  for(const width of [320,390]){
   ddnsGo={control:true,state:width===320?'invalid':'absent',freeKiB:width===320?13697:14721,requiredKiB:14721};
   await page.setViewportSize({width,height:844});
   await page.reload();
   await page.waitForSelector('#disksGS b');
   assert.match(await loc('meta[name=viewport]').getAttribute('content'),/width=device-width/);
   const menuToggle='#gsMobile [aria-controls=mainMenu]';
   const fits=()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
   assert.ok(await fits());
   assert.equal(await loc('#mainMenu').isVisible(),false);
   assert.equal(await loc('#listGS').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),2);
   await click(menuToggle);await page.waitForSelector('#GS7_Center_menu');
   assert.ok(await fits());
   assert.ok((await loc('#GS7_Center_menu').boundingBox()).y>=0);
   await page.keyboard.press('Escape');assert.equal(await loc('#mainMenu').isVisible(),false);
   await click('#gsMobile [aria-controls=TopBanner]');
   assert.ok(await loc('#TopBanner').isVisible());assert.ok(await fits());
   await click(menuToggle);
   assert.equal(await loc('#TopBanner').isVisible(),false);
   await shot('shell-menu-'+width);
   await Promise.all([page.waitForEvent('load'),click('#GS7_Center_menu')]);
   await page.waitForSelector('#disksGS b');
   await shot('shell-home-'+width);
   await open('monitor');await page.waitForSelector('#gsModal[open]');
   assert.ok(await fits());await click('#gsClose');
   await click('#toolsGS');assert.ok(await fits());
   await click('#ddnsOpenGS');
   assert.match(await loc('#ddnsCheckGS').innerText(),width===320?/空间不足，还差 1.0 MB/:/足够安装/);
   assert.match(await loc('#ddnsCheckGS').innerText(),width===320?/程序文件异常/:/未安装到路由器/);
   assert.ok(await fits());
   assert.ok(await loc('#gsModal').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   assert.equal(await loc('#ddnsControlGS').count(),0);
   await shot('ddns-'+width,false);
   await click('#gsClose');
   await damage();assert.ok(await fits());await shot('shell-repair-'+width);
   memcheck='absent';
   await click('#gsMobile button:text("退出登录")');
   assert.ok(await page.evaluate(()=>window.logoutRequested));
  }
  await page.setViewportSize({width:1120,height:870});
  assert.ok(await loc('#mainMenu').isVisible());
  assert.equal(await loc('#gsMobile').isVisible(),false);
  mobile=false;
  ddnsGo={state:'unknown',freeKiB:-1,requiredKiB:14721};
  await page.goto('https://gs7.invalid/GS7_Center.asp');
  await page.waitForSelector('#disksGS b');
  await click('#toolsGS');await click('#ddnsOpenGS');
  assert.match(await loc('#ddnsCheckGS').innerText(),/状态未知/);
  assert.match(await loc('#ddnsCheckGS').innerText(),/无法判断/);
  await click('#gsClose');
  ddnsGo={state:'present',freeKiB:26588,requiredKiB:14721};
  await click('#refreshgs');await page.waitForSelector('#verifyGS:enabled');
  await click('#ddnsOpenGS');
  const checkText=await loc('#ddnsCheckGS').innerText();
  assert.match(checkText,/已找到程序，启动时会校验/);
  assert.doesNotMatch(checkText,/SHA-256|JFFS/);
  await click('#ddnsDetailsGS summary');
  const details=await loc('#ddnsDetailsGS').innerText();
  assert.match(details,/26,588 KiB \/ 14,721 KiB/);
  assert.match(details,/4,319,464 字节/);
  assert.equal(details.match(/[a-f0-9]{64}/g)?.length,2);
  assert.ok(await loc('#gsModal').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await click('#ddnsDetailsGS summary');
  assert.deepEqual(await loc('#ddnsCheckGS a').evaluateAll(a=>a.map(x=>x.href)),[
   'https://github.com/jeessy2/ddns-go/releases/tag/v6.18.2',
   'https://github.com/ZhiIsland/gs7-center/blob/main/handbook/guide.md#ddns-go'
  ]);
  assert.equal(await loc('#ddnsControlGS').count(),0);
  const beforeDdns=networkCount;
  const checkFile=(buffer,name='ddns-go')=>loc('#ddnsFileGS').setInputFiles({name,mimeType:'application/octet-stream',buffer});
  const archiveName='ddns-go_6.18.2_linux_arm64.tar.gz';
  await checkFile(Buffer.alloc(4319463),archiveName);
  await page.waitForSelector('#ddnsResultGS:has-text("文件大小不符")');
  await checkFile(Buffer.alloc(4319464),archiveName);
  await page.waitForSelector('#ddnsResultGS:has-text("官方压缩包校验失败")');
  await checkFile(Buffer.alloc(100));
  await page.waitForSelector('#ddnsResultGS:has-text("大小不符")');
  await checkFile(Buffer.alloc(10879138));
  await page.waitForSelector('#ddnsResultGS:has-text("校验失败")');
  // Optional local release fixture. Never fetch or run the upstream program.
  const archive='out/ddns-eval/'+archiveName;
  if(fs.existsSync(archive)){
   const packed=fs.readFileSync(archive);
   assert.equal(require('node:crypto').createHash('sha256').update(packed).digest('hex'),
    '98ab717c0519096f98dbca59f423092e038e4ced5d284d086438437c3b3a3173');
   await checkFile(packed,archiveName);
   await page.waitForSelector('#ddnsResultGS:has-text("仅校验整包，未解压")');
   assert.match(await loc('#ddnsResultGS').innerText(),/官方压缩包.*校验通过.*未上传，未安装/);
   await shot('ddns-archive',false);
   const tampered=Buffer.from(packed);tampered[tampered.length-1]^=1;
   await checkFile(tampered,archiveName);
   await page.waitForSelector('#ddnsResultGS:has-text("官方压缩包校验失败")');
   const binary=require('node:child_process').execFileSync('tar',['-xOf',archive,'ddns-go'],{maxBuffer:11000000});
   await checkFile(binary);
   await page.waitForSelector('#ddnsResultGS:has-text("校验通过")');
   assert.match(await loc('#ddnsResultGS').innerText(),/解压后的程序.*仅校验所选程序.*未上传，未安装/);
   console.log(session,'PASS WebCrypto verified Linux ARM64 archive and binary, rejected tampering and wrong size');
  }else console.log(session,'SKIP positive DDNS-Go release fixture unavailable');
  assert.equal(networkCount,beforeDdns,'file verification must stay local');
  await shot('ddns-check',false);
  await click('#gsClose');
  await click('#ddnsOpenGS');
  assert.equal(await loc('#ddnsResultGS').innerText(),'');
  await click('#gsClose');
  console.log(session,'PASS offline DDNS-Go preflight, legacy HTTP, narrow layouts and no file transfer');
  assert.deepEqual(ddnsRequests,[]);
  ddnsGo.control=true;
  await click('#refreshgs');await page.waitForSelector('#ddnsOpenGS:text("管理服务")');
  const ddnsState=state=>({ok:true,state,dnsVerified:false});
  const ddnsWait=text=>page.waitForSelector('#ddnsStatusGS:has-text("'+text+'")');
  const control='#ddnsControlGS button',saveDdns=control+':text("保存配置")';
  const secret=loc('#ddnsSecretGS'),provider=loc('#ddnsProviderGS'),host=loc('#ddnsDomainGS'),tokenId=loc('#ddnsIdGS');
  const fakeToken='Test-A_9'.repeat(5),fakePod='Test09AB'.repeat(4),fakeId='8123456',domain='router-2.example.invalid';
  const expectDdns=(...bodies)=>assert.deepEqual(ddnsRequests.splice(0),bodies.map(s=>'ddns:'+s));
  const configureBody=dns=>'configure\n'+JSON.stringify({dnsconf:[{ipv4:{enable:true,gettype:'url',url:'https://api.ipify.org',domains:[domain]},
    ipv6:{enable:false},dns}],notallowwanaccess:true})+'\n';
  ddnsReplies.push(ddnsState('stopped'));
  await click('#marketGS');
  assert.equal(await loc('#ddnsMarketGS').innerText(),'DDNS-Go');
  await click('#ddnsMarketGS');await ddnsWait('服务已停止');expectDdns('status');
  const settingsReply=settings=>({...ddnsState('stopped'),settings});
  const startService=control+':text-is("启动")',clearSettings=control+':text-is("清除配置")';
  const refreshService=control+':text-is("检查状态")',stopService=control+':text-is("停止")';
  assert.ok(await loc(startService).isEnabled(),'older firmware without settings');
  assert.match(await loc('#ddnsDomainHelpGS').innerText(),/管理域名解析的服务商.*home[.]example[.]com/);
  assert.match(await loc('#ddnsTokenHelpGS').innerText(),/Cloudflare.*API 令牌.*读取区域.*编辑 DNS 记录/);
  for(const [settings,hint,canStart,canClear] of [
    ['missing','请先填写域名和令牌',false,false],
    ['invalid','重新填写并保存',false,true],
    ['ready','设置已保存，无需重新填写',true,true]
  ]){
   ddnsReplies.push(settingsReply(settings));
   await click(refreshService);
   await page.waitForSelector('#ddnsActivityGS:has-text("'+hint+'")');
   assert.equal(await loc(startService).isEnabled(),canStart);
   assert.equal(await loc(clearSettings).isEnabled(),canClear);
   assert.ok(await loc(saveDdns).isEnabled());
   assert.equal(await secret.inputValue(),'');
   assert.equal(await host.inputValue(),'');
   expectDdns('status');await shot('ddns-settings-'+settings,false);
  }
  ddnsReplies.push(ddnsState('queued'),...Array.from({length:4},()=>settingsReply('ready')));
  await confirmAction(startService,true);await ddnsWait('排队');
  await page.waitForSelector('#ddnsMessageGS:has-text("服务还未启动")');
  expectDdns('start','status','status','status','status');
  assert.ok(await loc(startService).isEnabled());
  assert.equal(await secret.getAttribute('type'),'password');
  assert.ok(await tokenId.isHidden());
  await host.fill('bad.invalid?cmd=x');await secret.fill(fakeToken);await click(saveDdns);
  assert.match(await loc('#ddnsMessageGS').innerText(),/域名/);expectDdns();
  await host.fill(domain);await secret.fill('short');await click(saveDdns);
  assert.match(await loc('#ddnsMessageGS').innerText(),/令牌/);expectDdns();
  await secret.fill(fakeToken);await confirmAction(saveDdns,false);expectDdns();
  ddnsReplies.push(ddnsState('configured'));
  await confirmAction(saveDdns,true);await ddnsWait('已保存配置');
  expectDdns(configureBody({name:'cloudflare',secret:fakeToken}));
  assert.equal(await secret.inputValue(),'');
  await secret.fill(fakeToken);await provider.selectOption('dnspod');
  assert.match(await loc('#ddnsTokenHelpGS').innerText(),/DNSPod 控制台.*API 密钥.*数字 ID.*32 位令牌/);
  assert.equal(await secret.inputValue(),'');
  await tokenId.fill('01');await secret.fill(fakePod);await click(saveDdns);
  assert.match(await loc('#ddnsMessageGS').innerText(),/DNSPod ID/);expectDdns();
  await tokenId.fill(fakeId);
  const podBody=configureBody({name:'dnspod',id:fakeId,secret:fakePod});
  ddnsReplies.push({ok:false,error:fakePod});
  await confirmAction(saveDdns,true);await ddnsWait('状态待确认');
  expectDdns(podBody);assert.equal(await secret.inputValue(),'');assert.equal(await tokenId.inputValue(),'');
  assert.ok(!(await loc('#ddnsControlGS').innerText()).includes(fakePod));
  ddnsReplies.push(ddnsState('stopped'),ddnsState('configured'));
  await click(control+':text("检查状态")');await ddnsWait('服务已停止');
  await tokenId.fill(fakeId);await secret.fill(fakePod);
  await confirmAction(saveDdns,true);await ddnsWait('已保存配置');
  expectDdns('status',podBody);
  assert.equal(await secret.inputValue(),'');assert.equal(await tokenId.inputValue(),'');
  await shot('ddns-control',false);
  ddnsReplies.push(ddnsState('queued'),{ok:false},ddnsState('stopped'),{...ddnsState('running'),activity:5,lastSuccess:1700000000});
  await confirmAction(control+':text("启动")',true);await ddnsWait('排队');
  assert.ok(await loc(saveDdns).isDisabled());await ddnsWait('服务运行中');
  expectDdns('start','status','status','status');
  assert.match(await loc('#ddnsControlGS').innerText(),/DDNS-Go 报告更新成功.*上次提交成功.*请到服务商确认域名是否生效/);
  assert.match(await loc('#ddnsActivityGS').innerText(),/关闭窗口后仍会更新.*停止.*已有解析记录会保留/);
  assert.ok(await loc(saveDdns).isDisabled());
  ddnsReplies.push(ddnsState('queued'),...Array.from({length:4},()=>ddnsState('running')));
  await click(stopService);await ddnsWait('排队');
  await page.waitForSelector('#ddnsMessageGS:has-text("服务仍在运行")');
  assert.ok(await loc(stopService).isEnabled());
  assert.ok(await loc(saveDdns).isDisabled());
  expectDdns('stop','status','status','status','status');
  ddnsReplies.push(ddnsState('queued'),ddnsState('stopped'));
  await click(control+':text("停止")');await ddnsWait('排队');await ddnsWait('服务已停止');
  expectDdns('stop','status');
  await confirmAction(control+':text("清除配置")',false);expectDdns();
  ddnsReplies.push(ddnsState('cleared'));
  await confirmAction(control+':text("清除配置")',true);await ddnsWait('已清除配置');
  expectDdns('clear');assert.equal(await host.inputValue(),'');
  assert.ok(await loc(startService).isDisabled());assert.ok(await loc(clearSettings).isDisabled());
  await page.setViewportSize({width:320,height:780});
  assert.ok(await loc('#gsModal').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await shot('ddns-control-320',false);
  await tokenId.fill(fakeId);await secret.fill(fakePod);
  const savedField=await secret.elementHandle();
  await page.keyboard.press('Escape');await page.waitForSelector('#ddnsControlGS',{state:'detached'});
  assert.equal(await savedField.evaluate(el=>el.value),'');
  for(const value of [fakeToken,fakePod,fakeId]){
   assert.ok(!await page.evaluate(v=>JSON.stringify([localStorage,sessionStorage]).includes(v)||document.body.textContent.includes(v),value));
  }
  await click('#toolsGS');
  ddnsReplies.push(ddnsState('stopped'),ddnsState('queued'));
  await click('#ddnsOpenGS');await ddnsWait('服务已停止');
  assert.equal(await secret.inputValue(),'');
  await confirmAction(control+':text("启动")',true);await ddnsWait('排队');
  await click('#gsClose');await page.waitForTimeout(900);
  expectDdns('status','start');
  console.log(session,'PASS HTTPS-only DDNS controls, Cloudflare/DNSPod exact bodies, queued status, clear, redaction and close');
  assert.deepEqual(errors,[]);console.log(session,'PASS menu, icons, telemetry start/stop, subnet, links, persistence, validation, imports, search, uninstall, tools, export, log download/clear, on-demand market, install, update cancellation, downgrade rejection, offline rollback, invalid and offline catalogs, device plugin install/run/refresh/remove/offline, async polling, timeout, cancellation and retry, local/online repair and integrity, SDK bundles, live transfer stages and retries, mobile stock shell and desktop resize');
 }finally{
  try{try{await ctx?.close()}finally{await browser.close()}}
  finally{if(container)docker('stop','--time','1',container)}
 }
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
  // On macOS a Chrome updater can inherit stderr after the browser exits.
  // Only bound event-loop drain after context/browser cleanup has settled.
  if(process.platform==='darwin')setTimeout(()=>process.exit(process.exitCode??0),1500).unref();
});
