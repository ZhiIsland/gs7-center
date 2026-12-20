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
    read('src/center.js').toString().replace('/*BUNDLE*/', () => read('src/bundle.js').toString()).replace('/*SPACE*/', () => read('src/space.js').toString()).replace('/*CHART*/', () => read('src/plot.js').toString())) +
  '</main></html>';

(async () => {
  const browser = await chromium.launch({channel:'chrome', headless:true});
  let ctx;
  try {
    ctx = await browser.newContext({serviceWorkers:'block'});
    const errors = [];
    const serviceRequests=[],volumeRequests=[],jobId='0123456789abcdef'.repeat(2),poll='volume:poll '+jobId;
    const system={ok:true,ext4Registered:1,memAvailableKiB:1048576,swapTotalKiB:32768,swapFreeKiB:16384,activeSwaps:1};
    let volumeControl=true,volumeDdns=true,reply,invalidJob=false;
    let tick=0,cpu=0,stall=false,held;
    const page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(4000);
    await ctx.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.href === 'https://zhiisland.github.io/gs7-center/catalog.json')
        return route.fulfill({json:JSON.parse(read('docs/catalog.json')),headers:{'Access-Control-Allow-Origin':'*'}});
      if (url.origin + '/' !== base && url.origin + '/' !== base.replace('https:', 'http:')) return route.abort();
      if (url.pathname === '/') return route.fulfill({contentType:'text/html', body:html});
      if (/^\/images\/gs7-center\/[a-z]+\.png$/.test(url.pathname))
        return route.fulfill({contentType:'image/png',body:read('src/icons/' + path.basename(url.pathname))});
      if (url.pathname === '/gs7_center.cgi' && request.postData() === 'status')
        return route.fulfill({json:{ok:true,enabled:{monitor:1,subnet:1,accel:1,storage:1,tools:1},
          memcheck:'absent',hnat:1,wed:1,jffs:[26588,40252],volumeControl,volumeDdns,
          ddnsGo:{control:true,state:'absent',upload:true}}});
      if (url.pathname === '/gs7_center.cgi' && request.postData()?.startsWith('ddns:')) {
        const body=request.postData();
        serviceRequests.push(body);
        return route.fulfill({json:{ok:true,state:body==='ddns:status'?'running':'stopped',dnsVerified:false}});
      }
      if (url.pathname === '/gs7_center.cgi' && request.postData()?.startsWith('volume:')) {
        const body=request.postData();
        volumeRequests.push(body);
        assert.equal(url.protocol,'https:');
        assert.equal(request.method(),'POST');
        assert.equal(request.headers()['x-gs7-center'],'1');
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
          await click('#volumeGS button:text("读取状态")');
          await page.waitForSelector('#volumeStatsGS:has-text("1024.0 MiB")');
          assert.deepEqual(volumeRequests.splice(0),['volume:status']);
          await check('usb',true);
          await page.locator('#volumeActionGS').selectOption('swap-on');
          await check('swap',true);
          await page.locator('#volumeActionGS').selectOption('ddns-export');
          await check('usb-ddns',true);
          assert.equal(volumeRequests.length,0);
          await click('#volumeTabsGS button:first-child');
          assert.ok(await page.locator('#gsCapacity').isVisible());
        }
        await click('#gsClose');
      }
      await click('#marketGS');
      await page.waitForSelector('#offersGS article');
      await check('market',true);
      await click('#toolsGS');
      const sizes=page.locator('#spaceGS input');
      await sizes.first().fill('12');
      await sizes.last().fill('5');
      assert.match(await page.locator('#spaceGS output').textContent(),/预计放得下/);
      await sizes.first().fill('26');
      assert.match(await page.locator('#spaceGS output').textContent(),/空间不足/);
      await check('tools-panel',true);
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
    const fill=async(op,volume='TESTVOL')=>{
      await page.locator('#volumeActionGS').selectOption(op);
      await page.locator('#volumeLabelGS').fill(volume);
      await page.locator('#volumeDeviceGS').fill('8:1');
      await page.locator('#volumeMarkerGS').fill('synthetic-marker-01');
      if(op.startsWith('swap-'))await page.locator('#volumeSizeGS').selectOption('32');
      else if(op.startsWith('ddns-')){
        assert.ok(await page.locator('#volumePluginGS').isHidden());
        assert.ok(await page.locator('#volumeSizeGS').isHidden());
        assert.match(await page.locator('#volumeDdnsGS').innerText(),/配置和凭据留在路由器/);
      }else await page.locator('#volumePluginGS').fill('demo');
    };
    const submit=async(accept=true)=>{
      const op=await page.locator('#volumeActionGS').inputValue();
      let prompt;
      page.once('dialog',d=>{prompt=d.message();return accept?d.accept():d.dismiss()});
      await click('#volumeSubmitGS');
      if(op.startsWith('ddns-')){
        assert.match(prompt,/TESTVOL · 设备号 8:1 · 插件 ID ddns-go/);
        if(op==='ddns-start')assert.match(prompt,/启动会更新 DNS/);
        if(op==='ddns-restore')assert.match(prompt,/不覆盖异常文件/);
      }else assert.match(prompt,/TESTVOL · 设备号 8:1 · (插件 ID demo|32 MiB)/);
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
    await page.waitForSelector('#ddnsStatusGS:has-text("进程运行中")');
    assert.ok(await page.locator('#ddnsControlGS button:text-is("启动")').isDisabled());
    await click('#ddnsControlGS button:text-is("停止")');
    await page.waitForSelector('#ddnsStatusGS:has-text("进程已停止")');
    assert.deepEqual(serviceRequests,['ddns:status','ddns:stop']);
    await click('#gsClose');
    for(const capability of [undefined,false,1]){
      volumeDdns=capability;
      await page.goto(base);await page.waitForSelector('#disksGS b');
      await openUSB();
      assert.equal(await page.locator('#volumeActionGS option[value^="ddns-"],#volumeDdnsGS').count(),0);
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
})().catch(err=>{console.error(err);process.exitCode=1});
