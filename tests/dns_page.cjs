const {chromium}=require('playwright');
const fs=require('node:fs'),assert=require('node:assert/strict');
const session='gs7-dns-'+process.pid;
const base='https://'+session+'.invalid/';
const local=new Set(['dns.html','dns.js','logo.svg','style.css']);
const name='home.example.com',ip='192.0.2.18';
const answer={name:name+'.',type:1,data:ip,TTL:60};
const question={name:name+'.',type:1};
const valid={Status:0,TC:false,Question:question,Answer:[answer]};
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 let ctx;
 try{
  ctx=await browser.newContext({serviceWorkers:'block'});
  const page=await ctx.newPage();
  page.setDefaultTimeout(4000);
  const errors=[],queries=[];
  let response=valid,hold;
  page.on('pageerror',e=>errors.push(e.message));
  await ctx.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   const file=url.pathname.slice(1);
   if(url.origin+'/'===base&&local.has(file))return route.fulfill({path:'docs/'+file});
   queries.push(request);
   if(response==='hold')return new Promise(resolve=>{hold=async()=>{try{await route.abort()}finally{resolve()}}});
   if(response==='offline')return route.abort();
   return route.fulfill({headers:{'access-control-allow-origin':'*'},json:response});
  });
  await page.goto(base+'dns.html');
  const submit=async text=>{
   await page.click('#run');
   await page.waitForFunction(t=>document.querySelector('#verdictDNS').textContent.includes(t)&&!document.querySelector('#run').disabled,text);
  };
  await page.fill('#expected',ip);
  for(const bad of ['user:password@home.example.com','router.lan','localhost','example.com/x','a..com','192.168.1.1','https://example.com','foo.local','a.com?token=x']){
   await page.fill('#host',bad);await submit('完整的公开域名');
  }
  await page.fill('#host','Home.Example.COM.');
  await page.fill('#expected','256.0.0.0');await submit('检查公网');
  assert.equal(queries.length,0);
  await page.fill('#expected',ip);
  fs.mkdirSync('out',{recursive:true});
  for(const width of [320,390,1280]){
   await page.setViewportSize({width,height:840});
   await submit('地址一致');
   assert.equal(await page.innerText('#answer'),ip);
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await page.screenshot({path:'out/dns-check-'+width+'.png',fullPage:true});
  }
  await page.selectOption('#resolver','google');
  response={...valid,Question:[question]};
  await page.fill('#expected','192.0.2.2');await submit('地址不同');
  await page.fill('#expected','');await submit('查到了');
  await page.fill('#expected',ip);
  for(const [reply,title] of [
   [{Answer:[answer,{...answer,data:'192.0.2.21'}]},'多个地址'],
   [{Answer:[{type:5},answer]},'别名'],[{Status:3},'查不到'],[{Answer:[]},'没有 IPv4'],
   [{Question:{...question,name:'elsewhere.example.com'}},'未完成'],
   [{Answer:[{...answer,name:'other.example.com'}]},'未完成'],
   [{Answer:[{...answer,data:'bad'}]},'未完成'],[{TC:true},'未完成'],[{Status:2},'未完成']
  ]){
   response={...valid,...reply};await submit(title);
   assert.notEqual(await page.getAttribute('#result','data-kind'),'match');
  }
  response='offline';await submit('未完成');
  response='hold';
  await page.click('#run');
  for(let i=0;!hold&&i<100;i++)await new Promise(r=>setTimeout(r,10));
  assert(hold);
  await page.click('button[type=reset]');await hold();
  assert(await page.isHidden('#result'));
  assert.equal(await page.inputValue('#host'),'');
  assert.equal(await page.inputValue('#expected'),'');
  assert.equal(queries.length,16);
  queries.forEach((req,i)=>{
   assert.equal(req.url(),'https://'+(i<3?'dns.alidns.com':'dns.google')+'/resolve?name='+name+'&type=A');
   assert.equal(req.method(),'GET');
   assert.equal(req.headers().referer,undefined);assert.equal(req.headers().cookie,undefined);
  });
  assert.deepEqual(errors,[]);
  console.log(session,'PASS user-triggered DNS, validation, privacy, comparison, failures, reset and mobile');
 }finally{try{await ctx?.close()}finally{await browser.close()}}
})().catch(e=>{console.error(e);process.exitCode=1});
