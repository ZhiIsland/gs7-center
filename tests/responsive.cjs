// Standalone center fragment only. The stock ASUS shell and its viewport still need device tests.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name));
const session = 'gs7-p2-responsive-' + process.pid;
const base = 'https://' + session + '.invalid/';
const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<style>body{margin:0;background:#090a14}main{margin:auto;max-width:760px}</style><main>' +
  read('src/center.html').toString().replace('/*SCRIPT*/', () =>
    read('src/center.js').toString().replace('/*BUNDLE*/', () => read('src/bundle.js').toString()).replace('/*BACKUP*/',()=>read('src/backup.js').toString()).replace('/*SPACE*/', () => read('src/space.js').toString()).replace('/*SPEED*/',()=>read('src/speed.js').toString()).replace('/*CHART*/', () => read('src/plot.js').toString())) +
  '</main></html>';

(async () => {
  const browser = await chromium.launch(process.env.GS7_HEADLESS_SHELL?{executablePath:process.env.GS7_HEADLESS_SHELL,headless:true}:{channel:'chrome', headless:true});
  let ctx;
  try {
    ctx = await browser.newContext({serviceWorkers:'block'});
    const errors = [];
    const serviceRequests=[],volumeRequests=[],jobId='0123456789abcdef'.repeat(2),poll='volume:poll '+jobId;
    const system={ok:true,ext4Registered:1,memAvailableKiB:1048576,swapTotalKiB:32768,swapFreeKiB:16384,activeSwaps:1};
    let volumeControl=true,volumeDiagnostics=true,volumeDdns=true,volumeDdnsInstall=true,volumePicker=true,volumeSetup=true,volumeSwapInfo=true,reply,invalidJob=false,rejectSetup=false;
    let tick=0,cpu=0,stall=false,held,serviceState='running';
    const page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(4000);
    await ctx.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.href === 'https://zhiisland.github.io/gs7-center/compatibility.json')
        return route.fulfill({json:require('./market_fixture.cjs'),headers:{'Access-Control-Allow-Origin':'*'}});
      if (url.href === 'https://zhiisland.github.io/gs7-center/catalog.json')
        return route.fulfill({json:JSON.parse(read('docs/catalog.json')),headers:{'Access-Control-Allow-Origin':'*'}});
      if (url.origin + '/' !== base && url.origin + '/' !== base.replace('https:', 'http:')) return route.abort();
      if (url.pathname === '/') return route.fulfill({contentType:'text/html', body:html});
      if (/^\/images\/gs7-center\/[a-z]+\.png$/.test(url.pathname))
        return route.fulfill({contentType:'image/png',body:read('src/icons/' + path.basename(url.pathname))});
      if (url.pathname === '/gs7_center.cgi' && request.postData() === 'status')
        return route.fulfill({json:{ok:true,enabled:{monitor:1,subnet:1,accel:1,storage:1,tools:1},
          memcheck:'absent',uptimeAsync:1,uptime:'absent',hnat:1,wed:1,jffs:[26588,40252],volumeControl,volumeDiagnostics,volumeDdns,volumeDdnsInstall,volumePicker,volumeSetup,volumeSwapInfo,volumeDdnsImport:true,
          ddnsGo:{control:true,state:'absent',upload:true,download:true,freeKiB:6000,requiredKiB:14721}}});
      if (url.pathname === '/gs7_center.cgi' && request.postData()?.startsWith('ddns:')) {
        const body=request.postData();
        assert.equal(url.protocol,'https:');
        assert.equal(request.headers()['x-gs7-center'],'1');
        serviceRequests.push(body);
        if(body==='ddns:stop')serviceState='stopped';
        else if(body.startsWith('ddns:configure'))serviceState='configured';
        else assert.equal(body,'ddns:status');
        return route.fulfill({json:{ok:true,state:serviceState,dnsVerified:false}});
      }
      if (url.pathname === '/gs7_center.cgi' && request.postData()?.startsWith('volume:')) {
        const body=request.postData();
        volumeRequests.push(body);
        assert.equal(url.protocol,'https:');
        assert.equal(request.method(),'POST');
        assert.equal(request.headers()['x-gs7-center'],'1');
        if(rejectSetup&&body.startsWith('volume:register '))return route.fulfill({json:{ok:false,error:'volume_rejected'}});
        const json=body==='volume:status'?system:body===poll?reply:
          {ok:true,state:'running',jobId:invalidJob?'bad':jobId};
        return route.fulfill({json});
      }
      if (url.pathname === '/cpu_ram_status.asp') {
        if(stall){stall=false;held=route;return;}
        cpu+=Math.round(19+Math.sin(++tick*1.2)*6);
        const used=524288+Math.round(Math.cos(tick*.6)*24000);
        const cpuInfo={cpu0:{total:100*tick,usage:cpu}};
        const memInfo={total:2097152,used,free:2097152-used};
        return route.fulfill({contentType:'text/javascript',body:
          'var cpuInfo='+JSON.stringify(cpuInfo)+',memInfo='+JSON.stringify(memInfo)});
      }
      return route.abort();
    });
    fs.mkdirSync(path.join(root,'out'),{recursive:true});
    await page.clock.install();
    await page.goto(base);
    await page.waitForSelector('#disksGS b');
    const click = selector => page.locator(selector).click();
    const firstDrive={label:'TESTVOL',device:'8:1',marker:'synthetic-marker-01',freeKiB:1024*1024*13};
    const otherDrive={label:'BACKUP',device:'8:2',marker:'synthetic-marker-02',freeKiB:123456};
    const find=async(devices=[firstDrive,otherDrive])=>{
      reply={ok:true,state:'ready',devices};
      await click('#volumeFindGS');
      await page.waitForSelector('#volumeFindGS:enabled');
      assert.deepEqual(volumeRequests.splice(0),['volume:devices',poll]);
    };
    const swapNote=page.locator('#volumeSwapNoteGS'),swapSize=page.locator('#volumeSizeGS');
    const inspectSwap=async(state,sizeMiB,disk=firstDrive)=>{
      reply={ok:true,state,sizeMiB};
      await click('#volumeInspectGS');
      await page.waitForSelector('#volumeInspectGS:enabled');
      assert.deepEqual(volumeRequests.splice(0),['volume:swap-info '+disk.label+' '+disk.device+' '+disk.marker,poll]);
    };
    const blank={label:'DATA16',device:'8:19',mountId:123456789,freeKiB:15*1024*1024};
    const spare={label:'EXPAND',device:'8:17',mountId:4294967295,freeKiB:30*1024*1024};
    const scan=async(devices=[blank,spare])=>{
      reply={ok:true,state:'ready',devices};
      await click('#volumeCandidatesGS');
      await page.waitForSelector('#volumeCandidatesGS:enabled');
      assert.deepEqual(volumeRequests.splice(0),['volume:candidates',poll]);
    };
    const pickBlank=async()=>{
      await click('#volumeDrivesGS button:has-text("EXPAND")');
      assert.ok(await page.locator('#volumeTasksGS').isHidden());
      assert.deepEqual(volumeRequests,[]);
    };
    const register=async(accept=true)=>{
      let prompt;
      page.once('dialog',d=>{prompt=d.message();return accept?d.accept():d.dismiss()});
      await click('#volumeRegisterGS');
      assert.match(prompt,/U 盘 EXPAND · 可用 30.0 GiB/);
      assert.match(prompt,/只会新建一个识别文件，不格式化，不更改权限/);
      assert.ok(!/4294967295|8:17/.test(prompt));
    };
    const registerBody='volume:register EXPAND 8:17 4294967295';
    const choose=async op=>{
      const key=op.startsWith('diag-')?'diag':op.startsWith('ddns-')?'ddns':op.startsWith('swap-')?'swap':'folder';
      const group=page.locator('#volumeGroupsGS [data-group="'+key+'"]');
      if(await group.getAttribute('aria-pressed')!=='true')await group.click();
      await click('#volumeActionGS [data-op="'+op+'"]');
    };
    const chosen=()=>page.locator('#volumeActionGS [aria-pressed=true]').getAttribute('data-op');
    for (const [width,height,container] of [[320,660,320],[390,844,390],[1280,860,760],[1280,860,340]]) {
      const size = width === 1280 && container === 340 ? 'embedded' : String(width);
      await page.setViewportSize({width,height});
      await page.locator('main').evaluate((main,w) => main.style.maxWidth=w+'px',container);
      const check = async (state,shot=false) => {
        const overflow = await page.evaluate(() => {
          const bad = [];
          for (const el of document.querySelectorAll('html,#gs,#gs article,#gs dialog,#gs nav,#gs .row,#gs button,#gs .tabsGS,#listGS')) {
            if (el.clientWidth && el.scrollWidth > el.clientWidth+1)
              bad.push([el.id || el.className || el.tagName,el.clientWidth,el.scrollWidth]);
          }
          return bad;
        });
        assert.deepEqual(overflow,[],size + ' ' + state + ' overflow ' + JSON.stringify(overflow));
        if (shot) {
          await page.mouse.move(0,0);
          await page.screenshot({path:path.join(root,'out','responsive-'+size+'-'+state+'.png'),fullPage:true});
        }
      };
      const columns = await page.locator('#listGS').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
      assert.equal(columns,container===760 ? 3 : 2);
      await check('home',true);
      for (const id of ['monitor','subnet','tools','storage','accel']) {
        await click('.tileGS[data-id='+id+']');
        await page.waitForSelector('#gsModal[open]');
        if (id==='monitor') {
          const sampled=()=>page.waitForFunction(()=>window.cpuInfo&&!document.querySelector('script[src*="cpu_ram_status"]'));
          await sampled();
          for (let i=0;i<14;i++) {
            await page.clock.fastForward(4000);
            await sampled();
          }
          assert.match(await page.locator('[data-metric=cpu] b').innerText(),/^[0-9]+%$/);
        }
        if(id==='storage')assert.match(await page.locator('#gsCapacity').innerText(),/39[.]3 MiB，可用 66[.]1%/);
        await check(id,id==='monitor'||id==='storage');
        if(id==='storage'){
          await click('#volumeTabsGS button:last-child');
          assert.equal(volumeRequests.length,0);
          assert.ok(await page.locator('#volumeMarkerGS').isHidden());
          assert.ok(await page.locator('#volumeTasksGS').isHidden());
          await check('usb-picker',true);
          assert.match(await page.locator('#volumeSetupGS').innerText(),/空白 ext4 专用盘.*不会格式化.*不会更改权限/);
          await scan();
          assert.ok(await page.locator('#volumeRegisterGS').isHidden());
          await pickBlank();await check('usb-setup',true);
          await register(false);assert.deepEqual(volumeRequests,[]);
          assert.ok(!(await page.locator('#volumeGS').innerText()).includes('4294967295'));
          await find();
          await check('usb-choices',true);
          await click('#volumeDrivesGS button:has-text("TESTVOL")');
          assert.ok(await page.locator('#volumeMarkerGS').isHidden());
          await check('usb-install',true);
          await click('#volumeLocalGS');
          assert.ok(await page.locator('#volumeSubmitGS').isDisabled());
          assert.ok(await page.locator('#volumeBrowseGS').isVisible());
          await check('usb-local',true);
          await click('#volumeSourceGS button:text("在线下载")');
          assert.ok(await page.locator('#volumeBrowseGS').isHidden());
          assert.ok(await page.locator('#volumeSubmitGS').isEnabled());
          await choose('swap-on');assert.deepEqual(volumeRequests,[]);
          await inspectSwap('active',64);
          assert.equal(await chosen(),'swap-off');
          assert.equal(await swapSize.inputValue(),'64');assert.ok(await swapSize.isDisabled());
          assert.match(await swapNote.innerText(),/TESTVOL · 64 MiB 正在使用，严禁拔盘/);
          assert.match(await page.locator('#volumeTasksGS').innerText(),/关闭前，请确保路由器可用内存超过 128 MiB。可点「读取状态」查看。/);
          await check('swap-active',true);
          await choose('ddns-install');assert.equal(await swapNote.textContent(),'');
          await click('#volumeGS button:text("读取状态")');
          await page.waitForSelector('#volumeStatsGS:has-text("1024.0 MiB")');
          assert.deepEqual(volumeRequests.splice(0),['volume:status']);
          await check('usb',true);
          await choose('swap-on');
          await check('swap',true);
          await choose('ddns-export');
          await check('usb-ddns',true);
          await choose('diag-export');
          await check('usb-diagnostic',true);
          assert.equal(volumeRequests.length,0);
          await click('#volumeTabsGS button:first-child');
          assert.ok(await page.locator('#gsCapacity').isVisible());
        }
        await click('#gsClose');
      }
      await click('#marketGS');
      await page.waitForSelector('#offersGS article');
      await check('market',true);
      for(const grid of ['#devicesGS','#offersGS']){
        const icons=page.locator(grid+' .marketInfoGS');
        await icons.first().hover();
        const bare=await page.locator(grid+' article').evaluateAll(items=>items.every(item=>{
          const button=item.querySelector('button');
          return item.children.length===1 && button && [item,button].every(el=>{
            const style=getComputedStyle(el);
            return style.borderWidth==='0px' && style.backgroundColor==='rgba(0, 0, 0, 0)' &&
                   style.backgroundImage==='none' && style.boxShadow==='none';
          });
        }));
        assert.ok(bare,size+' '+grid+' only icons and names, no card or inline controls');
        const tiles=await page.locator(grid+' article').evaluateAll(cards=>cards.map(card=>{
          const box=card.getBoundingClientRect();
          return [box.top,box.left,card.querySelector('svg path').getAttribute('d')];
        }));
        assert.equal(tiles.length,3);
        assert.equal(new Set(tiles.map(t=>t[0])).size,1,size+' '+grid+' should fit one row');
        assert.equal(new Set(tiles.map(t=>t[1])).size,3);
        assert.equal(new Set(tiles.map(t=>t[2])).size,3);
      }
      await page.locator('#offersGS .marketInfoGS').first().click();
      await page.waitForSelector('#gsModal[open]');
      assert.match(await page.locator('#gsBody').innerText(),/处理器使用率/);
      await check('market-detail',true);
      await click('#gsClose');
      await click('#toolsGS');
      const sizes=page.locator('#spaceGS input');
      assert.ok(!await sizes.first().isVisible());
      await click('details:has(#spaceGS) summary');
      await sizes.first().fill('12');
      await sizes.last().fill('5');
      assert.match(await page.locator('#spaceGS output').textContent(),/预计放得下/);
      await sizes.first().fill('26');
      assert.match(await page.locator('#spaceGS output').textContent(),/空间不足/);
      await check('tools-panel',true);
      await click('details:has(#spaceGS) summary');
      await click('#homeGS');
    }
    // A stalled first sample must not block the next four-second tick.
    stall=true;
    const pending=page.waitForRequest(req=>req.url().includes('/cpu_ram_status.asp'));
    await click('.tileGS[data-id=monitor]');
    await pending;
    await page.clock.fastForward(3100);
    assert.equal(await page.locator('[data-metric=ram] b').innerText(),'不可用');
    await page.clock.fastForward(1000);
    await page.waitForFunction(()=>document.querySelector('[data-metric=ram] b').innerText.endsWith('%'));
    await held.abort();
    await click('#gsClose');
    const openUSB=async()=>{
      await click('.tileGS[data-id=storage]');
      await click('#volumeTabsGS button:last-child');
    };
    await openUSB();
    await click('#volumeGS button:text("读取状态")');
    await page.waitForSelector('#volumeStatsGS:has-text("1024.0 MiB")');
    assert.deepEqual(volumeRequests.splice(0),['volume:status']);
    assert.ok(await page.locator('#volumeTasksGS').isHidden());
    const findMessage=text=>page.waitForSelector('#volumeFindResultGS:has-text("'+text+'")');
    await scan([]);
    await findMessage('未找到可登记的空盘');
    assert.ok(await page.locator('#volumeRegisterGS').isHidden());
    for(const malformed of [[firstDrive],[{...blank,marker:firstDrive.marker}],
                           [blank,{...spare,mountId:blank.mountId}],
                           ...[0,4294967296,1.5,'123'].map(mountId=>[{...blank,mountId}])]){
      await scan(malformed);
      assert.equal(await page.locator('#volumeDrivesGS button').count(),0);
      assert.ok(await page.locator('#volumeRegisterGS').isHidden());
      assert.match(await page.locator('#volumeFoundGS').innerText(),/未能读取/);
    }
    await scan();await pickBlank();await click('#volumeManualGS');
    assert.ok(await page.locator('#volumeRegisterGS').isHidden());
    await click('#volumeManualGS');
    assert.equal(await page.locator('#volumeDrivesGS button').count(),0);
    await scan();await pickBlank();await page.clock.fastForward(61000);
    await click('#volumeRegisterGS');await findMessage('列表已过期');
    assert.deepEqual(volumeRequests,[]);
    await scan();await pickBlank();
    rejectSetup=true;
    await register();await findMessage('登记请求被拒绝');
    assert.deepEqual(volumeRequests.splice(0),[registerBody]);
    assert.ok(await page.locator('#volumeRegisterGS').isHidden());
    rejectSetup=false;
    await scan();await pickBlank();
    reply={ok:true,state:'failed',error:'denied'};
    await register();await findMessage('请重新查找空白 U 盘');
    assert.deepEqual(volumeRequests.splice(0),[registerBody,poll]);
    assert.ok(await page.locator('#volumeRegisterGS').isHidden());
    await scan();await pickBlank();
    reply={ok:true,state:'running'};
    const waiting=page.waitForRequest(req=>req.postData()===poll);
    await register();await waiting;
    assert.ok(await page.locator('#volumeFindGS').isDisabled());
    await page.clock.fastForward(41000);await findMessage('登记结果未确认');
    assert.deepEqual(volumeRequests.splice(0).filter(v=>v!==poll),[registerBody]);
    assert.ok(await page.locator('#volumeCandidatesGS').isHidden());
    await find([]);await scan();await pickBlank();
    reply={ok:false,error:'volume_rejected'};
    await register();await findMessage('登记结果未确认');
    assert.deepEqual(volumeRequests.splice(0),[registerBody,poll]);
    assert.ok(await page.locator('#volumeCandidatesGS').isHidden());
    await find([]);await scan();await pickBlank();
    reply={ok:true,state:'running'};
    const registerPending=page.waitForRequest(req=>req.postData()===poll);
    await register();await registerPending;
    await page.keyboard.press('Escape');
    await page.waitForSelector('#volumeGS',{state:'detached'});
    const sent=volumeRequests.splice(0);
    assert.deepEqual(sent.filter(v=>v!==poll),[registerBody]);
    await page.clock.fastForward(61000);
    assert.deepEqual(volumeRequests,[]);
    assert.ok(await page.evaluate(()=>['EXPAND','4294967295'].every(s=>
      ![JSON.stringify(localStorage),JSON.stringify(sessionStorage),document.body.innerText].some(v=>v.includes(s)))));
    await openUSB();
    assert.ok(await page.locator('#volumeRegisterGS').isHidden());
    await find([]);await scan();await pickBlank();
    reply={ok:true,state:'ready'};
    await register();await findMessage('记下核对码');
    assert.deepEqual(volumeRequests.splice(0),[registerBody,poll]);
    assert.ok(await page.locator('#volumeTasksGS').isHidden());
    assert.ok(await page.locator('#volumeRegisterGS').isHidden());
    await find([]);
    assert.match(await page.locator('#volumeFindResultGS').innerText(),/首次使用指南/);
    for(const devices of [[{...firstDrive,label:'../private'}],[{...firstDrive,freeKiB:-1}],[{...firstDrive,marker:'short'}],
                          [{...firstDrive,device:'bad'}],[firstDrive,{...otherDrive,marker:firstDrive.marker}],null]){
      await find(devices);
      assert.equal(await page.locator('#volumeDrivesGS button').count(),0);
      assert.ok(await page.locator('#volumeTasksGS').isHidden());
      assert.match(await page.locator('#volumeGS').innerText(),/未能读取/);
    }
    await find();
    assert.ok(await page.locator('#volumeTasksGS').isHidden());
    assert.match(await page.locator('#volumeDrivesGS').innerText(),/核对码 r-02/);
    assert.match(await page.locator('#volumeFoundGS').innerText(),/标识末四位/);
    await click('#volumeDrivesGS button:has-text("BACKUP")');
    assert.equal(await chosen(),'ddns-install');
    assert.ok(await page.locator('#volumePluginGS').isHidden());
    assert.equal(await page.locator('#volumeMarkerGS').inputValue(),'');
    assert.ok(!/synthetic-marker|8:2|插件 ID/.test(await page.locator('#volumeGS').innerText()));
    const pickedSubmit=async(selector,accept=true,name="DDNS-Go")=>{
      let prompt;
      page.once('dialog',d=>{prompt=d.message();return accept?d.accept():d.dismiss()});
      await click(selector);
      assert.ok(prompt.includes('U 盘 BACKUP · 可用 120 MiB · 核对码 r-02 · '+name));
      assert.ok(!/synthetic-marker|8:2|插件 ID/.test(prompt));
    };
    await pickedSubmit('#volumeDdnsPrepareGS',false);
    assert.deepEqual(volumeRequests,[]);
    reply={ok:true,state:'ready'};
    await pickedSubmit('#volumeDdnsPrepareGS');
    await page.waitForSelector('#volumeResultGS:has-text("文件夹已就绪")');
    assert.deepEqual(volumeRequests.splice(0),['volume:prepare BACKUP 8:2 synthetic-marker-02 ddns-go',poll]);
    assert.equal(await chosen(),'ddns-install');
    assert.match(await page.locator('#volumeFoundGS').innerText(),/BACKUP/);
    await pickedSubmit('#volumeSubmitGS');
    await page.waitForSelector('#volumeResultGS:has-text("已安装到 USB")');
    assert.deepEqual(volumeRequests.splice(0),['volume:ddns-install BACKUP 8:2 synthetic-marker-02 ddns-go',poll]);
    const diagnostic=page.locator('#volumeDiagnosticGS');
    await choose('diag-export');
    assert.ok(await page.locator('#volumePluginGS').isHidden());
    await pickedSubmit('#volumeSubmitGS',false,'内存诊断');
    assert.deepEqual(volumeRequests,[]);
    for(const [op,state,msg,data] of [
      ['prepare','ready','文件夹已就绪'],['diag-export','ready','已复制'],
      ['diag-check','verified','副本完整'],['diag-run','done','可用内存 2.0 MiB',{memory:[4096,2048,0,0]}],
      ['diag-run','done','结果未确认',{memory:[4096,8192,0,0]}],
      ['diag-restore','restored','已恢复'],['diag-remove','absent','已删除'],
      ['diag-run','done','1 小时 1 分 1 秒',{uptimeSeconds:3661}]
    ]){
      const uptime=data?.uptimeSeconds!==undefined;
      if(uptime){
        await diagnostic.selectOption('uptime');
        assert.equal(await page.locator('#volumeResultGS').textContent(),'');
      }
      if(op!=='prepare')await choose(op);
      reply={ok:true,state,...data};
      await pickedSubmit(op==='prepare'?'#volumeDdnsPrepareGS':'#volumeSubmitGS',true,uptime?'系统运行时间':'内存诊断');
      assert.ok(await diagnostic.isDisabled());
      await page.waitForSelector('#volumeResultGS:has-text("'+msg+'")',{timeout:4000});
      assert.deepEqual(volumeRequests.splice(0),['volume:'+op+' BACKUP 8:2 synthetic-marker-02 '+(uptime?'uptime':'memcheck'),poll]);
    }
    await choose('swap-on');assert.deepEqual(volumeRequests,[]);
    const submitSwap=page.locator('#volumeSubmitGS');
    assert.ok(await submitSwap.isDisabled());
    await inspectSwap('inactive',128,otherDrive);
    assert.ok(await submitSwap.isEnabled());
    assert.equal(await chosen(),'swap-on');assert.equal(await swapSize.inputValue(),'128');
    assert.match(await swapNote.innerText(),/BACKUP · 128 MiB 文件已创建/);
    await choose('swap-remove');assert.ok(await swapSize.isDisabled());
    await inspectSwap('absent',0,otherDrive);
    assert.equal(await chosen(),'swap-prepare');assert.ok(await swapSize.isEnabled());
    assert.match(await swapNote.innerText(),/未找到虚拟内存文件/);
    for(const [state,size] of [['active',0],['inactive',31],['absent',16],['inactive','64'],['invalid',16],['failed',undefined]]){
      await inspectSwap(state,size,otherDrive);
      assert.match(await swapNote.innerText(),/未能确认.*重试/);
      assert.ok(await submitSwap.isDisabled());
    }
    reply={ok:true,state:'running'};
    const inspecting=page.waitForRequest(req=>req.postData()===poll);
    await click('#volumeInspectGS');await inspecting;
    assert.ok(await page.locator('#volumeSubmitGS').isDisabled());
    await page.clock.fastForward(41000);
    await page.waitForSelector('#volumeSwapNoteGS:has-text("检查超时")');
    assert.deepEqual(volumeRequests.splice(0).filter(item=>item!==poll),['volume:swap-info BACKUP 8:2 synthetic-marker-02']);
    assert.ok(await submitSwap.isDisabled());
    await inspectSwap('active',64,otherDrive);
    for(const accept of [false,true]){
      let prompt;
      reply={ok:true,state:'inactive'};
      page.once('dialog',d=>{prompt=d.message();return accept?d.accept():d.dismiss()});
      await click('#volumeSubmitGS');
      assert.match(prompt,/BACKUP · 可用 120 MiB · 核对码 r-02 · 64 MiB/);
      assert.ok(!/synthetic-marker|8:2/.test(prompt));
      if(!accept){assert.match(await swapNote.innerText(),/正在使用/);assert.deepEqual(volumeRequests,[])}
    }
    await page.waitForSelector('#volumeResultGS:has-text("已停用指定文件")');
    assert.deepEqual(volumeRequests.splice(0),['volume:swap-off BACKUP 8:2 synthetic-marker-02 64',poll]);
    assert.equal(await swapNote.textContent(),'');assert.ok(await swapSize.isEnabled());
    assert.ok(await submitSwap.isDisabled());
    reply={ok:true,state:'failed',error:'denied'};
    await click('#volumeInspectGS');
    await page.waitForSelector('#volumeFindResultGS:has-text("已取消选择")');
    assert.ok(await page.locator('#volumeTasksGS').isHidden());
    assert.ok(await page.locator('#volumeCandidatesGS').isHidden());
    assert.ok(!(await page.locator('#volumeGS').innerText()).includes('BACKUP'));
    assert.deepEqual(volumeRequests.splice(0),['volume:swap-info BACKUP 8:2 synthetic-marker-02',poll]);
    await find();await click('#volumeDrivesGS button:has-text("TESTVOL")');
    await choose('swap-on');assert.equal(await swapNote.textContent(),'');
    assert.equal(await swapSize.inputValue(),'16');assert.deepEqual(volumeRequests,[]);
    await find([]);
    assert.ok(await page.locator('#volumeTasksGS').isHidden());
    await click('#volumeManualGS');
    const fill=async(op,volume='TESTVOL')=>{
      await choose(op);
      await page.locator('#volumeLabelGS').fill(volume);
      await page.locator('#volumeDeviceGS').fill('8:1');
      await page.locator('#volumeMarkerGS').fill('synthetic-marker-01');
      if(op.startsWith('swap-')){assert.ok(await page.locator('#volumeInspectGS').isHidden());await swapSize.selectOption('32')}
      else if(op.startsWith('ddns-')){
        assert.ok(await page.locator('#volumePluginGS').isHidden());
        assert.ok(await page.locator('#volumeSizeGS').isHidden());
        assert.match(await page.locator('#volumeDdnsGS').innerText(),/设置和密码留在路由器/);
      }else await page.locator('#volumePluginGS').fill('demo');
    };
    const submit=async(accept=true)=>{
      const op=await chosen();
      let prompt;
      page.once('dialog',d=>{prompt=d.message();return accept?d.accept():d.dismiss()});
      await click('#volumeSubmitGS');
      if(op.startsWith('ddns-')){
        assert.match(prompt,/TESTVOL · 设备号 8:1 · DDNS-Go/);
        if(op==='ddns-install')assert.match(prompt,/GitHub 下载官方 v6.18.2 压缩包.*直接写入 USB.*不覆盖.*不自动启动/);
        if(op==='ddns-start')assert.match(prompt,/启动会更新 DNS/);
        if(op==='ddns-restore')assert.match(prompt,/不覆盖异常文件/);
      }else if(op==='prepare'&&prompt.includes('ddns-go'))assert.match(prompt,/TESTVOL · 设备号 8:1 · DDNS-Go/);
      else assert.match(prompt,/TESTVOL · 设备号 8:1 · (插件 ID demo|32 MiB)/);
      assert.ok(!prompt.includes('synthetic-marker-01'));
    };
    const message=text=>page.waitForSelector('#volumeResultGS:has-text("'+text+'")');
    await fill('prepare','../bad');await click('#volumeSubmitGS');await message('请填卷名');
    await fill('check');await page.locator('#volumeDeviceGS').fill('08:01');
    await click('#volumeSubmitGS');await message('前导零');
    await fill('check');await page.locator('#volumeMarkerGS').fill('short');
    await click('#volumeSubmitGS');await message('卷标识应');
    await fill('remove-empty');await page.locator('#volumePluginGS').fill('gs7-swap');
    await click('#volumeSubmitGS');await message('保留名');
    await fill('swap-on');await submit(false);
    await fill('ddns-start');await submit(false);
    await fill('ddns-install');assert.ok(await page.locator('#volumeLocalGS').isHidden());await submit(false);
    assert.deepEqual(volumeRequests,[]);
    for(const [op,state,text] of [
      ['check','ready','检查通过'],['prepare','ready','目录已就绪'],['remove-empty','absent','目录已不存在'],
      ['swap-prepare','ready','尚未启用'],['swap-on','active','已启用'],['swap-off','inactive','已停用'],
      ['swap-remove','absent','文件已不存在'],['prepare','failed','已有操作']
    ]){
      reply={ok:true,state,error:state==='failed'?'busy':undefined};
      await fill(op);await submit();await message(text);
      assert.deepEqual(volumeRequests.splice(0),['volume:'+op+' TESTVOL 8:1 synthetic-marker-01 '+(op.startsWith('swap-')?'32':'demo'),poll]);
      assert.equal(await page.locator('#volumeMarkerGS').inputValue(),'');
    }
    for(const [op,state,text] of [
      ['ddns-export','ready','内置程序已保留'],['ddns-check','verified','校验通过'],
      ['ddns-start','running_usb','请在 DDNS-Go 服务页停止'],['ddns-restore','restored','已回迁'],
      ['ddns-remove','absent','程序已不存在'],['ddns-start','failed','检查未通过'],
      ['ddns-start','ready','结果未确认']
    ]){
      reply={ok:true,state,error:state==='failed'?'denied':undefined};
      await fill('check');
      await page.locator('#volumePluginGS').fill('../ignored');
      await fill(op);await submit();await message(text);
      assert.deepEqual(volumeRequests.splice(0),['volume:'+op+' TESTVOL 8:1 synthetic-marker-01 ddns-go',poll]);
      assert.equal(await page.locator('#volumeMarkerGS').inputValue(),'');
    }
    for(const [error,text] of [['download','下载或校验失败'],['timeout','设备操作超时']]){
      reply={ok:true,state:'failed',error};
      await fill('ddns-install');await submit();await message(text);
      assert.deepEqual(volumeRequests.splice(0),['volume:ddns-install TESTVOL 8:1 synthetic-marker-01 ddns-go',poll]);
      assert.ok(await page.locator('#volumeGS button:text("前往 DDNS-Go 服务页")').isHidden());
    }
    invalidJob=true;
    await fill('swap-off');await submit();await message('结果未确认');
    assert.equal(volumeRequests.splice(0).length,1);
    invalidJob=false;
    reply={ok:true,state:'running'};
    const running=async()=>{
      const sent=page.waitForRequest(req=>req.postData()===poll);
      await fill('prepare');await submit();await sent;
      assert.ok(await page.locator('#volumeSubmitGS').isDisabled());
      assert.ok(await page.locator('#gsActions button:text("停用插件")').isDisabled());
    };
    await running();await page.clock.fastForward(41000);await message('查询超时');
    assert.equal(volumeRequests.splice(0).filter(item=>item!==poll).length,1);
    const installPoll=page.waitForRequest(req=>req.postData()===poll);
    await fill('ddns-install');await submit();await installPoll;
    await page.clock.fastForward(41000);
    assert.ok(await page.locator('#volumeSubmitGS').isDisabled());
    await page.clock.fastForward(65000);await message('查询超时');
    assert.deepEqual(volumeRequests.splice(0).filter(item=>item!==poll),['volume:ddns-install TESTVOL 8:1 synthetic-marker-01 ddns-go']);
    await running();await page.keyboard.press('Escape');
    await page.waitForSelector('#volumeGS',{state:'detached'});
    const prior=volumeRequests.length;
    await page.clock.fastForward(45000);assert.equal(volumeRequests.length,prior);
    assert.ok(await page.evaluate(()=>['TESTVOL','synthetic-marker-01'].every(s=>
      ![JSON.stringify(localStorage),JSON.stringify(sessionStorage),document.body.innerText].some(v=>v.includes(s)))));
    await openUSB();
    assert.equal(await page.locator('#volumeLabelGS').inputValue(),'');
    await click('#gsClose');
    assert.deepEqual(serviceRequests,[]);
    await click('#toolsGS');await click('#ddnsOpenGS');
    await page.waitForSelector('#ddnsStatusGS:has-text("服务运行中")');
    const save='#ddnsControlGS button:text-is("保存配置")';
    assert.ok(await page.locator(save).isDisabled());
    assert.ok(await page.locator('#ddnsUsbStartGS').isDisabled());
    assert.ok(await page.locator('#ddnsControlGS button:text-is("启动")').isDisabled());
    await click('#ddnsControlGS button:text-is("停止")');
    await page.waitForSelector('#ddnsStatusGS:has-text("服务已停止")');
    assert.deepEqual(serviceRequests.splice(0),['ddns:status','ddns:stop']);
    assert.ok(await page.locator('#ddnsDownloadGS').isDisabled());
    assert.ok(await page.locator('#ddnsUsbGS').isEnabled());
    await click('#ddnsUsbGS');
    assert.equal(await chosen(),'ddns-install');
    assert.equal(volumeRequests.length,prior);
    await click('#volumeManualGS');
    reply={ok:true,state:'ready'};
    await fill('ddns-install');await submit();await message('已安装到 USB，尚未启动');
    assert.deepEqual(volumeRequests.splice(prior),['volume:ddns-install TESTVOL 8:1 synthetic-marker-01 ddns-go',poll]);
    assert.deepEqual(serviceRequests,[]);
    await click('#volumeGS button:text("前往 DDNS-Go 服务页")');
    await page.waitForSelector('#ddnsStatusGS:has-text("服务已停止")');
    assert.deepEqual(serviceRequests.splice(0),['ddns:status']);
    assert.ok(await page.locator(save).isEnabled());
    const fake='Synthetic0'.repeat(4);
    await page.locator('#ddnsDomainGS').fill('router.example.invalid');
    await page.locator('#ddnsSecretGS').fill(fake);
    page.once('dialog',d=>d.accept());
    await click(save);
    await page.waitForSelector('#ddnsStatusGS:has-text("已保存配置")');
    assert.equal(serviceRequests.length,1);
    assert.ok(serviceRequests.shift().startsWith('ddns:configure\n'));
    assert.ok(await page.locator('#ddnsControlGS button:text-is("启动")').isDisabled());
    assert.equal(await page.locator('#ddnsSecretGS').inputValue(),'');
    assert.ok(await page.evaluate(value=>![JSON.stringify(localStorage),JSON.stringify(sessionStorage),document.body.innerText].some(v=>v.includes(value)),fake));
    await click('#ddnsUsbStartGS');
    assert.equal(await chosen(),'ddns-start');
    assert.equal(await page.locator('#volumeMarkerGS').inputValue(),'');
    assert.equal(volumeRequests.length,prior);
    assert.deepEqual(serviceRequests,[]);
    await click('#gsClose');
    for(const capability of [undefined,false,1]){
      serviceState='running';
      volumeDiagnostics=capability;volumeSetup=capability;volumeDdnsInstall=capability;volumeSwapInfo=capability;
      await page.goto(base);await page.waitForSelector('#disksGS b');
      await openUSB();
      assert.ok(await page.locator('#volumeCandidatesGS').isHidden());
      assert.ok(await page.locator('#volumeFindGS').isVisible());
      assert.equal(await page.locator('#volumeGroupsGS [data-group="diag"]').count(),0);
      assert.equal(await page.locator('#volumeActionGS button[data-op="ddns-install"]').count(),0);
      assert.equal(await page.locator('#volumeActionGS button[data-op="ddns-export"]').count(),1);
      reply={ok:true,state:'ready',devices:[firstDrive]};
      await click('#volumeFindGS');await click('#volumeDrivesGS button:has-text("TESTVOL")');
      await choose('swap-on');assert.ok(await page.locator('#volumeInspectGS').isHidden());
      assert.deepEqual(volumeRequests.splice(prior),['volume:devices',poll]);
      await click('#gsClose');
      await click('#toolsGS');await click('#ddnsOpenGS');
      await page.waitForSelector('#ddnsStatusGS:has-text("服务运行中")');
      await click('#ddnsControlGS button:text-is("停止")');
      await page.waitForSelector('#ddnsStatusGS:has-text("服务已停止")');
      assert.ok(await page.locator(save).isDisabled());
      assert.equal(await page.locator('#ddnsUsbGS').count(),0);
      await click('#gsClose');
    }
    volumeSetup=true;volumeDdnsInstall=true;volumeSwapInfo=true;
    for(const capability of [undefined,false,1]){
      volumePicker=capability;volumeDdns=capability;
      await page.goto(base);await page.waitForSelector('#disksGS b');
      await openUSB();
      assert.equal(await page.locator('#volumeActionGS button[data-op^="ddns-"]').count(),0);
      assert.ok(await page.locator('#volumeCandidatesGS').isHidden());
      assert.ok(await page.locator('#volumeFindGS').isHidden());
      await fill('check');
      await click('#gsClose');
    }
    volumeDdns=true;
    for(const origin of [base.replace('https:','http:'),base]){
      volumeControl=origin!==base;
      await page.goto(origin);await page.waitForSelector('#disksGS b');
      await click('.tileGS[data-id=storage]');
      assert.equal(await page.locator('#volumeTabsGS').count(),0);
      await click('#gsClose');
    }
    assert.equal(volumeRequests.length,prior);
    assert.deepEqual(errors,[]);
    console.log(session,'PASS 320, 390, desktop and narrow desktop container (mock center only)');
  } finally {
    try { await ctx?.close(); } finally { await browser.close(); }
  }
})().catch(err=>{console.error(err);process.exitCode=1}).finally(()=>{
  // On macOS a Chrome updater can inherit stderr after the browser exits.
  // Only bound event-loop drain after context/browser cleanup has settled.
  if(process.platform==='darwin')setTimeout(()=>process.exit(process.exitCode??0),1500).unref();
});
