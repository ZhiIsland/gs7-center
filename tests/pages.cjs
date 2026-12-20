const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const session = 'gs7-center-pages-' + process.pid;
let base = 'https://zhiisland.github.io/gs7-center/';
const published=JSON.parse(fs.readFileSync('docs/compatibility.json'));
const reviewed=require('./market_fixture.cjs');
const catalog = JSON.parse(fs.readFileSync('docs/catalog.json'));
(async () => {
  const browser = await chromium.launch(process.env.GS7_HEADLESS_SHELL?{executablePath:process.env.GS7_HEADLESS_SHELL,headless:true}:{channel:'chrome',headless:true});
  let context,server,fixture;
  try {
    context = await browser.newContext({ viewport: {width:1200,height:850}, serviceWorkers:'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(14000);
    if(process.argv.includes('--offline')){
      // Browser-managed downloads can bypass Playwright request interception.
      // Use a real loopback origin with a fixed set of published files.
      const files=new Set(['GS7-LICENSE.txt','index.html','style.css','market.js','logo.svg','catalog.json','compatibility.json',
        'plugins/memcheck-1.0.tar.gz','plugins/memcheck-1.1.tar.gz',
        'plugins/uptime-1.0.tar.gz','plugins/uptime-1.1.tar.gz',...catalog.plugins.map(p=>'panels/'+p.id+'.tar.gz')]);
      const types={txt:'text/plain; charset=utf-8',gz:'application/gzip',html:'text/html; charset=utf-8',css:'text/css',js:'text/javascript',json:'application/json',svg:'image/svg+xml',sh:'text/plain'};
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
    await page.waitForSelector('#availability',{state:'hidden'});
    assert.equal(await page.locator('#cards article').count(),3);
    assert.equal(await page.locator('article').filter({hasText:'内存诊断'}).count(),1);
    assert.doesNotMatch(await page.innerText('body'),/JSON|memcheck.sh/i);
    fs.mkdirSync('out',{recursive:true});
    const shot=name=>page.screenshot({path:'out/'+name+'.png',fullPage:true});
    async function checkIcons(){
      const buttons=page.locator('#cards article button');
      assert.equal(await buttons.count(),3);
      // Include the pointed item so a hover rule cannot bring back the card.
      await buttons.first().hover();
      const icons=await page.locator('#cards article').evaluateAll(items=>items.map(item=>{
        const button=item.querySelector('button'),icon=button.querySelector('.icon'),name=button.querySelector('.name');
        const plain=[item,button].every(el=>{
          const css=getComputedStyle(el);
          return css.backgroundColor==='rgba(0, 0, 0, 0)'&&css.backgroundImage==='none'&&css.boxShadow==='none'&&
            ['Top','Right','Bottom','Left'].every(side=>css['border'+side+'Width']==='0px');
        });
        const {x,y,width,height,bottom}=icon.getBoundingClientRect(),label=name.getBoundingClientRect();
        return {x,y,plain,small:width>0&&width<=60&&height>0&&height<=60,
          stacked:label.top>=bottom&&Math.abs(label.x+label.width/2-x-width/2)<2,
          minimal:item.innerText.trim()===name.innerText.trim()&&item.children.length===1&&button.children.length===2};
      }));
      for(const {plain,small,stacked,minimal} of icons)assert.ok(plain&&small&&stacked&&minimal,JSON.stringify(icons));
      assert.ok(icons[1].x>icons[0].x&&Math.abs(icons[1].y-icons[0].y)<=2,JSON.stringify(icons));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await checkIcons();
    await shot('pages');
    await page.fill('#search','交换空间');
    assert.equal(await page.locator('#cards article .name').count(),1);
    assert.match(await page.innerText('#cards'),/内存诊断/);
    await page.fill('#search','');
    const downloads=[];
    async function download(name){
      assert.ok(await page.isVisible('#packageTerms'));
      assert.equal(await page.getAttribute('#packageSource','href'), 'https://github.com/ZhiIsland/gs7-center/tree/70786f5f4c16000b5bf5fb836cf3304894a03610');
      if(!downloads.length){
        const [terms]=await Promise.all([page.waitForEvent('download'),page.click('#packageLicense')]);
        assert.deepEqual(fs.readFileSync(await terms.path()),fs.readFileSync('docs/GS7-LICENSE.txt'));
      }
      const buffer=fs.readFileSync('docs/'+name);
      const [pkg]=await Promise.all([page.waitForEvent('download'),page.click('#download')]);
      assert.equal(pkg.suggestedFilename(),name.split('/')[1]);
      assert.deepEqual(fs.readFileSync(await pkg.path()),buffer);
      assert.ok((await page.textContent('#hash')).includes(require('node:crypto').createHash('sha256').update(buffer).digest('hex')));
      downloads.push([name,buffer]);
    }
    const uptime=page.locator('article').filter({hasText:'系统运行时间'}).locator('button');
    async function available(id,policy){
      await page.fill('#search',id);
      assert.equal(await page.locator('article').count(),1,id);
      const versions=policy.listed[id]||[];
      assert.equal(await page.locator('article button:enabled').count(),Number(versions.length>0),id);
      if(!versions.length){
        assert.match(await page.innerText('article'),/已下架/);
        return false;
      }
      const title=await page.innerText('article .name');
      await page.click('article button:enabled');
      assert.equal(await page.innerText('dialog[open] #title'),title);
      assert.ok((await page.innerText('dialog[open] #intro')).trim());
      return true;
    }
    const sample=fs.readFileSync('docs/plugins/memcheck-1.0.tar.gz');
    async function packages(policy){
      await page.waitForSelector('#availability',{state:'hidden'});
      for(const id of ['memcheck','uptime']){
        if(!await available(id,policy))continue;
        if(id==='memcheck')await shot('pages-detail');
        for(const [index,version] of reviewed.listed[id].entries()){
          const enabled=policy.listed[id].includes(version);
          assert.equal(await page.locator('#version option').nth(index).isEnabled(),enabled);
          if(!enabled)continue;
          await page.selectOption('#version',String(index));
          if(id==='uptime')assert.match(await page.innerText('#guide'),index?/选择本地更新包.*选择本地修复包/:/选择本地安装包/);
          await download('plugins/'+id+'-'+version+'.tar.gz');
        }
        await page.keyboard.press('Escape');
      }
      await page.click('#panels');
      assert.equal(await page.locator('article').count(),catalog.plugins.length);
      await checkIcons();
      for(const panel of catalog.plugins){
        if(!await available(panel.id,policy))continue;
        await download('panels/'+panel.id+'.tar.gz');
        await page.click('dialog button');
      }
      await page.click('#devices');
      for(const width of [390,320]){
        await page.setViewportSize({width,height:844});
        await checkIcons();
        await page.click('#panels');
        await checkIcons();
        await page.click('#devices');
        if(width===390&&policy===published)await shot('pages-mobile');
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        for(const id of ['uptime','memcheck']){
          if(!await available(id,policy))continue;
          assert.ok(await page.evaluate(()=>document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth));
          await page.keyboard.press('Escape');
        }
        await page.fill('#search','');
      }
      if(!await available('ddns-go',policy))return;
      const archive='ddns-go_6.18.2_linux_arm64.tar.gz';
      assert.equal(await page.getAttribute('#asset','href'),'https://github.com/jeessy2/ddns-go/releases/download/v6.18.2/'+archive);
      assert.ok(await page.isVisible('#official'));
      assert.ok(!await page.isVisible('#download'));
      assert.ok(await page.evaluate(()=>document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth));
      assert.equal(await page.getAttribute('#checkDns','href'),'dns.html');
      await shot('pages-ddns');
      const local='out/ddns-eval/'+archive;
      const files=[sample,Buffer.alloc(4319464)];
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
    }
    await packages(published);
    // Exercise every reviewed release offline even during an actual withdrawal.
    // Never add a synthetic listing to the public Pages check.
    if(fixture&&Object.entries(reviewed.listed).some(([id,vs])=>vs.some(v=>!published.listed[id]?.includes(v)))){
      await page.route(base+'compatibility.json',route=>route.fulfill({json:reviewed}));
      await page.reload();
      await packages(reviewed);
      await page.unroute(base+'compatibility.json');
    }
    await page.click('#verify');
    const expected=sample,changed=Buffer.from(expected);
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
    if(process.argv.includes('--offline')){
      await page.keyboard.press('Escape');
      await page.fill('#search','');
      await page.locator('#compat summary').click();
      for(const [key,pattern] of [['model',/GS7 标准版/],['architecture',/ARM 64/],['firmware',/58624/],['center',/0\.1\.0-dev/]]){
        await page.selectOption('#'+key,{index:1});
        assert.match(await page.innerText('#status'),pattern);
        assert.equal(await page.locator('article button:enabled').count(),0);
        assert.equal(await page.locator('a#asset[href],a#download[href]').count(),0);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await page.selectOption('#'+key,{index:0});
        assert.equal(await page.locator('article button:enabled').count(),3);
      }
      let scenario;
      await page.route(base+'compatibility.json',route=>{
        if(scenario==='offline')return route.abort();
        if(typeof scenario==='string')return route.fulfill({contentType:'application/json',body:scenario});
        return route.fulfill({json:scenario});
      });
      async function simulate(policy,pattern){
        scenario=policy;
        await page.reload();
        await page.waitForSelector('#retry');
        assert.match(await page.innerText('#status'),pattern);
        assert.equal(await page.locator('article button:enabled').count(),0);
        await page.click('#panels');
        assert.equal(await page.locator('article button:enabled').count(),0);
      }
      await simulate({...reviewed,expires:'2000-01-01T00:00:00Z'},/已过期/);
      await simulate({...reviewed,target:{...reviewed.target,model:'GS7 Pro'}},/不完整/);
      await simulate({...reviewed,listed:{...reviewed.listed,smartdns:['1.0']}},/不完整/);
      await simulate({...reviewed,listed:{memcheck:['1.0','1.0']}},/不完整/);
      await simulate({...reviewed,listed:{'ddns-go':['9.0']}},/不完整/);
      await simulate({...reviewed,listed:{uptime:['1.2']}},/不完整/);
      await simulate('{',/不完整/);
      await simulate(' '.repeat(4096)+JSON.stringify(reviewed),/不完整/);
      await simulate('offline',/无法连接/);
      await page.click('#verify');
      await page.setInputFiles('#localPackage',{name:'local.tar.gz',mimeType:'application/gzip',buffer:expected});
      await page.waitForFunction(()=>document.querySelector('#verdict').textContent.includes('校验通过'));
      await page.keyboard.press('Escape');
      scenario={...reviewed,listed:{memcheck:['1.0']}};
      await page.click('#retry');
      await page.waitForFunction(()=>document.querySelector('#status').textContent==='');
      assert.equal(await page.locator('article button:disabled').count(),3);
      await page.click('#devices');
      assert.equal(await page.locator('article button:disabled').count(),2);
      assert.match(await page.locator('article button:disabled').first().innerText(),/已下架/);
      await page.click('article button:enabled');
      assert.equal(await page.locator('#version option[value="1"]').evaluate(el=>el.disabled),true);
      assert.match(await page.innerText('#version'),/升级包已下架/);
      await page.keyboard.press('Escape');
      await page.locator('#compat summary').click();
      await page.check('#onlyAvailable');
      assert.equal(await page.locator('article').count(),1);
      await page.selectOption('#model',{index:1});
      assert.equal(await page.locator('article').count(),0);
      assert.match(await page.innerText('#notice'),/没有可下载/);
      scenario={...reviewed,listed:{memcheck:['1.1']}};
      await page.reload();
      await page.click('article button:enabled');
      assert.match(await page.getAttribute('#download','href'),/memcheck-1\.1\.tar\.gz$/);
      assert.equal(await page.locator('#version option[value="0"]').evaluate(el=>el.disabled),true);
      await page.keyboard.press('Escape');
      for(const version of ['1.0','1.1']){
        scenario={...reviewed,listed:{uptime:[version]}};
        await page.reload();
        await uptime.click();
        assert.equal(await page.getAttribute('#download','href'),'plugins/uptime-'+version+'.tar.gz');
        assert.equal(await page.locator('#version option:disabled').count(),1);
        assert.equal(await page.inputValue('#version'),version.slice(-1));
        await page.keyboard.press('Escape');
      }
      scenario={...reviewed,listed:{}};
      await page.reload();
      await packages(scenario);
      scenario=reviewed;
      await page.reload();
      await page.waitForSelector('article button:enabled');
      assert.equal(await page.locator('article button:enabled').count(),3);
      const now=new Date('2026-12-20T10:00:00Z');
      await page.clock.install({time:now});
      scenario={...reviewed,expires:'2026-12-20T10:01:00Z'};
      await page.reload();
      await page.click('article button:enabled');
      assert.ok(await page.isVisible('#download'));
      await page.clock.fastForward(61000);
      assert.match(await page.innerText('#status'),/已过期/);
      assert.equal(await page.locator('dialog[open],a#asset[href],a#download[href]').count(),0);
      await page.unroute(base+'compatibility.json');
      console.log('PASS compatibility, withdrawal, expiration, corruption, offline verification and recovery');
    }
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
    for(const file of ['catalog.json','compatibility.json']){
    const live = await page.evaluate(async url=>{
      const r=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store'});
      if(!r.ok||!r.headers.get('content-type').startsWith('application/json'))throw Error('Catalog unavailable');
      return r.json();
    },base+file);
    assert.deepEqual(live,file==='catalog.json'?catalog:JSON.parse(fs.readFileSync('docs/'+file)));
    }
    console.log(session,process.argv.includes('--offline')?'offline':'live','PASS local integrity check, search, downloads, mobile width and cross-origin catalog');
  } finally {
    try { await context?.close(); } finally { try { await browser.close(); } finally { fixture?.close();server?.close(); } }
  }
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
  // On macOS a Chrome updater can inherit stderr after the browser exits.
  // Only bound event-loop drain after context/browser cleanup has settled.
  if(process.platform==='darwin')setTimeout(()=>process.exit(process.exitCode??0),1500).unref();
});
