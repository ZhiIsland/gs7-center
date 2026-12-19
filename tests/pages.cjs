const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const session = 'gs7-center-pages-' + process.pid;
const base = 'https://zhiisland.github.io/gs7-center/';
const catalog = JSON.parse(fs.readFileSync('docs/catalog.json'));
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let context;
  try {
    context = await browser.newContext({ viewport: {width:1200,height:850}, serviceWorkers:'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(14000);
    if(process.argv.includes('--offline')){
      await context.route('**/*',route=>{
        const url = route.request().url();
        if(url==='http://gs7.invalid/')return route.fallback();
        const name=url.slice(base.length)||'index.html';
        if(!url.startsWith(base)||!/^([a-z0-9-]+\/)?[a-z0-9.-]+\.(json|js|html|css|svg|sh)$/.test(name))return route.abort();
        return route.fulfill({path:'docs/'+name,headers:{'Access-Control-Allow-Origin':'*'}});
      });
    }
    const response = await page.goto(base);
    assert.equal(response.status(),200);
    await page.waitForSelector('#cards article');
    assert.equal(await page.locator('#cards article').count(),catalog.plugins.length);
    fs.mkdirSync('out',{recursive:true});
    await page.screenshot({path:'out/pages.png',fullPage:true});
    const [pkg] = await Promise.all([page.waitForEvent('download'),page.click('#device a')]);
    const expected = fs.readFileSync('docs/plugins/memcheck.sh');
    assert.deepEqual(fs.readFileSync(await pkg.path()),expected);
    for(const {description,...panel} of catalog.plugins){
      await page.fill('#search',panel.id);
      const [download] = await Promise.all([page.waitForEvent('download'),page.click('#cards a')]);
      assert.deepEqual(JSON.parse(fs.readFileSync(await download.path())),panel);
    }
    await page.fill('#search','');
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=> document.documentElement.scrollWidth<=innerWidth));
    await page.click('#verify summary');
    const changed=Buffer.from(expected);
    changed[changed.length-1]^=1;
    const requests=[];
    const trace=request=>requests.push(request.url());
    page.on('request',trace);
    for(const [buffer,message] of [[changed,'SHA-256 不符'],[expected,'校验通过'],[expected.subarray(1),'文件大小不符']]){
      await page.setInputFiles('#localPackage',{name:'memcheck.sh',mimeType:'text/plain',buffer});
      await page.waitForFunction(text=>document.querySelector('#verdict').textContent.includes(text),message);
    }
    page.off('request',trace);
    assert.deepEqual(requests,[]);
    assert.ok(await page.evaluate(()=> document.documentElement.scrollWidth<=innerWidth));
    await page.route('http://gs7.invalid/',r=>r.fulfill({contentType:'text/html',body:'<title>Test</title>'}));
    await page.goto('http://gs7.invalid/');
    const script = await page.evaluate(async url=>{
      const r=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store'});
      return Array.from(new Uint8Array(await r.arrayBuffer()));
    },base+'plugins/memcheck.sh');
    assert.deepEqual(Buffer.from(script),expected);
    const live = await page.evaluate(async url=>{
      const r=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store'});
      if(!r.ok||!r.headers.get('content-type').startsWith('application/json'))throw Error('Catalog unavailable');
      return r.json();
    },base+'catalog.json');
    assert.deepEqual(live,catalog);
    console.log(session,process.argv.includes('--offline')?'offline':'live','PASS local integrity check, search, downloads, mobile width and cross-origin catalog');
  } finally {
    try { await context?.close(); } finally { await browser.close(); }
  }
})().catch(e=>{console.error(e);process.exitCode=1});
