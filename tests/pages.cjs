const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const session = 'gs7-center-pages-' + process.pid;
let base = 'https://zhiisland.github.io/gs7-center/';
const catalog = JSON.parse(fs.readFileSync('docs/catalog.json'));
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let context,server,fixture;
  try {
    context = await browser.newContext({ viewport: {width:1200,height:850}, serviceWorkers:'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(14000);
    if(process.argv.includes('--offline')){
      // Browser-managed downloads can bypass Playwright request interception.
      // Use a real loopback origin with a fixed set of published files.
      const files=new Set(['index.html','style.css','market.js','logo.svg','catalog.json',
        'plugins/memcheck.sh','plugins/memcheck.gs7.json','plugins/memcheck-1.1.gs7.json',...catalog.plugins.map(p=>'panels/'+p.id+'.json')]);
      const types={html:'text/html; charset=utf-8',css:'text/css',js:'text/javascript',json:'application/json',svg:'image/svg+xml',sh:'text/plain'};
      server=require('node:http').createServer((req,res)=>{
        const name=req.url.slice(1)||'index.html';
        if(req.method!=='GET'||!files.has(name)){res.writeHead(404);res.end();return}
        res.writeHead(200,{'Content-Type':types[name.split('.').pop()],'Access-Control-Allow-Origin':'*'});
        res.end(fs.readFileSync('docs/'+name));
      });
      await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
      base='http://127.0.0.1:'+server.address().port+'/';
      fixture=require('node:http').createServer((req,res)=>res.end('<title>Test</title>'));
      await new Promise((resolve,reject)=>fixture.once('error',reject).listen(0,'127.0.0.1',resolve));
      await context.route('**/*',route=>{
        const url=route.request().url();
        return url.startsWith(base)||url.startsWith('http://127.0.0.1:'+fixture.address().port+'/')?route.continue():route.abort();
      });
    }
    const response = await page.goto(base);
    assert.equal(response.status(),200);
    await page.waitForSelector('#cards article');
    assert.equal(await page.locator('#cards article').count(),catalog.plugins.length);
    fs.mkdirSync('out',{recursive:true});
    await page.screenshot({path:'out/pages.png',fullPage:true});
    const [pkg] = await Promise.all([page.waitForEvent('download'),page.click('#device a[download="memcheck.sh"]')]);
    const expected = fs.readFileSync('docs/plugins/memcheck.sh');
    assert.deepEqual(fs.readFileSync(await pkg.path()),expected);
    const [bundle] = await Promise.all([page.waitForEvent('download'),page.click('#device a[download="memcheck.gs7.json"]')]);
    const packed=fs.readFileSync('docs/plugins/memcheck.gs7.json');
    assert.deepEqual(fs.readFileSync(await bundle.path()),packed);
    const [upgrade] = await Promise.all([page.waitForEvent('download'),page.click('#device a[download="memcheck-1.1.gs7.json"]')]);
    const update=fs.readFileSync('docs/plugins/memcheck-1.1.gs7.json');
    assert.deepEqual(fs.readFileSync(await upgrade.path()),update);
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
    await page.setInputFiles('#localPackage',{name:'memcheck.gs7.json',mimeType:'application/json',buffer:packed});
    await page.waitForFunction(()=>document.querySelector('#verdict').dataset.ok==='true');
    await page.setInputFiles('#localPackage',{name:'update.json',mimeType:'application/json',buffer:update});
    await page.waitForFunction(()=>document.querySelector('#verdict').textContent.includes('v1.1'));
    page.off('request',trace);
    assert.deepEqual(requests,[]);
    assert.ok(await page.evaluate(()=> document.documentElement.scrollWidth<=innerWidth));
    const testOrigin=fixture?'http://127.0.0.1:'+fixture.address().port+'/':'http://gs7.invalid/';
    if(!fixture)await page.route(testOrigin,r=>r.fulfill({contentType:'text/html',body:'<title>Test</title>'}));
    await page.goto(testOrigin);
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
    try { await context?.close(); } finally { try { await browser.close(); } finally { fixture?.close();server?.close(); } }
  }
})().catch(e=>{console.error(e);process.exitCode=1});
