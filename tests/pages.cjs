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
        'plugins/memcheck-1.0.tar.gz','plugins/memcheck-1.1.tar.gz',...catalog.plugins.map(p=>'panels/'+p.id+'.tar.gz')]);
      const types={gz:'application/gzip',html:'text/html; charset=utf-8',css:'text/css',js:'text/javascript',json:'application/json',svg:'image/svg+xml',sh:'text/plain'};
      server=require('node:http').createServer((req,res)=>{
        const name=req.url.slice(1).split('?')[0]||'index.html';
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
    assert.equal(await page.locator('#cards article').count(),2);
    assert.equal(await page.locator('article').filter({hasText:'内存诊断'}).count(),1);
    assert.doesNotMatch(await page.innerText('body'),/JSON|memcheck.sh/i);
    fs.mkdirSync('out',{recursive:true});
    const shot=name=>page.screenshot({path:'out/'+name+'.png',fullPage:true});
    await shot('pages');
    const downloads=[];
    async function download(name){
      const buffer=fs.readFileSync('docs/'+name);
      const [pkg]=await Promise.all([page.waitForEvent('download'),page.click('#download')]);
      assert.equal(pkg.suggestedFilename(),name.split('/')[1]);
      assert.deepEqual(fs.readFileSync(await pkg.path()),buffer);
      assert.ok((await page.textContent('#hash')).includes(require('node:crypto').createHash('sha256').update(buffer).digest('hex')));
      downloads.push([name,buffer]);
    }
    await page.click('article button');
    await shot('pages-detail');
    await download('plugins/memcheck-1.0.tar.gz');
    await page.selectOption('#version','1');
    await download('plugins/memcheck-1.1.tar.gz');
    await page.keyboard.press('Escape');
    await page.click('#panels');
    assert.equal(await page.locator('article').count(),3);
    for(const panel of catalog.plugins){
      await page.fill('#search',panel.id);
      await page.click('article button');
      await download('panels/'+panel.id+'.tar.gz');
      await page.click('dialog button');
    }
    await page.click('#devices');
    for(const width of [390,320]){
      await page.setViewportSize({width,height:844});
      if(width===390)await shot('pages-mobile');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.click('article button');
      assert.ok(await page.evaluate(()=>document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth));
      await page.keyboard.press('Escape');
    }
    await page.locator('article').filter({hasText:'DDNS-Go'}).locator('button').click();
    const archive='ddns-go_6.18.2_linux_arm64.tar.gz';
    assert.equal(await page.getAttribute('#asset','href'),'https://github.com/jeessy2/ddns-go/releases/download/v6.18.2/'+archive);
    assert.ok(await page.isVisible('#official'));
    assert.ok(!await page.isVisible('#download'));
    assert.ok(await page.evaluate(()=>document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth));
    assert.equal(await page.getAttribute('#checkDns','href'),'dns.html');
    await shot('pages-ddns');
    const local='out/ddns-eval/'+archive;
    const files=[downloads[0][1],Buffer.alloc(4319464)];
    if(fs.existsSync(local))files.push(fs.readFileSync(local));
    const sent=[];
    const capture=r=>sent.push(r.url());
    page.on('request',capture);
    for(const [i,buffer] of files.entries()){
      await page.setInputFiles('#localPackage',{name:archive,mimeType:'application/gzip',buffer});
      await page.waitForFunction(text=>document.querySelector('#verdict').textContent.includes(text),['文件大小不符','SHA-256 不符','校验通过 · '+archive][i]);
    }
    page.off('request',capture);
    assert.deepEqual(sent,[]);
    console.log('DDNS-Go official package',files.length===3?'verified':'fixture only');
    await page.keyboard.press('Escape');
    await page.click('#verify');
    const expected=downloads[0][1],changed=Buffer.from(expected);
    changed[0]^=1;
    const requests=[];
    const trace=request=>requests.push(request.url());
    page.on('request',trace);
    for(const [buffer,message] of [[changed,'SHA-256 不符'],[expected.subarray(1),'文件大小不符'],...downloads.map(([name,b])=>[b,'校验通过 · '+name.split('/')[1]])]){
      await page.setInputFiles('#localPackage',{name:'local.tar.gz',mimeType:'application/gzip',buffer});
      await page.waitForFunction(text=>document.querySelector('#verdict').textContent.includes(text),message);
    }
    page.off('request',trace);
    assert.deepEqual(requests,[]);
    const testOrigin=fixture?'http://127.0.0.1:'+fixture.address().port+'/':'http://gs7.invalid/';
    if(!fixture)await page.route(testOrigin,r=>r.fulfill({contentType:'text/html',body:'<title>Test</title>'}));
    await page.goto(testOrigin);
    for(const [name,expected] of downloads){
    const script = await page.evaluate(async url=>{
      const r=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store'});
      return Array.from(new Uint8Array(await r.arrayBuffer()));
    },base+name);
    assert.deepEqual(Buffer.from(script),expected);
    }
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
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
  // On macOS a Chrome updater can inherit stderr after the browser exits.
  // Only bound event-loop drain after context/browser cleanup has settled.
  if(process.platform==='darwin')setTimeout(()=>process.exit(process.exitCode??0),1500).unref();
});
