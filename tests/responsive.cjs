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
    let tick=0,cpu=0,stall=false,held;
    const page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(4000);
    await ctx.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.href === 'https://zhiisland.github.io/gs7-center/catalog.json')
        return route.fulfill({json:JSON.parse(read('docs/catalog.json')),headers:{'Access-Control-Allow-Origin':'*'}});
      if (url.origin + '/' !== base) return route.abort();
      if (url.pathname === '/') return route.fulfill({contentType:'text/html', body:html});
      if (/^\/images\/gs7-center\/[a-z]+\.png$/.test(url.pathname))
        return route.fulfill({contentType:'image/png',body:read('src/icons/' + path.basename(url.pathname))});
      if (url.pathname === '/gs7_center.cgi' && request.postData() === 'status')
        return route.fulfill({json:{ok:true,enabled:{monitor:1,subnet:1,accel:1,storage:1,tools:1},
          memcheck:'absent',hnat:1,wed:1,jffs:[26588,40252]}});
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
    assert.deepEqual(errors,[]);
    console.log(session,'PASS 320, 390, desktop and narrow desktop container (mock center only)');
  } finally {
    try { await ctx?.close(); } finally { await browser.close(); }
  }
})().catch(err=>{console.error(err);process.exitCode=1});
